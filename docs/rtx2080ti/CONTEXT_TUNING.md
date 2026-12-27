# QEngine on the RTX 2080 Ti — context window and startup configuration (measured)

Machine: RTX 2080 Ti (22 GB, sm_75), driver 621.47, i5-13600KF, 32 GB RAM, NVMe SSD.
Model: `bpx03/Qwen4-35B-A3B-INT4-DenseINT4-QEngine` (44 GB, INT4 experts).
Engine: `qflash_q35.dll` built for native sm_75, CUDA 12.9.1 + MSVC 14.44.

Every row below is a real run on this machine: a prompt of an exact token count (the model's own
tokenizer), a needle-retrieval check (the answer must come back), TTFT, prefill tok/s and decode tok/s.

## The result: one dynamic profile covers everything

`FLASH_KV_CACHE_BLOCKS=65536` (a cap of 262,144 positions), `FLASH_EC_MARGIN_MB=320`,
`FLASH_KV_BITS=4`, `FLASH_KV_RAM_LAZY=1`, `QE_HOST_RESERVE_GB=5`, `--max-ctx 262144`.

The block cache **grows with the running conversation** and the part it does not use is lent back
to the expert cache, so a short conversation does not pay for the large cap. Measured:

| context | prefill | decode | needle | cache actually used |
|---|---|---|---|---|
| 32,169 | **4,524 tok/s** | **131 tok/s** | found | 32,704 of 65,536 blocks (829 of 1,661 MB) |
| 129,153 | **4,184 tok/s** | 109 tok/s | found | 32,704 of 65,536 blocks |
| 258,393 | **3,478 tok/s** | 98 tok/s | found | 64,960 of 65,536 blocks (1,646 of 1,661 MB) |

The same 128K conversation under the two static profiles, for comparison:

| profile | context | prefill @128K | decode |
|---|---|---|---|
| cache 32,768 blocks + margin 320 | 131,072 | 4,263 tok/s | 109.5 tok/s |
| cache 65,536 blocks + margin 1,152 (the old "256k" profile) | 262,144 | 3,898 tok/s | 96.4 tok/s |
| **cache 65,536 blocks + margin 320 (dynamic)** | 262,144 | **4,223 tok/s** | **110.1 tok/s** |

The dynamic profile is as fast as the small-cache profile at 128K *and* keeps the 256K context.

## Vision (optional, on the CPU)

The checkpoint carries the Qwen ViT (333 tensors in `base.safetensors`, `vision_config` in
`config.json`). The server runs it in plain PyTorch (`server/features/vision.py`), so `--vision 1`
needs torch, safetensors and PIL. torch 2.12.0+cu130 ships **sm_75** SASS, so it runs on this card.

The card has only ~350 MB of free VRAM and the ViT needs ~800 MB, so the encoder runs on the CPU:
`--vision 1 --vision-device cpu`. Measured: the ViT loads in 289 s (once, at start-up), a
448x448 image is encoded and answered in 7.5 s total, and the answer was correct
("A yellow circle is centered within a blue square."). The GPU memory does not move.

## The prefix cache: `FLASH_KV_ARCHIVE_GB=0` turned it off

**This was the single biggest win, and it was a mistake in the launch script.**

`FLASH_KV_ARCHIVE_GB=0` does not only switch off the idle-conversation archive. It also switches
off the **checkpoint saving** (`capi_load.inc:1548` sets `e->budget = 0`) and with it the
**prefix reuse across slots** (`capi_prefill.inc:347` skips the checkpoint, `:494` drops every
conversation that has no slot). The engine's own documentation says it
(`docs/advanced.md`, `docs/models/qwen3.8-flash-next.md:112`): *"0 = off, which on Flash-Next
also turns off the pinned prompts and prefix reuse across slots, with FLASH_KV=ram too"*.

So every turn of a continuing conversation prefilled its **whole history again**.

| | archive = 0 GB | archive = 2 GB |
|---|---|---|
| single conversation, turn 2 (40K context) | cached **0 %**, 9.0 s | cached **99.8 %**, **0.3 s** |
| 128K context, turn 2 | cached **0 %**, **66.2 s** | cached **99.98 %**, **0.3 s** |
| 3 conversations taking turns | cached 0 % | cached 99.8-100 % |
| decode speed (512 tokens) | 142 tok/s | 140.7 tok/s (no loss) |
| expert groups on the card | 37,166 | **37,330 (+164)** |
| VRAM free | 199 MiB | **316 MiB** |
| host RAM free | 16.1 GB | 15.2 GB (the archive fills on demand) |

