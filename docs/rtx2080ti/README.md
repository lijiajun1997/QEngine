# Running Qwen4-35B-A3B on an RTX 2080 Ti (22 GB, sm_75)

The notes of one machine: an **ASUS TUF GAMING B760M-PLUS** with an **i5-13600KF** and an
**RTX 2080 Ti 22 GB**, running Qwen4-35B-A3B INT4 (QEngine 2.7) locally on Windows 11.

Everything here was measured on that machine. The engine's own documentation stays in `docs/`;
this folder is what the deployment of *this* card needs: the tuned configuration, the numbers,
and the traps.

| | |
|---|---|
| the model | `Qwen4-35B-A3B-INT4-DenseINT4-QEngine` (44 GB on disk: the n-gram table alone is 19.4 GB) |
| the engine | `build-rtx2080ti-z7/qflash_q35.dll` (sm_75 native, built with CUDA 12.9) |
| the launcher | `tools/local_launcher/` — starts the engine, keeps the daily statistics, serves the panel |
| the API | <http://127.0.0.1:8080/v1> (OpenAI compatible; no API key) |

## The documents

| | |
|---|---|
| [CONTEXT_TUNING.md](CONTEXT_TUNING.md) | the tuned configuration and what every switch buys: the archive, the memory margin, the seats, the VRAM budget, the cache, the 512K context. **Start here.** |
| [LAUNCHER.md](LAUNCHER.md) | the desktop launcher: the start-up page, the panel, the daily statistics, the 10x faster start. |
| [COMPACTION_TEST.md](COMPACTION_TEST.md) | a long multi-round chain through the DeepSeek Harness (115 turns), and what the harness's own compaction does to it. |
| [SM75_REVIEW.md](SM75_REVIEW.md) | the sm_75 (Turing) review of the shared kernels: the three real bugs that were fixed, what was checked and is correct, and the risks that were reported but left alone. |
| [BLACKSCREEN_DIAGNOSIS.md](BLACKSCREEN_DIAGNOSIS.md) | the black screen of 2026-12-27: a PCIe link error on the GPU's root port at the moment the display disconnects, the chain that follows, and the fixes. |

## The configuration in one block

```bash
# the engine (the paths are the ones on that machine)
python server/app.py \
  --model E:/ai/models/Qwen4-35B-A3B-INT4-DenseINT4-QEngine \
  --engine-lib E:/ai/QEngine/build-rtx2080ti-z7/qflash_q35.dll \
  --devices 0 --host 127.0.0.1 --port 8080 --max-ctx 262144 \
  --metrics-port 9393 --vision 1 --vision-device cpu
```

```
FLASH_MAX_SEQS=2          FLASH_KV=ram            FLASH_KV_BITS=4
FLASH_KV_CACHE_BLOCKS=65536                        FLASH_EC_MARGIN_MB=320
FLASH_KV_RAM_LAZY=1       FLASH_KV_ARCHIVE_GB=6   FLASH_PREFIX_GB=0
FLASH_ARCHIVE_EARLY=0     FLASH_NGRAM_PIN=0       FLASH_MTP_CONF=0
FLASH_MTP_K=3             FLASH_DFLASH=0          FLASH_GRAPH_MB=64
QE_HOST_RESERVE_GB=5      QE_MEM_MARGIN_GB=4      QE_VISION_LAZY=1
```

The three that are not obvious:

- **`FLASH_KV_ARCHIVE_GB=6`** — the KV cache that survives a slot change. `0` does not only
  switch the archive off: the checkpoint saving and the cross-slot prefix reuse go with it, and
  every turn re-prefills the whole history (the cache hit drops from 99.9 % to 0 %, a turn from
  2.9 s to 33 s).
- **`QE_MEM_MARGIN_GB=4`** — the host memory the engine keeps free. With the default (8) the
  runtime guard cuts the 6 GB archive down to 2.5 GB and the main conversation no longer fits.
- **`FLASH_MAX_SEQS=2`** — two conversations in VRAM at the same time. It costs 231 expert
  groups (-0.6 %) and saves the archive round trip.

`QE_VISION_LAZY=1` loads the vision tower with the first image instead of at the start: on the
CPU the warm-up encode of the largest image costs minutes and reserves nothing (291.6 s → 28.2 s
for the start).

## The numbers

| | |
|---|---|
| prefill | 4,524 tok/s at 32K, 4,184 at 128K, 3,478 at 256K |
| decode | 98-131 tok/s (255-560 with MTP) |
| the cache hit | 99.9 % with the archive on (0 % with it off) |
| the turns | 1.66 turns/s (0.068 with the archive off) |
| the VRAM | 21.58 GB of 22.5 GB: the experts 15.77, the dense weights + embedding 3.63, the KV block cache 1.66, the context 1.52, the indexer keys 0.36, the workspaces 0.09, the graphs 0.06 |
| a 512K context | works (`--max-ctx 524288`), but the experts drop from 37,330 to 32,687 groups (-12.4 %): the K/V arrays are sized after the context, and the expert cache lives in them |

## The traps

1. **The archive is not just the archive.** `FLASH_KV_ARCHIVE_GB=0` takes the prefix cache with
   it. That one flag is a 24x difference in throughput.
2. **The client must send `reasoning_content` back.** Without it the turn key does not match,
   every turn forks, and every fork puts another copy of the KV into the archive (27
   conversations instead of 3).
3. **The memory margin cuts the archive.** The default margin (8 GB) leaves so little that the
   guard shrinks a 6 GB archive to 2.5 GB — and then the main conversation is dropped from it
   (the next turn re-prefills 122K tokens, ~30 s).
4. **A long chain fills the archive with its own versions.** One 127K conversation is ~1 GB per
   version; the archive holds the versions of a conversation that keeps growing.
5. **The 2080 Ti's PCIe link is the weak point** (see BLACKSCREEN_DIAGNOSIS.md): the display
   disconnecting can cost you the machine.
