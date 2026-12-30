/**
 * Epic Games Store 每周免费游戏：官方授权登录、免费清单发现、入库检查与领取。
 *
 * 只使用 Epic 的公开接口，不依赖第三方库。领取前会再次核对价格必须为 0；
 * 购买接口返回成功也不作为成功依据，最终只认账号 entitlements 中出现的入库记录。
 */
import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign as signData } from 'node:crypto'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { resolveLoginBrowser } from './browser-login.js'

export const EPIC_CLIENT_ID = 'c85f4c6238b04d3399bc0080e83b83fc'
const EPIC_CLIENT_SECRET = '1371757d-23ee-4676-90cc-f6948e98b7ed'
const EPIC_UA = 'EpicGamesLauncher/0.135.0+g3516e57'
const ACCOUNT_BASE = 'https://account-public-service-prod03.ol.epicgames.com'
const ACCOUNT_TOKEN_URL = `${ACCOUNT_BASE}/account/api/oauth/token`
const ACCOUNT_EXCHANGE_URL = `${ACCOUNT_BASE}/account/api/oauth/exchange`
const FREE_GAMES_URL = 'https://store-site-backend-static-ipv4.ak.epicgames.com/freeGamesPromotions'
const LAUNCHER_GRAPHQL_URL = 'https://launcher.store.epicgames.com/graphql'
const ENTITLEMENTS_URL = 'https://entitlement-public-service-prod08.ol.epicgames.com/entitlement/api/account'
const PURCHASE_URL = 'https://purchase-service-prod-public.cdce.live.use1a.on.epicgames.com/purchase'
const REDIRECT_PATH = '/launcher/authorized'
const LOGIN_URL = 'https://www.epicgames.com/id/login'
const SISU_SCOPES = 'basic_profile friends_list country presence'
const REFRESH_MARGIN_MS = 60_000

const EPIC_FREE_LINK = 'https://store.epicgames.com/zh-CN/free-games'

const SEARCH_QUERY = `query ResolveFreeGameOffer($keywords: String!, $country: String!, $locale: String!, $allowCountries: String!) {
  Catalog {
    searchStore(keywords: $keywords, country: $country, allowCountries: $allowCountries, locale: $locale, count: 20) {
      elements {
        title
        id
        namespace
        productSlug
        urlSlug
        isCodeRedemptionOnly
        offerType
        items { id namespace }
        seller { id name }
        offerMappings { pageSlug pageType }
        catalogNs { mappings { pageSlug pageType } }
      }
    }
  }
}`

const PRICE_QUERY = `query getOfferPrice($namespace: String!, $offerId: String!, $country: String!) {
  Catalog {
    catalogOffer(namespace: $namespace, id: $offerId) {
      id
      title
      price(country: $country) {
        totalPrice {
          originalPrice
          discountPrice
          currencyCode
          fmtPrice(locale: "zh-CN") { originalPrice discountPrice }
        }
      }
    }
  }
}`

function epicError (message, code = '') {
  const error = new Error(message)
  if (code) error.code = code
  return error
}

function safeText (error, max = 180) {
  const text = String(error?.message || error || '未知错误').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function cleanSlug (value) {
  if (Array.isArray(value)) value = value.find(item => typeof item === 'string' && item.trim()) || ''
  let text = typeof value === 'string' ? value.trim() : ''
  if (!text || text === '[]' || text === 'null') return ''
  text = text.replace(/^\/+|\/+$/g, '')
  if (text.endsWith('/home')) text = text.slice(0, -5)
  return text.replace(/^\/+|\/+$/g, '')
}

function normalizeStoreSlug (value) {
  return cleanSlug(value).replace(/^p\//i, '').replace(/^\/+|\/+$/g, '').toLowerCase()
}

function responseHeader (response, name) {
  const headers = response?.headers
  if (!headers) return ''
  if (typeof headers.get === 'function') return headers.get(name) || ''
  const wanted = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return Array.isArray(value) ? value[0] || '' : String(value ?? '')
  }
  return ''
}

async function readJsonResponse (response, label) {
  let text = ''
  try { text = await response.text() } catch { throw epicError(`${label}失败：读取响应异常`) }
  let data = null
  try { data = text ? JSON.parse(text) : null } catch {}
  if (!response.ok) {
    const detail = data && typeof data === 'object'
      ? (data.errorMessage || data.message || data.error_description || data.error || '')
      : ''
    const error = epicError(`${label}失败：HTTP ${response.status}${detail ? `（${String(detail).slice(0, 160)}）` : ''}`, response.status === 401 ? 'epic-unauthorized' : '')
    error.status = response.status
    throw error
  }
  if (data === null || typeof data !== 'object') throw epicError(`${label}失败：接口返回了非 JSON 内容`)
  return data
}

export async function epicGraphql (query, variables, fetchImpl = globalThis.fetch) {
  let response
  try {
    response = await fetchImpl(LAUNCHER_GRAPHQL_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': EPIC_UA },
      body: JSON.stringify({ query, variables }),
    })
  } catch (error) {
    throw epicError(`Epic 商店请求失败：网络请求异常（${safeText(error)}）`)
  }
  const data = await readJsonResponse(response, 'Epic 商店请求')
  if (Array.isArray(data.errors) && data.errors.length) {
    const message = String(data.errors[0]?.message || '未知 GraphQL 错误').slice(0, 180)
    throw epicError(`Epic 商店查询失败：${message}`)
  }
  return data
}