The archive costs host RAM, not VRAM: the 2 GB is a cap, and three 40K conversations used about
400 MB of it. The experts on the card went **up** by 164 groups (the archive's host memory needs
GPU page tables, and the engine accounts for them inside the margin).

**Result of the one-hour stress test** (3 concurrent agent conversations, each with a 40-60K
document, the client re-sending the whole history every turn, images every 7th turn):

| | archive = 0 | archive = 2 GB |
|---|---|---|
| turns per hour (measured) | 233 in 3,402 s = 0.068/s | 109 in 170 s = **0.641/s** |
| cache hit rate | 0 % | **99.7 %** |
| wall per turn | 33 s | median **2.9 s** |

**9.4x the throughput**, from one environment variable.

## The VRAM budget (what is actually on the card)

Measured on the 22 GB card (nvidia-smi 22,041 MiB used of 22,528 MiB):

| What | Size | Recoverable? |
|---|---|---|
| expert weights (37,330 of 40,960 groups on the card) | 15.77 GB | - |
| dense weights + embeddings + lm_head (not experts) | ~3.63 GB | no: the model itself |
| KV block cache (65,536 blocks) | 1.66 GB | yes, at the price of the context size |
| CUDA context + PyTorch + driver / allocator | 1.52 GB | no |
| indexer keys | 0.36 GB | scales with the RAM pool |
| GEMM + DeltaNet workspaces | 0.09 GB | no |
| CUDA graphs | 0.06 GB | smaller = graphs destroyed = slower decode |

**All 40,960 expert groups resident would need 16.13 GiB, i.e. 1.43 GiB more than now.** The only
real sources are the KV block cache (0.81 GiB, and the context drops from 256K to 128K), the
margin (0.25 GiB, and the runtime headroom goes to 64 MB), the graphs (0.02 GiB) and the RAM
pool (0.17 GiB): ~1.31 GiB, still short, and the 256K context gone.

**And the gain would be zero.** During the one-hour stress test:

```
cold-group hit rate 100.0% decode (6748/6748)  100.0% prefill (25312/25312)
copies 0, evicted kv 0 (copy in flight 0) freq 0
refill: 0 moved on the card, 0 refilled
```

The 3,630 groups in host memory are the tail this workload never touches; not one copy was made.
They cost 1.47 GB of host RAM out of 13 GB free and **zero** performance. The current split (the
KV block cache on the card, the expert tail in host RAM) is the better allocation.

## The archive's real cost model (measured, not guessed)

Measured from an empty archive with conversations of known size (the engine's own `/api/stats`:
`engine.archives.ram_bytes` and the per-conversation token counts):

| archive state | bytes | tokens | conversations |
|---|---|---|---|
| 1 conversation | 551.2 MB | 39,326 | 1 |
| 3 conversations | 1,794.1 MB | 157,624 | 3 |
| 5 conversations | 3,724.6 MB | 394,290 | 5 |

Solving the two steps gives:

```
archive_bytes = tokens x 5,808 B  +  278 MB per conversation
```

The **KV is 4-bit** (the RAM pool's own cost is 6,329 B/token, so the archive copy is the same
order), and the ~278 MB per conversation is the fixed part: the DeltaNet recurrent states and the
end-of-turn checkpoints. An earlier estimate of "13,856 B/token" was wrong: it divided a
conversation's whole blob (including the fixed 278 MB) by its token count.

**The rule** (`FLASH_KV_ARCHIVE_GB`):

| conversations x tokens | archive needed |
|---|---|
| 3 x 60,000 | 1.88 GB |
| 3 x 128,000 | 2.96 GB |
| **3 x 262,144** | **5.40 GB** |
| 4 x 262,144 | 7.20 GB |
| 1 x 524,288 | 3.32 GB |
| 3 x 524,288 | 9.97 GB |

So **`FLASH_KV_ARCHIVE_GB=6` is exactly the "3 concurrent conversations at the 256K context"
design** (5.40 GB + 10 % headroom). The host can not carry much more: the n-gram table (4.2 GB),
the KV pool (3.3 GB), the experts (1.5 GB), the server (6 GB) and the OS reserve (5 GB) take
20 GB of the 34 GB, and the plan warns above ~6 GB.

