import assert from 'node:assert/strict'
import { createPublicKey, verify } from 'node:crypto'
import test from 'node:test'
import {
  EPIC_CLIENT_ID,
  EpicLoginManager,
  completeEpicAuthorization,
  createEpicDpopProof,
  discoverEpicGames,
  epicCheck,
  epicClaim,
  generateEpicDpopJwk,
  isEpicOwned,
  parseEpicFreeGames,
  refreshEpicCredential,
  verifyEpicOfferPrice,
} from '../epic.js'

const NOW = Date.parse('2026-12-30T04:00:00Z')
const HOUR = 60 * 60 * 1000

function json (data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } })
}

function promotion ({ discount = 0, start = NOW - HOUR, end = NOW + HOUR } = {}) {
  return {
    promotions: {
      promotionalOffers: [{
        promotionalOffers: [{
          discountSetting: { discountPercentage: discount },
          startDate: new Date(start).toISOString(),
          endDate: new Date(end).toISOString(),
        }],
      }],
    },
  }
}

function offerElement (overrides = {}) {
  return {
    title: 'Free Game',
    id: 'offer-1',
    namespace: 'ns-1',
    productSlug: 'free-game',
    urlSlug: 'free-game',
    offerType: 'BASE_GAME',
    isCodeRedemptionOnly: false,
    offerMappings: [{ pageType: 'productHome', pageSlug: 'free-game' }],
    price: { totalPrice: { originalPrice: 9900, discountPrice: 0, currencyCode: 'CNY' } },
    ...promotion(),
    ...overrides,
  }
}

function freeFeed (elements) {
  return { data: { Catalog: { searchStore: { elements } } } }
}

function credential (overrides = {}) {
  return {
    secret: 'refresh-token-1',
    accessToken: 'access-token-1',
    tokenType: 'Bearer',
    accessExpiresAt: NOW + HOUR,
    refreshExpiresAt: NOW + 30 * 24 * HOUR,
    accountId: 'account-1',
    displayName: 'Tester',
    dpopJwk: generateEpicDpopJwk(),
    updatedAt: NOW,
    ...overrides,
  }
}

function decodeProof (proof) {
  const [encodedHeader, encodedPayload, encodedSignature] = proof.split('.')
  const header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8'))
  const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'))
  const key = createPublicKey({ key: header.jwk, format: 'jwk' })
  const valid = verify(
    'sha256',
    Buffer.from(`${encodedHeader}.${encodedPayload}`),
    { key, dsaEncoding: 'ieee-p1363' },
    Buffer.from(encodedSignature, 'base64url'),
  )
  return { header, payload, valid }
}

test('Epic 免费清单只取当前有效的 0 折扣游戏', () => {
  const elements = [
    offerElement({ id: 'active', title: 'Active Game' }),
    offerElement({ id: 'upcoming', title: 'Upcoming Game', ...promotion({ start: NOW + HOUR, end: NOW + 2 * HOUR }) }),
    offerElement({ id: 'expired', title: 'Expired Game', ...promotion({ start: NOW - 2 * HOUR, end: NOW - HOUR }) }),
    offerElement({ id: 'discounted', title: 'Not Fully Free', ...promotion({ discount: 25 }) }),
    offerElement({ id: 'active', title: 'Active Game' }),
  ]
  const games = parseEpicFreeGames(freeFeed(elements), NOW)
  assert.deepEqual(games.map(game => game.title), ['Active Game'])
  assert.equal(games[0].offerId, 'active')
  assert.equal(games[0].discountPrice, 0)
  assert.equal(games[0].start, NOW - HOUR)
  assert.equal(games[0].end, NOW + HOUR)
})

