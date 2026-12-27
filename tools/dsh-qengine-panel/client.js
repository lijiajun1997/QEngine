/**
 * Client half of the QEngine panel bundle.
 *
 * Adds one row to the Harness sidebar and one page to the central main column:
 * the row opens the page, the page shows the engine's live state and its
 * metrics, and it carries the start / stop / restart controls.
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
      api: '接口',
      model: '模型',
      pid: '进程',
      uptime: '运行时长',
      error: '错误',
      prefill: '峰值速度',
      decode: 'Decode 速度',
      prefillAvg: '实时速度',
      decodeAvg: '10 秒均值',
      cacheHit: '缓存命中率',
      tokens: 'Token',
      requests: '请求',
      vram: '显存',
      kv: 'KV 池',
      slots: '座位',
      today: '本次会话',
      global: '累计',
      util: '利用率',
      temperature: '温度',
      power: '功耗',
      log: '引擎日志',
      logEmpty: '（暂无输出）',
      refreshing: '每 2 秒刷新',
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
      api: 'API',
      model: 'Model',
      pid: 'Process',
      uptime: 'Uptime',
      error: 'Error',
      prefill: 'Peak speed',
      decode: 'Decode speed',
      prefillAvg: 'Live speed',
      decodeAvg: '10 s average',
      cacheHit: 'Cache hit rate',
      tokens: 'Tokens',
      requests: 'Requests',
      vram: 'VRAM',
      kv: 'KV pool',
      slots: 'Seats',
      today: 'This session',
      global: 'Total',
      util: 'Utilization',
      temperature: 'Temperature',
      power: 'Power',
      log: 'Engine log',
      logEmpty: '(no output yet)',
      refreshing: 'refreshes every 2 s',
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

    /**
     * One fact: a label on the left and its value on the right.
     */
    function Fact({ label, value, title }) {
      return h(React.Fragment, null,
        h('dt', null, label),
        h('dd', { title }, value))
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
      const stateLabel = {
        stopped: t('stateStopped'),
        starting: t('stateStarting'),
        running: t('stateRunning'),
        stopping: t('stateStopping'),
        failed: t('stateFailed'),
      }[state] ?? state
      const stateTone = running ? 'ok' : state === 'failed' ? 'error' : state === 'stopped' ? 'idle' : 'warn'

      // The engine's own /api/stats shape: the session counters, the engine
      // internals, the GPU row and the live rates.
      const session = stats && typeof stats.session === 'object' ? stats.session : null
      const global = stats && typeof stats.global === 'object' ? stats.global : null
      const engine = stats && typeof stats.engine === 'object' ? stats.engine : null
      const records = stats && typeof stats.records === 'object' ? stats.records : null
      const rate = stats && typeof stats.rate === 'object' ? stats.rate : null
      const gpus = Array.isArray(stats?.gpus) ? stats.gpus : []
      const gpu = gpus[0] ?? null

      const promptTokens = session?.prompt_tokens ?? 0
      const hitRate = promptTokens > 0 ? (session?.cached_tokens ?? 0) / promptTokens : null
      const vramUsed = gpu ? (gpu.mem_total - gpu.mem) / 1e9 : null
      const vramTotal = gpu ? gpu.mem_total / 1e9 : null

      const logLines = Array.isArray(status?.log) ? status.log : []
      const modelName = status?.model ? String(status.model).split(/[\\/]/).pop() : null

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

        h('div', { className: 'QEP_row' },
          h('div', { className: 'QEP_card' },
            h('div', { className: 'QEP_cardTitle' }, t('state')),
            h('div', { className: `QEP_state QEP_tone_${stateTone}` }, stateLabel),
            h('dl', { className: 'QEP_facts' },
              Fact({ label: t('api'), value: status ? `${status.host}:${status.port}` : '—' }),
              Fact({ label: t('model'), value: modelName ?? '—', title: status?.model ?? '' }),
              Fact({ label: t('pid'), value: status?.pid ? String(status.pid) : '—' }),
              Fact({ label: t('uptime'), value: humanSeconds(session?.uptime_s) }))),

          h('div', { className: 'QEP_card' },
            h('div', { className: 'QEP_cardTitle' }, t('prefill')),
            h('div', { className: 'QEP_big' },
              humanNumber(records?.peak_tok_s),
              h('span', { className: 'QEP_bigUnit' }, 'tok/s')),
            h('div', { className: 'QEP_sub' },
              `${t('prefillAvg')}: ${humanNumber(rate?.tok_s_1)} tok/s`),
            h('div', { className: 'QEP_cardTitle' }, t('decode')),
            h('div', { className: 'QEP_big QEP_bigAlt' },
              humanNumber(rate?.tok_s_60),
              h('span', { className: 'QEP_bigUnit' }, 'tok/s')),
            h('div', { className: 'QEP_sub' },
              `${t('decodeAvg')}: ${humanNumber(rate?.tok_s_10)} tok/s`)),

          h('div', { className: 'QEP_card' },
            h('div', { className: 'QEP_cardTitle' }, t('cacheHit')),
            h('div', { className: 'QEP_big' },
              hitRate === null ? '—' : (hitRate * 100).toFixed(1),
              h('span', { className: 'QEP_bigUnit' }, '%')),
            h('dl', { className: 'QEP_facts' },
              Fact({ label: t('tokens'), value: humanNumber(promptTokens) }),
              Fact({ label: t('requests'), value: humanNumber(session?.requests) }),
              Fact({ label: t('kv'), value: engine?.pool_tokens ? humanNumber(engine.pool_tokens) : '—' }),
              Fact({ label: t('slots'), value: engine?.slots_dynamic?.active ?? '—' })))),

        h('div', { className: 'QEP_row' },
          h('div', { className: 'QEP_card' },
            h('div', { className: 'QEP_cardTitle' }, t('vram')),
            h('div', { className: 'QEP_bar' },
              h('div', {
                className: 'QEP_barFill',
                style: {
                  width: `${Math.max(0, Math.min(100, ((vramUsed ?? 0) / Math.max(0.1, vramTotal ?? 1)) * 100))}%`,
                },
              })),
            h('div', { className: 'QEP_sub' },
              vramUsed === null ? '—' : `${vramUsed.toFixed(1)} / ${(vramTotal ?? 0).toFixed(1)} GB`),
            h('dl', { className: 'QEP_facts' },
              Fact({ label: t('util'), value: gpu ? `${gpu.util}%` : '—' }),
              Fact({ label: t('temperature'), value: gpu ? `${gpu.temp} °C` : '—' }),
              Fact({ label: t('power'), value: gpu ? `${gpu.power.toFixed(0)} W` : '—' }),
              Fact({ label: t('today'), value: session ? `${humanNumber(session.gen_tokens)} gen` : '—' }),
              Fact({ label: t('global'), value: global ? `${humanNumber(global.requests)} req` : '—' }))),

          h('div', { className: 'QEP_card QEP_cardLog' },
            h('div', { className: 'QEP_cardTitle' }, t('log')),
            h('pre', { className: 'QEP_log' },
              logLines.length ? logLines.join('\n') : t('logEmpty')))),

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
.QEP_page{display:flex;flex-direction:column;gap:16px;padding:24px 28px 32px;min-width:0;color:var(--dsw-alias-label-primary);}
.QEP_header{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap;}
.QEP_headerText{min-width:0;}
.QEP_title{margin:0;font-size:20px;font-weight:600;letter-spacing:-0.01em;}
.QEP_subtitle{margin:4px 0 0;font-size:13px;color:var(--dsw-alias-label-secondary);}
.QEP_actions{display:flex;gap:8px;flex-shrink:0;}
.QEP_button{appearance:none;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);
  color:var(--dsw-alias-label-primary);border-radius:8px;padding:7px 14px;font-size:13px;font-weight:500;
  cursor:pointer;transition:background .12s ease,border-color .12s ease;}