function activePromotion (element, now) {
  for (const group of element?.promotions?.promotionalOffers || []) {
    for (const window of group?.promotionalOffers || []) {
      if (Number(window?.discountSetting?.discountPercentage) !== 0) continue
      const start = Date.parse(window?.startDate)
      const end = Date.parse(window?.endDate)
      if (Number.isFinite(start) && Number.isFinite(end) && now >= start && now < end) {
        return { start, end }
      }
    }
  }
  return null
}

function baseOffer (element, window) {
  const mappings = [...(element?.offerMappings || []), ...(element?.catalogNs?.mappings || [])]
  const productHome = mappings.find(mapping => String(mapping?.pageType || '').toLowerCase() === 'producthome')
  return {
    title: String(element?.title || 'Epic 免费游戏').trim(),
    namespace: String(element?.namespace || ''),
    offerId: String(element?.id || ''),
    feedNamespace: String(element?.namespace || ''),
    feedOfferId: String(element?.id || ''),
    productSlug: cleanSlug(element?.productSlug),
    slug: cleanSlug(productHome?.pageSlug) || cleanSlug(element?.urlSlug),
    offerType: String(element?.offerType || ''),
    isCodeRedemptionOnly: Boolean(element?.isCodeRedemptionOnly),
    seller: String(element?.seller?.name || ''),
    catalogItemIds: Array.isArray(element?.items)
      ? element.items.filter(item => item?.id && (!item.namespace || item.namespace === element.namespace)).map(item => String(item.id))
      : [],
    originalPrice: Number(element?.price?.totalPrice?.originalPrice || 0),
    discountPrice: Number(element?.price?.totalPrice?.discountPrice || 0),
    currency: String(element?.price?.totalPrice?.currencyCode || ''),
    start: window.start,
    end: window.end,
    unresolved: false,
    unresolvedReason: '',
    url: '',
  }
}

/** Pure parser for the freeGamesPromotions feed. Only currently active 0%-off offers are returned. */
export function parseEpicFreeGames (payload, now = Date.now()) {
  const elements = payload?.data?.Catalog?.searchStore?.elements
  if (!Array.isArray(elements)) throw epicError('Epic 免费游戏接口返回格式异常')
  const active = []
  const seen = new Set()
  for (const element of elements) {
    const window = activePromotion(element, now)
    if (!window) continue
    const offer = baseOffer(element, window)
    if (!offer.namespace || !offer.offerId) continue
    const key = `${offer.feedNamespace}/${offer.feedOfferId}`
    if (seen.has(key)) continue
    seen.add(key)
    active.push(offer)
  }
  return active
}

function looksLikePlaceholder (offer) {
  const text = `${offer.title} ${offer.slug} ${offer.productSlug}`.toLowerCase()
  if (text.includes('mystery') || text.includes('神秘')) return true
  if (offer.isCodeRedemptionOnly && offer.offerType.toUpperCase() === 'OTHERS' && offer.originalPrice === 0 && offer.discountPrice === 0) return true
  if (offer.isCodeRedemptionOnly && offer.seller.toLowerCase().includes('epic dev test')) return true
  return false
}

function looksLikeMysteryTitle (title) {
  const text = String(title || '').trim().toLowerCase()
  return text.includes('mystery game') || text.includes('神秘游戏')
}

function pageSlugs (offer) {
  return new Set([offer.productSlug, offer.slug].map(normalizeStoreSlug).filter(Boolean))
}

function searchMappings (element) {
  return [...(element?.offerMappings || []), ...(element?.catalogNs?.mappings || [])]
}

function matchProductHome (element, wanted) {
  for (const mapping of searchMappings(element)) {
    if (String(mapping?.pageType || '').toLowerCase() !== 'producthome') continue
    const slug = normalizeStoreSlug(mapping?.pageSlug)
    if (slug && wanted.has(slug)) return slug
  }
  return ''
}

function searchSlug (element) {
  const home = searchMappings(element).find(mapping => String(mapping?.pageType || '').toLowerCase() === 'producthome')
  return cleanSlug(home?.pageSlug) || cleanSlug(element?.productSlug) || cleanSlug(element?.urlSlug)
}

function isPlaceholderSearchElement (element, feed) {
  if (!element?.id || !element?.namespace) return true
  if (element.id === feed.feedOfferId && element.namespace === feed.feedNamespace) return true
  if (feed.feedNamespace && element.namespace === feed.feedNamespace) return true
  if (element.isCodeRedemptionOnly) return true
  if (String(element.seller?.name || '').toLowerCase().includes('epic dev test')) return true
  if (String(element.offerType || '').toUpperCase() === 'OTHERS') return true
  return false
}

async function searchStoreElements (keywords, { fetchImpl, country, locale }) {
  const exact = String(keywords || '').trim()
  const trimmed = exact.replace(/[!?.。！？：:™®©\s]+$/g, '').trim()
  const queries = trimmed && trimmed !== exact ? [exact, trimmed] : [exact]
  let elements = []
  for (const keyword of queries) {
    if (!keyword) continue
    const data = await epicGraphql(SEARCH_QUERY, { keywords: keyword, country, locale, allowCountries: country }, fetchImpl)
    elements = data?.data?.Catalog?.searchStore?.elements
    if (!Array.isArray(elements)) throw epicError('Epic 搜索接口返回格式异常')
    if (elements.length) break
  }
  return elements
}