test('Epic 占位 offer 通过商店搜索解析为真实 BASE_GAME，神秘标题则安全跳过', async () => {
  const requests = []
  const placeholder = offerElement({
    title: 'The Survivalists',
    id: 'feed-placeholder-id',
    namespace: 'feed-namespace',
    offerType: 'OTHERS',
    isCodeRedemptionOnly: true,
    productSlug: 'the-survivalists-a43bfc',
    urlSlug: 'holidaysale-mysterygame14-2026',
    offerMappings: [],
    price: { totalPrice: { originalPrice: 0, discountPrice: 0 } },
  })
  const realOffer = offerElement({
    title: 'The Survivalists',
    id: 'real-offer-id',
    namespace: 'real-namespace',
    productSlug: 'the-survivalists-a43bfc',
    urlSlug: 'the-survivalists-a43bfc',
    offerMappings: [{ pageType: 'productHome', pageSlug: 'the-survivalists-a43bfc' }],
    items: [{ id: 'real-catalog-item', namespace: 'real-namespace' }],
  })
  const decoy = offerElement({
    title: 'The Survivalists',
    id: 'decoy-id',
    namespace: 'decoy-namespace',
    productSlug: 'another-game',
    urlSlug: 'another-game',
    offerMappings: [{ pageType: 'productHome', pageSlug: 'another-game' }],
  })
  const fetchImpl = async (url, init = {}) => {
    const target = new URL(String(url))
    requests.push({ target, init })
    if (target.hostname === 'store-site-backend-static-ipv4.ak.epicgames.com') return json(freeFeed([placeholder]))
    if (target.hostname === 'launcher.store.epicgames.com') {
      assert.match(init.headers['User-Agent'], /^EpicGamesLauncher\//)
      const body = JSON.parse(init.body)
      assert.match(body.query, /searchStore/)
      assert.deepEqual(body.variables, {
        keywords: 'The Survivalists', country: 'CN', locale: 'zh-CN', allowCountries: 'CN',
      })
      return json({ data: { Catalog: { searchStore: { elements: [placeholder, decoy, realOffer] } } } })
    }
    throw new Error(`unexpected request ${target.href}`)
  }

  const games = await discoverEpicGames({ fetchImpl, now: NOW })
  assert.equal(games.length, 1)
  assert.equal(games[0].offerId, 'real-offer-id')
  assert.equal(games[0].namespace, 'real-namespace')
  assert.equal(games[0].slug, 'the-survivalists-a43bfc')
  assert.deepEqual(games[0].catalogItemIds, ['real-catalog-item'])
  assert.equal(games[0].unresolved, false)
  assert.equal(games[0].url, 'https://store.epicgames.com/zh-CN/p/the-survivalists-a43bfc')
  assert.equal(requests.length, 2)

  const mystery = offerElement({ title: 'Mystery Game 15 - Holiday Sale 2026', id: 'mystery', namespace: 'mystery-ns' })
  const mysteryFetch = async () => json(freeFeed([mystery]))
  const unresolved = await discoverEpicGames({ fetchImpl: mysteryFetch, now: NOW })
  assert.equal(unresolved.length, 1)
  assert.equal(unresolved[0].unresolved, true)
  assert.match(unresolved[0].unresolvedReason, /尚未揭晓/)
  assert.equal(unresolved[0].offerId, 'mystery')
})

test('Epic 价格核验、入库匹配与 DPoP 证明', async () => {
  const offer = { offerId: 'offer-1', namespace: 'ns-1', catalogItemIds: ['item-2'] }
  assert.equal(isEpicOwned(offer, []), false)
  assert.equal(isEpicOwned(offer, [{ namespace: 'ns-1', catalogItemId: 'offer-1', status: 'ACTIVE' }]), true)
  assert.equal(isEpicOwned(offer, [{ namespace: 'ns-1', catalogItemId: 'item-2', status: 'ACTIVE' }]), true)
  assert.equal(isEpicOwned(offer, [{ namespace: 'other', catalogItemId: 'offer-1', status: 'ACTIVE' }]), false)
  assert.equal(isEpicOwned(offer, [{ namespace: 'ns-1', catalogItemId: 'offer-1', status: 'REVOKED' }]), false)

  const priceFetch = discountPrice => async () => json({
    data: { Catalog: { catalogOffer: { id: 'offer-1', title: 'Free Game', price: { totalPrice: { originalPrice: 9900, discountPrice, currencyCode: 'CNY' } } } } },
  })
  assert.deepEqual(await verifyEpicOfferPrice(offer, { fetchImpl: priceFetch(0) }), {
    title: 'Free Game', originalPrice: 9900, discountPrice: 0, currency: 'CNY',
  })
  await assert.rejects(verifyEpicOfferPrice(offer, { fetchImpl: priceFetch(500) }), /当前并非免费.*已取消领取/)

  const jwk = generateEpicDpopJwk()
  const proof = createEpicDpopProof({
    method: 'post', url: 'https://account-public-service-prod03.ol.epicgames.com/account/api/oauth/token?ignored=1#part',
    jwk, nonce: 'server-nonce', now: NOW, jti: 'fixed-jti',
  })
  const decoded = decodeProof(proof)
  assert.equal(decoded.valid, true)
  assert.deepEqual(decoded.header, {
    typ: 'dpop+jwt', alg: 'ES256', jwk: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y },
  })
  assert.equal('d' in decoded.header.jwk, false)
  assert.deepEqual(decoded.payload, {
    htm: 'POST',
    htu: 'https://account-public-service-prod03.ol.epicgames.com/account/api/oauth/token',
    jti: 'fixed-jti', iat: NOW / 1000, nonce: 'server-nonce',
  })
})

