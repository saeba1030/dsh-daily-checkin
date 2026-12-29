// Live diagnostic: try the current H5-token-compatible request profiles once.
// Stops on the first successful sign request. Token never leaves this process.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
const lines = readFileSync(join(homedir(), '.dsh', '.credentials.yaml'), 'utf8').split(/\r?\n/)
let token = ''
for (let i = lines.indexOf('  daily-checkin/wuwa:') + 1; i < lines.length; i++) {
  const m = lines[i].match(/^\s+secret:\s*(.+?)\s*$/)
  if (m) { token = m[1].trim(); break }
}
const chromeUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
const wvUa = 'Mozilla/5.0 (Linux; Android 15; V417IR Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/110.0.5481.154 Safari/537.36 Kuro/4.0.0 KuroGameBox/4.0.0'
const uuid = 'e311206c-57d9-41bc-94ba-2555f9124837'
const base = { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', token }
const profiles = {
  jager: { ...base, Accept: 'application/json, text/plain, */*', 'Accept-Language': 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7', Host: 'api.kurobbs.com', Origin: 'https://www.kurobbs.com', Referer: 'https://www.kurobbs.com/', 'User-Agent': chromeUa, source: 'h5', version: '3.0.1', devCode: '', distinct_id: uuid },
  android4_h5: { ...base, Accept: 'application/json, text/plain, */*', source: 'h5', 'User-Agent': 'okhttp/3.11.0', version: '4.0.0', versionCode: '40000', osVersion: '35', channelId: '6', countryCode: 'CN', lang: 'zh-Hans', model: '2201122C', devCode: 'A734EC22C2D3F93154BC2952A30ABF5A32F01753', distinct_id: uuid, ip: '10.0.2.15', 'x-requested-with': 'com.kurogame.kjq' },
  webview4_h5: { ...base, Accept: 'application/json, text/plain, */*', devCode: `10.0.2.15, ${wvUa}`, source: 'h5', 'User-Agent': wvUa, Origin: 'https://web-static.kurobbs.com', 'X-Requested-With': 'com.kurogame.kjq', 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' },
}
async function post (path, form, headers) {
  const r = await fetch('https://api.kurobbs.com' + path, { method: 'POST', headers, body: new URLSearchParams(form).toString(), signal: AbortSignal.timeout(20000) })
  const text = await r.text()
  try { return JSON.parse(text) } catch { return { code: -1, msg: text.slice(0, 200) } }
}
const baseline = await post('/gamer/role/list', { gameId: '3' }, { ...base, source: 'h5', 'User-Agent': 'Mozilla/5.0 (Linux; Android 13; 2211133C) AppleWebKit/537.36 Chrome/114 Mobile Safari/537.36 Kuro/1.0.9 KuroGameBox/1.0.9', distinct_id: uuid, Origin: 'https://www.kurobbs.com', Referer: 'https://www.kurobbs.com/' })
const role = baseline.data?.find(x => x.isDefault) || baseline.data?.[0]
if (!role) throw new Error('no role: code ' + baseline.code)
const form = { gameId: '3', serverId: String(role.serverId), roleId: String(role.roleId), userId: String(role.userId), reqMonth: '12' }
for (const [name, headers] of Object.entries(profiles)) {
  const before = await post('/encourage/signIn/initSignInV2', form, headers)
  console.log('\n' + name, 'init:', before.code, before.msg, 'signed=', before.data?.isSigIn)
  if (before.code !== 200) continue
  if (before.data?.isSigIn) { console.log('already signed, stop'); break }
  const result = await post('/encourage/signIn/v2', form, headers)
  console.log(name, 'SIGN:', JSON.stringify({ code: result.code, msg: result.msg ?? result.message, success: result.success, traceId: result.traceId, reward: result.data?.todayList?.map?.(x => ({ name: x.goodsName, num: x.goodsNum })), dataKeys: result.data && typeof result.data === 'object' ? Object.keys(result.data) : undefined }))
  if (result.code === 200 || result.code === 1511) { console.log('SUCCESS_PROFILE=' + name); break }
  await new Promise(resolve => setTimeout(resolve, 800))
}
