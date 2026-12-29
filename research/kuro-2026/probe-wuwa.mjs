// Read-only diagnostic probe for the live WuWa account. Never prints the token.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const yaml = readFileSync(join(homedir(), '.dsh', '.credentials.yaml'), 'utf8').split(/\r?\n/)
const start = yaml.findIndex(line => line === '  daily-checkin/wuwa:')
if (start < 0) throw new Error('wuwa credential record not found')
let token = ''
for (let i = start + 1; i < yaml.length; i++) {
  if (/^  \S/.test(yaml[i]) || /^\S/.test(yaml[i])) break
  const match = yaml[i].match(/^\s+secret:\s*(.+?)\s*$/)
  if (match) {
    token = match[1].replace(/^(['"])(.*)\1$/, '$2')
    break
  }
}
if (!token) throw new Error('token not found')
console.log('token format:', token.length, /^[0-9a-f]{32}$/i.test(token) ? 'hex32' : /^[A-Za-z0-9_.=-]+$/.test(token) ? 'base64ish' : 'other', 'prefix:', token.slice(0, 4))

const BASE = 'https://api.kurobbs.com'
const UA = 'Mozilla/5.0 (Linux; Android 13; 2211133C Build/TKQ1.220905.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/114.0.5735.131 Mobile Safari/537.36 Kuro/1.0.9 KuroGameBox/1.0.9'
const UUID = crypto.randomUUID()

async function post(path, form) {
  const response = await fetch(BASE + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      token,
      source: 'h5',
      'User-Agent': UA,
      distinct_id: UUID,
      Referer: 'https://www.kurobbs.com/',
      Origin: 'https://www.kurobbs.com',
    },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(20000),
  })
  const text = await response.text()
  try { return { http: response.status, json: JSON.parse(text) } }
  catch { return { http: response.status, text: text.slice(0, 200) } }
}
function mask(value) {
  const s = String(value ?? '')
  if (s.length <= 8) return s
  return s.slice(0, 4) + '…' + s.slice(-4) + ` (len=${s.length})`
}
function describe(label, r) {
  if (!r.json) { console.log(label, r.http, r.text); return }
  const { code, msg, message, data } = r.json
  console.log(`\n${label}: http=${r.http} code=${code} msg=${msg ?? message ?? ''} dataType=${Array.isArray(data) ? 'array' : typeof data}`)
  if (typeof data === 'string') {
    console.log('data(string):', data.slice(0, 500))
    return
  }
  if (Array.isArray(data)) {
    console.log('data length:', data.length)
    for (const [i, v] of data.entries()) {
      if (!v || typeof v !== 'object') continue
      console.log(` [${i}] keys=${Object.keys(v).join(',')} gameId=${v.gameId} roleId=${mask(v.roleId)} serverId=${mask(v.serverId)} userId=${mask(v.userId)} name=${v.roleName ?? v.name ?? ''} isDefault=${v.isDefault}`)
    }
    return
  }
  if (data && typeof data === 'object') {
    console.log('data keys:', Object.keys(data).join(','))
    for (const key of ['isDefault', 'userId', 'roleId', 'serverId', 'roleName', 'isSigIn', 'sigInNum', 'omissionNnm', 'omissionNum', 'repleNum', 'expendGold', 'eventStartTimes', 'nowServerTimes', 'month']) {
      if (key in data) console.log(` ${key}:`, /Id$|userId|roleId|serverId/.test(key) ? mask(data[key]) : data[key])
    }
    const arrays = Object.keys(data).filter(k => Array.isArray(data[k]))
    for (const key of arrays) {
      console.log(` ${key}: array(${data[key].length})`)
      for (const v of data[key].slice(0, 5)) {
        if (v && typeof v === 'object') console.log('  ', { gameId: v.gameId, roleId: mask(v.roleId), serverId: mask(v.serverId), userId: mask(v.userId), roleName: v.roleName, name: v.name, isDefault: v.isDefault })
        else console.log('  ', v)
      }
    }
  }
}

const roleList = await post('/gamer/role/list', { gameId: '3' })
describe('/gamer/role/list', roleList)
const fallback = await post('/user/role/findRoleList', { gameId: '3' })
describe('/user/role/findRoleList', fallback)
const mine = await post('/user/mineV2', {})
describe('/user/mineV2', mine)

function firstRole(r) {
  const d = r.json?.data
  const raw = Array.isArray(d) ? d : d?.data ?? d?.roleList ?? d?.defaultRoleList ?? []
  return Array.isArray(raw)
    ? raw.find(v => v && String(v.gameId ?? '3') === '3' && v.roleId) || raw[0]
    : null
}
const a = firstRole(roleList)
const b = firstRole(fallback)
const candidates = []
if (a) candidates.push(['role/list', a])
if (b) candidates.push(['findRoleList', b])
for (const [label, role] of candidates) {
  const form = { gameId: '3', serverId: String(role.serverId), roleId: String(role.roleId), userId: String(role.userId) }
  console.log(`\ninit via ${label}: serverId=${mask(form.serverId)} roleId=${mask(form.roleId)} userId=${mask(form.userId)}`)
  describe('initSignInV2', await post('/encourage/signIn/initSignInV2', form))
}