test('Epic OAuth：PKCE 授权码、DPoP nonce 重试、exchange 与令牌轮换', async () => {
  const jwk = generateEpicDpopJwk()
  const tokenRequests = []
  let tokenStep = 0
  const fetchImpl = async (url, init = {}) => {
    const target = new URL(String(url))
    if (target.pathname === '/account/api/oauth/token') {
      const form = Object.fromEntries(new URLSearchParams(init.body))
      tokenRequests.push({ form, proof: decodeProof(init.headers.DPoP), authorization: init.headers.Authorization })
      tokenStep++
      if (tokenStep === 1) {
        const error = json({ error: 'use_dpop_nonce', error_description: 'A DPoP nonce is required' }, 400, { 'DPoP-Nonce': 'nonce-1' })
        return error
      }
      if (tokenStep === 2) {
        assert.equal(tokenRequests[1].form.grant_type, 'authorization_code')
        assert.equal(tokenRequests[1].form.token_type, 'eas')
        return json({ access_token: 'eas-access' })
      }
      assert.equal(form.grant_type, 'exchange_code')
      assert.equal(form.exchange_code, 'exchange-code-1')
      assert.equal(form.token_type, 'eg1')
      return json({
        access_token: 'eg1-access', refresh_token: 'eg1-refresh', expires_in: 3600, refresh_expires_in: 86400,
        account_id: 'account-1', displayName: 'Tester',
      })
    }
    if (target.pathname === '/account/api/oauth/exchange') {
      assert.equal(target.searchParams.get('consumingClientId'), EPIC_CLIENT_ID)
      assert.equal(init.headers.Authorization, 'Bearer eas-access')
      return json({ code: 'exchange-code-1', consumingClientId: EPIC_CLIENT_ID })
    }
    throw new Error(`unexpected request ${target.href}`)
  }

  const result = await completeEpicAuthorization({
    code: 'auth-code-1', verifier: 'pkce-verifier-1', redirectUri: 'http://127.0.0.1:43210/launcher/authorized',
    dpopJwk: jwk, fetchImpl, now: () => NOW,
  })
  assert.equal(tokenStep, 3)
  assert.equal(tokenRequests[0].proof.payload.nonce, undefined)
  assert.equal(tokenRequests[1].proof.payload.nonce, 'nonce-1')
  assert.equal(tokenRequests[1].proof.valid, true)
  assert.equal(tokenRequests[0].proof.header.jwk.x, jwk.x)
  assert.equal(tokenRequests[0].form.code_verifier, 'pkce-verifier-1')
  assert.equal(tokenRequests[0].form.redirect_uri, 'http://127.0.0.1:43210/launcher/authorized')
  assert.equal(tokenRequests[0].authorization, `Basic ${Buffer.from(`${EPIC_CLIENT_ID}:1371757d-23ee-4676-90cc-f6948e98b7ed`).toString('base64')}`)
  assert.equal(tokenRequests[2].proof.valid, true)
  assert.equal(result.secret, 'eg1-refresh')
  assert.equal(result.accessToken, 'eg1-access')
  assert.equal(result.accountId, 'account-1')
  assert.equal(result.displayName, 'Tester')
  assert.equal(result.tokenType, 'Bearer')
  assert.deepEqual(result.dpopJwk, jwk)
  assert.equal(result.accessExpiresAt, NOW + 3600 * 1000)
  assert.equal(result.refreshExpiresAt, NOW + 86400 * 1000)

  let refreshCalls = 0
  const refreshFetch = async (url, init = {}) => {
    const form = Object.fromEntries(new URLSearchParams(init.body))
    assert.equal(form.grant_type, 'refresh_token')
    assert.equal(form.refresh_token, 'eg1-refresh')
    assert.equal(decodeProof(init.headers.DPoP).header.jwk.x, jwk.x)
    refreshCalls++
    return json({ access_token: 'eg1-access-2', refresh_token: 'eg1-refresh-2', expires_in: 600, account_id: 'account-1', displayName: 'Tester' })
  }
  const rotated = await refreshEpicCredential(result, { fetchImpl: refreshFetch, now: () => NOW + 590 * 1000 })
  assert.equal(refreshCalls, 1)
  assert.equal(rotated.secret, 'eg1-refresh-2')
  assert.equal(rotated.accessToken, 'eg1-access-2')
  assert.equal(rotated.accessExpiresAt, NOW + 590 * 1000 + 600 * 1000)
  assert.deepEqual(rotated.dpopJwk, jwk)
})

