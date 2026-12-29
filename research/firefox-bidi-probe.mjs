// Research probe: check Firefox WebDriver BiDi with an isolated profile.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const exe = 'C:\\Program Files\\Mozilla Firefox\\firefox.exe'
const profile = mkdtempSync(join(tmpdir(), 'dsh-firefox-bidi-probe-'))
const child = spawn(exe, ['--profile', profile, '--no-remote', '--remote-debugging-port', '0', '--headless', 'about:blank'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
let output = ''
child.stdout.on('data', d => { output += d.toString(); console.log('[stdout]', d.toString().trim()) })
child.stderr.on('data', d => { output += d.toString(); console.log('[stderr]', d.toString().trim()) })
child.on('exit', (code, sig) => console.log('[exit]', code, sig))
const sleep = ms => new Promise(r => setTimeout(r, ms))
let wsUrl = ''
for (let i = 0; i < 150; i++) {
  const m = output.match(/WebDriver BiDi listening on (ws:\/\/[^\s]+)/)
  if (m) { wsUrl = m[1]; break }
  await sleep(100)
}
console.log('ws', wsUrl)
if (!wsUrl) { child.kill(); process.exit(1) }
const url = wsUrl.replace(/\/$/, '') + '/session'
const ws = new WebSocket(url)
let nextId = 1
const pending = new Map()
ws.addEventListener('message', ev => {
  const msg = JSON.parse(String(ev.data))
  console.log('[msg]', JSON.stringify(msg).slice(0, 600))
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) }
})
await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }) })
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = nextId++
  const t = setTimeout(() => reject(new Error('timeout ' + method)), 10000)
  pending.set(id, msg => { clearTimeout(t); resolve(msg) })
  ws.send(JSON.stringify({ id, method, params }))
})
try {
  console.log('session.new', JSON.stringify(await send('session.new', { capabilities: {} })).slice(0, 1000))
  console.log('tree', JSON.stringify(await send('browsingContext.getTree')).slice(0, 2000))
  const tree = await send('browsingContext.getTree')
  const context = tree.result.contexts[0].context
  console.log('navigate', JSON.stringify(await send('browsingContext.navigate', { context, url: 'https://example.com', wait: 'complete' })).slice(0, 500))
  console.log('eval', JSON.stringify(await send('script.evaluate', { expression: 'document.title', target: { context }, awaitPromise: true })).slice(0, 500))
  console.log('cookies', JSON.stringify(await send('storage.getCookies')).slice(0, 600))
  console.log('local', JSON.stringify(await send('script.evaluate', { expression: "localStorage.setItem('probe','hello'); localStorage.getItem('probe')", target: { context }, awaitPromise: true })).slice(0, 1000))
  console.log('close', JSON.stringify(await send('browser.close')).slice(0, 200))
} catch (e) { console.error('ERR', e); }
await sleep(1500)
try { child.kill() } catch {}
await sleep(1000)
try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch (e) { console.error('rm', e.message) }
process.exit(0)
