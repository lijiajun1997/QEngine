# Qwen4-35B-A3B on RTX 2080 Ti (SM75)

This guide records the tested QEngine adaptation for a single RTX 2080 Ti with 22 GB of VRAM. It is a
separate SM75/Turing path; it does not change the recommended Ampere/Ada/Hopper fast paths.

## What was changed

Qwen4 uses the QFN (Flash-Next family) engine under `src/models/qfn/`, compiled with `QE_Q35=1`. The
2080 Ti is Turing (`sm_75`), so it cannot execute Ampere's BF16 Tensor Core MMA or `cp.async` instructions.
The adaptation adds:

- `src/common/kernels/sm75_compat.cuh`: Turing FP16 MMA and synchronous shared-memory-copy fallbacks;
- SM75-safe GEMM/GEMV, QSA, DeltaNet, MoE prefill and QFN load/step paths;
- automatic shared-memory fallbacks when a Turing block would exceed the 64 KiB dynamic shared-memory limit;
- a CUDA architecture override in CMake, so this build emits native `sm_75` code instead of relying on a
  newer-card binary or an incompatible BF16 path.

The QFN code is necessary because Qwen4 and Qwen3.8 Flash-Next share the engine architecture. It is not a
requirement to use a Qwen3.8 model: Qwen4 is built by the `qwen4_obj` target with the Qwen4 dimensions and
`QE_Q35=1` branches.

## Download the tested checkpoint

The tested checkpoint is QEngine's own KF4-DenseINT8 layout. It is not a standard Transformers checkpoint and
must be loaded by QEngine:

```powershell
hf download bpx03/Qwen4-35B-A3B-KF4-DenseINT8-QEngine `
  --exclude "qengine-assets/*" `
  --local-dir models/Qwen4-35B-A3B-KF4-DenseINT8-QEngine
```

The local copy used for the benchmark is about 46.2 GB (decimal), including the approximately 20.8 GB
`ngram_int8.safetensors` table. A 64 GB host is strongly recommended for this checkpoint. For the expert-first
measurements below, `FLASH_NGRAM_PIN=0` keeps the table file-backed/reclaimable; pinning it is a separate
trade-off and can reduce host-memory headroom for RAM-backed experts.

## Build on Windows

The tested toolchain was CUDA 13.1, MSVC 2022 and Ninja. Configure explicitly for Turing:

```powershell
cmake -S . -B build-rtx2080ti-z7 -G Ninja `
  -DCMAKE_BUILD_TYPE=Release `
  -DCMAKE_CUDA_ARCHITECTURES=75
cmake --build build-rtx2080ti-z7 --target flash_run_q35 qflash_q35
```

The important outputs are:

- `build-rtx2080ti-z7/flash_run_q35.exe`
- `build-rtx2080ti-z7/qflash_q35.dll`

Do not use a build configured only for `86`, `89` or `120` on this card. Reusing a build directory with a
stale architecture setting can also select the wrong code path; inspect `CMAKE_CUDA_ARCHITECTURES` in
`CMakeCache.txt`.

## Recommended single-user launch settings

For the tested single-stream workload:

```powershell
$env:FLASH_MAX_SEQS = "1"
$env:FLASH_DFLASH = "0"
$env:FLASH_MTP_CONF = "0"
$env:FLASH_MTP_K = "3"       # best general-purpose setting
```

If the workload is mostly Python/C++/code generation, use `FLASH_MTP_K=2`; it was the fastest code setting.
Keep `FLASH_MTP_CONF=0`: confidence-based variable draft width was slower on this card. `FLASH_MTP_CHAIN=pre`
was also slower and is not recommended here. Keep `FLASH_GRAPH_MB` at its normal value for MTP; the zero-graph
setting below is only relevant when explicitly experimenting with DFlash2.

To run the local server from a Linux-like shell (WSL/Git Bash):

```bash
FLASH_MAX_SEQS=1 FLASH_DFLASH=0 FLASH_MTP_CONF=0 FLASH_MTP_K=3 \
  server/run.sh 8080 --model models/Qwen4-35B-A3B-KF4-DenseINT8-QEngine --devices 0
```

On native PowerShell, use the same environment variables above and start the server entry point used by the
local checkout; the benchmark DLL path is `build-rtx2080ti-z7/qflash_q35.dll`.

## Expert-first KV budget (new single-user validation)

The 22 GB card can keep the complete 10,496-expert set in VRAM when the context/KV budget is limited. The
important distinction is that `FLASH_KV=ram` keeps the main KV pool in pinned host RAM; only its indexer keys and
hot block cache consume VRAM. Do not allocate a large idle-conversation archive on a 32 GB host.