test('Epic 查询在 access token 过期时刷新，并立即写回轮换后的 refresh token', async () => {
  const saved = []
  const old = credential({ accessExpiresAt: NOW - 1 })
  let tokenCalls = 0
  const fetchImpl = async (url, init = {}) => {
    const target = new URL(String(url))
    if (target.hostname === 'store-site-backend-static-ipv4.ak.epicgames.com') {
      return json(freeFeed([offerElement({ id: 'real-offer', namespace: 'real-ns' })]))
    }
    if (target.pathname === '/account/api/oauth/token') {
      tokenCalls++
      const form = Object.fromEntries(new URLSearchParams(init.body))
      assert.equal(form.grant_type, 'refresh_token')
      assert.equal(form.refresh_token, 'refresh-token-1')
      return json({ access_token: 'new-access', refresh_token: 'rotated-refresh', expires_in: 3600, account_id: 'account-1', displayName: 'Tester' })
    }
    if (target.pathname.endsWith('/entitlements')) {
      assert.equal(init.headers.Authorization, 'Bearer new-access')
      return json([{ namespace: 'real-ns', catalogItemId: 'real-offer', status: 'ACTIVE' }])
    }
    throw new Error(`unexpected request ${target.href}`)
  }
  const result = await epicCheck(old, { fetchImpl, now: () => NOW, saveCredential: async next => { saved.push(next) } })
  assert.equal(tokenCalls, 1)
  assert.equal(saved.length, 1)
  assert.equal(saved[0].secret, 'rotated-refresh')
  assert.equal(saved[0].accessToken, 'new-access')
  assert.equal(saved[0].dpopJwk.x, old.dpopJwk.x)
  assert.equal(result.status, 'signed')
  assert.equal(result.signed, true)
  assert.match(result.message, /均已入库/)
  assert.equal(result.roles[0].message, '已入库')
})

