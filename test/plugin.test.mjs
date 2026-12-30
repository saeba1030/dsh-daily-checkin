import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { BrowserLoginManager, browserEngine, defaultBrowserExecutable, parseBrowserCommand, resolveLoginBrowser } from '../browser-login.js'
import { generateEpicDpopJwk } from '../epic.js'
import { apply } from '../index.js'
import { loginNte, makeDs, nteEncrypt, nteSign, sendNteCode } from '../nte-login.js'

const realFetch = globalThis.fetch
const realHome = process.env.DSH_HOME

function reply(data, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(data) }
}

function harness() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-daily-checkin-'))
  process.env.DSH_HOME = dir
  const records = new Map()
  let handler = null
  const cleanups = []
  const calls = []
  const ctx = {
    credentials: {
      async readRecord(key) { return records.get(key) ?? null },
      async modifyRecord(key, fn) {
        const next = await fn(records.get(key))
        if (next !== undefined) records.set(key, next)
        return next
      },
      async deleteRecord(key) { records.delete(key) },
    },
    webServer: {
      register(options) { handler = options.handler; return () => { handler = null } },
    },
    effect(fn) { cleanups.push(fn()) },
  }
  apply(ctx, {})
  async function call(method, action, body, options = {}) {
    let req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
    req.method = method
    req.url = `/daily-checkin/api/${action}`
    req.headers = { ...(options.headers || {}) }
    const res = {
      statusCode: 200, headers: {}, headersSent: false, ended: false, raw: null, json: null,
      writeHead(status, headers) { this.statusCode = status; this.headers = { ...this.headers, ...headers } },
      end(chunk) {
        this.ended = true; this.headersSent = true
        if (chunk !== undefined) {
          this.raw = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
          try { this.json = JSON.parse(this.raw.toString('utf8')) } catch {}
        }
      },
    }
    await handler(req, res)
    return { status: res.statusCode, body: res.json, raw: res.raw?.toString('utf8') || '' }
  }
  async function csrf() { return (await call('GET', 'state')).body.csrfToken }
  async function post(action, body, token) {
    token = token || await csrf()
    return await call('POST', action, body, { headers: { 'x-daily-checkin-csrf': token } })
  }
  return {
    dir, records, calls, call, post, csrf,
    async state() { return (await call('GET', 'state')).body },
    cleanup() {
      for (const cleanup of cleanups) { try { if (typeof cleanup === 'function') cleanup() } catch {} }
      delete process.env.DSH_HOME
      try { rmSync(dir, { recursive: true, force: true }) } catch {}
    },
  }
}

function mockFetch(handler) {
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    const target = new URL(String(url))
    const record = { url: target, init, body: init.body }
    calls.push(record)
    let result = await handler(record)
    if (result === undefined) throw new Error(`unmocked request: ${target.pathname}`)
    return result
  }
  return calls
}

async function save(testHarness, game, secret) {
  const saved = await testHarness.post('save', { game, secret })
  assert.equal(saved.status, 200, saved.raw)
  assert.equal(saved.body.ok, true)
}

test('初始状态、CSRF、输入校验与凭据不回显', async () => {
  const t = harness()
  try {
    await t.post('settings', { autoEnabled: false })
    const state = await t.state()
    assert.equal(state.ok, true)
    assert.equal(state.games.length, 6)
    assert.deepEqual(state.games.map(game => game.id), ['genshin', 'wuwa', 'zzz', 'nte', 'yysls', 'epic'])
    assert.ok(state.games.every(game => game.configured === false && game.status === 'unconfigured'))
    assert.equal(state.settings.autoEnabled, false)
    assert.equal(state.settings.autoMakeup, false)
    assert.ok(state.csrfToken.length >= 32)

    const noCsrf = await t.call('POST', 'save', { game: 'genshin', secret: 'x' })
    assert.equal(noCsrf.status, 403)
    assert.equal(noCsrf.body.error.code, 'csrf')
    const badCsrf = await t.call('POST', 'save', { game: 'genshin', secret: 'x' }, { headers: { 'x-daily-checkin-csrf': 'wrong' } })
    assert.equal(badCsrf.status, 403)

    const invalid = await t.post('save', { game: 'genshin', secret: 'hello=world; nope=1' })
    assert.equal(invalid.status, 400)
    assert.equal(invalid.body.error.code, 'invalid-secret')
    assert.equal(t.records.size, 0)

    const unknown = await t.post('save', { game: 'not-a-game', secret: 'x' })
    assert.equal(unknown.status, 400)
    assert.equal(unknown.body.error.code, 'unknown-game')

    const secret = 'ltoken_v2=secret-token-value; ltuid_v2=123456789; cookie_token_v2=cookie-secret'
    const saved = await t.post('save', { game: 'genshin', secret })
    assert.equal(saved.status, 200)
    assert.equal(saved.body.state.games[0].configured, true)
    assert.equal(saved.body.state.games[0].status, 'unknown')
    assert.ok(!saved.raw.includes('secret-token-value'))
    assert.ok(!saved.raw.includes('cookie-secret'))
    assert.ok(!JSON.stringify(await t.state()).includes('secret-token-value'))
    const record = t.records.get('daily-checkin/genshin')
    assert.equal(record.kind, 'grant')
    assert.match(record.payload.secret, /ltoken_v2=secret-token-value/)
    assert.match(record.payload.deviceId, /^[0-9a-f-]{36}$/)

    const removed = await t.post('remove', { game: 'genshin' })
    assert.equal(removed.status, 200)
    assert.equal(removed.body.state.games[0].configured, false)
    assert.equal(t.records.has('daily-checkin/genshin'), false)

    const settings = await t.post('settings', { autoEnabled: true, autoMakeup: true })
    assert.equal(settings.body.state.settings.autoEnabled, true)
    assert.equal(settings.body.state.settings.autoMakeup, true)
  } finally { t.cleanup() }
})