async function resolveRealOffer (feed, { fetchImpl, country, locale }) {
  if (looksLikeMysteryTitle(feed.title)) return { unresolved: true, reason: '游戏尚未揭晓标题，暂不能确定真实商店 offer' }
  let elements
  try { elements = await searchStoreElements(feed.title, { fetchImpl, country, locale }) } catch (error) {
    return { unresolved: true, reason: safeText(error) }
  }
  const wanted = pageSlugs(feed)
  let candidates = elements.filter(element => !isPlaceholderSearchElement(element, feed) && wanted.has(matchProductHome(element, wanted)))
  if (!candidates.length) {
    // Some catalog entries no longer carry productHome; accept a non-placeholder
    // search result whose visible title exactly matches what the feed revealed.
    candidates = elements.filter(element => !isPlaceholderSearchElement(element, feed) && String(element.title || '').trim().toLowerCase() === feed.title.toLowerCase())
  }
  const baseGames = candidates.filter(element => String(element.offerType || '').toUpperCase() === 'BASE_GAME')
  if (baseGames.length) candidates = baseGames
  if (candidates.length !== 1) {
    return { unresolved: true, reason: candidates.length ? '搜索到多个可能的真实商店 offer，已停止猜测' : '未找到匹配的真实商店 offer' }
  }
  const chosen = candidates[0]
  // Epic 的购物 offer id 与账号游戏库里 entitlement.catalogItemId 不是同一个 ID。
  // 占位活动解析成真实 offer 后必须一并保留 items，否则已经入库的游戏会被误判为未入库。
  const catalogItemIds = [...new Set((Array.isArray(chosen.items) ? chosen.items : [])
    .filter(item => item?.id && (!item.namespace || String(item.namespace) === String(chosen.namespace)))
    .map(item => String(item.id)))]
  if (!catalogItemIds.length) {
    return { unresolved: true, reason: '已解析到商店 offer，但缺少对应的游戏库条目 ID，已停止领取' }
  }
  return {
    unresolved: false,
    namespace: String(chosen.namespace),
    offerId: String(chosen.id),
    title: String(chosen.title || feed.title).trim(),
    slug: searchSlug(chosen) || feed.slug || feed.productSlug,
    productSlug: cleanSlug(chosen.productSlug) || feed.productSlug,
    catalogItemIds,
  }
}

/** Discover and safely resolve this period's currently claimable free games. */
export async function discoverEpicGames ({ fetchImpl = globalThis.fetch, now = Date.now(), country = 'CN', locale = 'zh-CN' } = {}) {
  const url = new URL(FREE_GAMES_URL)
  url.searchParams.set('locale', locale)
  url.searchParams.set('country', country)
  url.searchParams.set('allowCountries', country)
  let response
  try { response = await fetchImpl(url.toString(), { headers: { Accept: 'application/json', 'User-Agent': EPIC_UA } }) } catch (error) {
    throw epicError(`读取 Epic 免费游戏清单失败：网络请求异常（${safeText(error)}）`)
  }
  const payload = await readJsonResponse(response, '读取 Epic 免费游戏清单')
  const active = parseEpicFreeGames(payload, now)
  const out = []
  const seenResolved = new Set()
  for (const original of active) {
    let offer = original
    if (looksLikePlaceholder(original)) {
      const resolved = await resolveRealOffer(original, { fetchImpl, country, locale })
      if (resolved.unresolved) {
        offer = { ...original, unresolved: true, unresolvedReason: resolved.reason || '未找到匹配的真实商店 offer', offerSource: 'unresolved', catalogItemIds: [], url: EPIC_FREE_LINK }
      } else {
        offer = {
          ...original,
          title: resolved.title || original.title,
          namespace: resolved.namespace,
          offerId: resolved.offerId,
          slug: resolved.slug || original.slug,
          productSlug: resolved.productSlug || original.productSlug,
          isCodeRedemptionOnly: false,
          offerType: 'BASE_GAME',
          catalogItemIds: resolved.catalogItemIds,
          offerSource: 'store-search',
          unresolved: false,
          unresolvedReason: '',
          url: `https://store.epicgames.com/zh-CN/p/${resolved.slug || resolved.productSlug || ''}`,
        }
      }
    }
    const resolvedKey = `${offer.namespace}/${offer.offerId}`
    if (seenResolved.has(resolvedKey)) continue
    seenResolved.add(resolvedKey)
    if (!offer.url) offer.url = offer.slug || offer.productSlug ? `https://store.epicgames.com/zh-CN/p/${offer.slug || offer.productSlug}` : EPIC_FREE_LINK
    out.push(offer)
  }
  return out
}

/** Mandatory zero-price guard immediately before any claim request. */
export async function verifyEpicOfferPrice (offer, { fetchImpl = globalThis.fetch, country = 'CN' } = {}) {
  const data = await epicGraphql(PRICE_QUERY, { namespace: offer.namespace, offerId: offer.offerId, country }, fetchImpl)
  const found = data?.data?.Catalog?.catalogOffer
  const total = found?.price?.totalPrice
  if (!found || !total) throw epicError('价格校验失败：商店没有返回该 offer 的价格')
  if (found.id && String(found.id).toLowerCase() !== String(offer.offerId).toLowerCase()) throw epicError('价格校验失败：返回的 offer 与要领取的不一致')
  if (Number(total.discountPrice) !== 0) {
    throw epicError(`当前并非免费（${total.fmtPrice?.discountPrice || total.discountPrice + ' ' + (total.currencyCode || '')}），已取消领取`)
  }
  return { title: String(found.title || offer.title), originalPrice: Number(total.originalPrice || 0), discountPrice: 0, currency: String(total.currencyCode || '') }
}