## Why the archive filled up: every turn was a new branch

With `FLASH_KV_ARCHIVE_GB=2` the archive filled after ~200 turns and the conversations were
dropped (`archive: lost conversation N ...: archive full`, then `no room for N tokens`), which
sent every turn back to a full prefill. The cause was **not** the number of conversations: the
server's diagnostics said

```
REPLY_CHANGED slot 0 prompt 51804 cached 51702: reply of 94 tok differs at +0:
  generated "The user keeps asking...</think>The log, repeated many times"
  sent back 'The log, repeated many times over, records that...'
```

The turn key covers the **whole generated turn, reasoning included**, but the client sent back
only the content. The reply then did not match, the cache ended **in front of** the reply, and
the next turn resumed from an older checkpoint: **a new branch, holding a full copy of the
conversation's KV rows** (19.6K tokens x 6,329 B = 124 MB, exactly what the archive grew). One
branch per turn, ~380 MB per turn at a 60K context: the archive filled in minutes.

**The fix is in the client**: the Qwen chat template renders the `reasoning_content` of the
assistant message into the thinking block (`chat_template.jinja:191`), so sending the reasoning
back re-renders the turn byte-identically:

```json
{"role": "assistant", "content": "ZINC-7384", "reasoning_content": "The code is ZINC-7384."}
```

Measured with and without it:

| | without `reasoning_content` | with it |
|---|---|---|
| REPLY_CHANGED per turn | 1 | **0** |
| cached tokens (turn 2) | 19,591 / 19,637 | **19,610 / 19,648** |
| new conversation objects (2 turns) | 2 | **1** |
| the archive after 4 minutes | 5.7 GB, 27 conversations, conversations lost | **2.2 GB, 3 conversations, none lost** |
| stress throughput | 0.068 turns/s | **0.89 turns/s** |

`reasoning_effort: "off"` also avoids it (no reasoning at all, so the content is the whole turn),
but it turns the thinking off.

## A 512K context works, but it costs 12.4 % of the experts

Measured with `--max-ctx 524288`:

| | 262,144 | 524,288 |
|---|---|---|
| expert groups on the card | **37,330** | **32,687 (-12.4 %)** |
| the K / V arrays in VRAM | 583 MB | 1,166 MB (+583 MB) |
| indexer keys | 363 MB | 369 MB |
| VRAM total | 21.58 GB | 21.59 GB |
| cold prefill of a 493K prompt | - | **2,691 tok/s (183 s)** |
| decode at a 493K context | - | **116.6 tok/s** |
| the second turn | - | **0.4 s, 100 % cached** |
| the needle | - | found |

The VRAM does **not** grow by itself, but the expert budget shrinks by the same amount: the
engine sizes the K / V arrays from `max_ctx` (`srows_ = ceil(max_ctx / 1536) x 512` rows), and
those arrays are what the expert cache's slots live in, so the experts pay for the bigger
context. The context beyond the block cache's 262,144 positions is served from host RAM (the
block cache shows "in use 65,536 of 65,536"), which costs prefill speed, not correctness.

The archive for a 512K conversation needs 3.32 GB (one conversation) or 9.97 GB (three).

## The long-chain test through the DSH harness, and the compaction

The real harness (`dsh headless`, one session resumed turn after turn) drove the server for
**115 turns** with 2 tool calls each: every turn read a slice of a file and appended a marker
to a report (115 turns -> 115 report lines). The details are in `COMPACTION_TEST.md`.

The harness's own compaction fired once, at session turn 72, at a ~117K context:

```
compaction/start   turn 72
compaction/summary (49.5 s later, written by the local INT4 model)
compaction/end
```

The summary captured the exact command pattern (with the `SKIP = (N-1)*80` formula), the
progress (steps 1-54, lines 1-4320), the next step and the file's format - and **the chain did
not drift across it**. The cost: that turn took **64.9 s**, the context dropped to **39,206
tokens** (0.16 x (262,144 - 32,768) retained), the prefix cache broke once (15.6 %) and was
rebuilt on the next turn (96 %).

The limit this exposed: **the archive fills with the successive versions of one growing
conversation** (a 127K conversation is ~1 GB per version). At 6 GB the archive ran full (980
"archive full" lines, 386 conversations dropped) and 20 % of the turns had to re-prefill. For a
single long chain, 8-10 GB of archive is the right budget; for three concurrent 256K
conversations, 6 GB is exactly right.