function claimFetch ({ elements, entitlements = [], price = { originalPrice: 9900, discountPrice: 0, currencyCode: 'CNY' }, onPurchase }) {
  const calls = { feed: 0, price: 0, quickPurchase: 0, entitlements: 0 }
  const owned = [...entitlements]
  const fetchImpl = async (url, init = {}) => {
    const target = new URL(String(url))
    if (target.hostname === 'store-site-backend-static-ipv4.ak.epicgames.com') {
      calls.feed++
      return json(freeFeed(elements))
    }
    if (target.pathname.endsWith('/entitlements')) {
      calls.entitlements++
      assert.equal(init.headers.Authorization, 'Bearer access-token-1')
      return json(owned)
    }
    if (target.hostname === 'launcher.store.epicgames.com' && target.pathname === '/graphql') {
      const payload = JSON.parse(init.body)
      assert.match(payload.query, /getOfferPrice/)
      calls.price++
      return json({
        data: { Catalog: { catalogOffer: { id: payload.variables.offerId, title: 'Free Game', price: { totalPrice: price } } } },
      })
    }
    if (target.pathname.endsWith('/quickPurchase')) {
      calls.quickPurchase++
      assert.equal(init.method, 'POST')
      assert.equal(init.headers.Authorization, 'Bearer access-token-1')
      assert.match(init.headers['User-Agent'], /^EpicGamesLauncher\//)
      const body = JSON.parse(init.body)
      assert.equal(body.salesChannel, 'Windows-Store-EGSLauncherV2')
      assert.equal(body.entitlementSource, 'Windows-Store-EGSLauncherV2')
      if (onPurchase) await onPurchase({ body, owned })
      return json({ purchaseResponse: { status: 'OK' } })
    }
    throw new Error(`unexpected request ${target.href}`)
  }
  return { fetchImpl, calls, owned }
}

test('Epic 领取：跳过已入库、只领取未入库、以实际入库作为成功依据', async () => {
  const already = offerElement({ id: 'already-offer', namespace: 'ns-already', title: 'Already Mine' })
  const fresh = offerElement({ id: 'fresh-offer', namespace: 'ns-fresh', title: 'Fresh Freebie' })
  const mock = claimFetch({
    elements: [already, fresh],
    entitlements: [{ namespace: 'ns-already', catalogItemId: 'already-offer', status: 'ACTIVE' }],
    onPurchase: ({ body, owned }) => {
      const line = body.lineOffers[0]
      owned.push({ namespace: line.namespace, catalogItemId: line.offerId, status: 'ACTIVE' })
    },
  })
  const result = await epicClaim(credential(), {
    fetchImpl: mock.fetchImpl, now: () => NOW, saveCredential: async () => {},
    attempts: 2, intervalMs: 0, sleep: async () => {},
  })
  assert.equal(result.status, 'signed')
  assert.equal(result.signed, true)
  assert.match(result.message, /已领取 1 款免费游戏.*另有 1 款此前已在库中/)
  assert.deepEqual(result.roles.map(role => [role.name, role.signed, role.message]), [
    ['Already Mine', true, '已入库'],
    ['Fresh Freebie', true, '已领取，已入库'],
  ])
  assert.equal(mock.calls.quickPurchase, 1)
  assert.equal(mock.calls.price, 1)
})

test('Epic 占位 offer 解析后按真实游戏库条目判断已入库，不重复提交领取', async () => {
  const placeholder = offerElement({
    title: 'The Survivalists',
    id: 'feed-placeholder-id',
    namespace: 'feed-namespace',
    offerType: 'OTHERS',
    isCodeRedemptionOnly: true,
    productSlug: 'the-survivalists-a43bfc',
    urlSlug: 'holidaysale-mysterygame14-2026',
    offerMappings: [],
    price: { totalPrice: { originalPrice: 0, discountPrice: 0 } },
  })
  const realOffer = offerElement({
    title: 'The Survivalists',
    id: 'real-offer-id',
    namespace: 'real-namespace',
    productSlug: 'the-survivalists-a43bfc',
    urlSlug: 'the-survivalists-a43bfc',
    offerMappings: [{ pageType: 'productHome', pageSlug: 'the-survivalists-a43bfc' }],
    items: [{ id: 'real-catalog-item', namespace: 'real-namespace' }],
  })
  let purchases = 0
  const fetchImpl = async (url, init = {}) => {
    const target = new URL(String(url))
    if (target.hostname === 'store-site-backend-static-ipv4.ak.epicgames.com') return json(freeFeed([placeholder]))
    if (target.hostname === 'launcher.store.epicgames.com') {
      const payload = JSON.parse(init.body)
      assert.match(payload.query, /items\s*\{\s*id\s+namespace\s*\}/)
      return json({ data: { Catalog: { searchStore: { elements: [realOffer] } } } })
    }
    if (target.pathname.endsWith('/entitlements')) {
      return json([{ namespace: 'real-namespace', catalogItemId: 'real-catalog-item', status: 'ACTIVE' }])
    }
    if (target.pathname.endsWith('/quickPurchase')) {
      purchases++
      throw new Error('already-owned resolved offer must not be purchased again')
    }
    throw new Error(`unexpected request ${target.href}`)
  }
  const checked = await epicCheck(credential(), { fetchImpl, now: () => NOW, saveCredential: async () => {} })
  assert.equal(checked.status, 'signed', checked.message)
  assert.equal(checked.roles[0].signed, true)
  assert.equal(checked.roles[0].message, '已入库')
  const claimed = await epicClaim(credential(), {
    fetchImpl, now: () => NOW, saveCredential: async () => {}, attempts: 1, intervalMs: 0, sleep: async () => {},
  })
  assert.equal(claimed.status, 'signed', claimed.message)
  assert.match(claimed.message, /均已入库.*无需重复领取/)
  assert.equal(claimed.roles[0].signed, true)
  assert.equal(purchases, 0)
})

test('Epic 领取：仅购买回执不算成功、非零价格不调用购买接口', async () => {
  const fresh = offerElement({ id: 'fresh-offer', namespace: 'ns-fresh', title: 'Fresh Freebie' })
  const unconfirmed = claimFetch({ elements: [fresh], onPurchase: () => {} })
  const failed = await epicClaim(credential(), {
    fetchImpl: unconfirmed.fetchImpl, now: () => NOW, saveCredential: async () => {},
    attempts: 2, intervalMs: 0, sleep: async () => {},
  })
  assert.equal(failed.status, 'error')
  assert.equal(failed.signed, null)
  assert.match(failed.message, /尚未在库中确认/)
  assert.match(failed.roles[0].message, /领取失败.*尚未在库中确认/)
  assert.equal(unconfirmed.calls.quickPurchase, 1)

  const paid = claimFetch({ elements: [fresh], price: { originalPrice: 9900, discountPrice: 3000, currencyCode: 'CNY' } })
  const rejected = await epicClaim(credential(), {
    fetchImpl: paid.fetchImpl, now: () => NOW, saveCredential: async () => {}, attempts: 1, intervalMs: 0, sleep: async () => {},
  })
  assert.equal(rejected.status, 'error')
  assert.match(rejected.roles[0].message, /当前并非免费.*已取消领取/)
  assert.equal(paid.calls.price, 1)
  assert.equal(paid.calls.quickPurchase, 0)
})

test('Epic 桌面授权：默认浏览器回调、state 校验与保存凭据', async () => {
  let openedUrl = ''
  const saved = []
  const fetchImpl = async (url, init = {}) => {
    const target = new URL(String(url))
    if (target.pathname === '/account/api/oauth/token') {
      const form = Object.fromEntries(new URLSearchParams(init.body))
      if (form.grant_type === 'authorization_code') return json({ access_token: 'eas-access' })
      assert.equal(form.grant_type, 'exchange_code')
      return json({ access_token: 'eg1-access', refresh_token: 'eg1-refresh', expires_in: 3600, account_id: 'account-1', displayName: 'Tester' })
    }
    if (target.pathname === '/account/api/oauth/exchange') return json({ code: 'exchange-1', consumingClientId: EPIC_CLIENT_ID })
    throw new Error(`unexpected request ${target.href}`)
  }
  const manager = new EpicLoginManager({
    onTokens: async value => { saved.push(value) },
    openUrl: async url => { openedUrl = url },
    fetchImpl, now: () => NOW, timeoutMs: 5000,
  })
  try {
    const started = await manager.start()
    assert.equal(started.status, 'waiting')
    assert.match(started.message, /默认浏览器.*Epic 官方授权/)
    const auth = new URL(openedUrl)
    assert.equal(`${auth.origin}${auth.pathname}`, 'https://www.epicgames.com/id/login')
    assert.equal(auth.searchParams.get('client_id'), EPIC_CLIENT_ID)
    assert.equal(auth.searchParams.get('response_type'), 'code')
    assert.equal(auth.searchParams.get('code_challenge_method'), 'S256')
    assert.equal(auth.searchParams.get('scopes'), 'basic_profile friends_list country presence')
    assert.equal(auth.searchParams.get('prompt'), 'select_account')
    assert.ok(auth.searchParams.get('code_challenge').length > 20)
    const state = auth.searchParams.get('state')
    const redirect = new URL(auth.searchParams.get('redirect_uri'))
    assert.equal(redirect.hostname, '127.0.0.1')
    assert.equal(redirect.pathname, '/launcher/authorized')

    const wrong = new URL(redirect)
    wrong.searchParams.set('state', 'wrong-state')
    wrong.searchParams.set('code', 'auth-code-1')
    const wrongResponse = await fetch(wrong)
    assert.equal(wrongResponse.status, 400)
    assert.equal(manager.status().epic.status, 'waiting')
    assert.equal(saved.length, 0)

    const callback = new URL(redirect)
    callback.searchParams.set('state', state)
    callback.searchParams.set('code', 'auth-code-1')
    const okResponse = await fetch(callback)
    assert.equal(okResponse.status, 200)
    assert.match(await okResponse.text(), /Epic 授权完成/)
    assert.equal(manager.status().epic.status, 'saved')
    assert.equal(saved.length, 1)
    assert.equal(saved[0].secret, 'eg1-refresh')
    assert.equal(saved[0].accessToken, 'eg1-access')
    assert.equal(saved[0].dpopJwk.kty, 'EC')
  } finally { manager.dispose() }
})