For a 32K single-user context, this configuration was run end-to-end with a complete chat prompt and 127 generated
tokens:

```powershell
$env:FLASH_MAX_SEQS = '1'
$env:FLASH_KV = 'ram'
$env:FLASH_KV_RAM_TOKENS = '32000'
$env:FLASH_KV_CACHE_BLOCKS = '16384' # actual 32K pool: 8064 blocks, 369 MB
$env:FLASH_KV_ARCHIVE_GB = '0'
$env:FLASH_PREFIX_GB = '0'
$env:FLASH_ARCHIVE_EARLY = '0'
$env:FLASH_NGRAM_PIN = '0'           # keep the 20.8 GB n-gram table mmap/page-cache, not pinned
$env:FLASH_MTP_CONF = '0'
$env:FLASH_MTP_K = '3'
$env:FLASH_DFLASH = '0'
$env:FLASH_GRAPH_MB = '64'
$env:FLASH_EC_MARGIN_MB = '192'
```

At the normal 192 MB margin, the engine placed 10,478/10,496 experts in VRAM and only 18 (about 0.03 GB) in
host RAM; the remaining mapped group fragments were also only 0.03 GB. TTFT was **6.72 s** for 31,823 input
tokens, and decode was **113.31 tok/s** over 127 tokens. The same setup with MTP disabled measured 6.67 s TTFT
and 90.68 tok/s. Thus MTP=3 improves long-prompt decode without a measurable prefill penalty in this test.

For a strict all-experts profile, changing only `FLASH_EC_MARGIN_MB` from `192` to `160` placed all 10,496 experts
in VRAM and none in host RAM. It completed the 31,823-token prompt in 6.72 s (31-token sample: 142.16 tok/s).
The cost is a very small reported free-VRAM remainder (0.04 GiB), so use this only when no other GPU workload is
running; the engine's VRAM-pressure path can move cold groups to host memory if another process takes VRAM.
The 192 MB profile is the safer everyday choice and is effectively full-resident (only 18 experts out of 10,496
were host-backed).

A 64K diagnostic run was materially different: with 64K RAM-KV pool, 4096 cache blocks and staging deliberately
kept off for that test, 321/10,496 experts were host-backed (0.52 GB), TTFT was 231.47 s, and decode was 84.73
tok/s. This is **not** a final 64K performance recommendation (the prefill staging path was not enabled); it does
show why the 32K profile is the measured all-experts/fast-prefill point. Do not shrink the KV block cache blindly:
the 4096-block 64K run was slower than the 16,384-block run despite saving cache VRAM.

A 512K RAM-KV pool was also started successfully on this Windows/WDDM host using
`FLASH_KV_RAM_TOKENS=524288` and `FLASH_KV_CACHE_BLOCKS=1024`: the pool pinned about 6.00 GB in host RAM,
with 369 MB of indexer keys and 47 MB of block cache in VRAM. This did **not** preserve full expert residency:
6,268/10,496 experts stayed in VRAM and 4,228 (6.86 GB) were host-backed. The engine budget fell to 9.91 GiB,
versus 15.90 GiB in the 32K run. The server reached ready but exited before a 512K API smoke test; this is
therefore a capacity/startup observation, not a validated 512K inference or speed result.

The 32 GB RAM target itself was not physically tested on this 68.6 GB host. The measured 32K RAM-KV pool pins
about 0.37 GB; with the 8 GB reserve and archive/prefix pools disabled, that is plausible, not guaranteed.
The 20.8 GB n-gram table remains file-backed and reclaimable in the tested expert-first profile, so its full size
need not be resident at once. Large RAM-KV pools also grow the VRAM-resident indexer-key array and, on this
Windows/WDDM setup, pinning the KV pool reduces the space available to mapped experts. Increase context/pool only
after measuring the exact target machine and verifying both the KV pool and expert counts in logs.
## Measured result on RTX 2080 Ti

Conditions: one card, context limit 8192, one slot, greedy decoding, official Qwen4 system line
`Reasoning effort is set to off.`, three repetitions per case, generation cap 384 tokens. The raw JSONL files
are in `build-rtx2080ti-z7/sm75-template-k{0..5}.jsonl`.

| fixed MTP k | code (tok/s) | story (tok/s) | recommendation |
|---:|---:|---:|---|
| 0 | 95.03 | 95.35 | baseline, no useful MTP |
| 1 | 157.17 | 122.46 | stable alternative |
| 2 | **171.81** | 110.05 | **code-first** |
| 3 | 166.46 | **130.67** | **general default** |
| 4 | 148.00 | 107.69 | slower, more variable |
| 5 | 141.27 | 104.82 | slower |

