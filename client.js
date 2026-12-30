window.__ModuleLoader__.load({
  id: '@local/daily-checkin',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState } = React
    const NS = 'daily-checkin'
    const PANEL_ID = 'daily-checkin'
    const API = 'daily-checkin/api/'

    const STATUS = {
      signed: { label: '已签到', tone: 'ok' },
      unsigned: { label: '待签到', tone: 'warn' },
      unknown: { label: '待查询', tone: 'idle' },
      error: { label: '处理失败', tone: 'err' },
      unconfigured: { label: '未配置', tone: 'idle' },
    }
    const EPIC_STATUS = {
      signed: { label: '已入库', tone: 'ok' },
      unsigned: { label: '可领取', tone: 'warn' },
      unknown: { label: '待查询', tone: 'idle' },
      error: { label: '处理失败', tone: 'err' },
      unconfigured: { label: '未配置', tone: 'idle' },
    }

    function NavIcon() {
      return h('svg', {
        width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      },
        h('rect', { x: 3.5, y: 4.5, width: 17, height: 16, rx: 4 }),
        h('path', { d: 'M8 3v3M16 3v3M3.5 9h17' }),
        h('path', { d: 'm8.2 14.4 2.4 2.4 5-5' }),
      )
    }

    function CheckIcon({ size = 14 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 2.4, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      }, h('path', { d: 'm5 12.5 4.4 4.4L19 7.3' }))
    }

    function formatClock(ts) {
      if (!Number.isFinite(ts)) return ''
      try {
        return new Intl.DateTimeFormat('zh-CN', {
          timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false,
        }).format(new Date(ts))
      } catch { return '' }
    }

    async function request(method, action, body, csrf) {
      let response
      try {
        response = await fetch(new URL(API + action, document.baseURI).toString(), {
          method,
          credentials: 'same-origin',
          headers: method === 'POST'
            ? { 'Content-Type': 'application/json', 'x-daily-checkin-csrf': csrf || '' }
            : { Accept: 'application/json' },
          body: method === 'POST' ? JSON.stringify(body || {}) : undefined,
        })
      } catch {
        return { ok: false, error: { code: 'network', message: '无法连接本地签到服务，请确认插件已加载并稍后重试。' } }
      }
      let data = null
      try { data = await response.json() } catch {}
      if (!data || typeof data !== 'object') {
        return { ok: false, error: { code: 'network', message: `本地签到服务返回异常（HTTP ${response.status}）。` } }
      }
      return data
    }

    function Toggle({ checked, onChange, disabled, label }) {
      return h('button', {
        type: 'button', role: 'switch', 'aria-checked': checked, 'aria-label': label,
        className: 'dc-switch' + (checked ? ' is-on' : ''), disabled,
        onClick: () => onChange(!checked),
      }, h('span', { className: 'dc-switch-knob' }))
    }

    function CheckinPage() {
      const [view, setView] = useState(null)
      const [loading, setLoading] = useState(true)
      const [busy, setBusy] = useState('')
      const [error, setError] = useState('')
      const [editing, setEditing] = useState(null)
      const [formError, setFormError] = useState('')
      const [confirmMakeup, setConfirmMakeup] = useState('')
      const [confirmRemove, setConfirmRemove] = useState('')
      const [nteOpen, setNteOpen] = useState(false)
      const [ntePhone, setNtePhone] = useState('')
      const [nteCode, setNteCode] = useState('')
      const [nteError, setNteError] = useState('')
      const [nteInfo, setNteInfo] = useState('')
      const autoRef = useRef(false)
      const busyRef = useRef(false)

      async function load(options = {}) {
        const quiet = Boolean(options && options.quiet === true)
        if (!quiet) setLoading(true)
        if (!quiet) setError('')
        const data = await request('GET', 'state', null, '')
        if (data.ok) setView(data)
        else if (!quiet) setError(data.error?.message || '读取签到状态失败，请稍后重试。')
        if (!quiet) setLoading(false)
      }

      async function post(action, body, tag, options = {}) {
        if (busyRef.current) return { ok: false, error: '当前有操作正在进行，请稍候。' }
        busyRef.current = true
        setBusy(tag)
        if (!options.silent) setError('')
        try {
          const data = await request('POST', action, body, view?.csrfToken || '')
          if (data.ok) {
            if (data.state) setView(data.state)
            return { ok: true, message: data.message || '' }
          }
          const message = data.error?.message || '操作没有成功，请稍后重试。'
          if (!options.silent) setError(message)
          if (data.error?.code === 'csrf') load()
          return { ok: false, error: message }
        } finally {
          busyRef.current = false
          setBusy('')
        }
      }

      useEffect(() => { load() }, [])

      const activeLogin = Boolean(view && view.logins && Object.values(view.logins).some(entry =>
        entry && (entry.status === 'starting' || entry.status === 'waiting' || entry.status === 'verifying')))
      useEffect(() => {
        if (!activeLogin) return undefined
        const timer = setInterval(() => { load({ quiet: true }) }, 1000)
        return () => clearInterval(timer)
      }, [activeLogin])

      useEffect(() => {
        if (!view || autoRef.current) return
        const unknown = view.games.filter(game => game.configured && game.status === 'unknown').map(game => game.id)
        autoRef.current = true
        if (unknown.length) post('refresh', { games: unknown }, 'refresh')
      }, [view])

      if (loading && !view) {
        return h('div', { className: 'dc-page' },
          h('style', null, CSS),
          h('div', { className: 'dc-loading', role: 'status' },
            h('div', { className: 'dc-spinner', 'aria-hidden': true }),
            h('span', null, '正在读取签到清单…'),
          ),
        )
      }

      if (!view) {
        return h('div', { className: 'dc-page' },
          h('style', null, CSS),
          h('div', { className: 'dc-fatal' },
            h('h1', null, '游戏日常签到'),
            h('p', null, error || '暂时无法读取签到状态。'),
            h('button', { type: 'button', className: 'dc-btn dc-btn-primary', onClick: load }, '重试'),
          ),
        )
      }

      const configured = view.games.filter(game => game.configured)
      const signedCount = configured.filter(game => game.status === 'signed').length
      const progress = configured.length ? Math.round(signedCount / configured.length * 100) : 0
      const allGames = view.games
      const prefs = view.settings || {}
      const working = Boolean(busy)
      const logins = view.logins || {}

      function openEditor(game) {
        if (busyRef.current) return
        setError('')
        setFormError('')
        setConfirmRemove('')
        setConfirmMakeup('')
        setEditing({ id: game.id, secret: '', show: false })
      }

      function closeEditor() {
        setEditing(null)
        setFormError('')
      }

      async function saveCredential(event, game) {
        event.preventDefault()
        if (busyRef.current) return
        if (!editing || editing.id !== game.id) return
        if (!editing.secret.trim()) { setFormError(`请先粘贴${game.credentialLabel}。`); return }
        setFormError('')
        const saved = await post('save', { game: game.id, secret: editing.secret }, `save:${game.id}`, { silent: true })
        if (!saved.ok) { setFormError(saved.error || '保存失败，请稍后重试。'); return }
        setEditing(null)
        setFormError('')
        await post('refresh', { games: [game.id] }, `refresh:${game.id}`)
      }

      async function removeCredential(game) {
        if (busyRef.current) return
        const result = await post('remove', { game: game.id }, `remove:${game.id}`)
        if (result.ok) { setConfirmRemove(''); setEditing(null) }
      }

      async function doMakeup(game) {
        if (busyRef.current) return
        const result = await post('checkin', { game: game.id, makeup: true }, `checkin:${game.id}`)
        if (result.ok) setConfirmMakeup('')
      }

      async function startLogin(game) {
        if (busyRef.current) return
        if (game.id === 'nte') {
          setEditing(null)
          setFormError('')
          setConfirmRemove('')
          setConfirmMakeup('')
          setNtePhone('')
          setNteCode('')
          setNteError('')
          setNteInfo('')
          setNteOpen(true)
          return
        }
        setEditing(null)
        setFormError('')
        setConfirmRemove('')
        setConfirmMakeup('')
        await post('login/start', { game: game.id }, `login-start:${game.id}`)
      }

      async function cancelLogin(game) {
        if (busyRef.current) return
        await post('login/cancel', { game: game.id }, `login-cancel:${game.id}`)
      }

      function closeNteLogin() {
        if (busyRef.current) return
        setNteOpen(false)
        setNtePhone('')
        setNteCode('')
        setNteError('')
        setNteInfo('')
      }

      async function sendNteCode() {
        if (busyRef.current) return
        setNteError('')
        setNteInfo('')
        const result = await post('nte/send-code', { phone: ntePhone }, 'nte-code', { silent: true })
        if (!result.ok) { setNteError(result.error || '验证码发送失败，请稍后再试。'); return }
        setNteInfo(result.message || '验证码已发送，请查看手机短信。')
      }

      async function submitNteLogin(event) {
        event.preventDefault()
        if (busyRef.current) return
        setNteError('')
        const result = await post('nte/login', { phone: ntePhone, code: nteCode }, 'nte-login', { silent: true })
        if (!result.ok) { setNteError(result.error || '登录失败，请稍后再试。'); return }
        setNteOpen(false)
        setNtePhone('')
        setNteCode('')
        setNteError('')
        setNteInfo('')
      }

      function cardLabel(game) {
        if (busy === `checkin:${game.id}`) return game.id === 'epic' ? '领取中…' : (game.status === 'signed' ? '补签中…' : '签到中…')
        if (busy === `refresh:${game.id}`) return '查询中…'
        if (busy === `save:${game.id}`) return '保存中…'
        if (busy === `remove:${game.id}`) return '移除中…'
        return ''
      }

      return h('div', { className: 'dc-page' },
        h('style', null, CSS),
        h('div', { className: 'dc-container' },
          h('header', { className: 'dc-header' },
            h('div', { className: 'dc-heading' },
              h('div', { className: 'dc-eyebrow' }, 'DAILY CHECK-IN', h('span', { className: 'dc-eyebrow-dot' }), '日常托管'),
              h('h1', null, '游戏日常签到'),
              h('p', null, '把每天重复的签到和每周免费游戏，收进一张清晰的清单。查看今天的状态，遗漏时再手动补上。'),
            ),
            h('div', { className: 'dc-today' },
              h('span', { className: 'dc-today-label' }, '今天'),
              h('strong', null, view.date || '—'),
              h('span', { className: 'dc-today-sub' }, '北京时间'),
            ),
          ),

          error
            ? h('div', { className: 'dc-alert', role: 'alert' },
                h('span', { className: 'dc-alert-mark' }, '!'),
                h('span', { className: 'dc-alert-text' }, error),
                h('button', { type: 'button', className: 'dc-alert-close', 'aria-label': '关闭提示', onClick: () => setError('') }, '×'),
              )
            : null,
          view.storageReady === false
            ? h('div', { className: 'dc-alert dc-alert-warn', role: 'status' },
                h('span', { className: 'dc-alert-mark' }, '!'),
                h('span', { className: 'dc-alert-text' }, '本地状态目录无法写入，签到仍可执行，但刷新页面后可能丢失历史结果。'),
              )
            : null,

          h('section', { className: 'dc-overview', 'aria-label': '今日进度概览' },
            h('div', { className: 'dc-overview-left' },
              h('div', { className: 'dc-overview-title' },
                h('span', null, '今日进度'),
                h('span', { className: 'dc-overview-count' }, signedCount, h('small', null, ` / ${configured.length}`)),
              ),
              h('div', { className: 'dc-progress', role: 'progressbar', 'aria-label': '已处理进度', 'aria-valuemin': 0, 'aria-valuemax': configured.length || 1, 'aria-valuenow': signedCount },
                h('span', { className: 'dc-progress-fill', style: { width: `${progress}%` } }),
              ),
              h('p', { className: 'dc-overview-hint' },
                configured.length === 0
                  ? '还没有配置账号。原神、绝区零和鸣潮可以一键打开官方登录窗口；异环支持手机号验证码登录；Epic 登录后即可领取每周免费游戏。'
                  : signedCount === configured.length
                    ? '已配置的项目今天都处理好了。'
                    : `还有 ${configured.length - signedCount} 个已配置的项目待处理。`,
              ),
            ),
            h('div', { className: 'dc-overview-actions' },
              h('button', {
                type: 'button', className: 'dc-btn', disabled: working || configured.length === 0,
                onClick: () => post('refresh', {}, 'refresh'),
              }, busy === 'refresh' ? '正在刷新…' : '刷新全部状态'),
              h('button', {
                type: 'button', className: 'dc-btn dc-btn-primary', disabled: working || configured.length === 0,
                onClick: () => post('checkin', {}, 'checkin'),
              }, busy === 'checkin' ? '正在依次处理…' : '全部处理'),
            ),
          ),

          h('section', { className: 'dc-prefs', 'aria-label': '自动处理设置' },
            h('div', { className: 'dc-pref' },
              h('div', { className: 'dc-pref-text' },
                h('div', { className: 'dc-pref-title' }, '每日自动处理'),
                h('p', null, `每天 ${view.autoTime}（北京时间）自动处理已配置的项目（包括领取 Epic 当周的免费游戏）；若当时 DSH 未运行，会在之后打开时补执行。`),
              ),
              h(Toggle, {
                checked: prefs.autoEnabled !== false, disabled: working, label: '每日自动处理',
                onChange: value => post('settings', { autoEnabled: value }, 'settings'),
              }),
            ),
            h('div', { className: 'dc-pref-divider' }),
            h('div', { className: 'dc-pref' },
              h('div', { className: 'dc-pref-text' },
                h('div', { className: 'dc-pref-title' }, '鸣潮 · 自动补签', h('span', { className: 'dc-cost-tag' }, '消耗金币')),
                h('p', null, '仅对鸣潮生效。默认关闭，不会替你花金币；开启后自动签到时一并补上可补的漏签。也可以随时在卡片里手动补签。'),
              ),
              h(Toggle, {
                checked: prefs.autoMakeup === true, disabled: working, label: '鸣潮自动补签',
                onChange: value => post('settings', { autoMakeup: value }, 'settings'),
              }),
            ),
          ),

          h('div', { className: 'dc-grid' },
            allGames.map(game => {
              const oauthOnly = game.id === 'epic'
              const state = (oauthOnly ? EPIC_STATUS : STATUS)[game.status] || STATUS.unknown
              const gameBusy = busy === `checkin:${game.id}` || busy === `refresh:${game.id}` || busy === `save:${game.id}` || busy === `remove:${game.id}`
              const label = cardLabel(game)
              const accentStyle = { '--dc-accent': game.accent }
              const editingThis = editing && editing.id === game.id
              const gameLogin = logins[game.id]
              const loginActive = Boolean(gameLogin && (gameLogin.status === 'starting' || gameLogin.status === 'waiting' || gameLogin.status === 'verifying'))
              const loginTone = gameLogin && gameLogin.status === 'saved' ? 'is-ok' : gameLogin && gameLogin.status === 'error' ? 'is-err' : 'is-active'
              const supportsAutoLogin = game.id === 'genshin' || game.id === 'zzz' || game.id === 'wuwa' || game.id === 'nte' || oauthOnly
              const loginButtonLabel = oauthOnly
                ? (game.configured ? '重新授权 Epic' : '登录 Epic')
                : game.id === 'nte'
                ? (game.configured ? '手机号重新获取' : '手机号登录获取')
                : (game.configured ? '浏览器重新登录' : '浏览器登录获取')
              return h('article', { key: game.id, className: 'dc-card' + (game.configured ? '' : ' is-empty'), style: accentStyle, 'aria-labelledby': `dc-title-${game.id}` },
                h('div', { className: 'dc-card-head' },
                  h('div', { className: 'dc-game' },
                    h('span', { className: 'dc-emblem', 'aria-hidden': true }, game.short),
                    h('div', null,
                      h('h2', { id: `dc-title-${game.id}` }, game.label),
                      h('span', { className: 'dc-game-kind' }, game.credentialLabel),
                    ),
                  ),
                  h('span', { className: `dc-status is-${state.tone}` },
                    h('span', { className: 'dc-status-dot', 'aria-hidden': true }),
                    state.label,
                  ),
                ),
                h('p', { className: 'dc-message' }, game.message),
                game.roles && (game.roles.length > 1 || (oauthOnly && game.roles.length > 0))
                  ? h('ul', { className: 'dc-roles', 'aria-label': oauthOnly ? '免费游戏领取状态' : '角色签到状态' },
                      game.roles.map((role, index) => h('li', { key: `${role.uid || index}` },
                        h('span', { className: 'dc-role-name' }, role.name || (oauthOnly ? '免费游戏' : '游戏角色')),
                        h('span', { className: 'dc-role-uid' }, role.uid ? `UID ${role.uid}` : ''),
                        h('span', { className: `dc-role-state ${role.signed === true ? 'is-ok' : role.signed === false ? 'is-warn' : 'is-idle'}` }, role.message || (role.signed === true ? (oauthOnly ? '已入库' : '已签到') : role.signed === false ? (oauthOnly ? '可领取' : '待签到') : '未知')),
                      )),
                    )
                  : null,
                game.checkedAt
                  ? h('div', { className: 'dc-meta' }, h('span', null, `今天 ${formatClock(game.checkedAt)} 更新`), game.roles && game.roles.length === 1 ? h('span', null, game.roles[0].uid ? `UID ${game.roles[0].uid}` : '') : null)
                  : null,

                gameLogin && gameLogin.status !== 'cancelled'
                  ? h('div', { className: `dc-login ${loginTone}`, role: 'status' },
                      h('div', { className: 'dc-login-main' },
                        h('span', { className: 'dc-login-dot', 'aria-hidden': true }),
                        h('span', { className: 'dc-login-text' }, gameLogin.message || '正在处理登录…'),
                      ),
                      loginActive
                        ? h('button', {
                            type: 'button', className: 'dc-btn dc-btn-small dc-login-cancel', disabled: working,
                            onClick: () => cancelLogin(game),
                          }, busy === `login-cancel:${game.id}` ? '正在取消…' : '取消登录')
                        : null,
                    )
                  : null,

                game.makeup && game.status === 'signed'
                  ? h('div', { className: 'dc-makeup' },
                      h('div', { className: 'dc-makeup-copy' },
                        h('strong', null, '有可以补签的漏签'),
                        h('span', null, `漏签 ${game.makeup.missing} 天，可补 ${game.makeup.times} 天，需 ${game.makeup.cost} 金币`),
                      ),
                      confirmMakeup === game.id
                        ? h('div', { className: 'dc-confirm' },
                            h('span', null, `确认消耗 ${game.makeup.cost} 金币补签 ${game.makeup.times} 天？`),
                            h('div', { className: 'dc-confirm-buttons' },
                              h('button', { type: 'button', className: 'dc-btn dc-btn-small dc-btn-primary', disabled: working, onClick: () => doMakeup(game) }, busy === `checkin:${game.id}` ? '补签中…' : '确认补签'),
                              h('button', { type: 'button', className: 'dc-btn dc-btn-small', disabled: working, onClick: () => setConfirmMakeup('') }, '取消'),
                            ),
                          )
                        : h('button', { type: 'button', className: 'dc-btn dc-btn-small', disabled: working, onClick: () => { setConfirmMakeup(game.id); setConfirmRemove('') } }, `补签 ${game.makeup.times} 天`),
                    )
                  : null,

                editingThis
                  ? h('form', { className: 'dc-editor', onSubmit: event => saveCredential(event, game) },
                      h('label', { className: 'dc-editor-label', htmlFor: `dc-secret-${game.id}` }, game.credentialLabel),
                      h('div', { className: 'dc-textarea-wrap' },
                        h('textarea', {
                          id: `dc-secret-${game.id}`, className: 'dc-textarea', rows: 4, spellCheck: false, autoComplete: 'off',
                          autoFocus: true, placeholder: `在这里粘贴${game.credentialLabel}…`,
                          value: editing.secret, disabled: working,
                          style: { WebkitTextSecurity: editing.show ? 'none' : 'disc' },
                          onChange: event => setEditing(current => current && current.id === game.id ? { ...current, secret: event.target.value } : current),
                        }),
                        h('button', { type: 'button', className: 'dc-reveal', disabled: working, onClick: () => setEditing(current => current ? { ...current, show: !current.show } : current) }, editing.show ? '隐藏' : '显示'),
                      ),
                      formError ? h('p', { className: 'dc-form-error', role: 'alert' }, formError) : null,
                      h('p', { className: 'dc-editor-help' }, game.help),
                      h('p', { className: 'dc-editor-privacy' }, '凭据只保存在本机 DSH 凭据库中，页面不会回显已保存的内容。保存后会立即尝试查询一次。'),
                      h('div', { className: 'dc-editor-actions' },
                        h('button', { type: 'submit', className: 'dc-btn dc-btn-primary', disabled: working || !editing.secret.trim() }, busy === `save:${game.id}` ? '保存中…' : '保存并查询'),
                        h('button', { type: 'button', className: 'dc-btn', disabled: working, onClick: closeEditor }, '取消'),
                      ),
                    )
                  : null,

                confirmRemove === game.id
                  ? h('div', { className: 'dc-remove-confirm', role: 'alertdialog', 'aria-label': `移除${game.label}凭据` },
                      h('span', null, oauthOnly ? '移除后将删除本机保存的 Epic 授权凭据，不再自动查询或领取免费游戏。' : `移除后不会再查询或签到「${game.label}」，已保存的凭据将被删除。`),
                      h('div', { className: 'dc-confirm-buttons' },
                        h('button', { type: 'button', className: 'dc-btn dc-btn-small dc-btn-danger', disabled: working, onClick: () => removeCredential(game) }, busy === `remove:${game.id}` ? '移除中…' : '确认移除'),
                        h('button', { type: 'button', className: 'dc-btn dc-btn-small', disabled: working, onClick: () => setConfirmRemove('') }, '取消'),
                      ),
                    )
                  : null,

                h('div', { className: 'dc-card-actions' },
                  game.configured && !editingThis
                    ? h(React.Fragment, null,
                        game.id !== 'yysls'
                          ? h('button', { type: 'button', className: 'dc-btn dc-btn-small', disabled: working || gameBusy, onClick: () => post('refresh', { games: [game.id] }, `refresh:${game.id}`) }, busy === `refresh:${game.id}` ? '查询中…' : '查询状态')
                          : null,
                        game.status !== 'signed'
                          ? h('button', { type: 'button', className: 'dc-btn dc-btn-small dc-btn-primary', disabled: working || gameBusy, onClick: () => post('checkin', { game: game.id }, `checkin:${game.id}`) }, busy === `checkin:${game.id}` ? '处理中…' : (oauthOnly ? '立即领取' : '立即签到'))
                          : null,
                        !editingThis && !oauthOnly
                          ? h('button', { type: 'button', className: 'dc-btn dc-btn-small dc-btn-quiet', disabled: working, onClick: () => openEditor(game) }, '更新凭据')
                          : null,
                        supportsAutoLogin
                          ? h('button', { type: 'button', className: 'dc-btn dc-btn-small dc-btn-quiet', disabled: working || loginActive, onClick: () => startLogin(game) }, loginActive ? '登录进行中…' : loginButtonLabel)
                          : null,
                        !editingThis && confirmRemove !== game.id
                          ? h('button', { type: 'button', className: 'dc-btn dc-btn-small dc-btn-quiet dc-btn-danger-text', disabled: working, onClick: () => { setConfirmRemove(game.id); setConfirmMakeup('') } }, '移除')
                          : null,
                      )
                    : null,
                  !game.configured && !editingThis
                    ? h(React.Fragment, null,
                        supportsAutoLogin
                          ? h('button', { type: 'button', className: 'dc-btn dc-btn-small dc-btn-primary', disabled: working || loginActive, onClick: () => startLogin(game) }, loginActive ? '登录进行中…' : loginButtonLabel)
                          : null,
                        !oauthOnly
                          ? h('button', {
                              type: 'button',
                              className: supportsAutoLogin ? 'dc-btn dc-btn-small dc-btn-quiet' : 'dc-btn dc-btn-small dc-btn-primary',
                              disabled: working, onClick: () => openEditor(game),
                            }, supportsAutoLogin ? '手动粘贴凭据' : '配置凭据')
                          : null,
                      )
                    : null,
                  game.link
                    ? h('a', { className: 'dc-manual-link', href: game.link, target: '_blank', rel: 'noopener noreferrer', title: game.linkLabel || '打开签到页面' },
                        h('span', null, game.id === 'wuwa' ? '打开库街区' : oauthOnly ? '打开 Epic 免费游戏页' : '手动打开签到页'),
                        h('span', { 'aria-hidden': true }, '↗'),
                      )
                    : null,
                  label && (gameBusy || busy === `save:${game.id}` || busy === `remove:${game.id}`)
                    ? h('span', { className: 'dc-sr-only', role: 'status' }, label)
                    : null,
                ),
              )
            }),
          ),

          h('footer', { className: 'dc-footer' },
            h('p', null, '原神、绝区零和鸣潮的浏览器登录使用系统默认浏览器的临时独立配置，关闭或完成后自动清理；Epic 使用系统默认浏览器进行官方授权。签到和领取请求由本机直接发往各游戏对应的官方或社区接口，接口可能随版本调整；遇到风控、验证码或活动变更时，请按提示手动处理。'),
            h('p', { className: 'dc-footer-meta' }, 'DeepSeek Harness 本地插件 · 凭据仅保存在本机'),
          ),
        ),
        nteOpen
          ? h('div', {
              className: 'dc-modal-backdrop',
              onMouseDown: event => { if (event.target === event.currentTarget) closeNteLogin() },
            },
              h('div', { className: 'dc-modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'dc-nte-title' },
                h('div', { className: 'dc-modal-head' },
                  h('div', null,
                    h('div', { className: 'dc-modal-eyebrow' }, '异环 · 塔吉多官方登录'),
                    h('h2', { id: 'dc-nte-title' }, '手机号验证码登录'),
                  ),
                  h('button', { type: 'button', className: 'dc-modal-close', 'aria-label': '关闭登录窗口', disabled: working, onClick: closeNteLogin }, '×'),
                ),
                h('p', { className: 'dc-modal-desc' }, '验证码由塔吉多官方登录服务发送到你的手机。登录成功后，插件只保存 refreshToken，并在需要时自动换取签到用的 accessToken；手机号和验证码不会保存在页面上。'),
                h('form', { className: 'dc-nte-form', onSubmit: submitNteLogin },
                  h('label', { className: 'dc-editor-label', htmlFor: 'dc-nte-phone' }, '手机号'),
                  h('div', { className: 'dc-nte-phone-row' },
                    h('input', {
                      id: 'dc-nte-phone', className: 'dc-input', type: 'tel', inputMode: 'numeric', autoComplete: 'tel',
                      maxLength: 11, placeholder: '11 位手机号', autoFocus: true, value: ntePhone, disabled: working,
                      onChange: event => setNtePhone(event.target.value.replace(/\D/g, '').slice(0, 11)),
                    }),
                    h('button', {
                      type: 'button', className: 'dc-btn dc-btn-small', disabled: working || !/^1[3-9]\d{9}$/.test(ntePhone),
                      onClick: sendNteCode,
                    }, busy === 'nte-code' ? '发送中…' : '获取验证码'),
                  ),
                  h('label', { className: 'dc-editor-label dc-nte-code-label', htmlFor: 'dc-nte-code' }, '短信验证码'),
                  h('input', {
                    id: 'dc-nte-code', className: 'dc-input', type: 'text', inputMode: 'numeric', autoComplete: 'one-time-code',
                    maxLength: 8, placeholder: '填写短信中的数字验证码', value: nteCode, disabled: working,
                    onChange: event => setNteCode(event.target.value.replace(/\D/g, '').slice(0, 8)),
                  }),
                  nteInfo ? h('p', { className: 'dc-modal-info', role: 'status' }, nteInfo) : null,
                  nteError ? h('p', { className: 'dc-form-error', role: 'alert' }, nteError) : null,
                  h('p', { className: 'dc-editor-privacy' }, '登录会话由塔吉多官方服务处理。若长时间收不到验证码，请检查手机号后 60 秒再重试。'),
                  h('div', { className: 'dc-modal-actions' },
                    h('button', { type: 'submit', className: 'dc-btn dc-btn-primary', disabled: working || !/^1[3-9]\d{9}$/.test(ntePhone) || !nteCode }, busy === 'nte-login' ? '正在登录…' : '登录并保存凭据'),
                    h('button', { type: 'button', className: 'dc-btn', disabled: working, onClick: closeNteLogin }, '取消'),
                  ),
                ),
              ),
            )
          : null,
      )
    }

    const CSS = `
      .dc-page { height: 100%; min-height: 0; width: 100%; overflow-y: auto; box-sizing: border-box; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base); font-family: inherit; -webkit-font-smoothing: antialiased; }
      .dc-page *, .dc-page *::before, .dc-page *::after { box-sizing: border-box; }
      .dc-page button, .dc-page textarea, .dc-page input { font-family: inherit; }
      .dc-container { width: 100%; max-width: 1120px; margin: 0 auto; padding: 30px 28px 52px; }
      .dc-header { display: flex; align-items: flex-end; justify-content: space-between; gap: 22px; margin-bottom: 22px; }
      .dc-heading { min-width: 0; }
      .dc-eyebrow { display: flex; align-items: center; gap: 8px; color: var(--dsw-alias-label-secondary); font-size: 11px; font-weight: 700; letter-spacing: .15em; }
      .dc-eyebrow-dot { width: 3px; height: 3px; border-radius: 50%; background: currentColor; opacity: .65; }
      .dc-header h1 { margin: 9px 0 8px; font-size: clamp(28px, 4vw, 38px); font-weight: 780; letter-spacing: -.035em; line-height: 1.12; }
      .dc-header p { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 14px; line-height: 1.65; max-width: 620px; }
      .dc-today { flex: none; display: flex; flex-direction: column; align-items: flex-end; gap: 2px; padding: 10px 0 3px 22px; border-left: 1px solid var(--dsw-alias-border-l1); }
      .dc-today-label { color: var(--dsw-alias-label-secondary); font-size: 11px; letter-spacing: .14em; }
      .dc-today strong { font-size: 16px; font-variant-numeric: tabular-nums; letter-spacing: -.01em; }
      .dc-today-sub { color: var(--dsw-alias-label-secondary); font-size: 11px; }
      .dc-alert { display: flex; align-items: flex-start; gap: 9px; padding: 11px 13px; margin-bottom: 14px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 42%, var(--dsw-alias-border-l1)); border-radius: 12px; background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, var(--dsw-alias-bg-layer-1)); font-size: 13px; line-height: 1.55; }
      .dc-alert-warn { border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 42%, var(--dsw-alias-border-l1)); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 7%, var(--dsw-alias-bg-layer-1)); }
      .dc-alert-mark { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; margin-top: 2px; border-radius: 50%; background: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-bg-base); font-size: 12px; font-weight: 800; }
      .dc-alert-warn .dc-alert-mark { background: var(--dsw-alias-state-warn-primary); }
      .dc-alert-text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
      .dc-alert-close { flex: none; border: 0; padding: 0 3px; background: transparent; color: var(--dsw-alias-label-secondary); font-size: 19px; line-height: 1.1; cursor: pointer; border-radius: 5px; }
      .dc-alert-close:hover { color: var(--dsw-alias-label-primary); }
      .dc-overview { display: flex; align-items: center; justify-content: space-between; gap: 22px; padding: 18px 20px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 17px; background: var(--dsw-alias-bg-layer-1); }
      .dc-overview-left { flex: 1; min-width: 0; max-width: 650px; }
      .dc-overview-title { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; font-size: 13px; font-weight: 700; }
      .dc-overview-count { font-size: 14px; font-variant-numeric: tabular-nums; }
      .dc-overview-count small { color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 500; }
      .dc-progress { height: 7px; margin-top: 9px; overflow: hidden; border-radius: 999px; background: var(--dsw-alias-bg-layer-2); }
      .dc-progress-fill { display: block; height: 100%; border-radius: inherit; background: linear-gradient(90deg, var(--dsw-alias-state-success-primary), color-mix(in srgb, var(--dsw-alias-state-success-primary) 62%, #6adfb4)); transition: width .35s ease; }
      .dc-overview-hint { margin: 9px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
      .dc-overview-actions { flex: none; display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
      .dc-btn { display: inline-flex; align-items: center; justify-content: center; gap: 5px; min-height: 36px; padding: 7px 14px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 9px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: 13px; font-weight: 620; line-height: 1.25; white-space: nowrap; cursor: pointer; transition: background .15s ease, border-color .15s ease, opacity .15s ease; }
      .dc-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-1); border-color: var(--dsw-alias-border-l2); }
      .dc-btn:focus-visible, .dc-switch:focus-visible, .dc-manual-link:focus-visible, .dc-reveal:focus-visible, .dc-alert-close:focus-visible, .dc-textarea:focus-visible, .dc-input:focus-visible, .dc-modal-close:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
      .dc-btn:disabled { cursor: not-allowed; opacity: .48; }
      .dc-btn-primary { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 70%, var(--dsw-alias-border-l1)); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 13%, var(--dsw-alias-bg-layer-1)); color: var(--dsw-alias-brand-primary); }
      .dc-btn-primary:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 21%, var(--dsw-alias-bg-layer-1)); border-color: var(--dsw-alias-brand-primary); }
      .dc-btn-small { min-height: 31px; padding: 5px 10px; border-radius: 8px; font-size: 12px; }
      .dc-btn-quiet { background: transparent; color: var(--dsw-alias-label-secondary); }
      .dc-btn-quiet:hover:not(:disabled) { color: var(--dsw-alias-label-primary); }
      .dc-btn-danger-text:hover:not(:disabled) { color: var(--dsw-alias-state-error-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 42%, var(--dsw-alias-border-l1)); }
      .dc-btn-danger { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-border-l1)); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, var(--dsw-alias-bg-layer-1)); color: var(--dsw-alias-state-error-primary); }
      .dc-prefs { margin: 12px 0 20px; padding: 4px 18px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 15px; background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 58%, transparent); }
      .dc-pref { display: flex; align-items: center; justify-content: space-between; gap: 20px; padding: 13px 0; }
      .dc-pref + .dc-pref { border-top: 0; }
      .dc-pref-divider { height: 1px; background: var(--dsw-alias-border-l1); opacity: .75; }
      .dc-pref-text { min-width: 0; }
      .dc-pref-title { display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 680; line-height: 1.4; }
      .dc-pref-text p { margin: 4px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.55; max-width: 790px; }
      .dc-cost-tag { padding: 1px 7px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 35%, var(--dsw-alias-border-l1)); border-radius: 999px; color: var(--dsw-alias-state-warn-primary); font-size: 10px; font-weight: 600; line-height: 1.55; }
      .dc-switch { position: relative; flex: none; width: 38px; height: 22px; padding: 0; border: 1px solid var(--dsw-alias-border-l2); border-radius: 999px; background: var(--dsw-alias-bg-layer-2); cursor: pointer; transition: background .18s ease, border-color .18s ease; }
      .dc-switch:disabled { cursor: not-allowed; opacity: .5; }
      .dc-switch-knob { position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: var(--dsw-alias-label-secondary); transition: transform .18s ease, background .18s ease; }
      .dc-switch.is-on { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 22%, transparent); border-color: var(--dsw-alias-brand-primary); }
      .dc-switch.is-on .dc-switch-knob { transform: translateX(16px); background: var(--dsw-alias-brand-primary); }
      .dc-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 15px; align-items: start; }
      .dc-card { --dc-accent: var(--dsw-alias-brand-primary); position: relative; min-width: 0; padding: 18px 19px 16px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 17px; background: var(--dsw-alias-bg-layer-1); overflow: hidden; }
      .dc-card::before { content: ''; position: absolute; inset: 0 0 auto 0; height: 2px; background: linear-gradient(90deg, var(--dc-accent), transparent 55%); opacity: .8; }
      .dc-card.is-empty { background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 66%, transparent); border-style: dashed; }
      .dc-card.is-empty::before { opacity: .35; }
      .dc-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
      .dc-game { display: flex; align-items: center; gap: 11px; min-width: 0; }
      .dc-emblem { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 39px; height: 39px; border: 1px solid color-mix(in srgb, var(--dc-accent) 32%, transparent); border-radius: 12px; background: color-mix(in srgb, var(--dc-accent) 12%, var(--dsw-alias-bg-layer-2)); color: var(--dc-accent); font-size: 17px; font-weight: 760; line-height: 1; }
      .dc-game h2 { margin: 0; font-size: 17px; font-weight: 730; letter-spacing: -.015em; line-height: 1.3; }
      .dc-game-kind { display: block; margin-top: 3px; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.4; }
      .dc-status { flex: none; display: inline-flex; align-items: center; gap: 5px; padding: 3px 8px; border: 1px solid transparent; border-radius: 999px; font-size: 11px; font-weight: 650; line-height: 1.5; white-space: nowrap; }
      .dc-status-dot { width: 5px; height: 5px; border-radius: 50%; background: currentColor; }
      .dc-status.is-ok { color: var(--dsw-alias-state-success-primary); background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 24%, transparent); }
      .dc-status.is-warn { color: var(--dsw-alias-state-warn-primary); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 9%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 25%, transparent); }
      .dc-status.is-err { color: var(--dsw-alias-state-error-primary); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 9%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 25%, transparent); }
      .dc-status.is-idle { color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-2); border-color: var(--dsw-alias-border-l1); }
      .dc-message { margin: 14px 0 0; min-height: 22px; font-size: 13px; line-height: 1.62; overflow-wrap: anywhere; }
      .dc-roles { list-style: none; margin: 11px 0 0; padding: 0; border-top: 1px solid var(--dsw-alias-border-l1); }
      .dc-roles li { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 8px; padding: 8px 0; border-bottom: 1px solid color-mix(in srgb, var(--dsw-alias-border-l1) 60%, transparent); font-size: 12px; line-height: 1.5; }
      .dc-roles li:last-child { border-bottom: 0; padding-bottom: 2px; }
      .dc-role-name { font-weight: 640; }
      .dc-role-uid { color: var(--dsw-alias-label-secondary); font-size: 11px; font-variant-numeric: tabular-nums; }
      .dc-role-state { flex-basis: 100%; color: var(--dsw-alias-label-secondary); font-size: 11px; overflow-wrap: anywhere; }
      .dc-role-state.is-ok { color: var(--dsw-alias-state-success-primary); }
      .dc-role-state.is-warn { color: var(--dsw-alias-state-warn-primary); }
      .dc-meta { display: flex; flex-wrap: wrap; gap: 4px 10px; margin-top: 8px; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.45; font-variant-numeric: tabular-nums; }
      .dc-makeup { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 9px 12px; margin-top: 13px; padding: 10px 12px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 28%, var(--dsw-alias-border-l1)); border-radius: 11px; background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 6%, transparent); }
      .dc-makeup-copy { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
      .dc-makeup-copy strong { font-size: 12px; font-weight: 680; }
      .dc-makeup-copy span { color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.45; }
      .dc-login { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; margin-top: 12px; padding: 9px 11px; border: 1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 28%, var(--dsw-alias-border-l1)); border-radius: 11px; background: color-mix(in srgb, var(--dsw-alias-brand-primary) 6%, transparent); font-size: 12px; line-height: 1.5; }
      .dc-login.is-ok { border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 28%, var(--dsw-alias-border-l1)); background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 6%, transparent); }
      .dc-login.is-err { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 32%, var(--dsw-alias-border-l1)); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 6%, transparent); }
      .dc-login-main { display: flex; align-items: flex-start; gap: 7px; min-width: 0; flex: 1; }
      .dc-login-dot { flex: none; width: 6px; height: 6px; margin-top: 6px; border-radius: 50%; background: var(--dsw-alias-brand-primary); }
      .dc-login.is-ok .dc-login-dot { background: var(--dsw-alias-state-success-primary); }
      .dc-login.is-err .dc-login-dot { background: var(--dsw-alias-state-error-primary); }
      .dc-login-text { min-width: 0; overflow-wrap: anywhere; }
      .dc-login-cancel { flex: none; }
      .dc-confirm, .dc-remove-confirm { display: flex; flex-direction: column; gap: 8px; width: 100%; font-size: 12px; line-height: 1.5; }
      .dc-remove-confirm { margin-top: 12px; padding: 10px 12px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 32%, var(--dsw-alias-border-l1)); border-radius: 11px; background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 6%, transparent); }
      .dc-confirm-buttons { display: flex; flex-wrap: wrap; gap: 7px; }
      .dc-editor { margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--dsw-alias-border-l1); }
      .dc-editor-label { display: block; margin-bottom: 6px; font-size: 12px; font-weight: 680; }
      .dc-textarea-wrap { position: relative; }
      .dc-textarea { display: block; width: 100%; min-height: 86px; resize: vertical; padding: 9px 50px 9px 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 9px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 1.55; word-break: break-all; }
      .dc-textarea::placeholder { color: var(--dsw-alias-label-secondary); opacity: .8; }
      .dc-reveal { position: absolute; top: 6px; right: 6px; padding: 3px 7px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.4; cursor: pointer; }
      .dc-editor-help { margin: 9px 0 0; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.62; overflow-wrap: anywhere; }
      .dc-editor-privacy { margin: 5px 0 0; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.55; opacity: .85; }
      .dc-form-error { margin: 8px 0 0; color: var(--dsw-alias-state-error-primary); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
      .dc-editor-actions { display: flex; flex-wrap: wrap; gap: 7px; margin-top: 11px; }
      .dc-card-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 14px; }
      .dc-manual-link { display: inline-flex; align-items: center; gap: 3px; margin-left: auto; padding: 4px 2px; color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 550; line-height: 1.5; text-decoration: none; border-radius: 5px; white-space: nowrap; }
      .dc-manual-link:hover { color: var(--dc-accent); text-decoration: underline; text-underline-offset: 3px; }
      .dc-modal-backdrop { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; padding: 20px; background: rgba(12, 14, 20, .48); backdrop-filter: blur(3px); }
      .dc-modal { width: min(100%, 470px); max-height: 92vh; overflow-y: auto; padding: 22px 22px 19px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 18px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); box-shadow: 0 24px 70px rgba(0, 0, 0, .28); }
      .dc-modal-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; }
      .dc-modal-eyebrow { color: var(--dsw-alias-label-secondary); font-size: 11px; font-weight: 650; letter-spacing: .08em; }
      .dc-modal h2 { margin: 6px 0 0; font-size: 20px; font-weight: 740; letter-spacing: -.02em; }
      .dc-modal-close { flex: none; padding: 0 3px; border: 0; border-radius: 6px; background: transparent; color: var(--dsw-alias-label-secondary); font-size: 22px; line-height: 1.1; cursor: pointer; }
      .dc-modal-close:hover:not(:disabled) { color: var(--dsw-alias-label-primary); }
      .dc-modal-close:disabled { cursor: not-allowed; opacity: .45; }
      .dc-modal-desc { margin: 12px 0 15px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.68; overflow-wrap: anywhere; }
      .dc-input { display: block; width: 100%; min-height: 38px; padding: 8px 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 9px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 1.4; }
      .dc-input::placeholder { color: var(--dsw-alias-label-secondary); opacity: .75; }
      .dc-input:disabled { opacity: .55; }
      .dc-nte-phone-row { display: flex; align-items: stretch; gap: 8px; }
      .dc-nte-phone-row .dc-input { flex: 1; min-width: 0; }
      .dc-nte-phone-row .dc-btn { flex: none; min-height: 38px; }
      .dc-nte-code-label { margin-top: 12px; }
      .dc-modal-info { margin: 10px 0 0; padding: 8px 10px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-success-primary) 25%, var(--dsw-alias-border-l1)); border-radius: 9px; background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 7%, transparent); color: var(--dsw-alias-state-success-primary); font-size: 12px; line-height: 1.55; overflow-wrap: anywhere; }
      .dc-modal .dc-form-error { margin-top: 9px; }
      .dc-modal-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
      .dc-footer { margin-top: 25px; padding-top: 15px; border-top: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.65; }
      .dc-footer p { margin: 0; max-width: 820px; }
      .dc-footer-meta { margin-top: 4px !important; opacity: .75; letter-spacing: .01em; }
      .dc-loading, .dc-fatal { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; min-height: 55vh; padding: 24px; color: var(--dsw-alias-label-secondary); font-size: 13px; text-align: center; }
      .dc-fatal h1 { margin: 0; color: var(--dsw-alias-label-primary); font-size: 25px; }
      .dc-fatal p { margin: 0; max-width: 480px; line-height: 1.6; }
      .dc-spinner { width: 24px; height: 24px; border: 2px solid var(--dsw-alias-border-l1); border-top-color: var(--dsw-alias-brand-primary); border-radius: 50%; animation: dc-spin .85s linear infinite; }
      .dc-sr-only { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
      @keyframes dc-spin { to { transform: rotate(360deg); } }
      @media (prefers-reduced-motion: reduce) { .dc-spinner { animation-duration: 2.4s; } .dc-progress-fill, .dc-switch, .dc-switch-knob { transition: none; } }
      @media (max-width: 760px) {
        .dc-container { padding: 22px 16px 40px; }
        .dc-header { align-items: flex-start; }
        .dc-today { display: none; }
        .dc-overview { align-items: flex-start; flex-direction: column; gap: 14px; }
        .dc-overview-left { width: 100%; max-width: none; }
        .dc-overview-actions { width: 100%; justify-content: flex-start; }
        .dc-grid { grid-template-columns: minmax(0, 1fr); }
        .dc-pref { gap: 12px; }
      }
      @media (max-width: 420px) {
        .dc-container { padding-left: 12px; padding-right: 12px; }
        .dc-card { padding: 16px 14px 14px; }
        .dc-prefs { padding-left: 13px; padding-right: 13px; }
        .dc-btn { padding-left: 11px; padding-right: 11px; }
      }
    `

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const ZH = { 'nav.label': '游戏签到' }
        const EN = { 'nav.label': 'Check-in' }
        ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }))
        const t = ctx.locale.bind(NS)
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main', key: PANEL_ID, locale: NS,
        }, CheckinPage))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: PANEL_ID, order: 30, locale: NS,
          label: () => t('nav.label'),
        }, NavIcon))
      },
    }
  },
})