test('原神：多角色查询、签到、请求签名与本地持久化', async () => {
  const t = harness()
  try {
    await t.post('settings', { autoEnabled: false })
    const signedByUid = { '1001': false, '1002': true }
    let signCount = 0
    const calls = mockFetch(({ url, init }) => {
      const headers = init.headers || {}
      if (url.pathname === '/binding/api/getUserGameRolesByCookie') {
        assert.equal(url.searchParams.get('game_biz'), 'hk4e_cn')
        return reply({ retcode: 0, data: { list: [
          { game_uid: '1001', region: 'cn_gf01', nickname: '旅行者甲', level: 60 },
          { game_uid: '1002', region: 'cn_gf01', nickname: '旅行者乙', level: 55 },
        ] } })
      }
      if (url.pathname === '/event/luna/hk4e/info') {
        const uid = url.searchParams.get('uid')
        assert.equal(url.searchParams.get('act_id'), 'e202311201442471')
        assert.match(headers.DS, /^\d+,[a-z0-9]{6},[0-9a-f]{32}$/)
        assert.equal(headers['x-rpc-client_type'], '5')
        assert.match(headers.Cookie, /ltoken_v2=my-secret-ltoken/)
        return reply({ retcode: 0, data: { is_sign: signedByUid[uid], total_sign_day: uid === '1001' ? 5 : 8 } })
      }
      if (url.pathname === '/event/luna/hk4e/sign') {
        signCount += 1
        const body = JSON.parse(init.body)
        assert.equal(body.uid, '1001')
        assert.equal(body.act_id, 'e202311201442471')
        assert.equal(body.region, 'cn_gf01')
        signedByUid[body.uid] = true
        return reply({ retcode: 0, data: { success: 0, awards: [{ name: '原石', cnt: 60 }] } })
      }
      return reply({ retcode: -1 }, 404)
    })
    await save(t, 'genshin', 'ltoken_v2=my-secret-ltoken; ltuid_v2=777')
    const refreshed = await t.post('refresh', { games: ['genshin'] })
    assert.equal(refreshed.status, 200)
    let game = refreshed.body.state.games[0]
    assert.equal(game.status, 'unsigned', game.message)
    assert.equal(game.signed, false)
    assert.equal(game.roles.length, 2)
    assert.equal(game.roles[0].signed, false)
    assert.equal(game.roles[1].signed, true)
    assert.equal(game.makeup, null)
    assert.equal(signCount, 0)

    const signed = await t.post('checkin', { game: 'genshin' })
    assert.equal(signed.status, 200)
    game = signed.body.state.games[0]
    assert.equal(game.status, 'signed')
    assert.equal(game.signed, true)
    assert.equal(signCount, 1)
    assert.match(game.roles[0].message, /原石 × 60/)
    assert.equal(game.roles[1].signed, true)
    assert.match(game.message, /2 个角色今日均已签到/)
    assert.ok(calls.length >= 5)
    assert.ok(!signed.raw.includes('my-secret-ltoken'))

    // 结果写入 state.json，且状态文件里同样没有任何明文凭据。
    const persisted = t.records.get('daily-checkin/genshin')
    assert.match(persisted.payload.secret, /my-secret-ltoken/)
    const stateRaw = readFileSync(join(t.dir, 'daily-checkin', 'state.json'), 'utf8')
    const stateFile = JSON.parse(stateRaw)
    assert.equal(stateFile.results.genshin.status, 'signed')
    assert.equal(stateFile.results.genshin.roles.length, 2)
    assert.equal(stateFile.settings.autoEnabled, false)
    assert.ok(!stateRaw.includes('my-secret-ltoken'))
  } finally {
    t.cleanup()
    globalThis.fetch = realFetch
  }
})

test('绝区零：使用 nap_cn 活动与独立签名域', async () => {
  const t = harness()
  try {
    await t.post('settings', { autoEnabled: false })
    let host = ''
    let infoSigngame = ''
    mockFetch(({ url, init }) => {
      host = url.host
      if (url.pathname === '/binding/api/getUserGameRolesByCookie') {
        return reply({ retcode: 0, data: { list: [{ game_uid: '2001', region: 'prod_gf_cn', nickname: '绳匠', level: 50 }] } })
      }
      if (url.pathname === '/event/luna/zzz/info') {
        infoSigngame = init.headers['x-rpc-signgame']
        return reply({ retcode: 0, data: { is_sign: false, total_sign_day: 1 } })
      }
      if (url.pathname === '/event/luna/zzz/sign') {
        return reply({ retcode: 0, data: { success: 0, awards: [{ name: '菲林', cnt: 20 }] } })
      }
      return reply({}, 404)
    })
    await save(t, 'zzz', 'ltoken_v2=zzz-token; ltuid_v2=2000')
    const result = await t.post('checkin', { game: 'zzz' })
    const game = result.body.state.games.find(item => item.id === 'zzz')
    assert.equal(game.status, 'signed')
    assert.match(game.message, /菲林 × 20/)
    assert.equal(host, 'act-nap-api.mihoyo.com')
    assert.equal(infoSigngame, 'zzz')
  } finally { t.cleanup(); globalThis.fetch = realFetch }
})

