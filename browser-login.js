/**
 * 在系统默认浏览器的临时独立配置里完成米游社 / 库街区登录，并在本机验证登录结果。
 *
 * Firefox 使用 WebDriver BiDi，Chromium 内核浏览器使用 CDP。调试服务只监听
 * 127.0.0.1 的随机端口。捕获到的 Cookie / auth_token 直接交给 onCapture 验证并
 * 存入 DSH credentials，既不经过前端，也不写入日志或临时文件。关闭窗口、取消或
 * 完成登录后，临时浏览器配置会被删除。
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const TARGETS = {
  genshin: { url: 'https://www.miyoushe.com/ys/', source: 'miyoushe', label: '米游社 · 原神', cookieLabel: '米游社 Cookie' },
  zzz: { url: 'https://www.miyoushe.com/zzz/', source: 'miyoushe', label: '米游社 · 绝区零', cookieLabel: '米游社 Cookie' },
  wuwa: { url: 'https://www.kurobbs.com/', source: 'kuro', label: '库街区', cookieLabel: '库街区 auth_token' },
}
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000
const FIREFOX_TEMP_PREFS = [
  'user_pref("browser.shell.checkDefaultBrowser", false);',
  'user_pref("browser.aboutwelcome.enabled", false);',
  'user_pref("browser.startup.page", 0);',
  'user_pref("browser.startup.homepage_override.mstone", "ignore");',
  'user_pref("datareporting.policy.dataSubmissionPolicyBypassNotification", true);',
  'user_pref("toolkit.telemetry.reportingpolicy.firstRun", false);',
  'user_pref("browser.sessionstore.resume_from_crash", false);',
].join('\n') + '\n'
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function failure (message, status = 400, code = 'login-unavailable') {
  const error = new Error(message)
  error.status = status
  error.code = code
  return error
}

export function parseBrowserCommand (command) {
  const value = String(command || '').trim()
  if (!value) return ''
  const quoted = value.match(/^\s*"([^"]+)"/)
  if (quoted) return quoted[1]
  const bare = value.match(/^\s*(.+?\.exe)(?=\s|$)/i)
  return bare ? bare[1] : ''
}

export function browserEngine (executable) {
  return /(?:^|[\\/])firefox(?:\.exe)?$/i.test(String(executable || '')) ? 'firefox' : 'chromium'
}

function browserName (executable) {
  const base = String(executable || '').split(/[\\/]/).pop().toLowerCase()
  if (base === 'firefox.exe' || base === 'firefox') return 'Firefox'
  if (base === 'msedge.exe' || base === 'msedge') return 'Microsoft Edge'
  if (base === 'chrome.exe' || base === 'chrome') return 'Google Chrome'
  return base.replace(/\.exe$/, '') || '默认浏览器'
}

function windowsRegistryValue (key, valueName) {
  if (process.platform !== 'win32') return ''
  const args = ['query', key, valueName ? '/v' : '/ve']
  if (valueName) args.push(valueName)
  try {
    const result = spawnSync('reg.exe', args, { encoding: 'utf8', windowsHide: true, timeout: 4000 })
    if (result.status !== 0) return ''
    const line = String(result.stdout || '').split(/\r?\n/).find(item => /REG_(?:EXPAND_)?SZ/.test(item))
    const match = line?.match(/REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/)
    return match ? match[1].trim() : ''
  } catch {
    return ''
  }
}

/** 读取 Windows「默认应用」中 https（回退 http）的关联命令，返回可执行文件路径。 */
export function defaultBrowserExecutable () {
  if (process.platform !== 'win32') return ''
  const assoc = 'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations'
  const progId = windowsRegistryValue(`${assoc}\\https\\UserChoice`, 'ProgId') ||
    windowsRegistryValue(`${assoc}\\http\\UserChoice`, 'ProgId')
  if (!progId || !/^[A-Za-z0-9_.-]+$/.test(progId)) return ''
  const command = windowsRegistryValue(`HKCR\\${progId}\\shell\\open\\command`, '')
  const executable = parseBrowserCommand(command)
  return executable && existsSync(executable) ? executable : ''
}

