/**
 * Host half of the QEngine panel bundle.
 *
 * Owns the lifecycle of a local QEngine inference server: it starts the engine
 * as a managed child process, stops it, watches its metrics port, and serves
 * the panel's JSON over the Harness web server so the Client page can read it
 * from the same origin.
 *
 * The engine itself is the QEngine server (`server/app.py`). The plugin does
 * not reimplement it: it spawns the same command line the desktop launcher
 * uses, and it reads the same `/api/stats` endpoint the engine already
 * exposes on its metrics port.
 */

import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { dirname } from 'node:path'

/** The plugin's defaults: the paths and the ports of the local engine. */
const DEFAULTS = {
  python: 'E:\\ai\\qe-env\\Scripts\\python.exe',
  serverScript: 'E:\\ai\\QEngine\\server\\app.py',
  model: 'E:\\ai\\models\\Qwen4-35B-A3B-INT4-DenseINT4-QEngine',
  engineLib: 'E:\\ai\\QEngine\\build-rtx2080ti-z7\\qflash_q35.dll',
  host: '127.0.0.1',
  port: 8080,
  metricsPort: 9393,
  maxCtx: 262144,
  devices: '0',
  vision: true,
  visionCpu: true,
  pollMs: 2000,
  readyTimeoutMs: 180000,
  dailyStats: 'E:\\ai\\daily_stats.json',
  startTiming: 'E:\\ai\\launcher_timing.json',
  cudaBin: 'E:\\ai\\cuda-12.9.1\\bin',
  env: [
    'FLASH_MAX_SEQS=2',
    'FLASH_KV=ram',
    'FLASH_KV_BITS=4',
    'FLASH_KV_CACHE_BLOCKS=65536',
    'FLASH_EC_MARGIN_MB=320',
    'FLASH_KV_RAM_LAZY=1',
    'FLASH_KV_ARCHIVE_GB=6',
    'FLASH_PREFIX_GB=0',
    'FLASH_ARCHIVE_EARLY=0',
    'FLASH_NGRAM_PIN=0',
    'FLASH_MTP_CONF=0',
    'FLASH_MTP_K=3',
    'FLASH_DFLASH=0',
    'FLASH_GRAPH_MB=64',
    'QE_HOST_RESERVE_GB=5',
    'QE_MEM_MARGIN_GB=4',
    'QE_VISION_LAZY=1',
    // the engine writes its stages to stdout; without this the pipe buffers
    // them and the panel's progress bar stands still
    'PYTHONUNBUFFERED=1',
  ],
}

/**
 * The stages the engine walks through while it loads.
 *
 * Each stage names a line the engine prints, the percentage it accounts for
 * and the label the panel shows. The order is the order of the output.
 */
const STAGES = [
  { key: '==== qengine server start', pct: 2, name: '服务器启动' },
  { key: 'model qwen4-35b-a3b', pct: 5, name: '识别模型与引擎' },
  { key: 'vision encoder on', pct: 7, name: '准备视觉编码器' },
  { key: 'tensors mapped', pct: 11, name: '映射张量权重' },
  { key: 'host memory the cards may map', pct: 15, name: '规划主机内存预算' },
  { key: 'expert tiers', pct: 21, name: '规划专家分层' },
  { key: 'host -> card link', pct: 27, name: '测量主机到显卡带宽' },
  { key: 'cards: GPU0', pct: 33, name: '识别显卡与算力' },
  { key: 'parallel mode', pct: 37, name: '选择并行模式' },
  { key: 'KV in RAM', pct: 50, name: '规划 KV 缓存与显存' },
  { key: 'GPU0 group load', pct: 64, name: '加载专家分组' },
  { key: 'GPU0: weights', pct: 80, name: '加载权重到显存' },
  { key: 'weights loaded', pct: 86, name: '权重就绪' },
  { key: 'n-gram table INT8 mapped', pct: 93, name: '映射 n-gram 表' },
  { key: 'page cache paged out', pct: 97, name: '回收暂存页缓存' },
  { key: 'ready, context', pct: 100, name: '引擎就绪' },
]

/** How long the engine is expected to take, when there is no sample yet. */
const DEFAULT_START_SECONDS = 32

/** Write a JSON answer. */
const json = (res, code, body) => {
  const text = JSON.stringify(body)
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  })
  res.end(text)
}