Short-prompt TTFT was approximately 53--63 ms. A 3,179-token needle prompt returned `ZINC-7384` exactly;
the exact regression reply `QEngine SM75 test passed.` also passed for every tested k. The saved story JSONL
contains valid UTF-8 and no replacement characters; terminal mojibake is a PowerShell display issue, not model
output corruption.

### DFlash2 result and the 22-GB boundary

The checkpoint also contains `dflash2/model.safetensors`. It loads on SM75, but it is not the fastest profile
on this card. With `FLASH_DFLASH=1`, `FLASH_GRAPH_MB=0`, 8K context, and the same three-repetition benchmark,
the adaptive DFlash2 run measured **163.90 tok/s on code** and only **83.91 tok/s on story**. A fixed-width
DFlash2 check (`FLASH_DFLASH_ADAPT=0`, `FLASH_DFLASH_B=6`) was also slower on story (**73.83 tok/s** average).
The recommended profile therefore deliberately uses MTP only.

A separate 8K DFlash2 run with the default graph reserve left some expert groups host-backed and failed in the
first MTP step with `cudaErrorIllegalAddress`. Setting `FLASH_GRAPH_MB=0` kept all 10,496 expert groups in VRAM
and passed the exact regression (`QEngine SM75 test passed.`, about 191.5 tok/s for that short check). This is
useful for diagnosis, but it is not a speed recommendation: DFlash2 at `context=4096` reached about 203.1 tok/s
on the short check, while MTP is the stable choice at the tested 8K context. If DFlash2 is intentionally tested,
use one slot, `FLASH_GRAPH_MB=0`, and verify the startup log says `0 host-backed`; otherwise leave it disabled.

## Prefill tuning (single request)

The prefill measurements below used the same SM75 DLL, one sequence slot, `k=0` (isolating prompt processing and
first-token latency), context 8192, and interleaved three-run groups. The HCU3 switch is an internal fused HC
prefill path; it is already enabled by default. Prompt sizes are actual token counts.

| prompt tokens | HCU3 off TTFT | HCU3 on TTFT | TTFT reduction |
|---:|---:|---:|---:|
| 512 | 118.622 ms | 117.267 ms | 1.1% (within run noise) |
| 2,048 | 363.505 ms | 346.463 ms | 4.7% |
| 4,096 | 740.513 ms | 711.969 ms | 3.9% |
| 7,168 | 1,379.228 ms | 1,315.435 ms | 4.6% |

These are medians from six HCU3-on samples and three HCU3-off samples per size. The first generated token IDs
matched between modes at every size. Keep HCU3 enabled for the tested 2K--7K prompt range; the short 512-token
case is too close to measurement noise to claim a useful gain. Reproduce with separate processes so the
process-static environment setting is read correctly:

```powershell
python bench/sm75_prefill.py --hcu3 1 --sizes 2048 4096 7168 --repeat 3 `
  --out build-rtx2080ti-z7/prefill-on.jsonl
python bench/sm75_prefill.py --hcu3 0 --sizes 2048 4096 7168 --repeat 3 `
  --out build-rtx2080ti-z7/prefill-off.jsonl
```

A separate `QE_DNF_PREP2=3` versus `=1` interleaved test changed median TTFT by only 0.06--0.52% across
2K--7K prompts, with identical first-token IDs. That is below a reliable gain on this setup; retain the existing
default rather than adding a card-specific override.

## Strata comparison boundary

On the same 2080 Ti, the existing Strata measurements were approximately 125--128 tok/s on code and 118--119
tok/s on story. Those runs used Qwen4 IQ3XXS, while this QEngine run uses KF4-DenseINT8, with different
quantization, prompt setup and implementation. Therefore the numbers show that this tested QEngine configuration
is faster under the recorded conditions, but they are not a strict same-model/same-quantization benchmark.

## Verification status

- `sm75_selftest.exe`: passed on `GPU sm_75`, including all warp-reduction, synchronous-copy/zero-fill and
  four MMA modes;
- 12 available Windows host units: all passed;
- Qwen4 CUDA runner and DLL: built and exercised by the benchmark/regression script;
- `git diff --check`: passed;
- some other host-only units are not generated by the current Windows build because their sources use POSIX APIs
  (`pipe`, `fcntl`, `F_SETFL`). This is a Windows test-harness limitation, not a Qwen4 CUDA runtime failure.
