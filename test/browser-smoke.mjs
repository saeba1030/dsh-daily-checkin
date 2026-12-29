// 手动烟雾测试：真实启动一次系统默认浏览器的临时窗口，验证登录页、抓取路径与清理。
// 不进行任何账号登录；运行：node test/browser-smoke.mjs
import { existsSync } from 'node:fs'
import { BrowserLoginManager } from '../browser-login.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function waitFor(check, timeoutMs = 8000) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (await check()) return true
    await sleep(150)
  }
  return false
}

async function pagesOf(manager, session) {
  if (session.engine === 'firefox') {
    return (await manager._bidiContexts(session)).map(item => item.url)
  }
  return (await manager._syncPages(session)).map(page => page.url)
}

const manager = new BrowserLoginManager({
  onCapture: async () => { throw new Error('匿名窗口不应该捕获到已登录凭据') },
})

try {
  const first = await manager.start('genshin')
  console.log('genshin start:', JSON.stringify(first))
  await sleep(4500)
  const firstSession = manager.current
  if (!firstSession || firstSession.closed) throw new Error('默认浏览器登录会话未就绪')
  console.log('resolved browser:', firstSession.browserName, firstSession.engine, firstSession.browser)
  console.log('genshin state:', manager.status().genshin?.status)
  console.log('genshin pages:', await pagesOf(manager, firstSession))
  const cookies = await manager._readCookies(firstSession)
  console.log('genshin total cookies:', cookies.length, 'candidate length:', manager._myCandidate(cookies).length)
  const profile = firstSession.profile
  console.log('genshin profile exists:', existsSync(profile))
  manager.cancel('genshin')
  await waitFor(() => !existsSync(profile))
  console.log('genshin after cancel:', manager.status().genshin?.status, 'profile exists:', existsSync(profile))
  if (existsSync(profile)) throw new Error('genshin 临时 profile 未清理')

  const second = await manager.start('wuwa')
  console.log('wuwa start:', JSON.stringify(second))
  await sleep(4500)
  const secondSession = manager.current
  if (!secondSession || secondSession.closed) throw new Error('鸣潮默认浏览器登录会话未就绪')
  console.log('wuwa state:', manager.status().wuwa?.status)
  console.log('wuwa pages:', await pagesOf(manager, secondSession))
  const candidate = await manager._kuroCandidate(secondSession)
  console.log('wuwa candidate length:', candidate.length)
  const secondProfile = secondSession.profile
  manager.cancel('wuwa')
  await waitFor(() => !existsSync(secondProfile))
  console.log('wuwa after cancel:', manager.status().wuwa?.status, 'profile exists:', existsSync(secondProfile))
  if (existsSync(secondProfile)) throw new Error('wuwa 临时 profile 未清理')
} finally {
  manager.dispose()
}
