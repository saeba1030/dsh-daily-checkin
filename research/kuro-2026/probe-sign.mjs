// One-shot live diagnostic: try the current Kuro 4.0.0 H5/WebView headers.
// Reads the token from DSH's credential store in memory and never prints it.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const lines = readFileSync(join(homedir(), '.dsh', '.credentials.yaml'), 'utf8').split(/\r?\n/)
const at = lines.indexOf('  daily-checkin/wuwa:')
let token = ''
for (let i = at + 1; i < lines.length; i++) {
  const m = lines[i].match(/^\s+secret:\s*(.+?)\s*$/)
  if (m) { token = m[1].trim(); break }
}
if (!token) throw new Error('token missing')

const BASE = 'https://api.kurobbs.com'
const UA = 'Mozilla/5.0 (Linux; Android 15; V417IR Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/110.0.5481.154 Safari/537.36 Kuro/4.0.0 KuroGameBox/4.0.0'
const headers = {
  Accept: 'application/json, text/plain, */*',
  devCode: `10.0.2.15, ${UA}`,
  source: 'android',
  'User-Agent': UA,
  token,
  'Content-Type': 'application/x-www-form-urlencoded',
  Origin: 'https://web-static.kurobbs.com',
  'X-Requested-With': 'com.kurogame.kjq',
  'Sec-Fetch-Site': 'same-site',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Dest': 'empty',
  'Accept-Language': 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7',
}
async function post (path, form) {
  const r = await fetch(BASE + path, { method: 'POST', headers, body: new URLSearchParams(form).toString(), signal: AbortSignal.timeout(20000) })
  const text = await r.text()
  try { return JSON.parse(text) } catch { return { http: r.status, text: text.slice(0, 200) } }
}
const roles = await post('/gamer/role/list', { gameId: '3' })
console.log('role/list:', roles.code, roles.msg)
const role = roles.data?.find(x => x.isDefault) || roles.data?.[0]
if (!role) throw new Error('no role')
const form = { gameId: '3', serverId: String(role.serverId), roleId: String(role.roleId), userId: String(role.userId), reqMonth: '12' }
const before = await post('/encourage/signIn/initSignInV2', form)
console.log('init before:', before.code, before.msg, { isSigIn: before.data?.isSigIn, sigInNum: before.data?.sigInNum, omissionNnm: before.data?.omissionNnm, repleNum: before.data?.repleNum, expendGold: before.data?.expendGold })
if (before.data?.isSigIn === false) {
  const result = await post('/encourage/signIn/v2', form)
  console.log('sign:', JSON.stringify({ code: result.code, msg: result.msg ?? result.message, success: result.success, data: result.data, traceId: result.traceId }))
  const after = await post('/encourage/signIn/initSignInV2', form)
  console.log('init after:', after.code, after.msg, { isSigIn: after.data?.isSigIn, sigInNum: after.data?.sigInNum })
} else {
  console.log('already signed; no sign request sent')
}
