/**
 * 游戏日常签到 · DeepSeek Harness host plugin.
 *
 * 凭据只写入 DSH 的 credentials 存储，绝不返回给浏览器。
 * 所有签到请求由本机直接发往各游戏对应的官方/社区接口。
 */
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { BrowserLoginManager, supportedLoginGame } from './browser-login.js'
import { EpicLoginManager, epicCheck, epicClaim } from './epic.js'
import { loginNte, randomNteDeviceId, sendNteCode } from './nte-login.js'

export const inject = ['webServer', 'credentials']

const API_PREFIX = '/daily-checkin/api'
const TZ = 'Asia/Shanghai'
const STATE_VERSION = 1
const MAX_BODY = 64 * 1024
const AUTO_TIME = '08:30'

const GAMES = [
  {
    id: 'genshin', label: '原神', short: '原', accent: '#e8b45a', kind: 'Cookie', credentialLabel: '米游社 Cookie',
    link: 'https://www.miyoushe.com/ys/', linkLabel: '打开米游社 · 原神',
    help: '可直接点击卡片上的“浏览器登录获取”，插件会打开登录窗口并自动保存 Cookie。也可以手动在浏览器登录米游社（miyoushe.com），从开发者工具复制发往 mihoyo.com 请求的 Cookie（需含 ltoken_v2、ltuid_v2 等登录字段）。',
  },
  {
    id: 'wuwa', label: '鸣潮', short: '鸣', accent: '#4fd6c6', kind: 'Token', credentialLabel: '库街区 auth_token',
    link: 'https://www.kurobbs.com/mc/home', linkLabel: '打开库街区 · 鸣潮',
    help: '可直接点击卡片上的“浏览器登录获取”，插件会打开库街区登录窗口并自动保存 auth_token。也可以手动登录库街区网页版（kurobbs.com），在开发者工具 → Application → Local Storage 中找到 auth_token 并复制其值。',
  },
  {
    id: 'zzz', label: '绝区零', short: '绝', accent: '#ff8a4c', kind: 'Cookie', credentialLabel: '米游社 Cookie',
    link: 'https://www.miyoushe.com/zzz/', linkLabel: '打开米游社 · 绝区零',
    help: '可直接点击卡片上的“浏览器登录获取”，插件会打开登录窗口并自动保存 Cookie。也可以手动在浏览器登录米游社（miyoushe.com），从开发者工具复制发往 mihoyo.com 请求的 Cookie（需含 ltoken_v2、ltuid_v2 等登录字段）。',
  },
  {
    id: 'nte', label: '异环', short: '异', accent: '#ca8cff', kind: 'Token', credentialLabel: '塔吉多 refreshToken',
    link: 'https://webstatic.tajiduo.com/', linkLabel: '打开塔吉多 H5',
    help: '推荐点击卡片上的“手机号登录获取”，用官方短信验证码自动取得 refreshToken。也可以手动粘贴从塔吉多登录流程取得的 refreshToken。保存后插件会自动换取 accessToken，并把轮换后的 refreshToken 写回凭据库。',
  },
  {
    id: 'yysls', label: '燕云十六声', short: '燕', accent: '#8fce6d', kind: 'Token', credentialLabel: '小程序 access_token',
    link: null, linkLabel: '',
    help: '从微信小程序「燕云十六声官方」抓包取得请求里的 access_token（需抓包，较进阶，可能过期）。燕云目前没有公开的独立状态查询接口。',
  },
  {
    id: 'epic', label: 'Epic 免费游戏', short: 'E', accent: '#8d96a8', kind: 'OAuth', credentialLabel: 'Epic 官方授权', oauth: true,
    link: 'https://store.epicgames.com/zh-CN/free-games', linkLabel: '打开 Epic 免费游戏页面',
    help: '点击卡片上的“登录 Epic”，在系统默认浏览器中登录 Epic 官方账号并确认授权。插件会保留续期所需的加密凭据，之后自动查询并领取当前正在免费的本周游戏；已入库的会跳过，领取前后都会核对免费价格。',
  },
]
const GAME_MAP = new Map(GAMES.map(game => [game.id, game]))
const credKey = id => `daily-checkin/${id}`

class ApiError extends Error {
  constructor (status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

function md5 (text) {
  return createHash('md5').update(text, 'utf8').digest('hex')
}

function cnDate (ts = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(ts))
  const get = type => parts.find(part => part.type === type)?.value || ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

function cnClock (ts = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ts))
  const get = type => parts.find(part => part.type === type)?.value || '00'
  return `${get('hour')}:${get('minute')}`
}

function cnMonth (ts = Date.now()) {
  return cnDate(ts).slice(5, 7)
}

