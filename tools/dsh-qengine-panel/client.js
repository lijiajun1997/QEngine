/**
 * Client half of the QEngine panel bundle.
 *
 * Adds one row to the Harness sidebar and one page to the central main column:
 * the row opens the page, the page shows the engine's live state and its
 * metrics, and it carries the start / stop / restart controls.
 *
 * The page mirrors the desktop launcher's panel: today's totals, the speeds
 * (the peak and the live rate), the cache hit rate and its sources, the host
 * memory split, the engine's internals, the GPU, the last 14 days and the
 * last requests. It is a React component in the page's own slot, so it uses
 * the Harness theme tokens and follows the light and the dark theme.
 *
 * The panel reads the Host's JSON over the same origin the page was served
 * from, so it inherits the page's authentication and needs no token of its
 * own.
 */

window.__ModuleLoader__.load({
  id: 'dsh-qengine-panel',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** The dictionary namespace this plugin owns. */
    const NS = 'dshQenginePanel'

    /** The sidebar row's id and the main panel's key: one value for both. */
    const PANEL_ID = 'qengine'

    /**
     * The four places a prompt's tokens can come from.
     *
     * The order is the order of the bar: the biggest source comes first, the
     * misses last. The names come from the dictionary.
     */
    const SOURCES = [
      { key: 'live', tone: 'brand', label: 'liveHit' },
      { key: 'archive', tone: 'warn', label: 'archiveHit' },
      { key: 'other slot', tone: 'violet', label: 'otherSlot' },
      { key: 'none', tone: 'muted', label: 'miss' },
    ]

    const zh = {
      nav: '本地模型',
      title: '本地模型运行状态',
      subtitle: 'QEngine 推理服务',
      start: '启动',
      stop: '停止',
      restart: '重启',
      state: '状态',
      stateStopped: '已停止',
      stateStarting: '启动中',
      stateRunning: '运行中',
      stateStopping: '停止中',
      stateFailed: '启动失败',
      external: '由外部启动（桌面启动器）',
      api: '接口',
      model: '模型',
      pid: '进程',
      uptime: '运行时长',
      error: '错误',
      today: '今日累计',
      requests: '请求 / 错误',
      prompt: 'Prompt tokens',
      cacheHit: '缓存命中率',
      prefill: 'Prefill tokens',
      gen: '生成 tokens',
      images: '图片 / image token',
      energy: 'GPU 能耗',
      speed: '吞吐速度',
      prefillPeak: 'Prefill 峰值',
      decodePeak: 'Decode 峰值',
      live: '实时',
      avg10: '10 秒均值',
      avg60: '60 秒均值',
      stepMs: '单步耗时',
      perStep: '每步 token',
      recordPeak: '记录峰值 / 最大并发',
      sources: '缓存命中来源',
      liveHit: '显存命中',
      archiveHit: '归档回源',
      otherSlot: '其他座位',
      miss: '未命中',
      hitTokens: '缓存 token',
      memory: '主机内存分解',
      used: '已用',
      available: '可用',
      internals: '引擎内部状态',
      gpu: 'GPU 状态',
      util: '利用率',
      vram: '显存占用',
      temp: '核心温度',
      power: '功耗',
      clock: '核心频率',
      vramTotal: '显存总量 / 剩余',
      bandwidth: '引擎读取带宽',
      days: '近 14 天',
      day: '日期',
      errors: '错误',
      cache: '缓存',
      hit: '命中',
      decodeAvg: '解码均速',
      decodePeak2: '解码峰速',
      prefillAvg: '预填充均速',
      recent: '最近请求',
      time: '时间',
      source: '来源',
      gen2: '生成',
      status: '状态',
      log: '引擎日志',
      starting: '正在启动引擎',
      stageNow: '当前阶段',
      stageWaiting: '等待引擎输出…',
      slots: '座位',
      poolTokens: 'KV 池 token',
      longestContext: '最长上下文',
      contextLimit: '上下文上限',
      conversations: '会话数',
      decodeSteps: '解码步',
      seqSteps: '序列步',
      imageTokens: '图片 token',
      paused: '调度暂停',
      evictions: '丢弃事件',
      archiveVersion: '归档版本',
      archiveGb: 'KV 归档',
      readBandwidth: '读带宽',
      activeSessions: '活跃会话',
      dynamic: '动态',
      concurrent: '并发',
      global: '全局请求',
      reserve: '预留',
      ngramTable: 'n-gram 表',
      kvRam: 'KV 内存',
      expertWeights: '专家权重',
      engineBuffers: '引擎缓冲',
      memoryPressure: '内存压力',
      logEmpty: '（暂无输出）',
      refreshing: '每 2 秒刷新 · 单次请求',
      noHistory: '（没有历史记录）',
      noRequests: '（还没有请求）',
    }
    const en = {
      nav: 'Local model',
      title: 'Local model status',
      subtitle: 'QEngine inference server',
      start: 'Start',
      stop: 'Stop',
      restart: 'Restart',
      state: 'State',
      stateStopped: 'Stopped',
      stateStarting: 'Starting',
      stateRunning: 'Running',
      stateStopping: 'Stopping',
      stateFailed: 'Failed',
      external: 'started outside the plugin (the desktop launcher)',
      api: 'API',
      model: 'Model',
      pid: 'Process',
      uptime: 'Uptime',
      error: 'Error',
      today: "Today's totals",
      requests: 'Requests / errors',
      prompt: 'Prompt tokens',
      cacheHit: 'Cache hit rate',
      prefill: 'Prefill tokens',
      gen: 'Generated tokens',
      images: 'Images / image tokens',
      energy: 'GPU energy',
      speed: 'Throughput',
      prefillPeak: 'Prefill peak',
      decodePeak: 'Decode peak',
      live: 'Live',
      avg10: '10 s average',
      avg60: '60 s average',
      stepMs: 'Step time',
      perStep: 'Tokens per step',
      recordPeak: 'Record peak / max agents',
      sources: 'Cache hit sources',
      liveHit: 'Live',
      archiveHit: 'Archive',
      otherSlot: 'Other slot',
      miss: 'Missed',
      hitTokens: 'Cached tokens',
      memory: 'Host memory',
      used: 'Used',
      available: 'Available',
      internals: 'Engine internals',
      gpu: 'GPU',
      util: 'Utilization',
      vram: 'VRAM',
      temp: 'Temperature',
      power: 'Power',
      clock: 'Clock',
      vramTotal: 'VRAM total / free',
      bandwidth: 'Read bandwidth',
      days: 'Last 14 days',
      day: 'Date',
      errors: 'Errors',
      cache: 'Cache',
      hit: 'Hit',
      decodeAvg: 'Decode avg',
      decodePeak2: 'Decode peak',
      prefillAvg: 'Prefill avg',
      recent: 'Last requests',
      time: 'Time',
      source: 'Source',
      gen2: 'Generated',
      status: 'Status',
      log: 'Engine log',
      starting: 'Starting the engine',
      stageNow: 'Current stage',
      stageWaiting: 'Waiting for the engine output…',
      slots: 'Slots',
      poolTokens: 'KV pool tokens',
      longestContext: 'Longest context',
      contextLimit: 'Context limit',
      conversations: 'Conversations',
      decodeSteps: 'Decode steps',
      seqSteps: 'Sequence steps',
      imageTokens: 'Image tokens',
      paused: 'Paused slots',
      evictions: 'Evictions',
      archiveVersion: 'Archive version',
      archiveGb: 'KV archive',
      readBandwidth: 'Read bandwidth',
      activeSessions: 'Active sessions',
      dynamic: 'dynamic',
      concurrent: 'agents',
      global: 'Global requests',
      reserve: 'Reserve',
      ngramTable: 'n-gram table',
      kvRam: 'KV in RAM',
      expertWeights: 'Expert weights',
      engineBuffers: 'Engine buffers',
      memoryPressure: 'Memory pressure',
      logEmpty: '(no output yet)',
      refreshing: 'refreshes every 2 s · one request',
      noHistory: '(no history)',
      noRequests: '(no requests yet)',
    }

    /** Build a URL under the directory the host serves the UI from. */
    function api(path) {
      const relative = path.replace(/^\/+/, '')
      if (typeof document === 'undefined') return `/${relative}`
      const url = new URL(relative, document.baseURI)
      return `${url.pathname}${url.search}`
    }

    /** Read the engine's state and metrics. */
    async function readStatus() {
      const res = await fetch(api('/dsh-qengine/status'), { cache: 'no-store' })
      if (!res.ok) throw new Error(`the status request answered ${res.status}`)
      return await res.json()
    }

    /** Ask the Host to change the engine's state. */
    async function sendControl(action) {
      const res = await fetch(api('/dsh-qengine/control'), {
        method: 'POST',
        headers: { 'x-qengine-action': action },
        cache: 'no-store',
      })
      if (!res.ok) throw new Error(`the control request answered ${res.status}`)
      return await res.json()
    }

    /** Format a duration in seconds as `1d 2h 3m` / `2h 3m` / `3m 4s`. */
    function humanSeconds(seconds) {
      if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '—'
      const total = Math.floor(seconds)
      const days = Math.floor(total / 86400)
      const hours = Math.floor((total % 86400) / 3600)
      const minutes = Math.floor((total % 3600) / 60)
      const rest = total % 60
      if (days > 0) return `${days}d ${hours}h ${minutes}m`
      if (hours > 0) return `${hours}h ${minutes}m`
      if (minutes > 0) return `${minutes}m ${rest}s`
      return `${rest}s`
    }

    /** Format a number with thousands separators. */
    function humanNumber(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      return Math.round(value).toLocaleString('en-US')
    }

    /** Format a fraction as a percentage. */
    function humanPercent(value, digits = 1) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      return `${(value * 100).toFixed(digits)}%`
    }

    /** Format a timestamp as `HH:MM:SS`. */
    function humanTime(seconds) {
      if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return '—'
      const date = new Date(seconds * 1000)
      const pad = (n) => String(n).padStart(2, '0')
      return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    }

    /** One fact: a label on the left and its value on the right. */
    function Fact({ label, value, title }) {
      return h(React.Fragment, null,
        h('dt', null, label),
        h('dd', { title }, value))
    }

    /**
     * A card: a caption, a big value and an optional note.
     *
     * The children come as the rest arguments, so a card is written as
     * `Card({ title }, first, second)` and the children keep their order.
     *
     * @param props - The card's title and class name.
     * @param children - The card's content.
     * @returns The card element.
     */
    function Card({ title, className }, ...children) {
      return h('div', { className: `QEP_card${className ? ' ' + className : ''}` },
        title ? h('div', { className: 'QEP_cardTitle' }, title) : null,
        ...children)
    }

    /**
     * A labelled row of the facts list.
     *
     * @param props - Unused; kept so a facts list reads like a card.
     * @param children - The facts, each a `Fact`.
     * @returns The list element.
     */
    function Facts(props, ...children) {
      return h('dl', { className: 'QEP_facts' }, ...children)
    }

    /**
     * A horizontal bar with a caption and a value.
     */
    function Bar({ label, value, text, tone }) {
      const pct = Math.max(0, Math.min(100, value))
      return h('div', { className: 'QEP_barRow' },
        h('div', { className: 'QEP_barHead' },
          h('span', null, label),
          h('span', { className: 'QEP_barValue' }, text)),
        h('div', { className: 'QEP_bar' },
          h('div', {
            className: `QEP_barFill${tone ? ' QEP_toneBg_' + tone : ''}`,
            style: { width: `${pct}%` },
          })))
    }

    /**
     * The central page: the engine's state, its metrics, and its log.
     */
    function PanelPage(props) {
      const t = props.t
      const [status, setStatus] = React.useState(null)
      const [failure, setFailure] = React.useState(null)
      const [busy, setBusy] = React.useState(false)

      // One poll, one fetch, every two seconds. The timer belongs to this
      // component: React disposes it when the page unmounts.
      React.useEffect(() => {
        let stopped = false
        const tick = async () => {
          try {
            const next = await readStatus()
            if (!stopped) { setStatus(next); setFailure(null) }
          } catch (error) {
            if (!stopped) setFailure(error instanceof Error ? error.message : String(error))
          }
        }
        tick()
        const timer = setInterval(tick, 2000)
        return () => { stopped = true; clearInterval(timer) }
      }, [])

      const control = async (action) => {
        setBusy(true)
        try {
          const next = await sendControl(action)
          setStatus(next)
          setFailure(null)
        } catch (error) {
          setFailure(error instanceof Error ? error.message : String(error))
        } finally {
          setBusy(false)
        }
      }

      const state = status?.state ?? 'stopped'
      const stats = status?.stats ?? null
      const running = state === 'running'
      const external = status?.external === true
      const stateLabel = {
        stopped: t('stateStopped'),
        starting: t('stateStarting'),
        running: t('stateRunning'),
        stopping: t('stateStopping'),
        failed: t('stateFailed'),
      }[state] ?? state
      const stateTone = running ? 'ok' : state === 'failed' ? 'error' : state === 'stopped' ? 'idle' : 'warn'

      // The engine's own /api/stats shape.
      const session = stats && typeof stats.session === 'object' ? stats.session : null
      const global = stats && typeof stats.global === 'object' ? stats.global : null
      const engine = stats && typeof stats.engine === 'object' ? stats.engine : null
      const records = stats && typeof stats.records === 'object' ? stats.records : null
      const rate = stats && typeof stats.rate === 'object' ? stats.rate : null
      const gpus = Array.isArray(stats?.gpus) ? stats.gpus : []
      const gpu = gpus[0] ?? null
      const hostMem = stats && typeof stats.host_memory === 'object' ? stats.host_memory : null
      const recent = Array.isArray(stats?.recent) ? stats.recent : []
      const days = Array.isArray(status?.days) ? status.days : []
      const cacheSrc = session?.cache_src && typeof session.cache_src === 'object' ? session.cache_src : null
      const progress = status?.progress && typeof status.progress === 'object' ? status.progress : null
      const starting = state === 'starting'
      // while the engine loads, the metric cards have nothing to show
      const metricRow = starting ? 'QEP_row QEP_rowHidden' : 'QEP_row'

      const promptTokens = session?.prompt_tokens ?? 0
      const cachedTokens = session?.cached_tokens ?? 0
      const hitRate = promptTokens > 0 ? cachedTokens / promptTokens : null
      const vramUsed = gpu ? (gpu.mem_total - gpu.mem) / 1e9 : null
      const vramTotal = gpu ? gpu.mem_total / 1e9 : null
      const vramFree = gpu ? gpu.mem / 1e9 : null
      const modelName = status?.model ? String(status.model).split(/[\\/]/).pop() : null

      // The cache hit sources, as a share of the total.
      const srcTotal = cacheSrc
        ? Object.values(cacheSrc).reduce((sum, value) => sum + (typeof value === 'number' ? value : 0), 0)
        : 0
      const srcShare = (key) => (srcTotal > 0 ? (cacheSrc?.[key] ?? 0) / srcTotal : 0)

      const logLines = Array.isArray(status?.log) ? status.log : []

      // The engine's internals: the pairs the panel shows.
      const slots = Array.isArray(engine?.slots) ? engine.slots : []
      const conversations = Array.isArray(engine?.conversations) ? engine.conversations : []
      const slotActive = engine?.slots_dynamic?.active ?? slots.filter((s) => s.active).length
      const slotMax = engine?.slots_dynamic?.max ?? 2

      const internals = running ? [
        [t('slots'), `${slotActive} / ${slotMax}${engine?.slots_dynamic?.dynamic ? ` (${t('dynamic')})` : ''}`],
        [t('poolTokens'), humanNumber(engine?.pool_tokens)],
        [t('longestContext'), humanNumber(records?.longest_context)],
        [t('contextLimit'), humanNumber(engine?.max_context)],
        [t('conversations'), humanNumber(conversations.length)],
        [t('decodeSteps'), humanNumber(session?.steps)],
        [t('seqSteps'), humanNumber(session?.seq_steps)],
        [t('imageTokens'), humanNumber(session?.image_tokens)],
        [t('paused'), humanNumber(engine?.paused)],
        [t('evictions'), humanNumber(engine?.events?.evict)],
        [t('archiveVersion'), humanNumber(engine?.events?.grow)],
        [t('archiveGb'), hostMem?.archive_gb ? `${hostMem.archive_gb} GB` : '—'],
        [t('readBandwidth'), engine?.read_tok_s ? `${humanNumber(engine.read_tok_s)} tok/s` : '—'],
        [t('activeSessions'), humanNumber(stats?.agents?.sessions?.filter((s) => s.main).length)],
      ] : []

      return h('div', { className: 'QEP_page' },
        h('header', { className: 'QEP_header' },
          h('div', { className: 'QEP_headerText' },
            h('h1', { className: 'QEP_title' }, t('title')),
            h('p', { className: 'QEP_subtitle' }, t('subtitle'))),
          h('div', { className: 'QEP_actions' },
            h('button', {
              type: 'button',
              className: 'QEP_button QEP_buttonPrimary',
              disabled: busy || running || state === 'starting',
              onClick: () => control('start'),
            }, t('start')),
            h('button', {
              type: 'button',
              className: 'QEP_button',
              disabled: busy || !running,
              onClick: () => control('stop'),
            }, t('stop')),
            h('button', {
              type: 'button',
              className: 'QEP_button',
              disabled: busy || state === 'starting',
              onClick: () => control('restart'),
            }, t('restart')))),

        failure ? h('div', { className: 'QEP_alert' }, failure) : null,
        status?.error ? h('div', { className: 'QEP_alert' }, String(status.error)) : null,

        // ── the startup progress: the bar, the stage and the checklist
        starting ? h('div', { className: 'QEP_card QEP_cardBoot' },
          h('div', { className: 'QEP_bootHead' },
            h('div', { className: 'QEP_bootTitle' },
              h('span', { className: 'QEP_bootSpinner' }),
              h('span', null, t('starting'))),
            h('div', { className: 'QEP_bootNumbers' },
              h('span', { className: 'QEP_bootPct' }, `${progress?.pct ?? 0}%`),
              h('span', { className: 'QEP_bootElapsed' },
                `${progress?.elapsed ?? 0} / ${progress?.estimate ?? 0} s`))),
          h('div', { className: 'QEP_bar QEP_barBoot' },
            h('div', { className: 'QEP_barFill QEP_barFillBoot', style: { width: `${progress?.pct ?? 0}%` } })),
          h('div', { className: 'QEP_bootStage' },
            progress?.stage ? `${t('stageNow')}: ${progress.stage}` : t('stageWaiting')),
          h('div', { className: 'QEP_steps' },
            (progress?.stages ?? []).map((stage) => {
              const done = (progress?.reached ?? []).includes(stage.name)
              return h('div', {
                key: stage.name,
                className: `QEP_step${done ? ' QEP_stepDone' : ''}`,
              },
                h('span', { className: 'QEP_stepIcon' }, done ? '✓' : ''),
                h('span', { className: 'QEP_stepName' }, stage.name))
            }))) : null,

        // ── the state and today's totals
        h('div', { className: 'QEP_row' },
          Card({ title: t('state'), className: 'QEP_cardState' },
            h('div', { className: `QEP_state QEP_tone_${stateTone}` }, stateLabel),
            external ? h('div', { className: 'QEP_note' }, t('external')) : null,
            Facts({},
              Fact({ label: t('api'), value: status ? `${status.host}:${status.port}` : '—' }),
              Fact({ label: t('model'), value: modelName ?? '—', title: status?.model ?? '' }),
              Fact({ label: t('pid'), value: status?.pid ? String(status.pid) : (status?.externalPid ? String(status.externalPid) : '—') }),
              Fact({ label: t('uptime'), value: humanSeconds(session?.uptime_s) }))),

          Card({ title: t('today'), className: starting ? 'QEP_cardHidden' : '' },
            Facts({},
              Fact({ label: t('requests'), value: `${humanNumber(session?.requests)} / ${humanNumber(session?.errors)}` }),
              Fact({ label: t('prompt'), value: humanNumber(promptTokens) }),
              Fact({ label: t('cacheHit'), value: humanPercent(hitRate) }),
              Fact({ label: t('prefill'), value: humanNumber(session?.prefill_tokens) }),
              Fact({ label: t('gen'), value: humanNumber(session?.gen_tokens) }),
              Fact({ label: t('images'), value: `${humanNumber(session?.images)} / ${humanNumber(session?.image_tokens)}` }),
              Fact({ label: t('energy'), value: session ? `${(session.energy_j / 3.6e6).toFixed(3)} kWh` : '—' }),
              Fact({ label: t('global'), value: global ? `${humanNumber(global.requests)} req` : '—' }))),

          Card({ title: t('speed'), className: starting ? 'QEP_cardHidden' : '' },
            h('div', { className: 'QEP_cardTitle' }, t('prefillPeak')),
            h('div', { className: 'QEP_big' },
              humanNumber(records?.peak_tok_s),
              h('span', { className: 'QEP_bigUnit' }, 'tok/s')),
            h('div', { className: 'QEP_sub' },
              `${t('live')}: ${humanNumber(rate?.tok_s_1)} · ${t('avg10')}: ${humanNumber(rate?.tok_s_10)}`),
            Facts({},
              Fact({ label: t('stepMs'), value: rate?.step_ms ? `${rate.step_ms.toFixed(2)} ms` : '—' }),
              Fact({ label: t('perStep'), value: rate?.tokens_per_step ? `${rate.tokens_per_step.toFixed(2)} tok/step` : '—' }),
              Fact({ label: t('recordPeak'), value: `${humanNumber(records?.peak_tok_s)} tok/s · ${humanNumber(records?.max_agents)} 并发` })))),

        // ── the cache sources and the host memory
        h('div', { className: metricRow },
          Card({ title: t('sources') },
            h('div', { className: 'QEP_stackHead' },
              h('span', { className: 'QEP_stackLabel' }, t('cacheHit')),
              h('span', { className: 'QEP_stackValue' }, humanPercent(hitRate))),
            // one bar, four segments: the share of every source
            h('div', { className: 'QEP_stack' },
              srcTotal > 0
                ? SOURCES.map((source) => h('div', {
                    key: source.key,
                    className: `QEP_seg QEP_seg_${source.tone}`,
                    style: { width: `${(srcShare(source.key) * 100).toFixed(2)}%` },
                    title: `${t(source.label)}: ${humanNumber(cacheSrc?.[source.key] ?? 0)} (${humanPercent(srcShare(source.key), 1)})`,
                  }))
                : h('div', { className: 'QEP_seg QEP_seg_empty', style: { width: '100%' } })),
            // the legend: a colour, the name, the count, the share and a bar
            h('div', { className: 'QEP_legend' },
              SOURCES.map((source) => h('div', { key: source.key, className: 'QEP_legendRow' },
                h('span', { className: `QEP_dot QEP_dot_${source.tone}` }),
                h('span', { className: 'QEP_legendName' }, t(source.label)),
                h('span', { className: 'QEP_legendValue' }, humanNumber(cacheSrc?.[source.key] ?? 0)),
                h('span', { className: 'QEP_legendShare' }, humanPercent(srcShare(source.key), 1))))),
            Facts({},
              Fact({ label: t('hitTokens'), value: humanNumber(cachedTokens) }),
              Fact({ label: t('prompt'), value: humanNumber(promptTokens) }))),

          Card({ title: t('memory') },
            Bar({
              label: t('used'),
              value: hostMem ? (hostMem.mem_total_gb - hostMem.mem_available_gb) / hostMem.mem_total_gb * 100 : 0,
              text: hostMem ? `${(hostMem.mem_total_gb - hostMem.mem_available_gb).toFixed(1)} / ${hostMem.mem_total_gb.toFixed(1)} GB` : '—',
            }),
            Bar({
              label: t('available'),
              value: hostMem ? hostMem.mem_available_gb / hostMem.mem_total_gb * 100 : 0,
              text: hostMem ? `${hostMem.mem_available_gb.toFixed(1)} GB` : '—',
              tone: 'ok',
            }),
            Facts({},
              Fact({ label: t('ngramTable'), value: hostMem ? `${hostMem.ngram_gb.toFixed(1)} GB` : '—' }),
              Fact({ label: t('kvRam'), value: hostMem ? `${hostMem.kv_ram_gb.toFixed(2)} GB` : '—' }),
              Fact({ label: t('expertWeights'), value: hostMem ? `${hostMem.experts_gb.toFixed(2)} GB` : '—' }),
              Fact({ label: t('engineBuffers'), value: hostMem ? `${hostMem.engine_buffers_gb.toFixed(2)} GB` : '—' }),
              Fact({ label: t('reserve'), value: hostMem ? `${hostMem.reserve_gb.toFixed(1)} GB` : '—' }),
              hostMem?.reduced ? Fact({ label: t('memoryPressure'), value: hostMem.why ? hostMem.why.slice(0, 60) : 'reduced', title: hostMem.why }) : null))),

        // ── the engine internals and the GPU
        h('div', { className: metricRow },
          Card({ title: t('internals') },
            internals.length
              ? Facts({}, internals.map(([label, value], index) => h(React.Fragment, { key: index },
                  Fact({ label, value }))))
              : h('div', { className: 'QEP_note' }, t('stateStopped'))),

          Card({ title: t('gpu') },
            gpu ? h(React.Fragment, null,
              Bar({ label: t('util'), value: gpu.util, text: `${gpu.util}%` }),
              Bar({ label: t('vram'), value: vramUsed !== null && vramTotal ? vramUsed / vramTotal * 100 : 0, text: vramUsed !== null ? `${vramUsed.toFixed(1)} / ${vramTotal.toFixed(1)} GB` : '—' }),
              Bar({ label: t('temp'), value: gpu.temp, text: `${gpu.temp} °C`, tone: gpu.temp > 80 ? 'error' : gpu.temp > 70 ? 'warn' : 'ok' }),
              Bar({ label: t('power'), value: gpu.limit ? gpu.power / gpu.limit * 100 : 0, text: `${gpu.power.toFixed(0)} / ${gpu.limit} W` }),
              Facts({},
                Fact({ label: t('clock'), value: `${gpu.clock} MHz` }),
                Fact({ label: t('vramTotal'), value: vramFree !== null ? `${vramFree.toFixed(1)} GB 剩余` : '—' }),
                Fact({ label: t('bandwidth'), value: engine?.read_tok_s ? `${humanNumber(engine.read_tok_s)} tok/s` : '—' })))
              : h('div', { className: 'QEP_note' }, t('stateStopped')))),

        // ── the last 14 days and the last requests
        h('div', { className: metricRow },
          Card({ title: t('days') },
            days.length
              ? h('table', { className: 'QEP_table' },
                  h('thead', null, h('tr', null,
                    h('th', null, t('day')), h('th', null, t('requests')), h('th', null, t('cache')),
                    h('th', null, t('gen')), h('th', null, t('decodeAvg')), h('th', null, t('decodePeak2')),
                    h('th', null, t('prefillAvg')))),
                  h('tbody', null, days.map((day) => h('tr', { key: day.day },
                    h('td', null, day.day.slice(5)),
                    h('td', null, humanNumber(day.requests)),
                    h('td', null, day.prompt_tokens > 0
                      ? humanPercent((day.cached_tokens ?? 0) / day.prompt_tokens, 0)
                      : '—'),
                    h('td', null, humanNumber(day.gen_tokens)),
                    h('td', null, day.decode_s > 0 ? `${(day.gen_tokens / day.decode_s).toFixed(1)}` : '—'),
                    h('td', null, day.max_decode_tok_s ? humanNumber(day.max_decode_tok_s) : '—'),
                    h('td', null, day.max_prefill_tok_s ? humanNumber(day.max_prefill_tok_s) : '—')))))
              : h('div', { className: 'QEP_note' }, t('noHistory'))),

          Card({ title: t('recent') },
            recent.length
              ? h('table', { className: 'QEP_table' },
                  h('thead', null, h('tr', null,
                    h('th', null, t('time')), h('th', null, t('source')), h('th', null, t('prompt')),
                    h('th', null, t('hit')), h('th', null, t('gen2')), h('th', null, t('status')))),
                  h('tbody', null, recent.slice(-8).reverse().map((row, index) => h('tr', { key: index },
                    h('td', null, humanTime(row.t)),
                    h('td', null, row.label ?? '—'),
                    h('td', null, humanNumber(row.prompt)),
                    h('td', null, row.prompt > 0 ? humanPercent(row.cached / row.prompt, 0) : '—'),
                    h('td', null, `${humanNumber(row.gen)} @ ${row.tps ? row.tps.toFixed(1) : '—'}`),
                    h('td', null, row.error
                      ? h('span', { className: 'QEP_tone_error' }, row.error)
                      : h('span', { className: 'QEP_tone_ok' }, 'ok'))))))
              : h('div', { className: 'QEP_note' }, t('noRequests')))),

        // ── the engine log
        Card({ title: t('log'), className: 'QEP_cardLog' },
          h('pre', { className: 'QEP_log' },
            logLines.length ? logLines.join('\n') : t('logEmpty'))),

        h('footer', { className: 'QEP_footer' }, t('refreshing')))
    }

    /**
     * The sidebar row's icon: a chip with a filled core.
     */
    function PanelIcon(props) {
      const size = typeof props?.size === 'number' && props.size > 0 ? props.size : 16
      return h('svg', {
        className: 'QEP_icon',
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: 'false',
      },
        h('rect', { x: 6.5, y: 6.5, width: 11, height: 11, rx: 2 }),
        h('path', { d: 'M10 3v3.5M14 3v3.5M10 17.5V21M14 17.5V21M3 10h3.5M3 14h3.5M17.5 10H21M17.5 14H21' }),
        h('circle', { cx: 12, cy: 12, r: 1.8, fill: 'currentColor', stroke: 'none' }))
    }

    /** The panel's styles, injected once and removed with the plugin. */
    const STYLE = `
.QEP_page{display:flex;flex-direction:column;gap:14px;padding:20px 24px 28px;min-width:0;color:var(--dsw-alias-label-primary);}
.QEP_header{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap;}
.QEP_headerText{min-width:0;}
.QEP_title{margin:0;font-size:19px;font-weight:600;letter-spacing:-0.01em;}
.QEP_subtitle{margin:4px 0 0;font-size:12.5px;color:var(--dsw-alias-label-secondary);}
.QEP_actions{display:flex;gap:8px;flex-shrink:0;}
.QEP_button{appearance:none;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);
  color:var(--dsw-alias-label-primary);border-radius:8px;padding:6px 13px;font-size:12.5px;font-weight:500;
  cursor:pointer;transition:background .12s ease,border-color .12s ease;}
.QEP_button:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);}
.QEP_button:disabled{opacity:.45;cursor:not-allowed;}
.QEP_buttonPrimary{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);color:#fff;}
.QEP_buttonPrimary:hover:not(:disabled){filter:brightness(1.06);}
.QEP_alert{border:1px solid var(--dsw-alias-state-error-primary);background:color-mix(in srgb,
  var(--dsw-alias-state-error-primary) 12%,transparent);color:var(--dsw-alias-state-error-primary);
  border-radius:8px;padding:9px 13px;font-size:12.5px;}
.QEP_row{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:14px;align-items:start;}
.QEP_card{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);
  border-radius:12px;padding:14px 16px;min-width:0;display:flex;flex-direction:column;gap:9px;}
.QEP_cardTitle{font-size:10.5px;font-weight:600;letter-spacing:.07em;text-transform:uppercase;
  color:var(--dsw-alias-label-secondary);}
.QEP_state{font-size:21px;font-weight:600;}
.QEP_big{font-size:27px;font-weight:650;line-height:1.1;font-variant-numeric:tabular-nums;}
.QEP_bigUnit{font-size:12.5px;font-weight:500;margin-left:4px;color:var(--dsw-alias-label-secondary);}
.QEP_sub{font-size:11.5px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;}
.QEP_note{font-size:11.5px;color:var(--dsw-alias-label-secondary);line-height:1.5;}
.QEP_facts{display:grid;grid-template-columns:auto 1fr;gap:3px 12px;margin:2px 0 0;font-size:12px;}
.QEP_facts dt{color:var(--dsw-alias-label-secondary);white-space:nowrap;}
.QEP_facts dd{margin:0;text-align:right;font-variant-numeric:tabular-nums;overflow:hidden;
  text-overflow:ellipsis;white-space:nowrap;}
.QEP_barRow{display:flex;flex-direction:column;gap:4px;}
.QEP_barHead{display:flex;justify-content:space-between;font-size:11.5px;color:var(--dsw-alias-label-secondary);}
.QEP_barValue{font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary);}
.QEP_bar{height:7px;border-radius:4px;background:var(--dsw-alias-bg-layer-2);overflow:hidden;}
.QEP_barFill{height:100%;background:var(--dsw-alias-brand-primary);border-radius:4px;transition:width .3s ease;}
.QEP_toneBg_ok{background:var(--dsw-alias-state-success-primary);}
.QEP_toneBg_warn{background:var(--dsw-alias-state-warn-primary);}
.QEP_toneBg_error{background:var(--dsw-alias-state-error-primary);}
/* the cache sources: one bar, four segments, and a legend */
.QEP_stackHead{display:flex;align-items:baseline;justify-content:space-between;gap:10px;}
.QEP_stackLabel{font-size:11.5px;color:var(--dsw-alias-label-secondary);}
.QEP_stackValue{font-size:19px;font-weight:650;font-variant-numeric:tabular-nums;}
.QEP_stack{display:flex;height:10px;border-radius:5px;overflow:hidden;background:var(--dsw-alias-bg-layer-2);}
.QEP_seg{height:100%;min-width:0;transition:width .35s ease;}
.QEP_seg:first-child{border-radius:5px 0 0 5px;}
.QEP_seg:last-child{border-radius:0 5px 5px 0;}
.QEP_seg_brand{background:var(--dsw-alias-brand-primary);}
.QEP_seg_warn{background:var(--dsw-alias-state-warn-primary);}
.QEP_seg_violet{background:#7c5cd6;}
.QEP_seg_muted{background:var(--dsw-alias-border-l2);}
.QEP_seg_empty{background:var(--dsw-alias-bg-layer-2);}
.QEP_legend{display:flex;flex-direction:column;gap:5px;margin-top:2px;}
.QEP_legendRow{display:grid;grid-template-columns:8px 1fr auto 52px;align-items:center;gap:8px;font-size:11.5px;}
.QEP_dot{width:8px;height:8px;border-radius:2px;display:block;}
.QEP_dot_brand{background:var(--dsw-alias-brand-primary);}
.QEP_dot_warn{background:var(--dsw-alias-state-warn-primary);}
.QEP_dot_violet{background:#7c5cd6;}
.QEP_dot_muted{background:var(--dsw-alias-border-l2);}
.QEP_legendName{color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.QEP_legendValue{font-variant-numeric:tabular-nums;}
.QEP_legendShare{text-align:right;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary);}
/* the startup progress */
.QEP_rowHidden{display:none;}
.QEP_cardHidden{display:none;}
.QEP_cardState{max-width:460px;}
.QEP_cardBoot{gap:11px;}
.QEP_bootHead{display:flex;align-items:center;justify-content:space-between;gap:12px;}
.QEP_bootTitle{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;}
.QEP_bootSpinner{width:12px;height:12px;border-radius:50%;border:2px solid var(--dsw-alias-border-l2);
  border-top-color:var(--dsw-alias-brand-primary);animation:QEP_spin .8s linear infinite;flex:none;}
@keyframes QEP_spin{to{transform:rotate(360deg);}}
.QEP_bootNumbers{display:flex;align-items:baseline;gap:8px;font-variant-numeric:tabular-nums;}
.QEP_bootPct{font-size:19px;font-weight:650;}
.QEP_bootElapsed{font-size:11.5px;color:var(--dsw-alias-label-secondary);}
.QEP_barBoot{height:9px;border-radius:5px;}
.QEP_barFillBoot{background:linear-gradient(90deg,var(--dsw-alias-brand-primary),#7c5cd6);border-radius:5px;
  transition:width .55s cubic-bezier(.4,0,.2,1);position:relative;overflow:hidden;}
.QEP_barFillBoot::after{content:"";position:absolute;inset:0;
  background:linear-gradient(90deg,transparent,rgba(255,255,255,.45),transparent);animation:QEP_sheen 1.6s infinite;}
@keyframes QEP_sheen{0%{transform:translateX(-100%);}100%{transform:translateX(100%);}}
.QEP_bootStage{font-size:12px;color:var(--dsw-alias-label-secondary);}
.QEP_steps{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:5px 16px;margin-top:2px;}
.QEP_step{display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--dsw-alias-label-secondary);}
.QEP_stepIcon{width:13px;height:13px;border-radius:50%;border:1px solid var(--dsw-alias-border-l2);
  display:flex;align-items:center;justify-content:center;font-size:8px;flex:none;color:transparent;}
.QEP_stepDone{color:var(--dsw-alias-label-primary);}
.QEP_stepDone .QEP_stepIcon{background:var(--dsw-alias-state-success-primary);
  border-color:var(--dsw-alias-state-success-primary);color:#fff;}
.QEP_stepName{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.QEP_table{width:100%;border-collapse:collapse;font-size:11.5px;font-variant-numeric:tabular-nums;}
.QEP_table th{text-align:right;font-weight:600;color:var(--dsw-alias-label-secondary);padding:3px 6px;
  border-bottom:1px solid var(--dsw-alias-border-l1);white-space:nowrap;}
.QEP_table th:first-child,.QEP_table td:first-child{text-align:left;}
.QEP_table td{text-align:right;padding:3px 6px;white-space:nowrap;
  border-bottom:1px solid var(--dsw-alias-border-l1);}
.QEP_table tr:last-child td{border-bottom:none;}
.QEP_cardLog{margin-top:2px;}
.QEP_log{margin:0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;
  line-height:1.5;white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-secondary);
  max-height:220px;overflow:auto;}
.QEP_footer{font-size:11px;color:var(--dsw-alias-label-secondary);}
.QEP_tone_ok{color:var(--dsw-alias-state-success-primary);}
.QEP_tone_warn{color:var(--dsw-alias-state-warn-primary);}
.QEP_tone_error{color:var(--dsw-alias-state-error-primary);}
.QEP_tone_idle{color:var(--dsw-alias-state-idle-primary);}
`

    /** Services this plugin needs. */
    const inject = ['slots', 'locale']

    /** Register the sidebar row, the main page, the dictionaries and the styles. */
    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-qengine-panel: dictionaries')
      const t = ctx.locale.bind(NS)

      ctx.effect(() => {
        const style = document.createElement('style')
        style.setAttribute('data-dsh-qengine-panel', '')
        style.textContent = STYLE
        document.head.appendChild(style)
        return () => style.remove()
      }, 'dsh-qengine-panel: the styles')

      // The sidebar row: its id is also the main panel's key.
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 3,
        label: () => t('nav'),
        locale: NS,
      }, PanelIcon))

      // The central page.
      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: PANEL_ID,
        locale: NS,
        inject: () => ({ t }),
      }, PanelPage))
    }

    return { apply, inject }
  },
})
