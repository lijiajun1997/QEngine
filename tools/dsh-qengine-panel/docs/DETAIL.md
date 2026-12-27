# Local model panel

Starts, stops and monitors a local [QEngine](https://github.com/lijiajun1997/QEngine)
inference server without leaving the Harness.

## What it does

The plugin adds one row to the sidebar (**Local model** / **本地模型**) and one page to the
central column. The page shows the engine's state, its live metrics and the tail of its
output, and it carries the three controls: **Start**, **Stop** and **Restart**.

The sidebar row and the page share one id: the row selects the page.

## The page

Ten cards, laid out in three rows of three and a full-width log. The numbers come from
the engine's own `/api/stats`, the same source the desktop launcher's panel reads, so
the two agree.

| Card | |
|---|---|
| 状态 / State | stopped, starting, running, stopping or failed, with the API address, the model, the process id and the uptime; an engine that the plugin did not start is marked *external* |
| 今日累计 / Today's totals | the requests and the errors, the prompt tokens, the cache hit rate, the prefill and the generated tokens, the images, the GPU energy and the global request count |
| 吞吐速度 / Throughput | the prefill peak in a large number, the live rate, the 10 s average, the step time, the tokens per step and the record peak with the concurrency |
| 缓存命中来源 / Cache sources | the hit rate in a large number, one bar split into the four sources (live, archive, other slot, missed), a legend with the count and the share of each, and the cached and the prompt tokens |
| 主机内存分解 / Host memory | the used and the available memory as bars, the n-gram table, the KV in RAM, the expert weights, the engine buffers, the reserve and the memory pressure |
| 引擎内部状态 / Engine internals | the seats, the KV pool, the longest context, the context limit, the conversations, the decode and the sequence steps, the image tokens, the paused slots, the evictions, the archive version, the KV archive, the read bandwidth and the active sessions |
| GPU 状态 / GPU | the utilization, the VRAM, the temperature, the power and the clock as bars, the free VRAM and the read bandwidth |
| 近 14 天 / Last 14 days | one row per day: the requests, the cache hit rate, the generated tokens, the decode average and peak and the prefill peak |
| 最近请求 / Last requests | the last eight requests: the time, the source, the prompt tokens, the hit rate, the generated tokens with the rate, and the status |
| 引擎日志 / Log | the tail of the engine's output |

## The startup

While the engine loads, the metric cards are hidden and a **startup card** takes their
place: a progress bar, the elapsed and the expected time, the stage the engine is on,
and the sixteen stages as a checklist that fills in as the engine reports them.

The stages come from the engine's own output. The plugin watches the lines the engine
prints and marks the stages it has passed:

| | |
|---|---|
| 服务器启动 | the server starts |
| 识别模型与引擎 | the model and the engine family are read |
| 准备视觉编码器 | the vision tower is prepared |
| 映射张量权重 | the tensors are mapped |
| 规划主机内存预算 | the host memory budget is planned |
| 规划专家分层 | the expert tiers are planned |
| 测量主机到显卡带宽 | the host-to-card bandwidth is measured |
| 识别显卡与算力 | the cards are read |
| 选择并行模式 | the parallel mode is chosen |
| 规划 KV 缓存与显存 | the KV cache and the VRAM are planned |
| 加载专家分组 | the expert groups are loaded |
| 加载权重到显存 | the weights go into the VRAM |
| 权重就绪 | the weights are ready |
| 映射 n-gram 表 | the n-gram table is mapped |
| 回收暂存页缓存 | the page cache is paged out |
| 引擎就绪 | the engine is ready |

The bar advances with the clock as well: the expected time comes from the launcher's
timing file (`launcher_timing.json`, the median of the samples it kept), so the bar
moves at the speed this machine really takes, and a stage that printed pulls it
forward.

The page reads the Host's JSON once every two seconds. It is a React component in the
page's own slot: it uses the Harness theme tokens, so it follows the light and the dark
theme, and it is disposed when the page closes.

## The controls

**Start** spawns the engine as a managed child process and waits for its health check
before it reports the engine as running. Loading the model takes about 30 seconds, so the
button stays disabled while the engine is starting.

**Stop** ends the child process. **Restart** stops it and starts it again. An engine the
plugin did not start is stopped through the process that owns the port, so the panel can
manage the engine the desktop launcher started too.

If an engine already listens on the configured port, the plugin does not start a second
one: it adopts the running engine and monitors it. The panel finds it on its first read,
so the state is right even when the plugin loads after the engine.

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