export function isEpicOwned (offer, entitlements) {
  const ids = new Set([offer.offerId, ...(offer.catalogItemIds || [])].filter(Boolean))
  return Array.isArray(entitlements) && entitlements.some(entitlement =>
    entitlement && entitlement.namespace === offer.namespace && String(entitlement.status || '').toUpperCase() !== 'REVOKED' && ids.has(entitlement.catalogItemId))
}

async function fetchEpicEntitlements (accessToken, accountId, fetchImpl) {
  const pageSize = 1000
  const all = []
  for (let start = 0; start < 100000; start += pageSize) {
    let response
    try {
      response = await fetchImpl(`${ENTITLEMENTS_URL}/${encodeURIComponent(accountId)}/entitlements?start=${start}&count=${pageSize}`, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json', 'User-Agent': EPIC_UA },
      })
    } catch (error) { throw epicError(`读取 Epic 游戏库失败：网络请求异常（${safeText(error)}）`) }
    if (response.status === 401) {
      try { await response.text() } catch {}
      throw epicError('读取 Epic 游戏库失败：登录授权已失效', 'epic-unauthorized')
    }
    let page
    if (!response.ok) {
      const data = await readJsonResponse(response, '读取 Epic 游戏库').catch(error => { throw error })
      page = data
    } else {
      page = await readJsonResponse(response, '读取 Epic 游戏库')
    }
    if (!Array.isArray(page)) throw epicError('读取 Epic 游戏库失败：返回格式异常')
    all.push(...page)
    if (page.length < pageSize) return all
  }
  return all
}

async function quickPurchase (accessToken, accountId, offer, fetchImpl) {
  let response
  try {
    response = await fetchImpl(`${PURCHASE_URL}/api/identities/${encodeURIComponent(accountId)}/quickPurchase`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': EPIC_UA },
      body: JSON.stringify({
        salesChannel: 'Windows-Store-EGSLauncherV2',
        entitlementSource: 'Windows-Store-EGSLauncherV2',
        lineOffers: [{ offerId: offer.offerId, quantity: 1, namespace: offer.namespace }],
      }),
    })
  } catch (error) { throw epicError(`提交 Epic 领取请求失败：网络请求异常（${safeText(error)}）`) }
  let text = ''
  try { text = await response.text() } catch {}
  let data = null
  try { data = text ? JSON.parse(text) : null } catch {}
  if (!response.ok) {
    const detail = data && typeof data === 'object'
      ? (data.errorMessage || data.message || data.errorCode || data.reasonCode || data.error || '')
      : ''
    throw epicError(`提交 Epic 领取请求失败：HTTP ${response.status}${detail ? `（${String(detail).slice(0, 160)}）` : ''}`, response.status === 401 ? 'epic-unauthorized' : '')
  }
  if (!data || typeof data !== 'object') throw epicError('提交 Epic 领取请求失败：接口返回了非 JSON 内容')
  return data
}

const sleepDefault = ms => new Promise(resolve => setTimeout(resolve, ms))

async function waitForEpicOwnership (accessor, offer, { fetchImpl, attempts = 8, intervalMs = 2500, sleep = sleepDefault } = {}) {
  let lastError = null
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const entitlements = await accessor.call(auth => fetchEpicEntitlements(auth.accessToken, auth.accountId, fetchImpl))
      if (isEpicOwned(offer, entitlements)) return true
    } catch (error) {
      if (error?.code === 'epic-unauthorized' || error?.code === 'epic-auth-expired') throw error
      lastError = error
    }
    if (attempt < attempts) await sleep(intervalMs)
  }
  if (lastError) throw lastError
  return false
}

// ---------------------------------------------------------------------------
// OAuth (SISU authorization code + PKCE + DPoP)
// ---------------------------------------------------------------------------

function base64urlJson (value) {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
}

export function generateEpicDpopJwk () {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  return privateKey.export({ format: 'jwk' })
}

function publicJwk (jwk) {
  if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.x || !jwk.y) throw epicError('Epic DPoP 密钥无效，请重新登录 Epic')
  return { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }
}

export function createEpicDpopProof ({ method, url, jwk, nonce = '', now = Date.now(), jti = randomBytes(16).toString('base64url') }) {
  const target = new URL(url)
  target.search = ''
  target.hash = ''
  const header = { typ: 'dpop+jwt', alg: 'ES256', jwk: publicJwk(jwk) }
  const payload = { htm: String(method).toUpperCase(), htu: target.toString(), jti, iat: Math.floor(now / 1000) }
  if (nonce) payload.nonce = nonce
  const input = `${base64urlJson(header)}.${base64urlJson(payload)}`
  const key = createPrivateKey({ key: jwk, format: 'jwk' })
  const signature = signData('sha256', Buffer.from(input, 'utf8'), { key, dsaEncoding: 'ieee-p1363' })
  return `${input}.${signature.toString('base64url')}`
}

