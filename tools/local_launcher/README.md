# local_launcher — a desktop launcher and monitoring panel for a local QEngine

One Python process (standard library only) does three things:

1. **starts the engine** with a tuned configuration,
2. **accumulates the daily statistics** into a JSON file,
3. **serves a monitoring panel** (a self-contained page, no external dependency).

The launcher's lifetime is the engine's lifetime: closing it stops the engine, and the panel's
"stop" button stops both.

This is a personal, single-machine tool — it is not the Windows installer in
`packaging/windows/` (that one installs the engine, the drivers and the official panel). Use
this when you run the engine from a source tree and want a window with the numbers.

## Use

| | |
|---|---|
| double click | `launch_local_model.cmd` (starts `pythonw`, no console window) |
| the panel | <http://127.0.0.1:9394/> |
| the start-up page | <http://127.0.0.1:9394/startup> (opens by itself, moves on when the engine is up) |
| the API | <http://127.0.0.1:8080/v1> |

A second start is safe: the panel port is the lock. The second launcher only opens the panel
(it never starts a second engine — two engines would fight over the VRAM).

## The configuration

`launcher_config.json` holds the paths, the command line and every environment variable. The
defaults live in `qengine_launcher.py` (`DEFAULT_CONFIG`); the file overrides them.

```jsonc
{
  "server": {
    "python":     "E:\\ai\\qe-env\\Scripts\\python.exe",
    "app":        "E:\\ai\\QEngine\\server\\app.py",
    "model":      "E:\\ai\\models\\Qwen4-35B-A3B-INT4-DenseINT4-QEngine",
    "engine_lib": "E:\\ai\\QEngine\\build-rtx2080ti-z7\\qflash_q35.dll",
    "port": 8080, "metrics_port": 9393, "max_ctx": 262144, "vision": true
  },
  "env": { "FLASH_MAX_SEQS": "2", "FLASH_KV_ARCHIVE_GB": "6", "QE_MEM_MARGIN_GB": "4", ... },
  "dashboard": { "port": 9394, "open": true }
}
```

The environment block is the tuned one for a **22 GB card** (the values and what each of them
buys are in `docs/rtx2080ti/CONTEXT_TUNING.md`). The three that matter most:

| | |
|---|---|
| `FLASH_KV_ARCHIVE_GB` | the KV cache that survives a slot change. `0` disables more than the archive: the checkpoint saving and the cross-slot prefix reuse go with it, and every turn re-prefills the whole history (0 % cache hit instead of 99.9 %). |
| `QE_MEM_MARGIN_GB` | the host memory the engine keeps free. The default (8) leaves so little that the runtime guard cuts a 6 GB archive down to 2.5 GB and the main conversation no longer fits. |
| `FLASH_MAX_SEQS` | how many conversations stay in VRAM at the same time. `2` costs 231 expert groups (-0.6 %) and lets two conversations live in VRAM instead of taking turns in the archive. |

## The start-up page

The engine needs ~30 s to load (the weights, the expert groups, the n-gram table). The start-up
page shows a **progress bar that advances evenly over the estimated time** (the estimate is the
median of the measured starts, `launcher_timing.json`), the 16 start-up stages below it (read
from the engine's log, so they are the real progress) and the tail of the engine's log. It moves
on to the panel by itself.

## The panel

`dashboard.html` is one self-contained file (no CDN, no chart library, ~54 KB). The **light
theme is the default**; the button in the top right switches to dark, the choice is remembered in
`localStorage`, and `?theme=dark` goes straight there.

What it shows: today's totals (prompt / prefill / generated tokens, the cache hit rate, the
requests, the energy), **the average and the peak of both speeds** (prefill and decode, in the
big tiles), the throughput over time (prefill and decode, one chart), the cache hit sources (a
donut), the host memory split (a stacked bar), the engine internals (29 values), the GPU
(utilization, VRAM, temperature, power), the last 14 days (bars and a table) and the last
requests (a table).

One request every 2 s (`/api/dashboard`); the page does not rebuild the DOM when nothing
changed.

## The daily statistics

`daily_stats.json` (next to the launcher) holds one entry per day: the requests, the errors, the
token counts, the prefill and decode times, the images, the energy, and **the peak speed of both
kinds**. The server's counters live in the engine's session (they reset with a restart), so the
launcher keeps the previous reading and adds the difference; a restart (a negative difference)
counts the current value.

## Files

| | |
|---|---|
| `qengine_launcher.py` | the launcher (the engine, the statistics, the panel) |
| `dashboard.html` | the panel |
| `startup.html` | the start-up page |
| `local_model_launcher.ico` | the icon (7 sizes) |
| `make_icon.py` | draws the icon |
| `launcher_config.json` | the configuration |
| `launch_local_model.cmd` | the double-click entry |
| `daily_stats.json` | the daily totals (written) |
| `launcher_timing.json` | the measured start times (the estimate) |
| `launcher.log` | the launcher's own log |
| `launcher_server.log` | the engine's output |

## Notes

- The engine and every process it spawns run with `CREATE_NO_WINDOW`: no console window, not
  even a flash.
- The engine needs the CUDA runtime next to it: `cudart64_12.dll` in the engine's folder (the
  packaging fetches it with `packaging/windows/fetch_cuda.ps1`; a source-tree build needs it
  from the toolkit).
- The panel is served from `127.0.0.1` only.
