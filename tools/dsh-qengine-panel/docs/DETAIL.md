# Local model panel

Starts, stops and monitors a local [QEngine](https://github.com/lijiajun1997/QEngine)
inference server without leaving the Harness.

## What it does

The plugin adds one row to the sidebar (**Local model** / **本地模型**) and one page to the
central column. The page shows the engine's state, its live metrics and the tail of its
output, and it carries the three controls: **Start**, **Stop** and **Restart**.

The sidebar row and the page share one id: the row selects the page.

## The page

| | |
|---|---|
| State | stopped, starting, running, stopping or failed, with the API address, the model, the process id and the uptime |
| Speed | the peak token rate, the live rate and the 10 s and 60 s averages |
| Cache | the cache hit rate of the session, the prompt tokens, the requests, the KV pool and the active seats |
| VRAM | the used and the total VRAM as a bar, the utilization, the temperature and the power |
| Log | the tail of the engine's output |

The page reads the Host's JSON once every two seconds. It is a React component in the
page's own slot: it uses the Harness theme tokens, so it follows the light and the dark
theme, and it is disposed when the page closes.

## The controls

**Start** spawns the engine as a managed child process and waits for its health check
before it reports the engine as running. Loading the model takes about 30 seconds, so the
button stays disabled while the engine is starting.

**Stop** ends the child process. **Restart** stops it and starts it again.

If an engine already listens on the configured port, the plugin does not start a second
one: it reports that and monitors the running engine instead.

## The agent tool

The same three operations are available to the agent as the `qengine` tool:

| Action | |
|---|---|
| `status` | the state and the metrics |
| `start` | start the engine |
| `stop` | stop the engine |
| `restart` | stop and start it |

The tool and the buttons call the same Host implementation, so their behaviour and their
failures match.

## Configuration

The plugin's row carries the paths and the ports of the engine. The defaults assume the
QEngine source tree and a local virtual environment:

| | |
|---|---|
| `python` | the interpreter that runs the engine (`python`) |
| `serverScript` | the engine's entry point (`server/app.py`) |
| `model` | the model directory the engine loads |
| `engineLib` | the engine's shared library (`qflash_*.dll` / `*.so`) |
| `host` / `port` | where the engine's OpenAI-compatible API listens (127.0.0.1:8080) |
| `metricsPort` | where the engine's metrics endpoint listens (9393) |
| `maxCtx` | the maximum context length (262144) |
| `env` | extra environment variables, as `NAME=value` strings |
| `devices` | the GPU the engine uses (`0`) |
| `vision` / `visionCpu` | whether the engine loads the vision tower, and on the CPU |
| `pollMs` | how often the plugin polls the metrics (2000) |
| `readyTimeoutMs` | how long it waits for the engine to answer (120000) |

## Limits

- The plugin supervises one engine on one machine. It does not manage a cluster.
- The engine's own configuration (the environment block that tunes the KV cache, the
  seats and the VRAM budget) belongs to the engine, not to this plugin: the plugin only
  passes `env` through.
- The panel's data comes from the engine's `/api/stats` endpoint. A field the engine does
  not publish is shown as `—`.