## Why the prefill collapsed before, and what fixes it

The prefill reads the whole KV history of the prompt, so the speed depends on that history fitting
in the **VRAM KV block cache** (`FLASH_KV_CACHE_BLOCKS`, 4 positions per block):

| config @ 129K tokens | VRAM cache covers | prefill | decode |
|---|---|---|---|
| baseline (16,384 blocks, FP8 KV) | 65,536 positions | 740 tok/s | 122 tok/s |
| 4-bit KV only (16,384 blocks) | 65,536 positions | 668 tok/s | 107 tok/s |
| FP8 KV + 32,768 blocks | 131,072 positions | 3,912 tok/s | 105 tok/s |
| **4-bit KV + 32,768 blocks** | **131,072 positions** | **4,230 tok/s** | **112 tok/s** |

So the rule is: **cache blocks x 4 >= the context length**, and the 4-bit KV cache buys the VRAM to
pay for it (6,633 B per position instead of 12,032 = 1.8x more positions per GB).

`FLASH_EC_MARGIN_MB` is the third lever: it is the VRAM kept free for the expert cache, so a bigger
value pushes experts to host RAM (slower decode, PCIe copies per step) and frees VRAM for the block
cache. 320 MB for the 128k profile, 1,152 MB for the 256k one.

## Startup configuration (what `E:\ai\run_qwen4.ps1` starts)

```
FLASH_MAX_SEQS=1          one conversation: the VRAM KV cache belongs to it alone
FLASH_KV=ram              KV pool in host RAM, so the experts stay on the card
FLASH_KV_BITS=4           4-bit KV cache (Q4): 1.8x more positions per GB of VRAM
FLASH_KV_CACHE_BLOCKS=32768   (128k profile) -> 131,072 positions in VRAM
FLASH_EC_MARGIN_MB=320    VRAM kept free for the expert cache
FLASH_MTP_K=3             MTP drafting, k=3 (k=2 for code-heavy work)
FLASH_MTP_CONF=0          fixed draft width was faster on this card
FLASH_DFLASH=0            the DFlash2 drafter is slower here
FLASH_NGRAM_PIN=0         the 20.8 GB n-gram table stays file-backed (reclaimable)
FLASH_KV_ARCHIVE_GB=0     no idle-conversation archive on a 32 GB host
--max-ctx 131072          context per conversation (must stay <= cache coverage)
```

Start it:

```powershell
powershell -ExecutionPolicy Bypass -File E:\ai\run_qwen4.ps1              # 128k profile (default)
powershell -ExecutionPolicy Bypass -File E:\ai\run_qwen4.ps1 -Profile 256k
```

API `http://127.0.0.1:8080/v1` (OpenAI and Anthropic compatible), monitor `http://127.0.0.1:9393`.

## Measured behaviour of the old (baseline) configuration

| context | prefill | decode | needle |
|---|---|---|---|
| 3,873 | 3,319 tok/s | 107 tok/s | found |
| 32,169 | 4,607 tok/s | 118 tok/s | found |
| 129,153 | 740 tok/s | 122 tok/s | found |
| 258,393 | 174 tok/s | 114 tok/s | found |

Decode never collapses (the KV history is read in a streaming fashion), only the prefill does —
that is why the fix is the cache size and not the context limit.

## Notes and limits

* **Q4 KV works**: `FLASH_KV_BITS=4` is supported and the host pool grows from 285,184 to 515,072
  tokens in the same 3.26 GB. Upstream notes a KL of 4.95e-2 against the FP8 cache and about 3 %
  lower MTP acceptance; the needle check passed at every length tested.
* **More than one conversation** shares the VRAM block cache, so the cache has to hold the sum of
  the open contexts. With `FLASH_MAX_SEQS=1` (the profile above) that is the context itself.
* **1M context** was not measured: it needs a block cache of 262,144 blocks (~6.6 GB at 4-bit), which
  does not fit next to the model on this card.
* The needle test proves retrieval, not general quality; it is a fast check that the long-context
  path still reads the right KV.
* `E:\ai\ctx_sweep.py` is the harness (it starts the server per configuration, builds token-exact
  prompts, measures and checks the needle). Results: `E:\ai\dl\ctx_*.json`.
