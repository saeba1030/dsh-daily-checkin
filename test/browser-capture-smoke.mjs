// 手动烟雾测试：不登录真实账号，向临时浏览器的本地存储/Cookie 注入测试值，
// 验证轮询捕获 → onCapture → 自动关闭浏览器与清理临时 profile 的完整链路。
// 支持系统默认的 Firefox（WebDriver BiDi）以及 Chromium 内核浏览器（CDP）。
import { existsSync } from 'node:fs'
import { BrowserLoginManager } from '../browser-login.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function waitFor(check, timeoutMs = 12000) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    const value = await check()
    if (value) return value
    await sleep(300)
  }
  throw new Error('waitFor timeout')
}

async function waitGone(path, timeoutMs = 8000) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (!existsSync(path)) return true
    await sleep(200)
  }
  return !existsSync(path)
}

const captured = []
const manager = new BrowserLoginManager({
  onCapture: async (game, secret) => { captured.push({ game, secret }) },
})

try {
  await manager.start('genshin')
  await sleep(4000)
  const gs = manager.current
  if (!gs || gs.closed) throw new Error('genshin login session not ready')
  const fakeCookies = [
    { name: 'ltoken_v2', value: 'fake-ltoken-for-smoke', domain: 'mihoyo.com', path: '/' },
    { name: 'ltuid_v2', value: '123456', domain: 'mihoyo.com', path: '/' },
  ]
  if (gs.engine === 'firefox') {
    for (const cookie of fakeCookies) {
      await manager._call(gs, 'storage.setCookie', {
        cookie: { ...cookie, value: { type: 'string', value: cookie.value } },
      })
    }
  } else {
    await manager._syncPages(gs)
    await manager._call(gs, 'Storage.setCookies', { cookies: fakeCookies })
  }
  await waitFor(() => manager.status().genshin?.status === 'saved')
  console.log('genshin capture:', captured[0])
  await sleep(3200)
  console.log('genshin saved profile removed:', !existsSync(gs.profile))
  if (!await waitGone(gs.profile)) throw new Error('genshin saved profile not removed')

  await manager.start('wuwa')
  await sleep(4000)
  const ww = manager.current
  if (!ww || ww.closed) throw new Error('wuwa login session not ready')
  const expression = "localStorage.setItem('auth_token','fake-kuro-token-for-smoke'); localStorage.getItem('auth_token')"
  if (ww.engine === 'firefox') {
    const contexts = await manager._bidiContexts(ww)
    const page = contexts.find(item => /kurobbs\.com/.test(item.url)) || contexts.find(item => item.context === ww.bidiContext)
    console.log('wuwa page:', page?.url)
    if (!page) throw new Error('no kuro page')
    const evaluated = await manager._call(ww, 'script.evaluate', {
      expression, target: { context: page.context }, awaitPromise: false,
    })
    console.log('wuwa localStorage result:', evaluated.result?.value)
  } else {
    const pages = await manager._syncPages(ww)
    const page = pages.find(item => /kurobbs\.com/.test(item.url))
    console.log('wuwa page:', page?.url)
    if (!page) throw new Error('no kuro page')
    const cdp = ww.pageSessions.get(page.targetId)
    const evaluated = await manager._call(ww, 'Runtime.evaluate', {
      expression, returnByValue: true,
    }, cdp)
    console.log('wuwa localStorage result:', evaluated.result?.value)
  }
  await waitFor(() => manager.status().wuwa?.status === 'saved')
  console.log('wuwa capture:', captured[1])
  await sleep(3200)
  console.log('wuwa saved profile removed:', !existsSync(ww.profile))
  if (!await waitGone(ww.profile)) throw new Error('wuwa saved profile not removed')
  if (captured.length !== 2) throw new Error('capture count mismatch')
  if (!captured[0].secret.includes('ltoken_v2=fake-ltoken-for-smoke')) throw new Error('cookie capture mismatch')
  if (captured[1].secret !== 'fake-kuro-token-for-smoke') throw new Error('kuro token capture mismatch')
  console.log('browser capture smoke: OK')
} finally {
  manager.dispose()
}