.QEP_button:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);}
.QEP_button:disabled{opacity:.45;cursor:not-allowed;}
.QEP_buttonPrimary{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);color:#fff;}
.QEP_buttonPrimary:hover:not(:disabled){filter:brightness(1.06);}
.QEP_alert{border:1px solid var(--dsw-alias-state-error-primary);background:color-mix(in srgb,
  var(--dsw-alias-state-error-primary) 12%,transparent);color:var(--dsw-alias-state-error-primary);
  border-radius:8px;padding:10px 14px;font-size:13px;}
.QEP_row{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px;align-items:start;}
.QEP_card{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);
  border-radius:12px;padding:16px 18px;min-width:0;display:flex;flex-direction:column;gap:8px;}
.QEP_cardTitle{font-size:11px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;
  color:var(--dsw-alias-label-secondary);}
.QEP_state{font-size:22px;font-weight:600;}
.QEP_big{font-size:30px;font-weight:650;line-height:1.1;font-variant-numeric:tabular-nums;}
.QEP_bigAlt{color:var(--dsw-alias-brand-primary);}
.QEP_bigUnit{font-size:13px;font-weight:500;margin-left:4px;color:var(--dsw-alias-label-secondary);}
.QEP_sub{font-size:12px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;}
.QEP_facts{display:grid;grid-template-columns:auto 1fr;gap:4px 14px;margin:4px 0 0;font-size:12.5px;}
.QEP_facts dt{color:var(--dsw-alias-label-secondary);}
.QEP_facts dd{margin:0;text-align:right;font-variant-numeric:tabular-nums;overflow:hidden;
  text-overflow:ellipsis;white-space:nowrap;}
.QEP_bar{height:8px;border-radius:4px;background:var(--dsw-alias-bg-layer-2);overflow:hidden;}
.QEP_barFill{height:100%;background:var(--dsw-alias-brand-primary);border-radius:4px;
  transition:width .3s ease;}
.QEP_cardLog{min-height:180px;}
.QEP_log{margin:0;flex:1;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;
  line-height:1.55;white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-secondary);
  max-height:280px;overflow:auto;}
.QEP_footer{font-size:11.5px;color:var(--dsw-alias-label-secondary);}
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