/** Read one JSON endpoint, resolving to null when it does not answer. */
function readJson(url, timeoutMs) {
  return new Promise((resolvePromise) => {
    const req = httpRequest(url, { method: 'GET', timeout: timeoutMs }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => {
        try {
          resolvePromise(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        } catch {
          resolvePromise(null)
        }
      })
    })
    req.on('timeout', () => { req.destroy(); resolvePromise(null) })
    req.on('error', () => resolvePromise(null))
    req.end()
  })
}

/** Ask the engine's API whether it serves requests. */
function readHealth(host, port, timeoutMs) {
  return new Promise((resolvePromise) => {
    const req = httpRequest(`http://${host}:${port}/health`, { method: 'GET', timeout: timeoutMs }, (res) => {
      res.resume()
      resolvePromise(res.statusCode === 200)
    })
    req.on('timeout', () => { req.destroy(); resolvePromise(false) })
    req.on('error', () => resolvePromise(false))
    req.end()
  })
}

/**
 * The expected startup time.
 *
 * The desktop launcher keeps the times it measured in a small file. The
 * plugin reads it so the progress bar moves at the speed the machine really
 * takes; without a sample the bar uses the default.
 *
 * @param path - The launcher's timing file.
 * @returns The seconds the engine is expected to take.
 */
function readStartSeconds(path) {
  try {
    if (!existsSync(path)) return DEFAULT_START_SECONDS
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    const samples = Array.isArray(parsed?.samples) ? parsed.samples : []
    const values = samples.filter((value) => typeof value === 'number' && value > 0).sort((a, b) => a - b)
    if (!values.length) return DEFAULT_START_SECONDS
    const middle = values[Math.floor(values.length / 2)]
    return Math.round(middle * 10) / 10
  } catch {
    return DEFAULT_START_SECONDS
  }
}

/**
 * Find the process that listens on a port.
 *
 * The engine may have been started by the desktop launcher instead of this
 * plugin; the panel still has to be able to stop it. `netstat -ano` names the
 * process, and the read is a plain command with no side effect.
 *
 * @param port - The TCP port.
 * @returns The process id, or null when no process listens on it.
 */
function findListenerPid(port) {
  return new Promise((resolvePromise) => {
    const child = spawn('netstat', ['-ano'], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    })
    let text = ''
    child.stdout.on('data', (chunk) => { text += chunk })
    child.on('error', () => resolvePromise(null))
    child.on('close', () => {
      for (const line of text.split(/\r?\n/)) {
        const parts = line.trim().split(/\s+/)
        // TCP  0.0.0.0:8080  0.0.0.0:0  LISTENING  12345
        if (parts.length < 5) continue
        if (!parts[1].endsWith(`:${port}`)) continue
        if (!/LISTENING/i.test(parts[3])) continue
        const pid = Number(parts[4])
        if (Number.isInteger(pid) && pid > 0) { resolvePromise(pid); return }
      }
      resolvePromise(null)
    })
  })
}

/**
 * Terminate a process and its children.
 * @param pid - The process id.
 * @returns Whether the command reported success.
 */
function killTree(pid) {
  return new Promise((resolvePromise) => {
    const child = spawn('taskkill', ['/F', '/T', '/PID', String(pid)], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    })
    const chunks = []
    child.stdout.on('data', (chunk) => chunks.push(chunk.toString()))
    child.stderr.on('data', (chunk) => chunks.push(chunk.toString()))
    child.on('error', () => resolvePromise(false))
    child.on('close', (code) => resolvePromise(code === 0))
  })
}

/**
 * Read the launcher's daily totals.
 *
 * The desktop launcher accumulates the counters into a JSON file, one entry
 * per day. The panel reads it for the "last 14 days" view. A missing file is
 * not an error: the panel simply has no history.
 *
 * @param path - The daily file's path.
 * @returns The days, oldest first.
 */
function readDailyStats(path) {
  try {
    if (!existsSync(path)) return []
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    if (!parsed || typeof parsed !== 'object') return []
    return Object.entries(parsed)
      .filter(([, value]) => value && typeof value === 'object')
      .map(([day, value]) => ({ day, ...value }))
      .sort((left, right) => left.day.localeCompare(right.day))
      .slice(-14)
  } catch {
    return []
  }
}

/**
 * The engine supervisor: one child process, its state, and the last metrics it published.
 */
