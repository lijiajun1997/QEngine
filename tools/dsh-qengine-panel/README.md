# dsh-qengine-panel

A DeepSeek Harness plugin that starts, stops and monitors a **local QEngine inference
server** from the Harness sidebar.

It adds one row to the sidebar (**本地模型** / **Local model**) and one page to the
central column. The page shows the engine's live state, its metrics and the tail of
its output, and it carries the **Start**, **Stop** and **Restart** controls.

## What it does

| | |
|---|---|
| the sidebar row | opens the panel page; the row's id is the page's key |
| the page | ten cards: the state, today's totals, the speed, the cache sources, the host memory, the engine internals, the GPU, the last 14 days, the last requests and the engine log |
| the startup | a progress bar, the current stage and a checklist of the sixteen stages the engine walks through while it loads |
| the controls | start, stop, restart — the Host supervises the engine as a managed child process |
| the agent tool | `qengine` with the actions `status`, `start`, `stop`, `restart` |

The panel reads the Host's JSON once every two seconds over the same origin the page
was served from, so it inherits the page's authentication and needs no token of its
own. It is a React component in the page's own slot: it uses the Harness theme tokens
(`--dsw-alias-*`), so it follows the light and the dark theme, and React disposes its
timer when the page closes.

## The layout of the bundle

```
package.json        the manifest: the bundle patch and the client section
cordis.patch.yml    the loader row: id qengine-panel, name dsh-qengine-panel
index.js            the Host half: the engine supervisor, the routes, the agent tool
client.js           the Client half: the sidebar row and the main page
locale/en.json      the title and the description for the Plugin Manager
locale/zh.json      the same, in Chinese
icon.svg            the icon (a chip with a filled core)
docs/DETAIL.md      the detail page of the bundle
```

## The Host half

The Host owns one child process and two HTTP routes.

| Route | |
|---|---|
| `GET /dsh-qengine/status` | the state, the last metrics and the log tail |
| `POST /dsh-qengine/control` | start, stop or restart; the action travels in the `x-qengine-action` header |

Both routes answer only to the owner principal (`peer.principal.kind === 'owner'`), and
the control route accepts `POST` only.

The supervisor:

- **spawns** the engine with `windowsHide: true` and `stdio: ['ignore', 'pipe', 'pipe']`,
  so no console window appears and the output is captured for the log panel;
- **waits** for the engine's `/health` endpoint before it reports the engine as running
  (loading the model takes about 30 seconds);
- **polls** the engine's `/api/stats` on its metrics port every `pollMs` milliseconds;
- **adopts** an engine that already listens on the port: the desktop launcher usually
  starts the engine before the Harness does, so the panel finds it on its first read
  and marks it as *external* instead of reporting a failure;
- **stops** the child it started with `SIGTERM` and `SIGKILL` after eight seconds, and
  an external engine through the process that owns the port (`netstat` finds the pid,
  `taskkill` ends it with its children);
- **notices** an engine that disappears: the poll falls back to the health endpoint and
  the panel says *stopped* instead of showing the last numbers as if they were live.

While the engine loads, the panel shows a **startup card** instead of the metric
cards: a progress bar, the elapsed and the expected time, the stage the engine is on
and the sixteen stages as a checklist. The stages are read from the engine's own
output — the plugin matches the lines the engine prints — and the bar also advances
with the clock, so it moves even while the engine is quiet between two stages. The
expected time comes from the launcher's timing file (`launcher_timing.json`), so the
bar moves at the speed this machine really takes.

The metric cards come back when the engine is ready.

The agent tool and the panel's buttons call the same three methods, so their behaviour
and their failures match.

## The configuration

The paths and the ports live in `index.js` (`DEFAULTS`). Change them there and reinstall
the bundle, or keep the values in the plugin's row on the Plugins page once the plugin
declares a configuration schema.

The defaults are the ones this machine uses:

| | |
|---|---|
| `python` | `E:\ai\qe-env\Scripts\python.exe` |
| `serverScript` | `E:\ai\QEngine\server\app.py` |
| `model` | `E:\ai\models\Qwen4-35B-A3B-INT4-DenseINT4-QEngine` |
| `engineLib` | `E:\ai\QEngine\build-rtx2080ti-z7\qflash_q35.dll` |
| `host` / `port` | `127.0.0.1:8080` |
| `metricsPort` | `9393` |
| `maxCtx` | `262144` |
| `devices` | `0` |
| `vision` / `visionCpu` | `true` / `true` |

The `env` block is the tuned engine configuration (the KV archive, the memory margin,
the seats, the vision lazy load). Its meaning and the numbers behind it are in the
QEngine repository's `docs/rtx2080ti/CONTEXT_TUNING.md`.

## Install

```
plugin_manager install_bundle  <the bundle directory>
```

The bundle needs a restart of the Desktop app the first time it is installed into a
profile that did not have it: the loader resolves a package's module by its path, and a
package that moves between generations keeps its old module in the running process.

## Limits

- One engine, one machine. The plugin does not manage a cluster.
- The engine's own tuning (the environment block) belongs to the engine, not to this
  plugin: the plugin only passes `env` through.
- The panel's data comes from the engine's `/api/stats`. A field the engine does not
  publish is shown as `—`.
- The panel's *last 14 days* view reads the launcher's `daily_stats.json`
  (`E:\ai\daily_stats.json`). A missing file is not an error: the card says that there
  is no history.