/** 解析本次登录要用的浏览器；DSH_DAILY_CHECKIN_BROWSER 可覆盖系统默认值，便于测试。 */
export function resolveLoginBrowser () {
  const custom = String(process.env.DSH_DAILY_CHECKIN_BROWSER || '').trim().replace(/^["']|["']$/g, '')
  const executable = custom && existsSync(custom) ? custom : defaultBrowserExecutable()
  if (!executable) return null
  return { path: executable, engine: browserEngine(executable), name: browserName(executable) }
}

export function supportedLoginGame (gameId) {
  return typeof gameId === 'string' && Object.hasOwn(TARGETS, gameId)
}

export class BrowserLoginManager {
  constructor ({ onCapture, timeoutMs = LOGIN_TIMEOUT_MS } = {}) {
    if (typeof onCapture !== 'function') throw new TypeError('onCapture is required')
    this.onCapture = onCapture
    this.timeoutMs = timeoutMs
    this.sessions = new Map()
    this.current = null
    this.disposed = false
  }

  status () {
    const result = {}
    for (const [gameId, session] of this.sessions) {
      result[gameId] = {
        status: session.status,
        message: session.message,
        startedAt: session.startedAt,
        updatedAt: session.updatedAt,
      }
    }
    return result
  }

  async start (gameId) {
    if (this.disposed) throw failure('插件正在关闭，请稍后再试', 503)
    const target = TARGETS[gameId]
    if (!target) throw failure('这个游戏暂不支持浏览器登录，请使用手动粘贴凭据', 400, 'login-unsupported')
    if (this.current) {
      const previous = this.current
      previous.cancelled = true
      this._finish(previous, 'cancelled', '已取消上一次登录。')
    }
    const browser = resolveLoginBrowser()
    const session = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      gameId, target, browser: browser?.path || '', browserName: browser?.name || '', engine: browser?.engine || '',
      status: 'starting', message: '正在打开默认浏览器…',
      startedAt: Date.now(), updatedAt: Date.now(),
      profile: '', child: null, ws: null, pending: new Map(), nextId: 1,
      pageSessions: new Map(), bidiContext: '', pollTimer: null, timeoutTimer: null,
      connected: false, closed: false, cancelled: false, validating: false,
      lastCandidate: '', lastAttemptAt: 0, nextPollAt: 0,
    }
    this.sessions.set(gameId, session)
    this.current = session
    if (!browser) {
      const message = '未找到系统默认浏览器。请先在 Windows「默认应用」中设置一个浏览器，或手动粘贴凭据。'
      this._finish(session, 'error', message)
      throw failure(message, 503)
    }
    try {
      session.profile = mkdtempSync(join(tmpdir(), 'dsh-daily-checkin-login-'))
      if (session.engine === 'firefox') await this._launchFirefox(session)
      else await this._launchChromium(session)
      if (session.closed) throw failure(session.message || '登录窗口已关闭', 503)
      session.connected = true
      this._set(session, 'waiting', `已在默认浏览器（${session.browserName}）中打开${target.label}登录页；请完成登录，成功后会在这里自动提示。`)
      session.pollTimer = setInterval(() => { this._poll(session).catch(() => {}) }, 900)
      session.pollTimer.unref?.()
      session.timeoutTimer = setTimeout(() => {
        if (!session.closed) this._finish(session, 'error', '登录等待超时，请重新打开登录窗口。')
      }, this.timeoutMs)
      session.timeoutTimer.unref?.()
      setTimeout(() => { this._poll(session).catch(() => {}) }, 500).unref?.()
      return this._public(session)
    } catch (error) {
      if (!session.closed) this._finish(session, 'error', error?.message || '登录窗口启动失败')
      throw failure(error?.message || '登录窗口启动失败', 503)
    }
  }

  async _connectWebSocket (session, url) {
    const ws = new WebSocket(url)
    session.ws = ws
    ws.addEventListener('message', event => this._onMessage(session, event))
    ws.addEventListener('close', () => this._wsClosed(session))
    ws.addEventListener('error', () => {})
    await new Promise((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        reject(new Error('连接浏览器调试端口超时，请重试。'))
      }, 8000)
      ws.addEventListener('open', () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve()
      }, { once: true })
      ws.addEventListener('error', () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(new Error('无法连接浏览器调试端口，请重试。'))
      }, { once: true })
    })
  }

  async _launchChromium (session) {
    const args = [
      `--user-data-dir=${session.profile}`,
      '--remote-debugging-port=0', '--remote-allow-origins=*',
      '--no-first-run', '--no-default-browser-check', '--disable-background-mode',
      '--window-size=1280,900', '--new-window', session.target.url,
    ]
    const child = spawn(session.browser, args, { stdio: 'ignore', windowsHide: false })
    session.child = child
    child.once('error', error => {
      this._browserGone(session, `无法启动默认浏览器（${session.browserName}）：${error?.message || '未知错误'}`)
    })
    // Windows 的 msedge.exe 启动器可能在约 30ms 后退出，但真正的浏览器窗口仍在运行。
    // 因此不能用子进程 exit 判断窗口关闭；以调试 WebSocket 的 close 事件为准。

    const portFile = join(session.profile, 'DevToolsActivePort')
    let lines = null
    const waitUntil = Date.now() + 15_000
    while (Date.now() < waitUntil && !session.closed) {
      if (existsSync(portFile)) {
        try {
          const candidate = readFileSync(portFile, 'utf8').split(/\r?\n/).map(line => line.trim()).filter(Boolean)
          if (candidate[0] && /^\d+$/.test(candidate[0])) { lines = candidate; break }
        } catch {}
      }
      await sleep(100)
    }
    if (session.closed) throw failure(session.message || '登录窗口启动失败', 503)
    if (!lines) throw new Error('默认浏览器没有准备好调试端口，请关闭其他浏览器窗口后重试。')
    const wsPath = lines[1] || `/devtools/browser/${lines.slice(1).join('/')}`
    await this._connectWebSocket(session, `ws://127.0.0.1:${lines[0]}${wsPath}`)
  }

  async _launchFirefox (session) {
    try {
      writeFileSync(join(session.profile, 'user.js'), FIREFOX_TEMP_PREFS, { flag: 'wx' })
    } catch {}
    const args = [
      '--profile', session.profile, '--no-remote',
      '--remote-debugging-port', '0', '--new-window', session.target.url,
    ]
    const child = spawn(session.browser, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false })
    session.child = child
    let output = ''
    const remember = chunk => { output = (output + chunk.toString('utf8')).slice(-16000) }
    child.stdout?.on('data', remember)
    child.stderr?.on('data', remember)
    child.once('error', error => {
      this._browserGone(session, `无法启动默认浏览器（${session.browserName}）：${error?.message || '未知错误'}`)
    })
    let websocket = ''
    const waitUntil = Date.now() + 15_000
    while (Date.now() < waitUntil && !session.closed) {
      const found = output.match(/WebDriver BiDi listening on (ws:\/\/[^\s]+)/)
      if (found) { websocket = found[1]; break }
      await sleep(100)
    }
    if (session.closed) throw failure(session.message || '登录窗口启动失败', 503)
    if (!websocket) throw new Error('默认浏览器（Firefox）没有准备好登录窗口，请稍后重试或手动粘贴凭据。')
    await this._connectWebSocket(session, `${websocket.replace(/\/+$/, '')}/session`)
    if (session.closed) throw failure(session.message || '登录窗口已关闭', 503)
    const created = await this._call(session, 'session.new', { capabilities: {} }, undefined, 10000)
    if (!created || !created.sessionId) throw new Error('默认浏览器（Firefox）没有接受本地登录会话。')
    const contexts = await this._bidiContexts(session)
    const targetOrigin = new URL(session.target.url).origin
    const context = contexts.find(item => {
      try { return new URL(item.url).origin === targetOrigin } catch { return false }
    }) || contexts.find(item => item.url && item.url !== 'about:blank') || contexts[0]
    if (!context) throw new Error('默认浏览器没有打开可用的登录窗口。')
    session.bidiContext = context.context
    await this._call(session, 'browsingContext.navigate', {
      context: context.context, url: session.target.url, wait: 'none',
    }, undefined, 10000)
  }

  cancel (gameId) {
    const session = this.sessions.get(gameId)
    if (!session || session.closed) return false
    session.cancelled = true
    this._finish(session, 'cancelled', '已取消登录。')
    return true
  }

  dispose () {
    this.disposed = true
    for (const session of this.sessions.values()) {
      if (!session.closed) {
        session.cancelled = true
        this._finish(session, 'cancelled', '已取消登录。')
      }
    }
  }

  _public (session) {
    return { game: session.gameId, status: session.status, message: session.message }
  }

  _set (session, status, message) {
    session.status = status
    session.message = message
    session.updatedAt = Date.now()
  }

  _wsClosed (session) {
    this._rejectPending(session, new Error('浏览器调试连接已关闭'))
    if (session.closed) return
    this._finish(session, session.cancelled ? 'cancelled' : 'error', '登录窗口已关闭，未捕获到凭据。')
  }

  _browserGone (session, message) {
    if (session.closed) return
    this._rejectPending(session, new Error('浏览器已关闭'))
    this._finish(session, session.cancelled ? 'cancelled' : 'error', message)
  }

  _rejectPending (session, error) {
    for (const [id, entry] of session.pending) {
      clearTimeout(entry.timer)
      entry.reject(error)
      session.pending.delete(id)
    }
  }

  _finish (session, status, message) {
    if (session.closed) return
    session.closed = true
    this._set(session, status, message)
    if (this.current === session) this.current = null
    if (session.pollTimer) clearInterval(session.pollTimer)
    if (session.timeoutTimer) clearTimeout(session.timeoutTimer)
    this._rejectPending(session, new Error('登录会话已结束'))
    const ws = session.ws
    if (ws && ws.readyState === 1) {
      // 先让浏览器自己关闭，避免启动器已退出后留下孤儿进程。
      const closeMethod = session.engine === 'firefox' ? 'browser.close' : 'Browser.close'
      try { ws.send(JSON.stringify({ id: session.nextId++, method: closeMethod })) } catch {}
      const closeTimer = setTimeout(() => { try { if (ws.readyState <= 1) ws.close() } catch {} }, 1200)
      closeTimer.unref?.()
    } else {
      try { if (ws) ws.close() } catch {}
    }
    const profile = session.profile
    if (profile) this._scheduleProfileCleanup(profile)
  }

  _scheduleProfileCleanup (profile) {
    let finished = false
    const remove = () => {
      if (finished) return
      finished = true
      try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 220 }) } catch {}
    }
    if (process.platform === 'win32') {
      // 浏览器启动器可能先退出，所以用唯一临时 profile 路径匹配真正的浏览器进程并结束它。
      const script = [
        "$ErrorActionPreference='SilentlyContinue'",
        'Get-CimInstance Win32_Process -Filter "Name=\'msedge.exe\' OR Name=\'chrome.exe\' OR Name=\'firefox.exe\'" | Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($env:DSH_CHECKIN_LOGIN_PROFILE, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }',
      ].join('; ')
      let killer
      try {
        killer = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
          stdio: 'ignore', windowsHide: true, env: { ...process.env, DSH_CHECKIN_LOGIN_PROFILE: profile },
        })
      } catch {
        killer = null
      }
      if (killer) {
        killer.once('error', () => { setTimeout(remove, 2400).unref?.() })
        killer.once('exit', () => {
          const timer = setTimeout(remove, 600)
          timer.unref?.()
        })
      }
      const guard = setTimeout(() => {
        try { if (killer && killer.exitCode === null) killer.kill() } catch {}
        remove()
      }, 6000)
      guard.unref?.()
      return
    }
    const timer = setTimeout(remove, 2400)
    timer.unref?.()
  }

  _call (session, method, params = {}, cdpSessionId, timeoutMs = 6000) {
    return new Promise((resolve, reject) => {
      if (session.closed || !session.ws || session.ws.readyState !== 1) {
        reject(new Error('浏览器调试连接不可用'))
        return
      }
      const id = session.nextId++
      const timer = setTimeout(() => {
        session.pending.delete(id)
        reject(new Error(`浏览器命令超时：${method}`))
      }, timeoutMs)
      timer.unref?.()
      session.pending.set(id, { resolve, reject, timer })
      const request = { id, method, params }
      if (cdpSessionId) request.sessionId = cdpSessionId
      try { session.ws.send(JSON.stringify(request)) } catch (error) {
        clearTimeout(timer)
        session.pending.delete(id)
        reject(error)
      }
    })
  }

  _onMessage (session, event) {
    let message
    try { message = JSON.parse(typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8')) } catch { return }
    if (typeof message.id !== 'number') return
    const entry = session.pending.get(message.id)
    if (!entry) return
    session.pending.delete(message.id)
    clearTimeout(entry.timer)
    if (message.error) entry.reject(new Error(message.error.message || '浏览器命令失败'))
    else entry.resolve(message.result || {})
  }

  async _syncPages (session) {
    const { targetInfos = [] } = await this._call(session, 'Target.getTargets')
    const pages = targetInfos.filter(info => info.type === 'page' && !String(info.url || '').startsWith('devtools://'))
    const alive = new Set(pages.map(page => page.targetId))
    for (const targetId of [...session.pageSessions.keys()]) {
      if (!alive.has(targetId)) session.pageSessions.delete(targetId)
    }
    for (const page of pages) {
      if (session.pageSessions.has(page.targetId)) continue
      try {
        const attached = await this._call(session, 'Target.attachToTarget', { targetId: page.targetId, flatten: true })
        if (attached.sessionId) session.pageSessions.set(page.targetId, attached.sessionId)
      } catch {}
    }
    return pages
  }

  async _bidiContexts (session) {
    const result = await this._call(session, 'browsingContext.getTree', {})
    const contexts = []
    const walk = items => {
      for (const item of items || []) {
        if (item?.context) contexts.push(item)
        if (Array.isArray(item?.children)) walk(item.children)
      }
    }
    walk(result.contexts)
    return contexts
  }

  async _readCookies (session) {
    if (session.engine === 'firefox') {
      try {
        const result = await this._call(session, 'storage.getCookies')
        return Array.isArray(result.cookies) ? result.cookies : []
      } catch {
        return []
      }
    }
    try {
      const result = await this._call(session, 'Storage.getCookies')
      if (Array.isArray(result.cookies)) return result.cookies
    } catch {}
    const pages = await this._syncPages(session)
    if (!pages.length) return []
    const fallback = session.pageSessions.get(pages[0].targetId)
    if (!fallback) return []
    try {
      const result = await this._call(session, 'Network.getAllCookies', {}, fallback)
      return Array.isArray(result.cookies) ? result.cookies : []
    } catch {
      return []
    }
  }

  _myCandidate (cookies) {
    const miyoushe = new Map()
    const mihoyo = new Map()
    for (const cookie of cookies) {
      if (!cookie || typeof cookie.name !== 'string') continue
      // CDP 的 cookie.value 是字符串；BiDi 的 network.Cookie 用 BytesValue 包装。
      const value = typeof cookie.value === 'string'
        ? cookie.value
        : cookie.value?.type === 'string' ? cookie.value.value : ''
      if (typeof value !== 'string' || !value) continue
      if (!/^[A-Za-z0-9_.-]+$/.test(cookie.name)) continue
      const domain = String(cookie.domain || '').toLowerCase()
      if (domain === 'mihoyo.com' || domain.endsWith('.mihoyo.com')) mihoyo.set(cookie.name, value)
      else if (domain === 'miyoushe.com' || domain.endsWith('.miyoushe.com')) miyoushe.set(cookie.name, value)
    }
    for (const [name, value] of mihoyo) miyoushe.set(name, value)
    const cookie = [...miyoushe].map(([name, value]) => `${name}=${value}`).join('; ')
    if (!cookie) return ''
    const hasToken = /(?:^|;\s*)(?:ltoken_v2|ltoken|cookie_token_v2|cookie_token)=/.test(cookie)
    const hasAccount = /(?:^|;\s*)(?:account_id_v2|account_id|ltuid_v2|ltuid|stuid)=/.test(cookie)
    return hasToken && hasAccount ? cookie : ''
  }

  async _kuroCandidate (session) {
    if (session.engine === 'firefox') {
      for (const context of await this._bidiContexts(session)) {
        try {
          const evaluated = await this._call(session, 'script.evaluate', {
            expression: "(()=>{try{return localStorage.getItem('auth_token')||''}catch(e){return ''}})()",
            target: { context: context.context },
            awaitPromise: false,
          })
          if (!evaluated || evaluated.type !== 'success') continue
          let value = evaluated.result?.value
          if (typeof value !== 'string') continue
          value = value.trim().replace(/^["']|["']$/g, '').trim()
          if (value.length >= 8 && value.length <= 4096) return value
        } catch {}
      }
      return ''
    }
    await this._syncPages(session)
    for (const cdpSessionId of session.pageSessions.values()) {
      try {
        const result = await this._call(session, 'Runtime.evaluate', {
          expression: "(()=>{try{return localStorage.getItem('auth_token')||''}catch(e){return ''}})()",
          returnByValue: true, awaitPromise: false,
        }, cdpSessionId)
        if (result.exceptionDetails) continue
        let value = result.result?.value
        if (typeof value !== 'string') continue
        value = value.trim().replace(/^["']|["']$/g, '').trim()
        if (value.length >= 8 && value.length <= 4096) return value
      } catch {}
    }
    return ''
  }

  async _poll (session) {
    if (session.closed || !session.connected || session.validating) return
    if (Date.now() < session.nextPollAt) return
    session.validating = true
    try {
      let candidate = ''
      if (session.target.source === 'miyoushe') candidate = this._myCandidate(await this._readCookies(session))
      else if (session.target.source === 'kuro') candidate = await this._kuroCandidate(session)
      if (session.closed || !candidate) return
      if (candidate === session.lastCandidate && Date.now() - session.lastAttemptAt < 5000) return
      if (session.status === 'verifying' && Date.now() - session.lastAttemptAt < 5000) return
      session.lastCandidate = candidate
      session.lastAttemptAt = Date.now()
      this._set(session, 'verifying', '已捕获登录凭据，正在验证…')
      try {
        await this.onCapture(session.gameId, candidate)
        if (!session.closed) this._finish(session, 'saved', '登录成功，凭据已自动保存并开始查询。')
      } catch (error) {
        if (!session.closed) {
          const detail = String(error?.message || '凭据校验失败').slice(0, 180)
          this._set(session, 'waiting', `已捕获登录信息，但还没验证成功：${detail}。请确认已在浏览器中完成登录，稍候会自动重试。`)
          session.nextPollAt = Date.now() + 1800
        }
      }
    } catch {
      // 浏览器还在加载页面时，局部调试命令失败是正常现象；继续等待下一次轮询。
    } finally {
      session.validating = false
    }
  }
}