async function epicTokenRequest (fields, dpopJwk, { fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  let nonce = ''
  let lastError = null
  for (let attempt = 0; attempt < 2; attempt++) {
    let proof
    try { proof = createEpicDpopProof({ method: 'POST', url: ACCOUNT_TOKEN_URL, jwk: dpopJwk, nonce, now: now() }) } catch (error) {
      throw epicError(safeText(error))
    }
    let response
    try {
      response = await fetchImpl(ACCOUNT_TOKEN_URL, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${EPIC_CLIENT_ID}:${EPIC_CLIENT_SECRET}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          'User-Agent': EPIC_UA,
          DPoP: proof,
        },
        body: new URLSearchParams(fields).toString(),
      })
    } catch (error) { throw epicError(`连接 Epic 登录服务失败：网络请求异常（${safeText(error)}）`) }
    let text = ''
    try { text = await response.text() } catch {}
    let data = null
    try { data = text ? JSON.parse(text) : null } catch {}
    const nextNonce = responseHeader(response, 'dpop-nonce') || (typeof data?.dpop_nonce === 'string' ? data.dpop_nonce : '')
    if (nextNonce) nonce = nextNonce
    const code = String(data?.error || data?.errorCode || '')
    const description = String(data?.error_description || data?.errorMessage || '')
    if (response.ok && data?.access_token && !code && !description) return data
    lastError = epicError(`Epic 登录服务拒绝了请求${code ? `（${code}）` : ''}`, '')
    if (/use_dpop_nonce|dpop[-_ ]?nonce/i.test(`${code} ${description}`) && attempt === 0 && nextNonce) continue
    const expiredMarkers = /invalid_grant|invalid_refresh_token|invalid_token|access_denied|unauthorized/i
    const expired = response.status === 401 || response.status === 403 || expiredMarkers.test(`${code} ${description}`)
    if (expired) throw epicError('Epic 登录授权已过期或被撤销，请重新登录 Epic。', 'epic-auth-expired')
    if (description || code) throw epicError(`Epic 登录服务拒绝了请求：${description || code}`.slice(0, 280))
    throw epicError(`Epic 登录服务返回异常（HTTP ${response.status}）`)
  }
  throw lastError || epicError('Epic 登录请求失败')
}

function parseExpiry (absolute, relativeSeconds, now, fallbackMs) {
  if (absolute) {
    const parsed = Date.parse(absolute)
    if (Number.isFinite(parsed)) return parsed
  }
  const seconds = Number(relativeSeconds)
  if (Number.isFinite(seconds) && seconds > 0) return now + seconds * 1000
  return fallbackMs === undefined ? null : now + fallbackMs
}

function normalizeEpicGrant (grant, previous, dpopJwk, now) {
  if (!grant?.access_token) throw epicError('Epic 登录服务没有返回 access_token')
  const accountId = String(grant.account_id || previous?.accountId || '')
  if (!accountId) throw epicError('Epic 登录服务没有返回账号 ID')
  if (previous?.accountId && grant.account_id && String(grant.account_id) !== previous.accountId) throw epicError('Epic 刷新凭据返回了不同的账号')
  return {
    secret: String(grant.refresh_token || previous?.secret || ''),
    accessToken: String(grant.access_token),
    tokenType: 'Bearer',
    accessExpiresAt: parseExpiry(grant.expires_at, grant.expires_in, now, 60 * 60 * 1000),
    refreshExpiresAt: parseExpiry(grant.refresh_expires_at, grant.refresh_expires_in, now, previous?.refreshExpiresAt ?? null),
    accountId,
    displayName: String(grant.displayName || grant.display_name || previous?.displayName || 'Epic 账号'),
    dpopJwk,
    updatedAt: now,
  }
}

export async function completeEpicAuthorization ({ code, verifier, redirectUri, dpopJwk, fetchImpl = globalThis.fetch, now = () => Date.now() }) {
  const eas = await epicTokenRequest({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri, token_type: 'eas' }, dpopJwk, { fetchImpl, now })
  if (!eas.access_token) throw epicError('Epic 授权没有返回 EAS 访问令牌')
  let response
  try {
    response = await fetchImpl(`${ACCOUNT_EXCHANGE_URL}?consumingClientId=${encodeURIComponent(EPIC_CLIENT_ID)}`, {
      headers: { Authorization: `Bearer ${eas.access_token}`, Accept: 'application/json', 'User-Agent': EPIC_UA },
    })
  } catch (error) { throw epicError(`换取 Epic 登录码失败：网络请求异常（${safeText(error)}）`) }
  const exchange = await readJsonResponse(response, '换取 Epic 登录码')
  if (!exchange.code) throw epicError('Epic 没有返回交换登录码')
  if (exchange.consumingClientId && exchange.consumingClientId !== EPIC_CLIENT_ID) throw epicError('Epic 交换登录码的客户端不匹配')
  const grant = await epicTokenRequest({ grant_type: 'exchange_code', exchange_code: exchange.code, token_type: 'eg1' }, dpopJwk, { fetchImpl, now })
  const stamp = now()
  const result = normalizeEpicGrant(grant, null, dpopJwk, stamp)
  if (!result.secret) throw epicError('Epic 登录服务没有返回 refresh_token')
  return result
}

