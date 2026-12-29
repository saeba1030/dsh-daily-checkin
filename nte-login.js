/**
 * 异环（塔吉多）官方短信登录的协议移植。
 *
 * 协议来自开源的塔吉多登录实现。这里只负责“手机号 + 验证码 → 塔吉多 refreshToken”；
 * 凭据的验证、保存和后续轮换仍由插件主体完成。手机号、验证码和 token 都不写日志。
 */
import { createCipheriv, createHash, randomInt } from 'node:crypto'

const ENDPOINTS = {
  captcha: 'https://user.laohu.com/m/newApi/sendPhoneCaptchaWithOutLogin',
  login: 'https://user.laohu.com/openApi/sms/new/login',
  userCenter: 'https://bbs-api.tajiduo.com/usercenter/api/login',
}

const LAOHU = {
  type: '16', areaCodeId: '1',
  secret: '89155cc4e8634ec5b1b6364013b23e3e',
  userCenterAppId: '10551',
  deviceType: 'TB321FU', deviceName: 'TB321FU', deviceModel: 'TB321FU', deviceSys: '15',
  versionCode: '32', sdkVersion: '4.327.1',
  bid: 'com.pwrd.cloud.yh.laohu', channelId: '1',
}
const CLOUD_APP_ID = '10597'
const CLOUD_SECRET = 'f1b7f11fc3774f898e387368cce4da04'
const CLOUD_UA = 'LaohuSDK/4.327.1 (android os 15;mobile  manufacturer LENOVO; model TB321FU)'
const USER_CENTER = { appVersion: '1.2.5', secret: 'pUds3dfMkl', userAgent: 'okhttp/4.12.0' }
const ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'

export function nteSign (params, secret) {
  const keys = Object.keys(params).sort()
  const text = keys.map(key => String(params[key])).join('') + secret
  return createHash('md5').update(text, 'utf8').digest('hex')
}

/** AES-128-ECB + PKCS#7，密钥为 secret 最后 16 个字符。 */
export function nteEncrypt (text, secret) {
  const cipher = createCipheriv('aes-128-ecb', Buffer.from(secret.slice(-16), 'utf8'), null)
  cipher.setAutoPadding(true)
  return Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]).toString('base64')
}

export function makeDs (nowMs = Date.now(), nonce = randomNonce()) {
  const timestamp = String(Math.floor(nowMs / 1000))
  const digest = createHash('md5')
    .update(`${timestamp}${nonce}${USER_CENTER.appVersion}${USER_CENTER.secret}`, 'utf8').digest('hex')
  return `${timestamp},${nonce},${digest}`
}

function randomNonce () {
  let value = ''
  for (let i = 0; i < 8; i += 1) value += ALPHABET[randomInt(ALPHABET.length)]
  return value
}

function errorMessage (payload, fallback) {
  const message = payload?.message || payload?.msg
  return typeof message === 'string' && message.trim() ? message.trim().slice(0, 180) : fallback
}

async function parseResponse (response, label) {
  let text
  let payload
  try {
    text = await response.text()
    payload = JSON.parse(text)
  } catch {
    throw new Error(`${label}服务返回了无法识别的内容，请稍后再试`)
  }
  if (!response.ok) {
    throw new Error(`${label}失败（HTTP ${response.status}）：${errorMessage(payload, '服务暂时不可用')}`)
  }
  return payload
}

function isOk (payload) {
  const code = Number(payload?.code)
  return Number.isFinite(code) && code === 0
}

async function postForm (url, body, headers, label) {
  let response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers,
      body: new URLSearchParams(body).toString(),
      signal: AbortSignal.timeout(20_000),
    })
  } catch {
    throw new Error(`${label}失败，请检查网络连接后重试`)
  }
  return await parseResponse(response, label)
}

export function randomNteDeviceId () {
  let value = ''
  for (let i = 0; i < 32; i += 1) value += '0123456789abcdef'[randomInt(16)]
  return value
}