function safeMessage (error, max = 360) {
  let text = ''
  if (typeof error === 'string') text = error
  else if (error && typeof error.message === 'string') text = error.message
  else text = String(error ?? '未知错误')
  text = text.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function toInt (value, fallback = 0) {
  const number = Number.parseInt(String(value ?? ''), 10)
  return Number.isFinite(number) ? number : fallback
}

function boolish (value) {
  if (value === true || value === 1 || value === '1' || value === 'true') return true
  if (value === false || value === 0 || value === '0' || value === 'false') return false
  return null
}

function sameSecret (left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

async function requestJson (url, init, label, timeoutMs = 20000) {
  let response
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
  } catch (error) {
    const reason = error?.name === 'TimeoutError' ? '请求超时' : safeMessage(error)
    throw new Error(`${label}失败：网络请求异常（${reason}）`)
  }
  let text
  try { text = await response.text() } catch (error) {
    throw new Error(`${label}失败：读取响应异常（${safeMessage(error)}）`)
  }
  let data = null
  try { data = text ? JSON.parse(text) : null } catch {}
  if (!response.ok) {
    const suffix = response.status === 401 || response.status === 402 || response.status === 403
      ? '，登录凭据可能已过期，请重新获取并更新'
      : ''
    throw new Error(`${label}失败：HTTP ${response.status}${suffix}`)
  }
  if (data === null || typeof data !== 'object') {
    throw new Error(`${label}失败：接口返回了非 JSON 内容`)
  }
  return data
}

function sanitizeResult (raw) {
  if (!raw || typeof raw !== 'object') return null
  const roles = Array.isArray(raw.roles) ? raw.roles.slice(0, 20).map(role => ({
    name: typeof role?.name === 'string' ? role.name.slice(0, 80) : '',
    uid: typeof role?.uid === 'string' ? role.uid.slice(0, 80) : '',
    signed: typeof role?.signed === 'boolean' ? role.signed : null,
    message: typeof role?.message === 'string' ? role.message.slice(0, 240) : '',
  })) : []
  let makeup = null
  if (raw.makeup && typeof raw.makeup === 'object') {
    makeup = {
      missing: Math.max(0, toInt(raw.makeup.missing)),
      repleNum: Math.max(0, toInt(raw.makeup.repleNum)),
      expendGold: Math.max(0, toInt(raw.makeup.expendGold)),
      times: Math.max(0, toInt(raw.makeup.times)),
      cost: Math.max(0, toInt(raw.makeup.cost)),
    }
  }
  let status = String(raw.status || 'unknown')
  if (!['unconfigured', 'signed', 'unsigned', 'unknown', 'error'].includes(status)) status = 'unknown'
  return {
    date: typeof raw.date === 'string' ? raw.date : null,
    checkedAt: Number.isFinite(raw.checkedAt) ? raw.checkedAt : null,
    status,
    signed: typeof raw.signed === 'boolean' ? raw.signed : null,
    message: typeof raw.message === 'string' ? raw.message.slice(0, 500) : '',
    roles,
    makeup,
  }
}

// ---------------------------------------------------------------------------
// miHoYo: Genshin Impact / Zenless Zone Zero
// ---------------------------------------------------------------------------

const MYS_VERSION = '2.109.0'
const MYS_SALT = 'd9200c846b10886e8c874fc33c8f308b'
const MYS_UA = `Mozilla/5.0 (Linux; Android 12; Unspecified Device) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/103.0.5060.129 Mobile Safari/537.36 miHoYoBBS/${MYS_VERSION}`
const MYS_TAKUMI = 'https://api-takumi.mihoyo.com'
const MYS = {
  genshin: {
    biz: 'hk4e_cn', activity: 'e202311201442471', signgame: 'hk4e', base: MYS_TAKUMI,
    info: '/event/luna/hk4e/info', sign: '/event/luna/hk4e/sign',
  },
  zzz: {
    biz: 'nap_cn', activity: 'e202406242138391', signgame: 'zzz', base: 'https://act-nap-api.mihoyo.com',
    info: '/event/luna/zzz/info', sign: '/event/luna/zzz/sign',
  },
}

/** Parse a browser Cookie header and mirror only legacy account IDs (never tokens). */
function normalizeMyCookie (raw) {
  let map = {}
  for (const piece of String(raw || '').replace(/^cookie\s*:\s*/i, '').replace(/[\r\n]+/g, ';').split(';')) {
    const index = piece.indexOf('=')
    if (index <= 0) continue
    const key = piece.slice(0, index).trim()
    const value = piece.slice(index + 1).trim().replace(/^"|"$/g, '')
    if (!/^[A-Za-z0-9_]+$/.test(key) || !value) continue
    if (key === 'aliyungf_tc' || key === 'uni_web_token') continue
    map[key] = value
  }
  for (const v1 of ['cookie_token', 'ltoken']) {
    if (typeof map[v1] === 'string' && map[v1].startsWith('v2_')) delete map[v1]
  }
  const aid = map.account_id_v2 ?? map.account_id ?? map.ltuid_v2 ?? map.ltuid ?? map.stuid
  const mid = map.account_mid_v2 ?? map.mid ?? map.ltmid_v2 ?? map.ltmid
  if (typeof aid === 'string' && aid) {
    for (const key of ['account_id', 'account_id_v2', 'ltuid', 'ltuid_v2', 'stuid']) {
      if (map[key] === undefined) map[key] = aid
    }
  }
  if (typeof mid === 'string' && mid) {
    for (const key of ['mid', 'account_mid_v2', 'ltmid', 'ltmid_v2']) {
      if (map[key] === undefined) map[key] = mid
    }
  }
  map = Object.fromEntries(Object.entries(map))
  return Object.entries(map).map(([key, value]) => `${key}=${value}`).join('; ')
}

function myHasToken (cookie) {
  return /(?:^|;\s*)(?:ltoken_v2|ltoken|cookie_token_v2|cookie_token)=/.test(cookie)
}

function myHeaders (cookie, deviceId, signgame) {
  const t = Math.floor(Date.now() / 1000)
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
  let r = ''
  for (let i = 0; i < 6; i++) r += alphabet[randomInt(alphabet.length)]
  const ds = `${t},${r},${md5(`salt=${MYS_SALT}&t=${t}&r=${r}`)}`
  const headers = {
    'User-Agent': MYS_UA,
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    Origin: 'https://act.mihoyo.com',
    Referer: 'https://act.mihoyo.com/',
    'X-Requested-With': 'com.mihoyo.hyperion',
    'x-rpc-app_version': MYS_VERSION,
    'x-rpc-client_type': '5',
    'x-rpc-platform': 'android',
    'x-rpc-device_id': deviceId,
    'x-rpc-device_name': 'Xiaomi 22011211C',
    'x-rpc-device_model': '22011211C',
    'x-rpc-sys_version': '13',
    'x-rpc-channel': 'miyousheluodi',
    Cookie: cookie,
    DS: ds,
  }
  if (signgame) headers['x-rpc-signgame'] = signgame
  return headers
}

function myError (data, action) {
  const code = toInt(data?.retcode, -1)
  const message = String(data?.message || data?.msg || '未知错误').slice(0, 120)
  if (code === -100) return `${action}失败：米游社签名校验未通过（-100），插件签名版本可能已过期`
  if (code === 1034 || /验证码|风控|人机验证/.test(message)) return `${action}：触发米游社风控验证，请先到米游社手动签到一次（${message}）`
  if ([10001, -10001].includes(code)) return `${action}失败：登录凭据可能已失效，请更新 Cookie（${code}）`
  return `${action}失败（retcode ${code}）：${message}`
}

async function myRequest (game, credential, method, url, label, extraHeaders = {}, body) {
  const cookie = normalizeMyCookie(credential.secret)
  if (!myHasToken(cookie)) throw new Error('Cookie 中缺少登录令牌，请复制包含 ltoken_v2 / ltuid_v2 的完整 Cookie')
  const headers = myHeaders(cookie, credential.deviceId || '00000000-0000-0000-0000-000000000000', extraHeaders.signgame)
  const init = { method, headers }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify(body)
  }
  if (method === 'GET') {
    const target = new URL(url)
    for (const [key, value] of Object.entries(extraHeaders.query || {})) target.searchParams.set(key, String(value))
    url = target.toString()
  }
  return await requestJson(url, init, label)
}

async function myRoles (game, credential) {
  const url = `${MYS_TAKUMI}/binding/api/getUserGameRolesByCookie`
  const data = await myRequest(game, credential, 'GET', url, '读取米游社角色', { query: { game_biz: MYS[game].biz } })
  if (toInt(data.retcode, -1) !== 0) throw new Error(myError(data, '读取米游社角色'))
  const list = Array.isArray(data?.data?.list) ? data.data.list : []
  if (!list.length) throw new Error('这个米游社账号下没有找到对应的游戏角色')
  return list.map(role => ({
    uid: String(role.game_uid || ''),
    region: String(role.region || ''),
    nickname: String(role.nickname || ''),
    level: toInt(role.level),
  }))
}

async function myInfo (game, credential, role) {
  const meta = MYS[game]
  return await myRequest(game, credential, 'GET', `${meta.base}${meta.info}`, '查询米游社签到状态', {
    signgame: meta.signgame, query: { lang: 'zh-cn', act_id: meta.activity, region: role.region, uid: role.uid },
  })
}