class EngineSupervisor {
  /** @param ctx - The plugin's Host context. */
  constructor(ctx, config) {
    this.ctx = ctx
    this.config = config
    /** How long the engine is expected to take, from the launcher's samples. */
    this.config.startSeconds = readStartSeconds(config.startTiming)
    /** The running child process, or null. */
    this.child = null
    /** The last metrics the engine published, or null. */
    this.stats = null
    /** 'stopped' | 'starting' | 'running' | 'stopping' | 'failed' */
    this.state = 'stopped'
    /** Why the last start failed, when it did. */
    this.error = null
    /** When the engine became ready, as an epoch milliseconds number. */
    this.startedAt = null
    /** The poll timer. */
    this.timer = null
    /** The tail of the engine's output, newest last. */
    this.logLines = []
    /** The process id of an engine this plugin did not start, or null. */
    this.externalPid = null
  }

  /** The argv the engine runs with. */
  argv() {
    const c = this.config
    const argv = [c.python, c.serverScript,
      '--model', c.model,
      '--engine-lib', c.engineLib,
      '--devices', c.devices,
      '--host', c.host,
      '--port', String(c.port),
      '--max-ctx', String(c.maxCtx),
      '--metrics-port', String(c.metricsPort)]
    if (c.vision) {
      argv.push('--vision', '1')
      if (c.visionCpu) argv.push('--vision-device', 'cpu')
    }
    return argv
  }

  /**
   * The state the panel and the tool read.
   *
   * The snapshot probes the engine's health endpoint when the supervisor
   * does not know the state yet, so the panel shows the real state no matter
   * when the plugin was loaded: an engine the desktop launcher started before
   * the plugin is adopted on the first read.
   *
   * @returns The state.
   */
  async snapshotAsync() {
    if (this.state === 'stopped' && !this.child && !this.stats) {
      await this.adopt()
    }
    return this.snapshot()
  }

  /**
   * The startup progress, read from the engine's own output.
   *
   * The engine prints one line per stage; the panel turns those lines into a
   * progress bar and a checklist. The bar also advances with the clock, so it
   * moves even while the engine is quiet between two stages.
   *
   * @returns The progress: the percentage, the stage it is on, the stages and
   *   the ones the engine already printed.
   */
  progress() {
    const text = this.logLines.join('\n')
    const reached = []
    let current = null
    for (const stage of STAGES) {
      if (text.includes(stage.key)) {
        reached.push(stage.name)
        current = stage
      }
    }
    // the bar moves with the clock, and a stage that printed pulls it forward
    const elapsed = this.startedAt ? (Date.now() - this.startedAt) / 1000 : 0
    const estimate = this.config.startSeconds || DEFAULT_START_SECONDS
    const timed = Math.min(99, (elapsed / Math.max(estimate, 1)) * 100)
    const actual = current ? current.pct : 0
    const pct = Math.max(timed, actual)
    return {
      pct: Math.round(Math.min(100, pct)),
      stage: current ? current.name : null,
      stages: STAGES.map((stage) => ({ name: stage.name, pct: stage.pct })),
      reached,
      elapsed: Math.round(elapsed * 10) / 10,
      estimate,
    }
  }

  /** The state the panel and the tool read. */
  snapshot() {
    return {
      state: this.state,
      error: this.error,
      startedAt: this.startedAt,
      pid: this.child?.pid ?? null,
      externalPid: this.externalPid,
      external: this.externalPid !== null && !this.child,
      host: this.config.host,
      port: this.config.port,
      metricsPort: this.config.metricsPort,
      model: this.config.model,
      log: this.logLines.slice(-40),
      stats: this.stats,
      days: readDailyStats(this.config.dailyStats),
      progress: this.progress(),
    }
  }

  /** Remember a line of the engine's output. */
  note(line) {
    const text = String(line).replace(/\s+$/, '')
    if (!text) return
    this.logLines.push(text)
    if (this.logLines.length > 400) this.logLines.splice(0, this.logLines.length - 400)
  }

  /** Whether the configuration names a runnable engine. */
  configured() {
    const c = this.config
    if (!c.serverScript || !c.model) return 'the engine paths are not configured'
    if (!existsSync(c.serverScript)) return `the engine script is missing: ${c.serverScript}`
    if (!existsSync(c.model)) return `the model directory is missing: ${c.model}`
    if (c.engineLib && !existsSync(c.engineLib)) return `the engine library is missing: ${c.engineLib}`
    return null
  }

  /** Whether the engine already answers on its port, whoever started it. */
  async alreadyRunning() {
    return readHealth(this.config.host, this.config.port, 1500)
  }