/** 给异环注册手机号发送登录验证码（短信为明文手机号表单，签名见 nteSign）。 */
export async function sendNteCode (phone, deviceId, { now = Date.now() } = {}) {
  if (!/^1[3-9]\d{9}$/.test(phone)) throw new Error('请输入正确的 11 位手机号')
  const data = {
    deviceType: LAOHU.deviceType,
    type: LAOHU.type,
    deviceId,
    deviceName: LAOHU.deviceName,
    versionCode: LAOHU.versionCode,
    t: String(Math.floor(now / 1000)),
    areaCodeId: LAOHU.areaCodeId,
    appId: CLOUD_APP_ID,
    deviceSys: LAOHU.deviceSys,
    cellphone: phone,
    deviceModel: LAOHU.deviceModel,
    sdkVersion: LAOHU.sdkVersion,
    bid: LAOHU.bid,
    channelId: LAOHU.channelId,
  }
  data.sign = nteSign(data, CLOUD_SECRET)
  const payload = await postForm(ENDPOINTS.captcha, data, {
    'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
    'User-Agent': CLOUD_UA,
  }, '发送验证码')
  if (!isOk(payload)) throw new Error(`发送验证码失败：${errorMessage(payload, '请稍后再试')}`)
  return true
}

/**
 * 用短信验证码登录，然后把一次性的劳虎登录 token 换成塔吉多用户中心的 refreshToken。
 * 返回 { refreshToken, uid, deviceId }，它可以直接保存成异环凭据。
 */
export async function loginNte (phone, code, deviceId, { now = Date.now() } = {}) {
  if (!/^1[3-9]\d{9}$/.test(phone)) throw new Error('请输入正确的 11 位手机号')
  if (!/^\d{4,8}$/.test(code)) throw new Error('请输入短信中的数字验证码')
  const data = {
    deviceType: LAOHU.deviceType,
    idfa: '', sign: '', adm: '',
    type: LAOHU.type,
    deviceId,
    version: LAOHU.versionCode,
    deviceName: LAOHU.deviceName,
    mac: '',
    t: String(now),
    areaCodeId: LAOHU.areaCodeId,
    captcha: nteEncrypt(code, CLOUD_SECRET),
    appId: CLOUD_APP_ID,
    deviceSys: LAOHU.deviceSys,
    cellphone: nteEncrypt(phone, CLOUD_SECRET),
    deviceModel: LAOHU.deviceModel,
    sdkVersion: LAOHU.sdkVersion,
    bid: LAOHU.bid,
    channelId: LAOHU.channelId,
  }
  data.sign = nteSign(data, CLOUD_SECRET)
  const payload = await postForm(ENDPOINTS.login, data, {
    'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
    'User-Agent': CLOUD_UA,
  }, '登录')
  if (!isOk(payload)) throw new Error(`登录失败：${errorMessage(payload, '验证码可能已过期，请重新获取')}`)
  const result = payload.result || {}
  const token = result.token
  const userId = result.userId
  if (!token || userId === undefined || userId === null) throw new Error('登录返回缺少必要信息，请稍后再试')

  const center = await postForm(ENDPOINTS.userCenter, {
    token,
    userIdentity: String(userId),
    appId: LAOHU.userCenterAppId,
  }, {
    platform: 'android',
    'Content-Type': 'application/x-www-form-urlencoded',
    Accept: 'application/json, text/plain, */*',
    deviceId,
    Authorization: '',
    appVersion: USER_CENTER.appVersion,
    uid: '0',
    'debug-uid': '3',
    ds: makeDs(now),
    'User-Agent': USER_CENTER.userAgent,
  }, '用户中心登录')
  if (!isOk(center)) throw new Error(`用户中心登录失败：${errorMessage(center, '请稍后再试')}`)
  const account = center.data || {}
  if (!account.accessToken || !account.refreshToken) throw new Error('用户中心返回缺少必要信息，请稍后再试')
  return {
    refreshToken: account.refreshToken,
    uid: String(account.uid || userId),
    deviceId,
  }
}