function myReward (data) {
  const awards = data?.awards
  const award = Array.isArray(awards) ? awards[0] : null
  if (!award || typeof award.name !== 'string') return ''
  return `获得 ${award.name} × ${award.cnt ?? 1}`
}

async function myCheck (game, credential) {
  const roles = await myRoles(game, credential)
  const detailed = []
  for (const role of roles) {
    const base = { name: role.nickname || '游戏角色', uid: role.uid, signed: null, message: '' }
    try {
      const data = await myInfo(game, credential, role)
      if (toInt(data.retcode, -1) !== 0) throw new Error(myError(data, '查询签到状态'))
      const info = data.data || {}
      const signed = boolish(info.is_sign) === true
      const day = toInt(info.total_sign_day)
      detailed.push({ ...base, signed, message: signed ? `今日已签到${day ? `，本月第 ${day} 天` : ''}` : '今日尚未签到' })
    } catch (error) {
      detailed.push({ ...base, signed: null, message: safeMessage(error) })
    }
  }
  return aggregateRoles(detailed, '今日尚未签到')
}

async function myCheckin (game, credential) {
  const roles = await myRoles(game, credential)
  const detailed = []
  for (const role of roles) {
    const base = { name: role.nickname || '游戏角色', uid: role.uid, signed: null, message: '' }
    try {
      const before = await myInfo(game, credential, role)
      if (toInt(before.retcode, -1) !== 0) throw new Error(myError(before, '查询签到状态'))
      if (boolish(before.data?.is_sign) === true) {
        detailed.push({ ...base, signed: true, message: '今日已签到' })
        continue
      }
      const meta = MYS[game]
      const signed = await myRequest(game, credential, 'POST', `${meta.base}${meta.sign}`, '米游社签到', { signgame: meta.signgame }, {
        lang: 'zh-cn', act_id: meta.activity, region: role.region, uid: role.uid,
      })
      const code = toInt(signed.retcode, -1)
      const text = String(signed.message || signed.msg || '')
      if (code === 0 && toInt(signed.data?.success, 1) === 0) {
        const reward = myReward(signed.data)
        detailed.push({ ...base, signed: true, message: reward ? `签到成功，${reward}` : '签到成功' })
      } else if (code === 0 && signed.data?.is_risk) {
        detailed.push({ ...base, signed: false, message: '触发米游社风控验证，请手动签到一次' })
      } else if (code === 0 || /已签到|已经签到|重复签到/.test(text)) {
        detailed.push({ ...base, signed: true, message: '今日已签到' })
      } else {
        detailed.push({ ...base, signed: null, message: myError(signed, '签到') })
      }
    } catch (error) {
      detailed.push({ ...base, signed: null, message: safeMessage(error) })
    }
  }
  return aggregateRoles(detailed, '今日尚未签到')
}

function aggregateRoles (roles, unsignedWord) {
  const failed = roles.filter(role => role.signed === null)
  const unsigned = roles.filter(role => role.signed === false)
  if (failed.length === roles.length) {
    return { status: 'error', signed: null, message: failed[0]?.message || '签到状态读取失败', roles, makeup: null }
  }
  if (failed.length > 0) {
    return {
      status: 'error', signed: null,
      message: `${roles.length} 个角色中有 ${failed.length} 个处理失败：${failed[0].message}`,
      roles, makeup: null,
    }
  }
  if (unsigned.length > 0) {
    const text = roles.length > 1 ? `${unsigned.length} 个角色${unsignedWord}` : (roles[0]?.message || unsignedWord)
    return { status: 'unsigned', signed: false, message: text, roles, makeup: null }
  }
  return {
    status: 'signed', signed: true,
    message: roles.length > 1 ? `${roles.length} 个角色今日均已签到` : (roles[0]?.message || '今日已签到'),
    roles, makeup: null,
  }
}

// ---------------------------------------------------------------------------
// Wuthering Waves · Kuro BBS
// ---------------------------------------------------------------------------

const KURO_BASE = 'https://api.kurobbs.com'
// 2026-12-29 实测：旧 Kuro/1.0.9 UA 仍能查角色与签到状态，但签到接口会以
// code 102 拒绝；使用库街区 H5 页面风格的请求环境可以正常签到。
const KURO_WEB_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
const KURO_WEB_VERSION = '3.0.1'
const KURO_DISTINCT_ID = randomUUID()

function kuroOk (code) {
  return code === 0 || code === 200
}