  /**
   * Look for an engine on the port and adopt it.
   *
   * The engine is often started by the desktop launcher, not by this plugin.
   * The panel then shows it as running (and marks it as external), so the
   * user never sees an error for an engine that is already up.
   *
   * The first metrics read is awaited, so the panel's first paint already
   * carries the numbers instead of an empty set of cards.
   *
   * @returns Whether an engine was found.
   */
  async adopt() {
    if (!(await this.alreadyRunning())) return false
    this.externalPid = await findListenerPid(this.config.port)
    this.state = 'running'
    this.error = null
    this.startedAt = null
    this.beginPolling()
    const stats = await readJson(`http://${this.config.host}:${this.config.metricsPort}/api/stats`, 4000)
    if (stats) this.stats = stats
    return true
  }

  /**
   * Start the engine.
   * @returns The state after the call.
   */
  async start() {
    if (this.state === 'starting' || this.state === 'running') return this.snapshot()
    const problem = this.configured()
    if (problem) {
      this.state = 'failed'
      this.error = problem
      return this.snapshot()
    }
    // An engine that is already up is adopted, not reported as a failure.
    if (await this.adopt()) return this.snapshot()
    this.state = 'starting'
    this.error = null
    this.startedAt = null
    const env = { ...process.env }
    for (const entry of this.config.env) {
      const at = String(entry).indexOf('=')
      if (at > 0) env[String(entry).slice(0, at)] = String(entry).slice(at + 1)
    }
    // the CUDA runtime lives in its own directory: the engine loads it by name
    if (this.config.cudaBin) {
      env.PATH = `${this.config.cudaBin};${env.PATH ?? ''}`
    }
    const argv = this.argv()
    let child
    try {
      child = spawn(argv[0], argv.slice(1), {
        cwd: dirname(this.config.serverScript),
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
      })
    } catch (error) {
      this.state = 'failed'
      this.error = `the engine did not start: ${error instanceof Error ? error.message : String(error)}`
      return this.snapshot()
    }
    this.child = child
    child.stdout?.on('data', (chunk) => this.note(chunk.toString()))
    child.stderr?.on('data', (chunk) => this.note(chunk.toString()))
    child.on('error', (error) => {
      this.state = 'failed'
      this.error = error.message
    })
    child.on('exit', (code, signal) => {
      this.child = null
      if (this.state !== 'stopping') {
        this.state = 'failed'
        this.error = `the engine exited (code ${code}, signal ${signal ?? 'none'})`
      } else {
        this.state = 'stopped'
      }
      this.stopPolling()
    })
    const ready = await this.waitReady()
    if (!ready) {
      this.state = 'failed'
      this.error ??= `the engine did not answer within ${this.config.readyTimeoutMs} ms`
      return this.snapshot()
    }
    this.state = 'running'
    this.error = null
    this.startedAt = Date.now()
    this.beginPolling()
    return this.snapshot()
  }

  /** Wait until the engine's health check answers. */
  async waitReady() {
    const deadline = Date.now() + this.config.readyTimeoutMs
    while (Date.now() < deadline) {
      if (this.state === 'failed') return false
      if (await readHealth(this.config.host, this.config.port, 2000)) return true
      await new Promise((r) => setTimeout(r, 1000))
    }
    return false
  }

  /**
   * Stop the engine.
   *
   * An engine this plugin started is ended through its child handle. An engine
   * that was already running (the desktop launcher starts one) is ended
   * through the process that owns the port, so the panel can manage it too.
   *
   * @returns The state after the call.
   */
  async stop() {
    if (!this.child) {
      // Not ours: find the process on the port and end it.
      const pid = this.externalPid ?? await findListenerPid(this.config.port)
      if (pid !== null) {
        this.state = 'stopping'
        const killed = await killTree(pid)
        if (!killed) {
          this.state = 'failed'
          this.error = `the engine (pid ${pid}) could not be stopped`
          return this.snapshot()
        }
        this.externalPid = null
      }
      this.state = 'stopped'
      this.error = null
      this.stopPolling()
      return this.snapshot()
    }
    this.state = 'stopping'
    const child = this.child
    child.kill('SIGTERM')
    const exited = await Promise.race([
      new Promise((r) => child.once('exit', () => r(true))),
      new Promise((r) => setTimeout(() => r(false), 8000)),
    ])
    if (!exited) child.kill('SIGKILL')
    this.child = null
    this.state = 'stopped'
    this.error = null
    this.stopPolling()
    return this.snapshot()
  }

