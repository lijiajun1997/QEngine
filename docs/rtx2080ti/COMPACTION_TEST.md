# The long-chain and compaction test through the DSH harness

Everything measured on this machine (RTX 2080 Ti 22 GB, 32 GB RAM, Windows 11), against the
local QEngine server, driven by the **DeepSeek Harness itself** (`dsh headless`, one session
resumed turn after turn).

## What was run

| | |
|---|---|
| the client | `dsh --profile headless --session-id <id>` - the real agent loop: reasoning, tool calls, tool results, session persistence |
| the model | the local QEngine (`qwen4-35b-a3b-qengine-int4`), the `local` provider in the profile |
| the task | a genuine multi-round chain: turn N reads a slice of `chain_data.txt` and appends a marker to `chain_report.md` |
| the verification | the report must have one line per turn (it had 115 for 115 turns) |
| the server | `-Profile vision -ArchiveGB 6 -MaxSeqs 2` |

Two runs: 70 turns with 80-line slices, then 45 more turns (90-line slices) on the **same
session**, so the conversation kept growing across the runs.

## The result

| | |
|---|---|
| turns | **115**, every one with 2 tool calls, 0 failures |
| the context grew to | **127,316 tokens** (the server's view) |
| the wall per turn | median **5.8 s**, p95 13.2 s, max **64.9 s** (the compaction turn) |
| the cache hit | median **98.6 %** |
| the compaction | **fired once**, at session turn 72, at a ~117K context |
| the report | 115 lines, the pattern held across the compaction |

## The compaction

The harness's own compaction (`dsh-compaction-basic`: `thresholdRatio 0.8`,
`headroomTokens 65536`, `retainRatio 0.16`) fired at session turn 72. The session log shows the
three events and the summary:

```
compaction/start   seq 1730  turn 72
compaction/summary seq 1731  (49.5 s later)
compaction/end     seq 1733
```

**The summary was written by the local INT4 model** (the summarizer is the model that produced
the last assistant message). It captured:

- the exact task pattern (both pwsh commands, with the `SKIP = (N-1)*80` formula)
- the progress (steps 1-54 done, lines 1-4320 read, the last marker)
- the next step (step 55: `Select-Object -Skip 4320 -First 80`)
- the file's format (the industrial keywords, the zero-padded index)
- the constraints (Windows, cwd, the approval policy, "one short sentence per step")

**The chain did not drift across the compaction**: the next turns continued the exact same
pattern (read a slice, append the marker, one sentence).

### What the compaction cost

| | |
|---|---|
| the turn | **64.9 s** (the summary request: a ~117K prompt, the prefill at ~2,500 tok/s, then the generation) |
| the context after | **39,206 tokens** (the summary + the retained 16 % = 0.16 x (262,144 - 32,768) = 36,700, plus the tool schemas) |
| the prefix cache | **broken once** (15.6 % cached on the first turn after), rebuilt on the next (96 %) |
| the server | one full re-prefill of the compacted 39K context, then normal |

So a compaction costs one slow turn (~65 s) and one cache rebuild; everything after it is fast
again.

## The limit that bit: the archive fills with the versions of one growing conversation

The archive (6 GB) is sized for **three concurrent 256K conversations** (5.40 GB by the cost
model `tokens x 5,808 B + 278 MB per conversation`). But a single long chain at 127K tokens
needs **~1 GB per version**, and the archive keeps the successive versions of a conversation
that keeps growing:

```
archive: lost conversation 282 (127478 tokens, idle 130.7 s, 1129.9 MB freed, 4.85 GB used): archive full
```

In this run: **980 "archive full" lines, 386 conversations dropped, 642 "no room" deferrals**.
The effect on the chain: 9 of the 45 continuation turns (20 %) had to re-prefill (the cache hit
fell below 50 %), and their wall time went from 5.8 s to ~10-13 s. The chain itself was never
wrong - the report had all 115 lines.

**What to do about it**

| | |
|---|---|
| the archive budget | `FLASH_KV_ARCHIVE_GB`: 6 GB is right for 3 concurrent 256K conversations. For one long chain, 8-10 GB gives the versions room (the host has 34 GB: the n-gram table 4.2, the KV pool 3.3, the experts 1.5, the server 6 and the OS reserve 5 GB take 20 of them) |
| the memory margin | `QE_MEM_MARGIN_GB=4` (from the default 8) - with 8 the runtime guard cut the 6 GB archive to 2.5 GB and dropped even the main conversation |
| the seats | `FLASH_MAX_SEQS=2` costs 231 expert groups (-0.6 %) and lets two conversations stay in VRAM at once (no archive round-trip) |
| if the conversation is lost | the next turn re-prefills from zero (~30 s at 120K) - the chain is correct but slow |

## The measured effects of the tuning on this workload

| | archive = 0 | archive = 6 GB |
|---|---|---|
| the cache hit | 0 % | 98.6 % median |
| the wall per turn | 33 s (a full prefill every turn) | 5.8 s median |
| the throughput | 0.068 turns/s | 1.66 turns/s |

## The two requests DSH makes per turn that are not the conversation

The server log shows three prompt sizes per turn: the growing conversation, a ~6,550-token
request with a 6,099-token cached prefix (the sub-agent / tool-schema request) and a ~180-token
one (the session title). They are not prefill regressions - they are DSH's own requests.