async function kuroPost (path, form, token, label) {
  return await requestJson(`${KURO_BASE}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7',
      Host: 'api.kurobbs.com',
      token,
      source: 'h5',
      version: KURO_WEB_VERSION,
      devCode: '',
      'User-Agent': KURO_WEB_UA,
      distinct_id: KURO_DISTINCT_ID,
      Referer: 'https://www.kurobbs.com/',
      Origin: 'https://www.kurobbs.com',
    },
    body: new URLSearchParams(form).toString(),
  }, label, 20000)
}

function kuroThrow (json, action) {
  const code = toInt(json?.code, -1)
  const message = String(json?.msg || json?.message || '未知错误').slice(0, 140)
  if (code === 220 || code === 230) throw new Error('库街区登录已失效，请重新登录网页版并更新 auth_token')
  if (code === 1505) throw new Error('库街区本月签到活动已结束')
  if (/验证码|人机验证|安全验证|频繁|风控/.test(message)) throw new Error(`库街区要求人工验证：${message}。请在库街区 App 手动签到一次后再试`)
  throw new Error(`${action}失败（code ${code}）：${message}`)
}

async function kuroRole (token) {
  const json = await kuroPost('/gamer/role/list', { gameId: '3' }, token, '读取鸣潮角色')
  if (!kuroOk(toInt(json.code, -1))) {
    if (toInt(json.code, -1) === 1511) return null
    kuroThrow(json, '读取鸣潮角色')
  }
  const raw = Array.isArray(json.data) ? json.data : json.data?.data
  const list = Array.isArray(raw) ? raw.filter(item => item && String(item.gameId ?? '3') === '3') : []
  const role = list.find(item => item.isDefault === true || item.isDefault === 1) || list[0]
  if (!role || !role.serverId || !role.roleId || !role.userId) {
    throw new Error('未找到鸣潮角色信息。请确认这个库街区账号已创建鸣潮角色，或稍后重试')
  }
  return {
    roleId: String(role.roleId), serverId: String(role.serverId), userId: String(role.userId),
    gameId: '3', name: String(role.roleName || role.roleNameName || role.serverName || '鸣潮角色'),
  }
}

function kuroMonth (info) {
  for (const key of ['eventStartTimes', 'nowServerTimes']) {
    const raw = String(info?.[key] ?? '')
    const match = raw.match(/^\d{4}-(\d{2})/)
    if (match) return match[1]
  }
  return cnMonth()
}

async function kuroInit (token, role) {
  const form = { gameId: '3', serverId: role.serverId, roleId: role.roleId, userId: role.userId }
  const json = await kuroPost('/encourage/signIn/initSignInV2', form, token, '查询鸣潮签到状态')
  const code = toInt(json.code, -1)
  if (code === 1511 || (kuroOk(code) && /已签到/.test(String(json.msg || '')) && json.data?.isSigIn === undefined)) {
    return { signed: true, month: cnMonth(), omission: 0, repleNum: 0, expendGold: 0, sigInNum: 0 }
  }
  if (!kuroOk(code)) {
    if (code === 220 || code === 230) throw new Error('库街区登录已失效，请重新登录网页版并更新 auth_token')
    if (code === 1505) throw new Error('库街区本月签到活动已结束')
    if (/验证码|人机验证|安全验证|频繁|风控/.test(String(json.msg || ''))) throw new Error(`库街区要求人工验证：${String(json.msg).slice(0, 100)}。请在库街区 App 手动签到一次后再试`)
    throw new Error(`查询鸣潮签到状态失败（code ${code}）：${String(json.msg || json.message || '未知错误').slice(0, 140)}`)
  }
  const data = json.data && typeof json.data === 'object' ? json.data : null
  const signed = boolish(data?.isSigIn)
  if (!data || signed === null) throw new Error('库街区返回的签到状态无法识别，接口可能已变更')
  return {
    signed,
    month: kuroMonth(data),
    omission: Math.max(0, toInt(data.omissionNnm ?? data.omissionNum)),
    repleNum: Math.max(0, toInt(data.repleNum)),
    expendGold: Math.max(0, toInt(data.expendGold)),
    sigInNum: Math.max(0, toInt(data.sigInNum)),
  }
}

function kuroMakeupView (info) {
  if (!info) return null
  const times = Math.min(info.omission, info.repleNum)
  if (times <= 0) return null
  return { missing: info.omission, repleNum: info.repleNum, expendGold: info.expendGold, times, cost: times * info.expendGold }
}

function kuroResult (role, info, extra = {}) {
  const base = { status: info.signed ? 'signed' : 'unsigned', signed: info.signed, roles: [{ name: role.name, uid: role.roleId, signed: info.signed, message: '' }], makeup: kuroMakeupView(info) }
  if (extra.message) base.message = extra.message
  else if (info.signed) base.message = `今日已签到${info.sigInNum ? `，本月累计 ${info.sigInNum} 天` : ''}`
  else base.message = '今日尚未签到'
  if (extra.note) base.message += `；${extra.note}`
  base.roles[0].message = base.message
  return base
}

async function kuroCheck (token) {
  const role = await kuroRole(token)
  if (!role) return { status: 'signed', signed: true, message: '今日已签到', roles: [], makeup: null }
  const info = await kuroInit(token, role)
  return kuroResult(role, info)
}

async function kuroCheckin (token, options = {}) {
  const role = await kuroRole(token)
  if (!role) return { status: 'signed', signed: true, message: '今日已签到', roles: [], makeup: null }
  const baseForm = { gameId: '3', serverId: role.serverId, roleId: role.roleId, userId: role.userId }
  let info = await kuroInit(token, role)
  let signed = info.signed
  let message = signed ? `今日已签到${info.sigInNum ? `，本月累计 ${info.sigInNum} 天` : ''}` : '今日尚未签到'
  let note = ''

  if (!signed) {
    const json = await kuroPost('/encourage/signIn/v2', { ...baseForm, reqMonth: info.month }, token, '鸣潮签到')
    const code = toInt(json.code, -1)
    const text = String(json.msg || json.message || '')
    if (kuroOk(code)) {
      const today = Array.isArray(json.data?.todayList) ? json.data.todayList[0] : json.data?.todayList
      const name = String(today?.goodsName || '')
      const count = toInt(today?.goodsNum)
      signed = true
      message = name ? `签到成功，获得 ${name}${count ? ` × ${count}` : ''}` : '签到成功'
    } else if (code === 1511 || /已签到|已经签到|重复签到/.test(text)) {
      signed = true
      message = '今日已签到'
    } else {
      if (code === 102) throw new Error('鸣潮签到失败（code 102）：库街区拒绝了请求，通常是网页端请求头或客户端版本过旧。请先重试；若仍失败，请更新插件并重新登录获取 auth_token')
      if (code === 220 || code === 230) throw new Error('库街区登录已失效，请重新登录网页版并更新 auth_token')
      if (code === 1505) throw new Error('库街区本月签到活动已结束')
      if (/验证码|人机验证|安全验证|频繁|风控/.test(text)) throw new Error(`库街区要求人工验证：${text.slice(0, 100)}。请在库街区 App 手动签到一次后再试`)
      throw new Error(`鸣潮签到失败（code ${code}）：${text.slice(0, 140) || '未知错误'}`)
    }
    try { info = await kuroInit(token, role) } catch { info = { ...info, signed: true } }
    info.signed = true
  }

  if (options.makeup && signed) {
    const times = Math.min(info.omission, info.repleNum)
    if (times > 0) {
      const cost = times * info.expendGold
      try {
        const json = await kuroPost('/encourage/signIn/repleSigInV2', { ...baseForm, repleNum: String(times) }, token, '鸣潮补签')
        const code = toInt(json.code, -1)
        if (!kuroOk(code)) throw new Error(`鸣潮补签失败（code ${code}）：${String(json.msg || json.message || '未知错误').slice(0, 140)}`)
        note = `已补签 ${times} 天，消耗 ${cost} 金币`
        try {
          const fresh = await kuroInit(token, role)
          info = { ...fresh, signed: true }
        } catch {
          info = { ...info, omission: info.omission - times, repleNum: info.repleNum - times, signed: true }
        }
      } catch (error) {
        note = `补签未完成：${safeMessage(error)}`
      }
    } else if (options.manualMakeup) {
      note = '当前没有可补签的漏签天数'
    }
  }

  const result = kuroResult(role, { ...info, signed: true }, { message, note })
  result.signed = true
  result.status = 'signed'
  return result
}

// ---------------------------------------------------------------------------
// Neverness to Everness · Tajiduo
// ---------------------------------------------------------------------------

const NTE_BASE = 'https://bbs-api.tajiduo.com'
const NTE_APP_VERSION = '1.2.5'
const NTE_DS_SECRET = 'pUds3dfMkl'
const NTE_UA = 'okhttp/4.12.0'

function nteDs () {
  const timestamp = Math.floor(Date.now() / 1000)
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  let nonce = ''
  for (let i = 0; i < 8; i++) nonce += alphabet[randomInt(alphabet.length)]
  return `${timestamp},${nonce},${md5(`${timestamp}${nonce}${NTE_APP_VERSION}${NTE_DS_SECRET}`)}`
}

function nteNativeHeaders (credential, accessToken, includeAuth = false) {
  const headers = {
    Accept: 'application/json',
    appversion: NTE_APP_VERSION,
    platform: 'android',
    uid: String(credential.uid || '0'),
    deviceid: credential.deviceId,
    ds: nteDs(),
    'User-Agent': NTE_UA,
  }
  if (includeAuth) headers.authorization = accessToken
  return headers
}

async function nteRefresh (ctx, credential) {
  const headers = {
    platform: 'android',
    'Content-Type': 'application/x-www-form-urlencoded',
    Accept: 'application/json, text/plain, */*',
    deviceId: credential.deviceId,
    Authorization: credential.secret,
    appVersion: NTE_APP_VERSION,
    uid: String(credential.uid || '0'),
    'debug-uid': '3',
    ds: nteDs(),
    'User-Agent': NTE_UA,
  }
  let json
  try {
    json = await requestJson(`${NTE_BASE}/usercenter/api/refreshToken`, { method: 'POST', headers }, '刷新塔吉多登录')
  } catch (error) {
    if (/HTTP (?:401|402|403)/.test(error.message)) throw new Error('塔吉多 refreshToken 已失效，请重新登录塔吉多后获取并更新')
    throw error
  }
  if (toInt(json.code, -1) !== 0) throw new Error(`刷新塔吉多登录失败（code ${json.code ?? '?'}）：${String(json.msg || json.message || '未知错误').slice(0, 120)}。若持续失败请更新 refreshToken`)
  const data = json.data || {}
  if (!data.accessToken || !data.refreshToken) throw new Error('塔吉多刷新响应缺少新 token，接口可能已变更')
  const next = {
    secret: String(data.refreshToken), deviceId: credential.deviceId,
    uid: String(data.uid || credential.uid || '0'),
  }
  // The refresh token rotates: persist it before doing anything else.
  try {
    await ctx.credentials.modifyRecord(credKey('nte'), async () => ({ kind: 'grant', payload: next }))
  } catch (error) {
    throw new Error(`塔吉多 refreshToken 已轮换，但写回凭据库失败（${safeMessage(error)}）。请重新获取 refreshToken 再保存`)
  }
  return { accessToken: String(data.accessToken), credential: next }
}

async function nteRoles (credential, accessToken) {
  const url = `${NTE_BASE}/usercenter/api/v2/getGameRoles?gameId=1289`
  const json = await requestJson(url, { method: 'GET', headers: nteNativeHeaders(credential, accessToken, true) }, '读取异环角色')
  if (toInt(json.code, -1) !== 0) throw new Error(`读取异环角色失败（code ${json.code ?? '?'}）：${String(json.msg || json.message || '未知错误').slice(0, 120)}。登录可能已失效，请更新 refreshToken`)
  const roles = Array.isArray(json.data?.roles) ? json.data.roles : []
  if (!roles.length) throw new Error('这个塔吉多账号下没有找到异环角色')
  return roles.map(role => ({ roleId: String(role.roleId ?? ''), roleName: String(role.roleName || '异环角色') })).filter(role => role.roleId)
}

async function nteState (accessToken) {
  const url = `${NTE_BASE}/apihub/awapi/signin/state?gameId=1289`
  const json = await requestJson(url, {
    method: 'GET', headers: { Authorization: accessToken, 'User-Agent': NTE_UA, Accept: 'application/json' },
  }, '查询异环签到状态')
  if (toInt(json.code, -1) !== 0) throw new Error(`查询异环签到状态失败（code ${json.code ?? '?'}）：${String(json.msg || json.message || '未知错误').slice(0, 120)}`)
  const data = json.data && typeof json.data === 'object' ? json.data : {}
  return { signed: boolish(data.todaySign), days: Math.max(0, toInt(data.days)), message: '' }
}

async function nteSign (accessToken, roleId) {
  const errors = []
  for (const gameId of ['1289', '1257']) {
    const json = await requestJson(`${NTE_BASE}/apihub/awapi/sign`, {
      method: 'POST',
      headers: {
        platform: 'android', 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json',
        authorization: accessToken, appversion: NTE_APP_VERSION, 'User-Agent': NTE_UA,
      },
      body: new URLSearchParams({ roleId, gameId }).toString(),
    }, '异环签到')
    const code = toInt(json.code, -1)
    const text = String(json.msg || json.message || '')
    if (code === 0) return { gameId }
    if (/已签到|已经签到|重复签到/.test(text)) return { gameId, already: true }
    errors.push(`gameId=${gameId}：${text.slice(0, 80) || `code ${code}`}`)
  }
  throw new Error(`异环签到失败（${errors.join('；')}）`)
}

async function nteCheck (ctx, credential) {
  const { accessToken, credential: current } = await nteRefresh(ctx, credential)
  const roles = await nteRoles(current, accessToken)
  const role = roles[0]
  const state = await nteState(accessToken)
  const detail = { name: role.roleName, uid: role.roleId, signed: state.signed, message: '' }
  if (state.signed === null) {
    return {
      status: 'unknown', signed: null, makeup: null, roles: [detail],
      message: `已连接异环角色「${role.roleName}」，但未能识别今日状态。点击“立即签到”查询结果${state.days ? `（累计 ${state.days} 天）` : ''}`,
    }
  }
  return {
    status: state.signed ? 'signed' : 'unsigned', signed: state.signed, makeup: null, roles: [detail],
    message: state.signed ? `今日已签到${state.days ? `，累计 ${state.days} 天` : ''}` : `今日尚未签到${state.days ? `，已累计 ${state.days} 天` : ''}`,
  }
}

async function nteCheckin (ctx, credential) {
  const { accessToken, credential: current } = await nteRefresh(ctx, credential)
  const roles = await nteRoles(current, accessToken)
  const role = roles[0]
  let signed = false
  let message = ''
  try {
    const result = await nteSign(accessToken, role.roleId)
    signed = true
    message = result.already ? '今日已签到' : '异环签到成功'
  } catch (error) {
    // Some deployments report an already-signed role with different wording; verify state before failing.
    try {
      const state = await nteState(accessToken)
      if (state.signed === true) { signed = true; message = '今日已签到' } else throw error
    } catch { throw error }
  }
  let days = 0
  try { days = (await nteState(accessToken)).days } catch {}
  if (signed && days) message += `，累计 ${days} 天`
  return { status: signed ? 'signed' : 'error', signed, makeup: null, roles: [{ name: role.roleName, uid: role.roleId, signed, message }], message }
}

// ---------------------------------------------------------------------------
// Where Winds Meet · Weixin mini-program
// ---------------------------------------------------------------------------

const YYSLS_BASE = 'https://s3.game.163.com/7540694694f2dddc'
const YYSLS_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36 MicroMessenger/7.0.20.1781(0x6700143B) NetType/WIFI MiniProgramEnv/Windows WindowsWechat/WMPF WindowsWechat(0x63090a13) UnifiedPCWindowsWechat(0xf254181d) XWEB/19339',
  xweb_xhr: '1',
  Referer: 'https://servicewechat.com/wx3f78b6f96e5992f4/384/page-frame.html',
  Accept: 'application/json, text/plain, */*',
}
const YYSLS_WAIT_MS = 1200

async function yyslsCheckin (token) {
  const query = new URLSearchParams({ access_token: token }).toString()
  try {
    await requestJson(`${YYSLS_BASE}/integral/cumulative/fig?${query}`, { method: 'GET', headers: YYSLS_HEADERS }, '进入燕云签到页')
  } catch { /* entering the page is best-effort; the sign request decides the outcome */ }
  await new Promise(resolve => setTimeout(resolve, YYSLS_WAIT_MS))
  const json = await requestJson(`${YYSLS_BASE}/user/sign?${query}`, { method: 'GET', headers: YYSLS_HEADERS }, '燕云十六声签到')
  const message = String(json.msg || json.message || '')
  if (json.success === true || json.code === 0) {
    if (/已签到|已经签到/.test(message)) return { status: 'signed', signed: true, message: '今日已签到', roles: [], makeup: null }
    return { status: 'signed', signed: true, message: '燕云十六声签到成功', roles: [], makeup: null }
  }
  if (/已签到|已经签到/.test(message)) return { status: 'signed', signed: true, message: '今日已签到', roles: [], makeup: null }
  const hint = /token|登录|授权/.test(message) || json.code === 401
    ? '（access_token 可能已过期，请从小程序重新抓取并更新）'
    : ''
  throw new Error(`燕云十六声签到失败：${message.slice(0, 140) || '接口未返回成功'}${hint}`)
}

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------

function defaultState () {
  return {
    version: STATE_VERSION,
    settings: { autoEnabled: true, autoMakeup: false },
    autoRunDate: '',
    results: {},
  }
}

function readJsonBody (req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    const fail = (status, code, message) => {
      if (settled) return
      settled = true
      reject(new ApiError(status, code, message))
    }
    req.on('data', chunk => {
      if (settled) return
      size += chunk.length
      if (size > MAX_BODY) { fail(413, 'too-large', '请求内容过大'); return }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (settled) return
      settled = true
      if (!size) return resolve({})
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not-object')
        resolve(parsed)
      } catch {
        reject(new ApiError(400, 'invalid-request', '请求格式不正确'))
      }
    })
    req.on('error', () => fail(400, 'invalid-request', '读取请求失败'))
  })
}

function sendJson (res, status, payload) {
  const bytes = Buffer.from(JSON.stringify(payload), 'utf8')
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': bytes.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(bytes)
}

export function apply (ctx, config = {}) {
  const dataDir = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'daily-checkin')
  const stateFile = join(dataDir, 'state.json')
  const csrfToken = randomBytes(24).toString('hex')
  let state = defaultState()
  let storageReady = true
  let disposed = false
  let autoRunning = false
  let autoTimer = null
  let autoBoot = null
  const busy = new Set()
  let ntePending = null
  let nteLoginInFlight = false
  const loginManager = new BrowserLoginManager({
    onCapture: async (gameId, captured) => {
      const game = GAME_MAP.get(gameId)
      if (!game) throw new Error('未知的游戏')
      const secret = cleanSecret(captured, game)
      if (gameId === 'genshin' || gameId === 'zzz') {
        await myRoles(gameId, { secret, deviceId: randomUUID() })
      } else if (gameId === 'wuwa') {
        await kuroRole(secret)
      } else {
        throw new Error('这个游戏不支持浏览器登录')
      }
      await storeCredential(game, secret)
      try { await runGame(gameId, 'check') } catch {}
    },
  })
  const epicLoginManager = new EpicLoginManager({
    onTokens: async credential => {
      const game = GAME_MAP.get('epic')
      await storeCredential(game, credential.secret, credential)
      try { await runGame('epic', 'check') } catch {}
    },
  })

  try {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    if (existsSync(stateFile)) {
      const raw = JSON.parse(readFileSync(stateFile, 'utf8'))
      if (raw && typeof raw === 'object') {
        state.version = STATE_VERSION
        state.settings = {
          autoEnabled: raw.settings?.autoEnabled !== false,
          autoMakeup: raw.settings?.autoMakeup === true,
        }
        state.autoRunDate = typeof raw.autoRunDate === 'string' ? raw.autoRunDate : ''
        if (raw.results && typeof raw.results === 'object') {
          for (const game of GAMES) {
            const result = sanitizeResult(raw.results[game.id])
            if (result) state.results[game.id] = result
          }
        }
      }
    }
  } catch {
    storageReady = false
    state = defaultState()
  }

  function persist () {
    if (!storageReady) return false
    const temporary = `${stateFile}.tmp-${randomBytes(4).toString('hex')}`
    try {
      writeFileSync(temporary, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 })
      renameSync(temporary, stateFile)
      return true
    } catch {
      try { unlinkSync(temporary) } catch {}
      return false
    }
  }

  async function readCredential (game) {
    try {
      const record = await ctx.credentials.readRecord(credKey(game.id))
      if (!record || typeof record !== 'object') return null
      const payload = record.payload
      if (!payload || typeof payload !== 'object' || typeof payload.secret !== 'string' || !payload.secret) return null
      return payload
    } catch {
      return null
    }
  }

  function currentResult (gameId, stored) {
    return sanitizeResult(stored) || null
  }

  async function viewState () {
    const today = cnDate()
    const games = []
    for (const game of GAMES) {
      const credential = await readCredential(game)
      const configured = Boolean(credential)
      const stored = currentResult(game.id, state.results[game.id])
      const usable = configured && stored && stored.date === today
      games.push({
        id: game.id,
        label: game.label,
        short: game.short,
        accent: game.accent,
        kind: game.kind,
        credentialLabel: game.credentialLabel,
        help: game.help,
        link: game.link,
        linkLabel: game.linkLabel,
        oauth: game.oauth === true,
        configured,
        status: !configured ? 'unconfigured' : (usable ? stored.status : 'unknown'),
        signed: !configured ? null : (usable ? stored.signed : null),
        message: !configured
          ? (game.id === 'epic' ? '尚未授权 Epic 账号，点击“登录 Epic”后即可查询免费游戏并领取。' : '尚未保存凭据，保存后即可查询与签到。')
          : (usable ? stored.message : (game.id === 'epic' ? '尚未查询当前免费游戏的领取状态。' : '尚未查询今天的签到状态。')),
        checkedAt: usable ? stored.checkedAt : null,
        roles: usable ? stored.roles : [],
        makeup: usable ? stored.makeup : null,
      })
    }
    return {
      ok: true,
      csrfToken,
      date: today,
      serverTime: Date.now(),
      autoTime: AUTO_TIME,
      timeZone: 'Asia/Shanghai',
      storageReady,
      settings: { ...state.settings },
      autoRunDate: state.autoRunDate,
      autoRunning,
      busy: [...busy],
      logins: { ...loginManager.status(), ...epicLoginManager.status() },
      games,
    }
  }

  function saveResult (gameId, raw) {
    const result = sanitizeResult({ ...raw, date: raw.date || cnDate(), checkedAt: raw.checkedAt || Date.now() })
    state.results[gameId] = result
    persist()
    return result
  }

  async function runGame (gameId, action, options = {}) {
    const game = GAME_MAP.get(gameId)
    if (!game) throw new ApiError(400, 'unknown-game', '未知的游戏')
    if (busy.has(gameId)) throw new ApiError(409, 'busy', `「${game.label}」正在处理，请稍候`)
    const credential = await readCredential(game)
    if (!credential) throw new ApiError(400, 'not-configured', `「${game.label}」尚未保存凭据`)
    busy.add(gameId)
    try {
      let result
      if (gameId === 'epic') {
        result = action === 'checkin'
          ? await epicClaim(credential, { saveCredential: writeEpicCredential })
          : await epicCheck(credential, { saveCredential: writeEpicCredential })
      } else if (gameId === 'genshin' || gameId === 'zzz') {
        result = action === 'checkin' ? await myCheckin(gameId, credential) : await myCheck(gameId, credential)
      } else if (gameId === 'wuwa') {
        result = action === 'checkin'
          ? await kuroCheckin(credential.secret, { makeup: Boolean(options.makeup), manualMakeup: Boolean(options.makeup) })
          : await kuroCheck(credential.secret)
      } else if (gameId === 'nte') {
        result = action === 'checkin' ? await nteCheckin(ctx, credential) : await nteCheck(ctx, credential)
      } else {
        if (action === 'checkin') result = await yyslsCheckin(credential.secret)
        else result = { status: 'unknown', signed: null, roles: [], makeup: null, message: '燕云十六声没有独立的签到状态查询接口。点击“立即签到”后这里会显示结果。' }
      }
      const saved = saveResult(gameId, { ...result, date: cnDate(), checkedAt: Date.now() })
      return saved
    } catch (error) {
      return saveResult(gameId, {
        status: 'error', signed: null, roles: [], makeup: null,
        message: safeMessage(error), date: cnDate(), checkedAt: Date.now(),
      })
    } finally {
      busy.delete(gameId)
    }
  }

  async function configuredGames () {
    const list = []
    for (const game of GAMES) {
      const credential = await readCredential(game)
      if (credential) list.push(game)
    }
    return list
  }

  async function runAuto () {
    if (disposed || autoRunning || !state.settings.autoEnabled) return
    const today = cnDate()
    if (state.autoRunDate === today) return
    if (cnClock() < AUTO_TIME) return
    const available = await configuredGames()
    if (!available.length) return
    autoRunning = true
    let skipped = false
    try {
      for (const game of available) {
        if (disposed) return
        if (busy.has(game.id)) { skipped = true; continue }
        await runGame(game.id, 'checkin', { makeup: state.settings.autoMakeup })
      }
      if (!skipped && !disposed) {
        state.autoRunDate = today
        persist()
      }
    } finally {
      autoRunning = false
    }
  }

  function cleanSecret (raw, game) {
    if (typeof raw !== 'string') throw new ApiError(400, 'invalid-secret', '请填写凭据')
    let value = raw.trim()
    if (!value) throw new ApiError(400, 'invalid-secret', '请填写凭据')
    if (value.length > 30000) throw new ApiError(400, 'invalid-secret', '凭据内容过长，请确认粘贴的是正确的值')
    if (game.id === 'genshin' || game.id === 'zzz') {
      value = normalizeMyCookie(value)
      if (!value || !myHasToken(value)) throw new ApiError(400, 'invalid-secret', 'Cookie 中缺少登录令牌，请复制包含 ltoken_v2、ltuid_v2 的完整 Cookie')
    } else {
      value = value.replace(/^Bearer\s+/i, '').replace(/^["']|["']$/g, '').trim()
      if (!value) throw new ApiError(400, 'invalid-secret', '凭据内容不能为空')
    }
    return value
  }

  async function storeCredential (game, secret, extra = {}) {
    let previous = null
    try { previous = await readCredential(game) } catch {}
    const payload = { secret }
    if (game.id === 'genshin' || game.id === 'zzz') {
      payload.deviceId = extra.deviceId || previous?.deviceId || randomUUID()
    } else if (game.id === 'nte') {
      payload.deviceId = extra.deviceId || previous?.deviceId || randomUUID()
      payload.uid = extra.uid !== undefined ? String(extra.uid || '') : (previous?.uid || '')
    } else if (game.id === 'epic') {
      const jwk = extra.dpopJwk || previous?.dpopJwk
      if (!jwk || typeof jwk !== 'object' || typeof jwk.d !== 'string') {
        throw new ApiError(400, 'invalid-credential', 'Epic 登录凭据不完整，请重新登录 Epic')
      }
      payload.dpopJwk = jwk
      payload.accessToken = typeof extra.accessToken === 'string' ? extra.accessToken : ''
      payload.tokenType = 'Bearer'
      payload.accessExpiresAt = Number.isFinite(extra.accessExpiresAt) ? extra.accessExpiresAt : 0
      payload.refreshExpiresAt = Number.isFinite(extra.refreshExpiresAt) ? extra.refreshExpiresAt : null
      payload.accountId = String(extra.accountId || previous?.accountId || '')
      payload.displayName = String(extra.displayName || previous?.displayName || 'Epic 账号').slice(0, 120)
      payload.updatedAt = Number.isFinite(extra.updatedAt) ? extra.updatedAt : Date.now()
    }
    await ctx.credentials.modifyRecord(credKey(game.id), async () => ({ kind: 'grant', payload }))
    delete state.results[game.id]
    persist()
  }

  async function writeEpicCredential (next) {
    if (!next || typeof next !== 'object' || typeof next.secret !== 'string' || !next.dpopJwk) {
      throw new Error('Epic 登录凭据更新失败：数据不完整，请重新登录 Epic')
    }
    await ctx.credentials.modifyRecord(credKey('epic'), async () => ({ kind: 'grant', payload: { ...next, tokenType: 'Bearer' } }))
  }

  async function handleApi (req, res) {
    const method = req.method || 'GET'
    const url = new URL(req.url || API_PREFIX, 'http://localhost')
    const action = url.pathname.startsWith(`${API_PREFIX}/`) ? url.pathname.slice(API_PREFIX.length + 1) : ''
    try {
      if (method === 'GET') {
        if (action === 'state') return sendJson(res, 200, await viewState())
        throw new ApiError(404, 'not-found', '接口不存在')
      }
      if (method !== 'POST') {
        res.writeHead(405, { allow: 'GET, POST', 'cache-control': 'no-store' })
        res.end()
        return
      }
      const supplied = req.headers['x-daily-checkin-csrf']
      if (!sameSecret(Array.isArray(supplied) ? supplied[0] : supplied, csrfToken)) {
        throw new ApiError(403, 'csrf', '请求校验失败，请刷新页面后重试')
      }
      const body = await readJsonBody(req)
      if (action === 'refresh') {
        let ids = []
        if (typeof body.game === 'string') ids = [body.game]
        else if (Array.isArray(body.games)) ids = body.games.filter(id => typeof id === 'string')
        else ids = (await configuredGames()).map(game => game.id)
        for (const id of ids) {
          if (!GAME_MAP.has(id)) continue
          if (!(await readCredential(GAME_MAP.get(id)))) continue
          await runGame(id, 'check')
        }
        return sendJson(res, 200, { ok: true, state: await viewState() })
      }
      if (action === 'checkin') {
        let ids
        if (typeof body.game === 'string') ids = [body.game]
        else if (Array.isArray(body.games)) ids = body.games.filter(id => typeof id === 'string')
        else ids = (await configuredGames()).map(game => game.id)
        if (!ids.length) throw new ApiError(400, 'not-configured', '还没有保存任何游戏凭据')
        for (const id of ids) {
          if (!GAME_MAP.has(id)) throw new ApiError(400, 'unknown-game', '未知的游戏')
          const credential = await readCredential(GAME_MAP.get(id))
          if (!credential) throw new ApiError(400, 'not-configured', `「${GAME_MAP.get(id).label}」尚未保存凭据`)
          if (busy.has(id)) throw new ApiError(409, 'busy', `「${GAME_MAP.get(id).label}」正在处理，请稍候`)
        }
        for (const id of ids) {
          await runGame(id, 'checkin', { makeup: body.makeup === true })
        }
        return sendJson(res, 200, { ok: true, state: await viewState() })
      }
      if (action === 'save') {
        const game = GAME_MAP.get(body.game)
        if (!game) throw new ApiError(400, 'unknown-game', '未知的游戏')
        if (game.id === 'epic') {
          throw new ApiError(400, 'login-required', 'Epic 仅支持通过“登录 Epic”进行官方授权，不能手动粘贴凭据')
        }
        const secret = cleanSecret(body.secret, game)
        await storeCredential(game, secret, game.id === 'nte' ? { uid: '' } : {})
        return sendJson(res, 200, { ok: true, state: await viewState() })
      }
      if (action === 'login/start') {
        if (body.game === 'epic') {
          if (disposed) throw new ApiError(409, 'disposed', '插件正在关闭，请稍后再试')
          const login = await epicLoginManager.start()
          return sendJson(res, 200, { ok: true, login, state: await viewState() })
        }
        if (typeof body.game !== 'string' || !supportedLoginGame(body.game)) {
          throw new ApiError(400, 'login-unsupported', '这个游戏暂不支持自动登录，请使用手动粘贴凭据')
        }
        const login = await loginManager.start(body.game)
        return sendJson(res, 200, { ok: true, login, state: await viewState() })
      }
      if (action === 'login/cancel') {
        if (typeof body.game !== 'string') throw new ApiError(400, 'invalid-request', '缺少游戏标识')
        const cancelled = body.game === 'epic' ? epicLoginManager.cancel() : loginManager.cancel(body.game)
        return sendJson(res, 200, { ok: true, cancelled, state: await viewState() })
      }
      if (action === 'nte/send-code') {
        const phone = typeof body.phone === 'string' ? body.phone.trim() : ''
        if (!/^1[3-9]\d{9}$/.test(phone)) throw new ApiError(400, 'invalid-phone', '请输入正确的 11 位手机号')
        if (ntePending && ntePending.phone === phone) {
          const elapsed = Date.now() - ntePending.lastSentAt
          if (elapsed < 60_000) {
            throw new ApiError(429, 'too-soon', `请 ${Math.ceil((60_000 - elapsed) / 1000)} 秒后再获取验证码`)
          }
        }
        const deviceId = ntePending?.phone === phone ? ntePending.deviceId : randomNteDeviceId()
        try {
          await sendNteCode(phone, deviceId)
        } catch (error) {
          throw new ApiError(400, 'nte-code-failed', safeMessage(error, 220))
        }
        ntePending = { phone, deviceId, lastSentAt: Date.now() }
        return sendJson(res, 200, { ok: true, message: '验证码已发送，请查看手机短信，并在验证码输入框中填写。' })
      }
      if (action === 'nte/login') {
        if (nteLoginInFlight) throw new ApiError(409, 'busy', '正在登录异环，请稍候')
        const phone = typeof body.phone === 'string' ? body.phone.trim() : ''
        const code = typeof body.code === 'string' ? body.code.trim() : ''
        if (!/^1[3-9]\d{9}$/.test(phone)) throw new ApiError(400, 'invalid-phone', '请输入正确的 11 位手机号')
        if (!/^\d{4,8}$/.test(code)) throw new ApiError(400, 'invalid-code', '请输入短信中的数字验证码')
        if (!ntePending || ntePending.phone !== phone) {
          throw new ApiError(400, 'code-required', '请先获取手机验证码，再填写验证码登录')
        }
        if (Date.now() - ntePending.lastSentAt > 10 * 60 * 1000) {
          ntePending = null
          throw new ApiError(400, 'code-expired', '验证码已过期，请重新获取')
        }
        nteLoginInFlight = true
        let account
        try {
          account = await loginNte(phone, code, ntePending.deviceId)
        } catch (error) {
          throw new ApiError(400, 'nte-login-failed', safeMessage(error, 220))
        } finally {
          nteLoginInFlight = false
        }
        ntePending = null
        const game = GAME_MAP.get('nte')
        await storeCredential(game, account.refreshToken, { deviceId: account.deviceId, uid: account.uid })
        try { await runGame('nte', 'check') } catch {}
        return sendJson(res, 200, { ok: true, message: '登录成功，异环凭据已自动保存。', state: await viewState() })
      }
      if (action === 'remove') {
        const game = GAME_MAP.get(body.game)
        if (!game) throw new ApiError(400, 'unknown-game', '未知的游戏')
        if (game.id === 'epic') epicLoginManager.cancel()
        await ctx.credentials.deleteRecord(credKey(game.id))
        delete state.results[game.id]
        persist()
        return sendJson(res, 200, { ok: true, state: await viewState() })
      }
      if (action === 'settings') {
        if (typeof body.autoEnabled === 'boolean') state.settings.autoEnabled = body.autoEnabled
        if (typeof body.autoMakeup === 'boolean') state.settings.autoMakeup = body.autoMakeup
        persist()
        if (state.settings.autoEnabled) setTimeout(() => { runAuto().catch(() => {}) }, 80)
        return sendJson(res, 200, { ok: true, state: await viewState() })
      }
      throw new ApiError(404, 'not-found', '接口不存在')
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500
      const code = typeof error?.code === 'string' ? error.code : 'internal'
      const message = safeMessage(error, 420)
      if (status >= 500) console.warn('[daily-checkin] API error:', error)
      if (!res.headersSent) sendJson(res, status, { ok: false, error: { code, message } })
      else { try { res.end() } catch {} }
    }
  }

  ctx.effect(() => {
    const disposeRoute = ctx.webServer.register({
      kind: 'prefix',
      path: API_PREFIX,
      auth: 'required',
      handler: handleApi,
    })
    autoTimer = setInterval(() => { runAuto().catch(() => {}) }, 60_000)
    autoTimer.unref?.()
    autoBoot = setTimeout(() => { runAuto().catch(() => {}) }, 2500)
    autoBoot.unref?.()
    return () => {
      disposed = true
      if (autoTimer) clearInterval(autoTimer)
      if (autoBoot) clearTimeout(autoBoot)
      ntePending = null
      loginManager.dispose()
      epicLoginManager.dispose()
      try { disposeRoute() } catch {}
    }
  })
}