test('鸣潮：查询、签到、金币补签与自动补签开关分离', async () => {
  const t = harness()
  try {
    await t.post('settings', { autoEnabled: false })
    const kuroState = { signed: false, omissionNnm: 2, repleNum: 1, expendGold: 50, sigInNum: 15 }
    let signCalls = 0
    let replenishCalls = 0
    let distinctId = ''
    mockFetch(({ url, init, body }) => {
      const headers = init.headers || {}
      assert.equal(headers.token, 'kuro-auth-token-xyz')
      assert.equal(headers.source, 'h5')
      assert.equal(headers.version, '3.0.1')
      assert.equal(headers.devCode, '')
      assert.equal(headers.Accept, 'application/json, text/plain, */*')
      assert.equal(headers['Accept-Language'], 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7')
      assert.equal(headers.Host, 'api.kurobbs.com')
      assert.equal(headers.Origin, 'https://www.kurobbs.com')
      assert.equal(headers.Referer, 'https://www.kurobbs.com/')
      assert.match(headers['User-Agent'], /Chrome\/126\.0\.0\.0 Safari\/537\.36$/)
      assert.match(headers.distinct_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
      if (distinctId) assert.equal(headers.distinct_id, distinctId)
      else distinctId = headers.distinct_id
      if (url.pathname === '/gamer/role/list') {
        return reply({ code: 0, data: [{ gameId: 3, roleId: '9001', serverId: 'dev', userId: '8001', roleName: '漂泊者', isDefault: true }] })
      }
      if (url.pathname === '/encourage/signIn/initSignInV2') {
        const form = new URLSearchParams(body)
        assert.equal(form.get('roleId'), '9001')
        assert.equal(form.get('serverId'), 'dev')
        assert.equal(form.get('userId'), '8001')
        return reply({ code: 0, data: {
          isSigIn: kuroState.signed, eventStartTimes: '2026-12-01 04:00:00', nowServerTimes: '2026-12-29 09:00:00',
          omissionNnm: kuroState.omissionNnm, repleNum: kuroState.repleNum, expendGold: kuroState.expendGold, sigInNum: kuroState.sigInNum,
        } })
      }
      if (url.pathname === '/encourage/signIn/v2') {
        signCalls += 1
        const form = new URLSearchParams(body)
        assert.equal(form.get('reqMonth'), '12')
        assert.equal(form.get('roleId'), '9001')
        kuroState.signed = true
        kuroState.sigInNum += 1
        return reply({ code: 0, data: { todayList: [{ goodsName: '星声', goodsNum: 20 }] } })
      }
      if (url.pathname === '/encourage/signIn/repleSigInV2') {
        replenishCalls += 1
        const form = new URLSearchParams(body)
        assert.equal(form.get('repleNum'), '1')
        assert.equal(form.get('roleId'), '9001')
        kuroState.omissionNnm -= 1
        kuroState.repleNum -= 1
        return reply({ code: 0, msg: 'success' })
      }
      return reply({}, 404)
    })
    await save(t, 'wuwa', 'kuro-auth-token-xyz')
    const checked = await t.post('refresh', { games: ['wuwa'] })
    let game = checked.body.state.games.find(item => item.id === 'wuwa')
    assert.equal(game.status, 'unsigned')
    assert.deepEqual(game.makeup, { missing: 2, repleNum: 1, expendGold: 50, times: 1, cost: 50 })
    assert.equal(signCalls, 0)
    assert.equal(replenishCalls, 0)

    // 普通“立即签到”不主动花金币补签。
    const signed = await t.post('checkin', { game: 'wuwa' })
    game = signed.body.state.games.find(item => item.id === 'wuwa')
    assert.equal(game.status, 'signed')
    assert.match(game.message, /星声 × 20/)
    assert.equal(signCalls, 1)
    assert.equal(replenishCalls, 0)
    assert.equal(game.makeup.cost, 50)

    // 单独的“补签”按钮才携带 makeup:true，二次确认由前端负责。
    const madeUp = await t.post('checkin', { game: 'wuwa', makeup: true })
    game = madeUp.body.state.games.find(item => item.id === 'wuwa')
    assert.equal(game.status, 'signed')
    assert.equal(replenishCalls, 1)
    assert.match(game.message, /已补签 1 天，消耗 50 金币/)
    assert.equal(game.makeup, null)
    assert.equal(kuroState.omissionNnm, 1)
    assert.equal(kuroState.repleNum, 0)
    assert.equal(signCalls, 1)

    // 没有可补天数时再次请求不会调用补签接口。
    await t.post('checkin', { game: 'wuwa', makeup: true })
    assert.equal(replenishCalls, 1)

    const settings = await t.post('settings', { autoMakeup: true })
    assert.equal(settings.body.state.settings.autoMakeup, true)
  } finally { t.cleanup(); globalThis.fetch = realFetch }
})

test('鸣潮：旧请求头 code 102、已签到的重复响应与风控提示', async () => {
  const t = harness()
  try {
    await t.post('settings', { autoEnabled: false })
    let mode = 'duplicate'
    mockFetch(({ url }) => {
      if (url.pathname === '/gamer/role/list') {
        if (mode === 'no-role') return reply({ code: 1511, msg: '没有角色' })
        return reply({ code: 0, data: [{ gameId: '3', roleId: 'r', serverId: 's', userId: 'u', roleName: '漂泊者' }] })
      }
      if (url.pathname === '/encourage/signIn/initSignInV2') {
        if (mode === 'risk') return reply({ code: 0, data: { isSigIn: false, repleNum: 0, omissionNnm: 0, expendGold: 0, sigInNum: 1 } })
        return reply({ code: 0, data: { isSigIn: false, repleNum: 0, omissionNnm: 0, expendGold: 0, sigInNum: 1 } })
      }
      if (url.pathname === '/encourage/signIn/v2') {
        if (mode === 'risk') return reply({ code: 1001, msg: '触发安全验证，请稍后重试' })
        if (mode === 'outdated') return reply({ code: 102, msg: '服务器外部错误' })
        return reply({ code: 1511, msg: '已经签到过了' })
      }
      return reply({}, 404)
    })
    await save(t, 'wuwa', 'token-duplicate')
    const result = await t.post('checkin', { game: 'wuwa' })
    assert.equal(result.body.state.games[1].status, 'signed')
    assert.equal(result.body.state.games[1].message, '今日已签到')
    mode = 'outdated'
    const outdated = await t.post('checkin', { game: 'wuwa' })
    assert.equal(outdated.body.state.games[1].status, 'error')
    assert.match(outdated.body.state.games[1].message, /code 102/)
    assert.match(outdated.body.state.games[1].message, /请求头|客户端版本/)
    mode = 'risk'
    const risk = await t.post('checkin', { game: 'wuwa' })
    const game = risk.body.state.games[1]
    assert.equal(game.status, 'error')
    assert.match(game.message, /人工验证|安全验证/)
    mode = 'no-role'
    const none = await t.post('refresh', { games: ['wuwa'] })
    assert.equal(none.body.state.games[1].status, 'signed')
    assert.equal(none.body.state.games[1].message, '今日已签到')
  } finally { t.cleanup(); globalThis.fetch = realFetch }
})

test('异环：refreshToken 轮换后立即写回，并用新 accessToken 查询与签到', async () => {
  const t = harness()
  try {
    await t.post('settings', { autoEnabled: false })
    let refreshCalls = 0
    let signed = false
    let signGameId = ''
    let lastAccess = ''
    mockFetch(({ url, init, body }) => {
      const headers = init.headers || {}
      if (url.pathname === '/usercenter/api/refreshToken') {
        refreshCalls += 1
        assert.equal(headers.Authorization, `refresh-old-${refreshCalls}`)
        assert.match(headers.ds, /^\d+,[A-Za-z0-9]{8},[0-9a-f]{32}$/)
        return reply({ code: 0, data: { accessToken: `access-${refreshCalls}`, refreshToken: `refresh-old-${refreshCalls + 1}`, uid: '555000' } })
      }
      if (url.pathname === '/usercenter/api/v2/getGameRoles') {
        lastAccess = headers.authorization
        assert.equal(url.searchParams.get('gameId'), '1289')
        assert.equal(headers.authorization, `access-${refreshCalls}`)
        return reply({ code: 0, data: { roles: [{ roleId: 'role-1', roleName: '异环角色' }] } })
      }
      if (url.pathname === '/apihub/awapi/signin/state') {
        lastAccess = headers.Authorization
        assert.equal(headers.Authorization, `access-${refreshCalls}`)
        return reply({ code: 0, data: { todaySign: signed, days: signed ? 4 : 3 } })
      }
      if (url.pathname === '/apihub/awapi/sign') {
        assert.equal(headers.authorization, `access-${refreshCalls}`)
        const form = new URLSearchParams(body)
        signGameId = form.get('gameId')
        assert.equal(form.get('roleId'), 'role-1')
        signed = true
        return reply({ code: 0, msg: 'success' })
      }
      return reply({}, 404)
    })
    await save(t, 'nte', 'refresh-old-1')
    const checked = await t.post('refresh', { games: ['nte'] })
    let game = checked.body.state.games.find(item => item.id === 'nte')
    assert.equal(game.status, 'unsigned')
    assert.equal(game.signed, false)
    assert.match(game.message, /累计 3 天/)
    assert.equal(refreshCalls, 1)
    let record = t.records.get('daily-checkin/nte')
    assert.equal(record.payload.secret, 'refresh-old-2')
    assert.equal(record.payload.uid, '555000')
    assert.match(record.payload.deviceId, /^[0-9a-f-]{36}$/)

    const result = await t.post('checkin', { game: 'nte' })
    game = result.body.state.games.find(item => item.id === 'nte')
    assert.equal(game.status, 'signed')
    assert.equal(game.signed, true)
    assert.match(game.message, /异环签到成功.*累计 4 天/)
    assert.equal(signGameId, '1289')
    assert.equal(refreshCalls, 2)
    record = t.records.get('daily-checkin/nte')
    assert.equal(record.payload.secret, 'refresh-old-3')
    assert.equal(lastAccess, 'access-2')
    assert.ok(!result.raw.includes('refresh-old-1'))
    assert.ok(!result.raw.includes('access-2'))
  } finally { t.cleanup(); globalThis.fetch = realFetch }
})

test('燕云十六声：无状态查询、签到结果、重复签到与过期提示', async () => {
  const t = harness()
  try {
    await t.post('settings', { autoEnabled: false })
    let signResponse = { success: true, msg: '签到成功' }
    let figCalls = 0
    let signCalls = 0
    mockFetch(({ url }) => {
      assert.equal(url.searchParams.get('access_token'), 'yysls-token-1')
      if (url.pathname === '/7540694694f2dddc/integral/cumulative/fig') { figCalls += 1; return reply({ success: true }) }
      if (url.pathname === '/7540694694f2dddc/user/sign') { signCalls += 1; return reply(signResponse) }
      return reply({}, 404)
    })
    await save(t, 'yysls', 'yysls-token-1')
    const checked = await t.post('refresh', { games: ['yysls'] })
    let game = checked.body.state.games.find(item => item.id === 'yysls')
    assert.equal(game.status, 'unknown')
    assert.equal(game.configured, true)
    assert.match(game.message, /没有独立的签到状态查询接口/)
    assert.equal(signCalls, 0)

    const signed = await t.post('checkin', { game: 'yysls' })
    game = signed.body.state.games.find(item => item.id === 'yysls')
    assert.equal(game.status, 'signed')
    assert.equal(game.signed, true)
    assert.match(game.message, /签到成功/)
    assert.equal(signCalls, 1)
    assert.ok(figCalls >= 1)

    signResponse = { success: false, msg: '今日已签到，明天再来吧' }
    const again = await t.post('checkin', { game: 'yysls' })
    game = again.body.state.games.find(item => item.id === 'yysls')
    assert.equal(game.status, 'signed')
    assert.equal(game.message, '今日已签到')

    signResponse = { success: false, code: 401, msg: 'token 无效，请重新登录' }
    const expired = await t.post('checkin', { game: 'yysls' })
    game = expired.body.state.games.find(item => item.id === 'yysls')
    assert.equal(game.status, 'error')
    assert.match(game.message, /可能已过期/)
  } finally { t.cleanup(); globalThis.fetch = realFetch }
})

test('异环登录协议：AES/签名向量与短信验证码请求', async () => {
  const cloudSecret = 'f1b7f11fc3774f898e387368cce4da04'
  assert.equal(nteEncrypt('13800138000', cloudSecret), 'lSib8eOzfT2tP7QtlwiZkQ==')
  assert.equal(nteEncrypt('123456', cloudSecret), '4A3UuAX28SIUy+wsx3XThw==')
  assert.equal(makeDs(1700000000000, 'abcd1234'), '1700000000,abcd1234,6c7e1d9afa8a4b229e3043f7a0b9c4b5')
  assert.equal(nteSign({ z: '9', a: '1', m: '2' }, 'secret'), createHash('md5').update('129secret').digest('hex'))

  const calls = mockFetch(({ url, init, body }) => {
    if (url.hostname !== 'user.laohu.com' || url.pathname !== '/m/newApi/sendPhoneCaptchaWithOutLogin') return reply({}, 404)
    const form = new URLSearchParams(body)
    assert.equal(form.get('cellphone'), '13800138000')
    assert.equal(form.get('t'), '1700000000')
    assert.equal(form.get('deviceId'), 'device-sms-1')
    assert.equal(form.get('appId'), '10597')
    assert.equal(form.get('versionCode'), '32')
    assert.equal(form.get('type'), '16')
    const fields = Object.fromEntries(form)
    const sign = fields.sign
    delete fields.sign
    assert.equal(sign, nteSign(fields, cloudSecret))
    assert.match(init.headers['User-Agent'], /^LaohuSDK\/4\.327\.1 /)
    assert.match(init.headers['Content-Type'], /application\/x-www-form-urlencoded/)
    return reply({ code: 0 })
  })
  try {
    assert.equal(await sendNteCode('13800138000', 'device-sms-1', { now: 1700000000000 }), true)
    assert.equal(calls.length, 1)
    await assert.rejects(() => sendNteCode('12345', 'device-sms-1'), /11 位手机号/)
    assert.equal(calls.length, 1)
  } finally { globalThis.fetch = realFetch }
})

test('异环登录协议：短信验证码登录并换取塔吉多 refreshToken', async () => {
  const cloudSecret = 'f1b7f11fc3774f898e387368cce4da04'
  const now = 1700000000000
  let calls = 0
  mockFetch(({ url, init, body }) => {
    calls += 1
    const form = Object.fromEntries(new URLSearchParams(body))
    if (url.hostname === 'user.laohu.com' && url.pathname === '/openApi/sms/new/login') {
      assert.equal(form.cellphone, 'lSib8eOzfT2tP7QtlwiZkQ==')
      assert.equal(form.captcha, '4A3UuAX28SIUy+wsx3XThw==')
      assert.equal(form.t, String(now))
      assert.equal(form.deviceId, 'device-login-1')
      const suppliedSign = form.sign
      form.sign = ''
      assert.equal(suppliedSign, nteSign(form, cloudSecret))
      return reply({ code: 0, result: { token: 'laohu-one-time', userId: 42 } })
    }
    if (url.hostname === 'bbs-api.tajiduo.com' && url.pathname === '/usercenter/api/login') {
      assert.deepEqual(form, { token: 'laohu-one-time', userIdentity: '42', appId: '10551' })
      const headers = init.headers
      assert.equal(headers.appVersion, '1.2.5')
      assert.equal(headers.deviceId, 'device-login-1')
      assert.equal(headers.Authorization, '')
      const [timestamp, nonce, digest] = headers.ds.split(',')
      assert.equal(timestamp, '1700000000')
      assert.match(nonce, /^[A-Za-z0-9]{8}$/)
      assert.equal(digest, createHash('md5').update(`${timestamp}${nonce}1.2.5pUds3dfMkl`).digest('hex'))
      return reply({ code: 0, data: { accessToken: 'tgd-access', refreshToken: 'tgd-refresh-secret', uid: '42' } })
    }
    return reply({}, 404)
  })
  try {
    const account = await loginNte('13800138000', '123456', 'device-login-1', { now })
    assert.deepEqual(account, { refreshToken: 'tgd-refresh-secret', uid: '42', deviceId: 'device-login-1' })
    assert.equal(calls, 2)
  } finally { globalThis.fetch = realFetch }
})

test('浏览器登录候选凭据：Cookie 域过滤与鸣潮 auth_token 读取', async () => {
  const manager = new BrowserLoginManager({ onCapture() {} })
  try {
    const cookie = manager._myCandidate([
      { name: 'ltoken_v2', value: 'old-miyoushe', domain: '.miyoushe.com' },
      { name: 'ltoken_v2', value: 'new-mihoyo', domain: '.mihoyo.com' },
      { name: 'ltuid_v2', value: '9001', domain: '.mihoyo.com' },
      { name: 'evil', value: 'no', domain: '.mihoyo.com.evil.example' },
      { name: 'bad name', value: 'no', domain: '.mihoyo.com' },
      { name: 'ltoken_v2', value: 'evil', domain: 'evilmiyoushe.com' },
    ])
    assert.equal(cookie, 'ltoken_v2=new-mihoyo; ltuid_v2=9001')
    assert.equal(manager._myCandidate([{ name: 'ltoken_v2', value: 'token-only', domain: '.mihoyo.com' }]), '')
    assert.equal(manager._myCandidate([{ name: 'ltuid_v2', value: '123', domain: '.mihoyo.com' }]), '')

    const session = { pageSessions: new Map([['target-1', 'cdp-session-1']]) }
    manager._syncPages = async () => []
    manager._call = async (target, method, params, cdpSessionId) => {
      assert.equal(target, session)
      assert.equal(method, 'Runtime.evaluate')
      assert.equal(cdpSessionId, 'cdp-session-1')
      assert.match(params.expression, /localStorage\.getItem\('auth_token'\)/)
      return { result: { type: 'string', value: '  "kuro-auth-token-1"  ' } }
    }
    assert.equal(await manager._kuroCandidate(session), 'kuro-auth-token-1')
  } finally { manager.dispose() }
})

test('默认浏览器解析：注册表启动命令、Firefox 引擎识别与环境变量覆盖', () => {
  assert.equal(parseBrowserCommand(String.raw`"C:\Program Files\Mozilla Firefox\firefox.exe" -osint -url "%1"`),
    String.raw`C:\Program Files\Mozilla Firefox\firefox.exe`)
  assert.equal(parseBrowserCommand(String.raw`C:\Program Files\Google\Chrome\Application\chrome.exe -- "%1"`),
    String.raw`C:\Program Files\Google\Chrome\Application\chrome.exe`)
  assert.equal(parseBrowserCommand(String.raw`"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --single-argument %1`),
    String.raw`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`)
  assert.equal(parseBrowserCommand(''), '')
  assert.equal(browserEngine(String.raw`C:\Program Files\Mozilla Firefox\firefox.exe`), 'firefox')
  assert.equal(browserEngine('C:/Program Files/Firefox/firefox.EXE'), 'firefox')
  assert.equal(browserEngine(String.raw`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`), 'chromium')
  assert.equal(browserEngine('notfirefox.exe'), 'chromium')

  if (process.platform === 'win32') {
    const detected = defaultBrowserExecutable()
    assert.equal(typeof detected, 'string')
    if (detected) assert.ok(existsSync(detected))
  }

  const previous = process.env.DSH_DAILY_CHECKIN_BROWSER
  try {
    process.env.DSH_DAILY_CHECKIN_BROWSER = `"${process.execPath}"`
    const overridden = resolveLoginBrowser()
    assert.equal(overridden.path, process.execPath)
    assert.equal(overridden.engine, 'chromium')
  } finally {
    if (previous === undefined) delete process.env.DSH_DAILY_CHECKIN_BROWSER
    else process.env.DSH_DAILY_CHECKIN_BROWSER = previous
  }
})

test('Firefox BiDi 登录：包装型 Cookie、跨窗口 auth_token 与 browser.close', async () => {
  const manager = new BrowserLoginManager({ onCapture() {} })
  try {
    assert.equal(manager._myCandidate([
      { name: 'ltoken_v2', value: { type: 'string', value: 'bidi-token' }, domain: '.mihoyo.com' },
      { name: 'ltuid_v2', value: { type: 'string', value: '42' }, domain: 'mihoyo.com' },
      { name: 'ignored', value: { type: 'base64', value: 'bm90LWEtdG9rZW4=' }, domain: '.mihoyo.com' },
    ]), 'ltoken_v2=bidi-token; ltuid_v2=42')

    const session = {
      engine: 'firefox', closed: false, status: 'starting', message: '', updatedAt: 0,
      pollTimer: null, timeoutTimer: null, pending: new Map(), nextId: 1, profile: '',
      ws: { readyState: 1, send() {} },
    }
    manager._bidiContexts = async () => [
      { context: 'ctx-blank', url: 'about:blank' },
      { context: 'ctx-kuro', url: 'https://www.kurobbs.com/main.html' },
    ]
    manager._call = async (target, method, params) => {
      assert.equal(target, session)
      if (method === 'storage.getCookies') return { cookies: [{ name: 'x' }] }
      assert.equal(method, 'script.evaluate')
      if (params.target.context === 'ctx-kuro') return { type: 'success', result: { type: 'string', value: '  "firefox-kuro-token"  ' } }
      return { type: 'success', result: { type: 'string', value: '' } }
    }
    assert.deepEqual(await manager._readCookies(session), [{ name: 'x' }])
    assert.equal(await manager._kuroCandidate(session), 'firefox-kuro-token')

    const sent = []
    session.ws = { readyState: 1, send(message) { sent.push(JSON.parse(message)) } }
    manager.current = session
    manager._finish(session, 'saved', 'ok')
    assert.equal(sent[0].method, 'browser.close')
    assert.equal(session.status, 'saved')

    const chromium = {
      engine: 'chromium', closed: false, status: 'starting', message: '', updatedAt: 0,
      pollTimer: null, timeoutTimer: null, pending: new Map(), nextId: 1, profile: '',
      ws: { readyState: 1, send(message) { sent.push(JSON.parse(message)) } },
    }
    manager.current = chromium
    manager._finish(chromium, 'cancelled', 'cancelled')
    assert.equal(sent[1].method, 'Browser.close')
  } finally { manager.dispose() }
})

test('异环手机号登录接口：发送验证码、冷却、登录并自动保存轮换后的凭据', async () => {
  const t = harness()
  try {
    await t.post('settings', { autoEnabled: false })
    const initial = await t.state()
    assert.deepEqual(initial.logins, {})
    const unsupported = await t.post('login/start', { game: 'yysls' })
    assert.equal(unsupported.status, 400)
    assert.equal(unsupported.body.error.code, 'login-unsupported')
    const badPhone = await t.post('nte/send-code', { phone: '12345' })
    assert.equal(badPhone.status, 400)
    assert.equal(badPhone.body.error.code, 'invalid-phone')

    const phone = '13800138000'
    let deviceId = ''
    let refreshCalls = 0
    mockFetch(({ url, init, body }) => {
      if (url.hostname === 'user.laohu.com' && url.pathname === '/m/newApi/sendPhoneCaptchaWithOutLogin') {
        const form = Object.fromEntries(new URLSearchParams(body))
        deviceId = form.deviceId
        assert.match(deviceId, /^[0-9a-f]{32}$/)
        return reply({ code: 0 })
      }
      if (url.hostname === 'user.laohu.com' && url.pathname === '/openApi/sms/new/login') {
        const form = Object.fromEntries(new URLSearchParams(body))
        assert.equal(form.deviceId, deviceId)
        assert.equal(form.cellphone, nteEncrypt(phone, 'f1b7f11fc3774f898e387368cce4da04'))
        return reply({ code: 0, result: { token: 'laohu-token', userId: 77 } })
      }
      if (url.hostname === 'bbs-api.tajiduo.com' && url.pathname === '/usercenter/api/login') {
        assert.equal(init.headers.deviceId, deviceId)
        return reply({ code: 0, data: { accessToken: 'access-first', refreshToken: 'refresh-first', uid: '555000' } })
      }
      if (url.pathname === '/usercenter/api/refreshToken') {
        refreshCalls += 1
        assert.equal(init.headers.Authorization, 'refresh-first')
        assert.equal(init.headers.deviceId, deviceId)
        return reply({ code: 0, data: { accessToken: 'access-second', refreshToken: 'refresh-rotated', uid: '555000' } })
      }
      if (url.pathname === '/usercenter/api/v2/getGameRoles') {
        assert.equal(init.headers.authorization, 'access-second')
        return reply({ code: 0, data: { roles: [{ roleId: 'role-1', roleName: '异环角色' }] } })
      }
      if (url.pathname === '/apihub/awapi/signin/state') {
        assert.equal(init.headers.Authorization, 'access-second')
        return reply({ code: 0, data: { todaySign: false, days: 3 } })
      }
      return reply({}, 404)
    })
    try {
      const sent = await t.post('nte/send-code', { phone })
      assert.equal(sent.status, 200, sent.raw)
      assert.equal(sent.body.ok, true)
      assert.match(sent.body.message, /验证码已发送/)
      assert.ok(!sent.raw.includes(phone))
      const again = await t.post('nte/send-code', { phone })
      assert.equal(again.status, 429)
      assert.equal(again.body.error.code, 'too-soon')
      const otherPhone = await t.post('nte/login', { phone: '13900139000', code: '123456' })
      assert.equal(otherPhone.status, 400)
      assert.equal(otherPhone.body.error.code, 'code-required')

      const login = await t.post('nte/login', { phone, code: '123456' })
      assert.equal(login.status, 200, login.raw)
      assert.equal(login.body.ok, true)
      const game = login.body.state.games.find(item => item.id === 'nte')
      assert.equal(game.configured, true)
      assert.equal(game.status, 'unsigned')
      assert.equal(game.signed, false)
      assert.equal(refreshCalls, 1)
      const record = t.records.get('daily-checkin/nte')
      assert.equal(record.kind, 'grant')
      assert.equal(record.payload.secret, 'refresh-rotated')
      assert.equal(record.payload.uid, '555000')
      assert.equal(record.payload.deviceId, deviceId)
      assert.ok(!login.raw.includes('refresh-first'))
      assert.ok(!login.raw.includes('refresh-rotated'))
      assert.ok(!login.raw.includes('access-second'))
      assert.ok(!login.raw.includes(phone))
      assert.ok(!login.raw.includes('123456'))
      const remaining = await t.post('settings', { autoMakeup: false })
      assert.equal(remaining.status, 200)
    } finally { globalThis.fetch = realFetch }
  } finally { t.cleanup() }
})

test('Epic 免费游戏：仅官方授权可配置，状态查询与领取共用统一进度', async () => {
  const t = harness()
  try {
    await t.post('settings', { autoEnabled: false })
    let state = await t.state()
    let epic = state.games.find(game => game.id === 'epic')
    assert.equal(epic.oauth, true)
    assert.equal(epic.configured, false)
    assert.equal(epic.status, 'unconfigured')
    const denied = await t.post('save', { game: 'epic', secret: 'refresh-token' })
    assert.equal(denied.status, 400)
    assert.equal(denied.body.error.code, 'login-required')
    assert.equal(t.records.size, 0)

    const now = Date.now()
    const grant = {
      secret: 'epic-refresh-secret', accessToken: 'epic-access-secret', tokenType: 'Bearer',
      accessExpiresAt: now + 3600 * 1000, refreshExpiresAt: now + 86400 * 1000,
      accountId: 'epic-account-1', displayName: 'Epic Tester', dpopJwk: generateEpicDpopJwk(), updatedAt: now,
    }
    t.records.set('daily-checkin/epic', { kind: 'grant', payload: grant })
    state = await t.state()
    epic = state.games.find(game => game.id === 'epic')
    assert.equal(epic.configured, true)
    assert.equal(epic.status, 'unknown')
    assert.equal(epic.signed, null)
    assert.ok(!JSON.stringify(state).includes('epic-refresh-secret'))
    assert.ok(!JSON.stringify(state).includes('epic-access-secret'))

    const offer = {
      title: 'Epic Test Game', id: 'epic-offer-1', namespace: 'epic-ns-1',
      productSlug: 'epic-test-game', urlSlug: 'epic-test-game', offerType: 'BASE_GAME',
      isCodeRedemptionOnly: false, offerMappings: [{ pageType: 'productHome', pageSlug: 'epic-test-game' }],
      price: { totalPrice: { originalPrice: 9900, discountPrice: 0, currencyCode: 'CNY' } },
      promotions: { promotionalOffers: [{ promotionalOffers: [{
        discountSetting: { discountPercentage: 0 },
        startDate: new Date(now - 3600 * 1000).toISOString(),
        endDate: new Date(now + 3600 * 1000).toISOString(),
      }] }] },
    }
    let owned = false
    let purchases = 0
    let priceChecks = 0
    mockFetch(({ url, init }) => {
      if (url.hostname === 'store-site-backend-static-ipv4.ak.epicgames.com') return reply({ data: { Catalog: { searchStore: { elements: [offer] } } } })
      if (url.pathname.endsWith('/entitlements')) {
        assert.equal(init.headers.Authorization, 'Bearer epic-access-secret')
        return reply(owned ? [{ namespace: 'epic-ns-1', catalogItemId: 'epic-offer-1', status: 'ACTIVE' }] : [])
      }
      if (url.hostname === 'launcher.store.epicgames.com' && url.pathname === '/graphql') {
        priceChecks += 1
        assert.match(init.headers['User-Agent'], /^EpicGamesLauncher\//)
        return reply({ data: { Catalog: { catalogOffer: { id: 'epic-offer-1', title: 'Epic Test Game', price: { totalPrice: { originalPrice: 9900, discountPrice: 0, currencyCode: 'CNY' } } } } } })
      }
      if (url.pathname.endsWith('/quickPurchase')) {
        purchases += 1
        assert.equal(init.headers.Authorization, 'Bearer epic-access-secret')
        owned = true
        return reply({ purchaseResponse: { status: 'OK' } })
      }
      throw new Error(`unmocked request: ${url.href}`)
    })

    let result = await t.post('refresh', { games: ['epic'] })
    assert.equal(result.status, 200, result.raw)
    epic = result.body.state.games.find(game => game.id === 'epic')
    assert.equal(epic.status, 'unsigned', epic.message)
    assert.equal(epic.signed, false)
    assert.equal(epic.roles[0].name, 'Epic Test Game')
    assert.equal(epic.roles[0].signed, false)
    assert.equal(epic.makeup, null)
    assert.equal(purchases, 0)

    result = await t.post('checkin', { game: 'epic' })
    assert.equal(result.status, 200, result.raw)
    epic = result.body.state.games.find(game => game.id === 'epic')
    assert.equal(epic.status, 'signed', epic.message)
    assert.equal(epic.signed, true)
    assert.equal(epic.roles[0].signed, true)
    assert.match(epic.message, /已领取 1 款免费游戏/)
    assert.equal(purchases, 1)
    assert.equal(priceChecks, 1)
    assert.ok(!result.raw.includes('epic-access-secret'))
    assert.ok(!result.raw.includes('epic-refresh-secret'))
    const stateRaw = readFileSync(join(t.dir, 'daily-checkin', 'state.json'), 'utf8')
    assert.equal(JSON.parse(stateRaw).results.epic.status, 'signed')
    assert.ok(!stateRaw.includes('epic-access-secret'))
    assert.ok(!stateRaw.includes('epic-refresh-secret'))

    result = await t.post('checkin', { game: 'epic' })
    assert.equal(result.status, 200, result.raw)
    epic = result.body.state.games.find(game => game.id === 'epic')
    assert.equal(epic.status, 'signed')
    assert.match(epic.message, /均已入库.*无需重复领取/)
    assert.equal(purchases, 1)
  } finally {
    t.cleanup()
    globalThis.fetch = realFetch
  }
})

test.after(() => { globalThis.fetch = realFetch; if (realHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = realHome })
