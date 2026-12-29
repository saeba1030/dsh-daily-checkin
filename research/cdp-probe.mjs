// Throw-away CDP probe: inspect which credentials a login site keeps in the browser.
import { spawn } from 'node:child_process'
import { mkdtempSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const profile = mkdtempSync(join(tmpdir(), 'daily-checkin-probe-'))
const url = process.argv[2] || 'https://www.miyoushe.com/ys/'
const waitMs = Number(process.argv[3] || 6000)
const child = spawn(edge, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--remote-allow-origins=*', '--window-size=1280,900', 'about:blank'], { stdio: 'ignore' })
const portFile = join(profile, 'DevToolsActivePort')
const start = Date.now()
while (!existsSync(portFile)) { if (Date.now() - start > 15000) throw new Error('no devtools port'); await new Promise(r => setTimeout(r, 200)) }
const [port, browserPath] = readFileSync(portFile, 'utf8').trim().split(/\r?\n/)
const ws = new WebSocket(`ws://127.0.0.1:${port}${browserPath}`)
let seq = 0
const pending = new Map()
const waiters = new Map()
ws.addEventListener('message', ev => {
  const m = JSON.parse(ev.data)
  if (m.id && pending.has(m.id)) { const { resolve, reject } = pending.get(m.id); pending.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result) }
  for (const fn of waiters.get(m.method) || []) fn(m.params, m.sessionId)
})
await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej) })
function call(method, params = {}, sessionId) { return new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params, sessionId })); }) }
function once(method, sessionId) { return new Promise(res => { const f = (p, s) => { if (sessionId && s !== sessionId) return; waiters.set(method, (waiters.get(method) || []).filter(x => x !== f)); res(p) }; waiters.set(method, [...(waiters.get(method) || []), f]) }) }
try {
  const { targetId } = await call('Target.createTarget', { url })
  const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true })
  await call('Page.enable', {}, sessionId); await call('Runtime.enable', {}, sessionId); await call('Network.enable', {}, sessionId)
  await new Promise(r => setTimeout(r, waitMs))
  const evalIn = async expr => (await call('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, sessionId)).result.value
  console.log('URL:', await evalIn('location.href'))
  console.log('TITLE:', await evalIn('document.title'))
  console.log('LINKS:', await evalIn(`JSON.stringify([...document.querySelectorAll('a')].map(a=>({t:a.innerText.trim().slice(0,30),h:a.href})).filter(x=>x.t).slice(0,40))`))
  console.log('SCRIPTS:', await evalIn(`JSON.stringify([...document.scripts].map(s=>s.src).filter(Boolean).slice(0,20))`))
  console.log('BUTTONS:', await evalIn(`JSON.stringify([...document.querySelectorAll('a,button,span,div')].filter(e=>/^(登录|登陆|立即登录|注册|Log ?in|Sign ?in)$/i.test((e.innerText||'').trim())).map(e=>({tag:e.tagName,id:e.id,cls:String(e.className).slice(0,80),text:e.innerText.trim(),href:e.href||''})).slice(0,25))`))
  console.log('TEXT:', (await evalIn(`document.body.innerText.slice(0,700)`)))
  console.log('LOCALSTORAGE:', await evalIn(`JSON.stringify(Object.keys(localStorage).map(k=>[k,localStorage.getItem(k).slice(0,100)]))`))
  console.log('SESSIONSTORAGE:', await evalIn(`JSON.stringify(Object.keys(sessionStorage).map(k=>[k,sessionStorage.getItem(k).slice(0,100)]))`))
  const cool = await call('Network.getAllCookies', {}, sessionId)
  console.log('COOKIE NAMES:', cool.cookies.map(c => `${c.name}@${c.domain}`).join(', '))
} catch (e) { console.error('PROBE ERROR', e) }
finally { try { ws.close() } catch {} ; child.kill(); await new Promise(r => setTimeout(r, 700)); try { rmSync(profile, { recursive: true, force: true }) } catch {} }
process.exit(0)