export async function refreshEpicCredential (credential, { fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  if (!credential?.secret) throw epicError('Epic 登录凭据不完整，请重新登录 Epic。', 'epic-auth-expired')
  if (!credential?.dpopJwk) throw epicError('Epic 登录凭据缺少 DPoP 密钥，请重新登录 Epic。', 'epic-auth-expired')
  const stamp = now()
  if (Number.isFinite(credential.refreshExpiresAt) && credential.refreshExpiresAt <= stamp) throw epicError('Epic 登录授权已过期，请重新登录 Epic。', 'epic-auth-expired')
  const grant = await epicTokenRequest({ grant_type: 'refresh_token', refresh_token: credential.secret, token_type: 'eg1' }, credential.dpopJwk, { fetchImpl, now })
  return normalizeEpicGrant(grant, credential, credential.dpopJwk, now())
}

function createEpicAccessor (credential, { saveCredential, fetchImpl = globalThis.fetch, now = Date.now }) {
  let current = credential
  let refreshUsed = false
  let refreshing = null

  async function refresh () {
    if (refreshUsed) throw epicError('Epic 登录授权已失效，请重新登录 Epic。', 'epic-auth-expired')
    if (!refreshing) {
      refreshing = (async () => {
        const next = await refreshEpicCredential(current, { fetchImpl, now })
        await saveCredential(next)
        current = next
        refreshUsed = true
        return next
      })().finally(() => { refreshing = null })
    }
    return refreshing
  }

  async function get () {
    if (current.accessToken && current.accountId && Number.isFinite(current.accessExpiresAt) && current.accessExpiresAt - now() > REFRESH_MARGIN_MS) return current
    return refresh()
  }

  async function call (fn) {
    let auth = await get()
    try { return await fn(auth) } catch (error) {
      if (error?.code === 'epic-unauthorized' && !refreshUsed) {
        auth = await refresh()
        return await fn(auth)
      }
      throw error
    }
  }
  return { call, get, current: () => current }
}

// ---------------------------------------------------------------------------
// Check and claim
// ---------------------------------------------------------------------------

function epicRole (offer, signed, message) {
  return { name: offer.title || 'Epic 免费游戏', uid: '', signed, message }
}

function discoveryFailureRoles (offers, owned = new Map()) {
  return offers.map(offer => offer.unresolved
    ? epicRole(offer, null, `无法解析真实商店 offer：${offer.unresolvedReason || '未知原因'}`)
    : epicRole(offer, Boolean(owned.get(offer)), owned.get(offer) ? '已入库' : '尚未确认领取状态'))
}

/** Query this week's free games and whether each one is already in the account library. */
export async function epicCheck (credential, { fetchImpl = globalThis.fetch, now = Date.now, saveCredential, country = 'CN', locale = 'zh-CN' } = {}) {
  if (typeof saveCredential !== 'function') throw new Error('saveCredential is required')
  const accessor = createEpicAccessor(credential, { saveCredential, fetchImpl, now })
  const active = await discoverEpicGames({ fetchImpl, now: now(), country, locale })
  if (!active.length) return { status: 'signed', signed: true, message: '本周暂无可领取的免费游戏。', roles: [], makeup: null }
  const entitlements = await accessor.call(auth => fetchEpicEntitlements(auth.accessToken, auth.accountId, fetchImpl))
  const roles = active.map(offer => offer.unresolved
    ? epicRole(offer, null, `无法解析真实商店 offer，已安全跳过：${offer.unresolvedReason || '未找到匹配项'}`)
    : epicRole(offer, isEpicOwned(offer, entitlements), isEpicOwned(offer, entitlements) ? '已入库' : '可领取'))
  const unresolved = active.filter(offer => offer.unresolved).length
  const pending = roles.filter(role => role.signed === false).length
  const owned = roles.filter(role => role.signed === true).length
  if (unresolved && pending === 0) {
    return { status: 'error', signed: null, message: `发现 ${unresolved} 款免费游戏，但未能解析真实商店 offer，已停止领取。`, roles, makeup: null }
  }
  if (pending) {
    const extra = unresolved ? `，另有 ${unresolved} 款暂无法解析` : ''
    return { status: 'unsigned', signed: false, message: `本周有 ${pending} 款免费游戏可领取${extra}；${owned} 款已入库。`, roles, makeup: null }
  }
  return { status: 'signed', signed: true, message: `本周免费游戏均已入库（${active.length} 款），无需重复领取。`, roles, makeup: null }
}

/** Claim all currently free games not already in the account library. */
export async function epicClaim (credential, { fetchImpl = globalThis.fetch, now = Date.now, saveCredential, country = 'CN', locale = 'zh-CN', attempts = 8, intervalMs = 2500, sleep = sleepDefault } = {}) {
  if (typeof saveCredential !== 'function') throw new Error('saveCredential is required')
  const accessor = createEpicAccessor(credential, { saveCredential, fetchImpl, now })
  const active = await discoverEpicGames({ fetchImpl, now: now(), country, locale })
  if (!active.length) return { status: 'signed', signed: true, message: '本周暂无可领取的免费游戏。', roles: [], makeup: null }
  let entitlements = await accessor.call(auth => fetchEpicEntitlements(auth.accessToken, auth.accountId, fetchImpl))
  const roles = []
  let claimed = 0
  let alreadyOwned = 0
  const problems = []
  for (const offer of active) {
    if (offer.unresolved) {
      const reason = offer.unresolvedReason || '未找到匹配的真实商店 offer'
      roles.push(epicRole(offer, null, `无法解析真实商店 offer：${reason}`))
      problems.push(`《${offer.title}》${reason}`)
      continue
    }
    if (isEpicOwned(offer, entitlements)) {
      alreadyOwned++
      roles.push(epicRole(offer, true, '已入库'))
      continue
    }
    try {
      await verifyEpicOfferPrice(offer, { fetchImpl, country })
      let purchaseError = null
      try {
        await accessor.call(auth => quickPurchase(auth.accessToken, auth.accountId, offer, fetchImpl))
      } catch (error) {
        if (error?.code === 'epic-unauthorized' || error?.code === 'epic-auth-expired') throw error
        purchaseError = error
      }
      let owned = false
      try {
        owned = await waitForEpicOwnership(accessor, offer, { fetchImpl, attempts, intervalMs, sleep })
      } catch (error) {
        if (error?.code === 'epic-unauthorized' || error?.code === 'epic-auth-expired') throw error
        if (!purchaseError) purchaseError = error
      }
      if (owned) {
        claimed++
        roles.push(epicRole(offer, true, '已领取，已入库'))
      } else {
        const reason = purchaseError ? safeText(purchaseError) : '领取请求已提交，但尚未在库中确认'
        roles.push(epicRole(offer, false, `领取失败：${reason}`))
        problems.push(`《${offer.title}》${reason}`)
        try { entitlements = await accessor.call(auth => fetchEpicEntitlements(auth.accessToken, auth.accountId, fetchImpl)) } catch {}
      }
    } catch (error) {
      if (error?.code === 'epic-unauthorized' || error?.code === 'epic-auth-expired') throw error
      const reason = safeText(error)
      roles.push(epicRole(offer, false, `领取失败：${reason}`))
      problems.push(`《${offer.title}》${reason}`)
    }
  }
  if (problems.length) {
    const done = claimed + alreadyOwned
    const summary = done ? `已处理 ${done} 款；` : ''
    return { status: 'error', signed: null, message: `${summary}有 ${problems.length} 款未能确认领取：${problems[0]}`, roles, makeup: null }
  }
  const message = claimed
    ? `已领取 ${claimed} 款免费游戏${alreadyOwned ? `，另有 ${alreadyOwned} 款此前已在库中` : ''}，本周免费游戏已全部入库。`
    : `本周免费游戏均已入库（${alreadyOwned} 款），无需重复领取。`
  return { status: 'signed', signed: true, message, roles, makeup: null }
}

// ---------------------------------------------------------------------------
// Desktop browser authorization session
// ---------------------------------------------------------------------------

function htmlPage (title, heading, body) {
  const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]))
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><body style="font-family:system-ui,Segoe UI,sans-serif;padding:36px;line-height:1.65;max-width:680px"><h2>${escape(heading)}</h2><p>${escape(body)}</p></body></html>`
}

function answer (res, status, html) {
  if (res.writableEnded) return
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(html)
}

function defaultOpenUrl (url) {
  const browser = resolveLoginBrowser()
  if (!browser) throw epicError('未找到系统默认浏览器。请先在 Windows「默认应用」中设置浏览器，然后重试。')
  const child = spawn(browser.path, [url], { detached: true, stdio: 'ignore', windowsHide: false })
  child.on('error', () => {})
  child.unref()
}

export class EpicLoginManager {
  constructor ({ onTokens, openUrl = defaultOpenUrl, fetchImpl = globalThis.fetch, timeoutMs = 15 * 60 * 1000, now = Date.now } = {}) {
    if (typeof onTokens !== 'function') throw new TypeError('onTokens is required')
    this.onTokens = onTokens
    this.openUrl = openUrl
    this.fetchImpl = fetchImpl
    this.timeoutMs = timeoutMs
    this.now = now
    this.session = null
    this.disposed = false
  }

  status () {
    if (!this.session) return {}
    const session = this.session
    return { epic: { status: session.status, message: session.message, startedAt: session.startedAt, updatedAt: session.updatedAt } }
  }

  _set (session, status, message) {
    session.status = status
    session.message = message
    session.updatedAt = this.now()
  }

  _closeServer (session) {
    const server = session.server
    session.server = null
    if (server) { try { server.close() } catch {} }
  }

  _finish (session, status, message) {
    if (session.closed) return
    session.closed = true
    if (session.timeout) { clearTimeout(session.timeout); session.timeout = null }
    this._set(session, status, message)
    this._closeServer(session)
  }

  cancel () {
    const session = this.session
    if (!session || session.closed) return false
    session.cancelled = true
    session.closed = true
    if (session.timeout) { clearTimeout(session.timeout); session.timeout = null }
    this._set(session, 'cancelled', '已取消 Epic 登录。')
    this._closeServer(session)
    return true
  }

  async start () {
    if (this.disposed) throw epicError('插件正在关闭，请稍后再试')
    if (this.session && !this.session.closed) this.cancel()
    const stamp = this.now()
    const verifier = randomBytes(48).toString('base64url')
    const state = randomBytes(24).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const dpopJwk = generateEpicDpopJwk()
    const session = {
      status: 'starting', message: '正在准备 Epic 官方授权…', startedAt: stamp, updatedAt: stamp,
      closed: false, cancelled: false, server: null, timeout: null, verifier, state, dpopJwk, redirectUri: '', authUrl: '',
    }
    this.session = session
    try {
      const server = createServer((req, res) => { this._handleRequest(session, req, res).catch(() => { try { answer(res, 500, htmlPage('Epic 授权失败', 'Epic 授权没有完成', '可以关闭此页面并回到 DeepSeek Harness 查看原因。')) } catch {} }) })
      session.server = server
      await new Promise((resolve, reject) => {
        const onError = error => { server.off('error', onError); reject(error) }
        server.once('error', onError)
        server.listen(0, '127.0.0.1', () => { server.off('error', onError); resolve() })
      })
      if (session.closed) return { ...this.status().epic }
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      if (!port) throw epicError('无法创建本机登录回调端口')
      session.redirectUri = `http://127.0.0.1:${port}${REDIRECT_PATH}`
      const url = new URL(LOGIN_URL)
      url.searchParams.set('client_id', EPIC_CLIENT_ID)
      url.searchParams.set('response_type', 'code')
      url.searchParams.set('redirect_uri', session.redirectUri)
      url.searchParams.set('scopes', SISU_SCOPES)
      url.searchParams.set('code_challenge', challenge)
      url.searchParams.set('code_challenge_method', 'S256')
      url.searchParams.set('state', state)
      url.searchParams.set('lang', 'zh-CN')
      url.searchParams.set('prompt', 'select_account')
      session.authUrl = url.toString()
      this._set(session, 'waiting', '已打开默认浏览器进行 Epic 官方授权；请在浏览器中登录并确认，授权完成后会自动返回。')
      session.timeout = setTimeout(() => {
        if (!session.closed) this._finish(session, 'error', 'Epic 登录等待超时，请重新发起登录。')
      }, this.timeoutMs)
      session.timeout.unref?.()
      try { await this.openUrl(session.authUrl) } catch (error) {
        if (!session.closed) this._finish(session, 'error', `无法打开默认浏览器：${safeText(error)}`)
      }
    } catch (error) {
      if (!session.closed) this._finish(session, 'error', `Epic 登录启动失败：${safeText(error)}`)
    }
    return { ...this.status().epic }
  }

  async _handleRequest (session, req, res) {
    let url
    try { url = new URL(req.url || '/', 'http://127.0.0.1') } catch { answer(res, 400, htmlPage('Epic 授权失败', 'Epic 授权没有完成', '回调地址无效。')); return }
    if (req.method !== 'GET' || url.pathname !== REDIRECT_PATH) {
      if (url.pathname === '/favicon.ico') { res.writeHead(204); res.end(); return }
      answer(res, 404, htmlPage('未找到页面', '未找到页面', '这个地址只用于接收 Epic 登录授权回调。'))
      return
    }
    if (this.session !== session || session.closed) {
      answer(res, 410, htmlPage('Epic 授权已结束', '这次授权已结束', '可以关闭此页面并回到 DeepSeek Harness。'))
      return
    }
    if (session.status !== 'waiting') {
      answer(res, 409, htmlPage('Epic 授权处理中', '正在处理这次授权', '可以稍候，或回到 DeepSeek Harness 查看状态。'))
      return
    }
    const oauthError = url.searchParams.get('error')
    if (oauthError) {
      const detail = url.searchParams.get('error_description') || ''
      this._finish(session, 'error', `Epic 授权未完成：${oauthError}${detail ? `（${detail.slice(0, 160)}）` : ''}`)
      answer(res, 400, htmlPage('Epic 授权没有完成', 'Epic 授权没有完成', '可以关闭此页面并回到 DeepSeek Harness 查看原因。'))
      return
    }
    if (!url.searchParams.get('state') || url.searchParams.get('state') !== session.state) {
      // Do not let a bad or stale callback terminate a still-waiting legitimate login.
      answer(res, 400, htmlPage('Epic 授权校验失败', 'Epic 授权校验失败', '回调的 state 不匹配。请回到 DeepSeek Harness 重新发起登录。'))
      return
    }
    const code = url.searchParams.get('code')
    if (!code) {
      answer(res, 400, htmlPage('Epic 授权没有完成', 'Epic 授权没有完成', '回调中没有授权码，请回到 DeepSeek Harness 重试。'))
      return
    }
    this._set(session, 'verifying', '已收到 Epic 授权回调，正在换取并保存登录凭据…')
    try {
      if (this.session !== session || session.closed) return
      const credential = await completeEpicAuthorization({ code, verifier: session.verifier, redirectUri: session.redirectUri, dpopJwk: session.dpopJwk, fetchImpl: this.fetchImpl, now: this.now })
      if (this.session !== session || session.closed) {
        answer(res, 409, htmlPage('Epic 授权已结束', '这次授权已结束', '可以关闭此页面并回到 DeepSeek Harness。'))
        return
      }
      await this.onTokens(credential)
      if (this.session !== session || session.closed) {
        answer(res, 409, htmlPage('Epic 授权已结束', '这次授权已结束', '可以关闭此页面并回到 DeepSeek Harness。'))
        return
      }
      this._finish(session, 'saved', 'Epic 登录成功，凭据已自动保存并开始查询免费游戏。')
      answer(res, 200, htmlPage('Epic 授权完成', 'Epic 授权完成', '可以关闭这个页面，回到 DeepSeek Harness 查看本周免费游戏。'))
    } catch (error) {
      if (session.closed) { answer(res, 409, htmlPage('Epic 授权已结束', '这次授权已结束', '可以关闭此页面并回到 DeepSeek Harness。')); return }
      const message = safeText(error, 220)
      this._finish(session, 'error', `Epic 登录失败：${message}`)
      answer(res, 400, htmlPage('Epic 授权没有完成', 'Epic 授权没有完成', `${message}。可以关闭此页面并回到 DeepSeek Harness 重试。`))
    }
  }

  dispose () {
    this.disposed = true
    if (this.session && !this.session.closed) this.cancel()
    this.session = null
  }
}

export const EPIC_LINK = EPIC_FREE_LINK