  /**
   * Start polling the engine's metrics.
   *
   * The poll also watches the engine's health: when the engine disappears the
   * panel says so instead of showing the last numbers as if they were live.
   */
  beginPolling() {
    if (this.timer) return
    const tick = async () => {
      const stats = await readJson(`http://${this.config.host}:${this.config.metricsPort}/api/stats`, 6000)
      if (stats) {
        this.stats = stats
        if (this.state !== 'running') {
          // The engine came up on its own (the launcher, or a restart).
          this.state = 'running'
          this.error = null
          this.externalPid = this.child ? null : await findListenerPid(this.config.port)
        }
        return
      }
      // No metrics: the engine is gone. Confirm with the health endpoint.
      if (await this.alreadyRunning()) return
      if (this.state === 'running') {
        this.state = 'stopped'
        this.error = null
        this.externalPid = null
        this.stats = null
      }
    }
    tick()
    this.timer = setInterval(tick, this.config.pollMs)
    this.timer.unref?.()
  }

  /** Stop polling. */
  stopPolling() {
    if (!this.timer) return
    clearInterval(this.timer)
    this.timer = null
  }
}

/**
 * The services this plugin needs: the web server carries the panel's JSON,
 * and the tools service carries the agent tool.
 */
export const inject = ['webServer', 'tools']

/**
 * The Host half.
 * @param ctx - The plugin's Host context.
 */
export function apply(ctx) {
  const supervisor = new EngineSupervisor(ctx, DEFAULTS)

  // The engine is often already running (the desktop launcher starts one).
  // The plugin looks for it right away, so the panel shows the real state
  // instead of waiting for the user to press Start.
  ctx.effect(() => {
    // The probe runs once, shortly after the plugin loads. It is not tied to
    // the effect's lifetime: the effect only carries the timer handle.
    const timer = setTimeout(() => { void supervisor.adopt() }, 300)
    timer.unref?.()
    return () => clearTimeout(timer)
  }, 'dsh-qengine-panel: the first probe')

  // The panel's JSON: the state, and the metrics the engine published.
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-qengine/status',
    auth: 'required',
    handler: async (req, res, peer) => {
      if (peer?.principal.kind !== 'owner') {
        res.writeHead(403, { 'cache-control': 'no-store' }).end('forbidden')
        return
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { allow: 'GET, HEAD' }).end()
        return
      }
      json(res, 200, await supervisor.snapshotAsync())
    },
  }), 'dsh-qengine-panel: the status route')

  // The control route: start, stop, restart.
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-qengine/control',
    auth: 'required',
    handler: async (req, res, peer) => {
      if (peer?.principal.kind !== 'owner') {
        res.writeHead(403, { 'cache-control': 'no-store' }).end('forbidden')
        return
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'POST' }).end()
        return
      }
      const action = String(req.headers['x-qengine-action'] ?? 'start')
      let result
      if (action === 'stop') result = await supervisor.stop()
      else if (action === 'restart') { await supervisor.stop(); result = await supervisor.start() }
      else result = await supervisor.start()
      json(res, 200, result)
    },
  }), 'dsh-qengine-panel: the control route')

  // The agent tool: the same operations, one implementation.
  ctx.effect(() => ctx.tools.register({
    name: 'qengine',
    description: 'Control the local QEngine inference server: start it, stop it, restart it, or read its live status and metrics (speeds, cache hit rate, VRAM, KV cache).',
    parameters: {
      action: {
        type: 'string',
        enum: ['status', 'start', 'stop', 'restart'],
        description: 'What to do. "status" reads the state and the metrics; the others change the running engine.',
        required: true,
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          state: { type: 'string' },
          error: { type: 'string' },
          pid: { type: 'number' },
        },
      },
      render: (_args, value) => {
        const data = value && typeof value === 'object' ? value : {}
        const lines = [`the engine is ${String(data.state ?? 'unknown')}`]
        if (data.error) lines.push(`the reason: ${String(data.error)}`)
        const stats = data.stats
        if (stats && typeof stats === 'object') {
          const session = stats.session && typeof stats.session === 'object' ? stats.session : null
          if (session) {
            lines.push(`the requests: ${String(session.requests ?? 0)}`)
            lines.push(`the generated tokens: ${String(session.gen_tokens ?? 0)}`)
            lines.push(`the uptime: ${String(Math.round(session.uptime_s ?? 0))} s`)
          }
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args) {
      const action = args && typeof args === 'object' && typeof args.action === 'string' ? args.action : 'status'
      if (action === 'stop') return await supervisor.stop()
      if (action === 'restart') { await supervisor.stop(); return await supervisor.start() }
      if (action === 'start') return await supervisor.start()
      return await supervisor.snapshotAsync()
    },
  }), 'dsh-qengine-panel: the engine tool')

  // The poll belongs to the plugin: unloading it stops the timer.
  ctx.effect(() => () => {
    supervisor.stopPolling()
  }, 'dsh-qengine-panel: the poll cleanup')
}
