// Read-only comparison of Kuro request-header profiles with the live H5 token.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
const lines = readFileSync(join(homedir(), '.dsh', '.credentials.yaml'), 'utf8').split(/\r?\n/)
let token = ''
for (let i = lines.indexOf('  daily-checkin/wuwa:') + 1; i < lines.length; i++) {
  const m = lines[i].match(/^\s+secret:\s*(.+?)\s*$/)
  if (m) { token = m[1].trim(); break }
}
const oldUa = 'Mozilla/5.0 (Linux; Android 13; 2211133C Build/TKQ1.220905.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/114.0.5735.131 Mobile Safari/537.36 Kuro/1.0.9 KuroGameBox/1.0.9'
const chromeUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
const wvUa = 'Mozilla/5.0 (Linux; Android 15; V417IR Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/110.0.5481.154 Safari/537.36 Kuro/4.0.0 KuroGameBox/4.0.0'
const uuid = 'e311206c-57d9-41bc-94ba-2555f9124837'
const base = { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', token }
const profiles = {
  old: { ...base, source: 'h5', 'User-Agent': oldUa, distinct_id: crypto.randomUUID(), Referer: 'https://www.kurobbs.com/', Origin: 'https://www.kurobbs.com' },
  jager: { ...base, 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', Accept: 'application/json, text/plain, */*', 'Accept-Language': 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7', Host: 'api.kurobbs.com', Origin: 'https://www.kurobbs.com', Referer: 'https://www.kurobbs.com/', 'User-Agent': chromeUa, source: 'h5', version: '3.0.1', devCode: '', distinct_id: uuid, token },
  webview4: { ...base, Accept: 'application/json, text/plain, */*', devCode: `10.0.2.15, ${wvUa}`, source: 'android', 'User-Agent': wvUa, Origin: 'https://web-static.kurobbs.com', 'X-Requested-With': 'com.kurogame.kjq', 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' },
  webview4_h5: { ...base, Accept: 'application/json, text/plain, */*', devCode: `10.0.2.15, ${wvUa}`, source: 'h5', 'User-Agent': wvUa, Origin: 'https://web-static.kurobbs.com', 'X-Requested-With': 'com.kurogame.kjq', 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' },
  android4: { ...base, Accept: 'application/json, text/plain, */*', source: 'android', 'User-Agent': 'okhttp/3.11.0', version: '4.0.0', versionCode: '40000', osVersion: '35', channelId: '6', countryCode: 'CN', lang: 'zh-Hans', model: '2201122C', devCode: 'A734EC22C2D3F93154BC2952A30ABF5A32F01753', distinct_id: uuid, ip: '10.0.2.15', 'x-requested-with': 'com.kurogame.kjq', 'accept-encoding': 'gzip, deflate' },
  android4_h5: { ...base, Accept: 'application/json, text/plain, */*', source: 'h5', 'User-Agent': 'okhttp/3.11.0', version: '4.0.0', versionCode: '40000', osVersion: '35', channelId: '6', countryCode: 'CN', lang: 'zh-Hans', model: '2201122C', devCode: 'A734EC22C2D3F93154BC2952A30ABF5A32F01753', distinct_id: uuid, ip: '10.0.2.15', 'x-requested-with': 'com.kurogame.kjq' },
  h5_chrome: { ...base, source: 'h5', 'User-Agent': chromeUa, distinct_id: uuid, Origin: 'https://www.kurobbs.com', Referer: 'https://www.kurobbs.com/' },
  h5_ua4: { ...base, source: 'h5', 'User-Agent': wvUa, distinct_id: uuid, Origin: 'https://www.kurobbs.com', Referer: 'https://www.kurobbs.com/' },
  h5_ver4: { ...base, source: 'h5', version: '4.0.0', 'User-Agent': oldUa, distinct_id: uuid, Origin: 'https://www.kurobbs.com', Referer: 'https://www.kurobbs.com/' },
  android4_chrome: { ...base, Accept: 'application/json, text/plain, */*', source: 'android', 'User-Agent': chromeUa, version: '4.0.0', versionCode: '40000', osVersion: '35', channelId: '6', countryCode: 'CN', lang: 'zh-Hans', model: '2201122C', devCode: '', distinct_id: uuid, ip: '10.0.2.15', 'x-requested-with': 'com.kurogame.kjq' },
}
for (const [name, headers] of Object.entries(profiles)) {
  try {
    const r = await fetch('https://api.kurobbs.com/gamer/role/list', { method: 'POST', headers, body: 'gameId=3', signal: AbortSignal.timeout(15000) })
    const j = await r.json()
    console.log(name.padEnd(15), 'role/list', r.status, 'code', j.code, 'msg', j.msg ?? j.message, 'data?', Array.isArray(j.data) ? j.data.length : typeof j.data)
  } catch (e) { console.log(name.padEnd(15), 'ERR', String(e?.message ?? e).slice(0, 100)) }
  await new Promise(resolve => setTimeout(resolve, 350))
}
