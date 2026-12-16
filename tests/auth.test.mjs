import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tokenOf, normalizeAuth, authHeaders, successOf, failedOf, mergedAuth, withAccountLock, dedupeByToken, isTerminalExpiry, createAuthMethods, validateSession } from '../src/auth.mjs'

const cookie = '__Secure-next-auth.session-token=abc'
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

test('归一化凭据形状、顶层优先及持久化 metadata', () => {
  for (const auth of [{ type: 'api', key: 'tok' }, { type: 'oauth', access: 'tok', refresh: 'r' }, { key: 'tok' }, { access: 'tok' }]) {
    assert.equal(tokenOf(auth), 'tok')
    assert.equal(normalizeAuth(auth).key, 'tok')
  }
  for (const auth of [{ cookieHeader: cookie }, { metadata: { cookieHeader: cookie } }, { session: { cookie } }]) {
    assert.equal(normalizeAuth(auth).metadata.cookieHeader, cookie)
    assert.equal('session' in normalizeAuth(auth), false)
  }
  assert.equal(tokenOf({ key: 'top', access: 'access', metadata: { cookieHeader: cookie } }), 'top')
  assert.equal(normalizeAuth({ key: 'top', metadata: { cookieHeader: cookie } }).metadata.cookieHeader, undefined)
  assert.equal(normalizeAuth({ access: 'tok', refresh: 'r' }).refresh, 'r')
  assert.equal(tokenOf({ key: 'Bearer tok' }), 'tok')
})

test('空登录态与非字符串不会伪造凭据', () => {
  for (const auth of [null, undefined, {}, [], 'tok', { key: '' }, { access: 42 }, { key: {}, metadata: { cookieHeader: false } }]) {
    assert.equal(tokenOf(auth), null)
    assert.equal(normalizeAuth(auth), null)
  }
})

test('Cookie 仅提取会话，裸 token 生成 Bearer 最小头', () => {
  assert.deepEqual(authHeaders({ key: `tracking=x; ${cookie}; next-auth.session-token.0=p; csrf=z` }), {
    cookie: `${cookie}; next-auth.session-token.0=p`, accept: 'application/json', 'content-type': 'application/json',
  })
  assert.equal(authHeaders({ key: 'tok' }, { userAgent: 'custom-ua' })['user-agent'], 'custom-ua')
  assert.equal(authHeaders({ access: 'Bearer tok' }).authorization, 'Bearer tok')
  assert.equal(authHeaders({ metadata: { cookieHeader: cookie } }).cookie, cookie)
  assert.equal('authorization' in authHeaders({ key: cookie }), false)
  assert.equal('cookie' in authHeaders(null), false)
})

test('成功项 type 最后，失败项与 refresh 合并隔离', () => {
  const result = successOf({ type: 'oauth', key: 'k', metadata: { email: 'e' } })
  assert.equal(result.type, 'success')
  assert.equal(Object.keys(result).at(-1), 'type')
  assert.equal(result.key, 'k')
  assert.equal(result.metadata.email, 'e')
  assert.deepEqual(failedOf(new Error('bad')), { type: 'failed', error: 'bad' })
  assert.equal(failedOf('x'.repeat(700)).error.length, 500)
  assert.deepEqual(mergedAuth({ refresh: 'r', type: 'oauth' }, successOf({ access: 'a' })), { type: 'oauth', refresh: 'r', access: 'a' })
})

test('终局码精确匹配，403/200 信封/网络非终局', () => {
  for (const code of ['invalid_grant', 'session_expired', 'token_expired', 'authorization_revoked', { error: { code: 'invalid_refresh_token' } }]) assert.equal(isTerminalExpiry(code, 400), true)
  assert.equal(isTerminalExpiry('', 401), true)
  for (const [code, status] of [['token_expired', 200], ['invalid_grant', 403], ['invalid_grant', 503], ['invalid_grant', 0], ['model requires premium token', 400], ['prefix_token_expired', 400], [new Error('network'), undefined]]) assert.equal(isTerminalExpiry(code, status), false)
})

test('去重与 token 锁，不同账号隔离且锁不泄露原值', async () => {
  let calls = 0
  const fn = async () => { calls++; return { access: 'fresh' } }
  const [a, b] = await Promise.all([dedupeByToken('dedupe-a', fn), dedupeByToken('dedupe-a', fn)])
  assert.equal(calls, 1)
  assert.deepEqual(a, b)
  await dedupeByToken('dedupe-a', fn)
  assert.equal(calls, 1)
  await dedupeByToken('dedupe-b', fn)
  assert.equal(calls, 2)
  const locks = []
  const client = { auth: { lock: async (path, cb) => { locks.push(path); return cb({ access: 'stored' }) } } }
  assert.equal(await withAccountLock(client, 'lock-token-a', (stored) => stored.access), 'stored')
  await withAccountLock(client, 'lock-token-b', () => 1)
  assert.notDeepEqual(locks[0], locks[1])
  assert.match(locks[0].path.id, /^freebuff#[a-f0-9]{64}$/)
  assert.equal(JSON.stringify(locks).includes('lock-token'), false)
})

test('所有 api 有非空 prompts，authorize 秒回且不轮询', async () => {
  const calls = []
  const methods = createAuthMethods({ fetchImpl: async (url, init) => { calls.push({ url, init }); return json({ loginUrl: 'https://freebuff.com/login', expiresInMs: 10000 }) } })
  assert.ok(methods.length >= 2)
  for (const method of methods.filter((m) => m.type === 'api')) {
    assert.ok(method.prompts.length > 0)
    assert.equal(method.prompts[0].key, 'password')
    assert.equal(typeof method.authorize, 'function')
  }
  const start = performance.now()
  const flow = await methods[0].authorize({})
  assert.ok(performance.now() - start < 1000)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://www.codebuff.com/api/auth/cli/code')
  assert.equal(calls[0].init.method, 'POST')
  assert.ok(JSON.parse(calls[0].init.body).fingerprintId)
  assert.equal('authorization' in calls[0].init.headers, false)
  assert.equal(flow.method, 'auto')
  assert.equal(typeof flow.callback, 'function')
})

test('CLI callback 提取 token，无 Bearer 的 status GET，透传 signal', async () => {
  const calls = []
  const controller = new AbortController()
  const methods = createAuthMethods({ fetchImpl: async (url, init) => {
    calls.push({ url, init })
    return json(calls.length === 1 ? { loginUrl: 'https://freebuff.com/login', expiresAt: Date.now() + 10000, fingerprintHash: 'hash' } : { user: { id: 'u', email: 'e', apiKey: 'cli-token' } })
  } })
  const flow = await methods[0].authorize({}, { signal: controller.signal })
  const result = await flow.callback()
  assert.equal(result.type, 'success')
  assert.equal(result.key, 'cli-token')
  assert.equal(result.accountId, 'u')
  assert.equal(result.metadata.email, 'e')
  assert.match(calls[1].url, /\/api\/auth\/cli\/status\?fingerprintId=/)
  assert.match(calls[1].url, /fingerprintHash=hash/)
  assert.equal(calls[1].init.method, 'GET')
  assert.ok(calls[1].init.signal)
  assert.equal('authorization' in calls[1].init.headers, false)
})

test('工作区 callback 缺 Cookie 明确提示、410/超时/取消失败', async () => {
  for (const [body, status, expected] of [[{ user: { email: 'e' } }, 200, /粘贴 Cookie/], [{}, 410, /过期/]]) {
    let calls = 0
    const methods = createAuthMethods({ fetchImpl: async () => ++calls === 1 ? json({ loginUrl: 'https://freebuff.com/login', expiresInMs: 10000 }) : json(body, status) })
    const flow = await methods[1].authorize({})
    assert.equal(calls, 1)
    const result = await flow.callback()
    assert.equal(result.type, 'failed')
    assert.match(result.error, expected)
  }
  const methods = createAuthMethods({ fetchImpl: async () => json({ loginUrl: 'https://freebuff.com/login', expiresInMs: -1 }) })
  assert.equal((await (await methods[0].authorize({})).callback()).type, 'failed')
  const controller = new AbortController(); controller.abort()
  assert.equal((await methods[0].authorize({}, { signal: controller.signal })).type, 'failed')
})

test('粘贴 Cookie 验证返回原 key 和 metadata，空输入不请求', async () => {
  let calls = 0
  const methods = createAuthMethods({ fetchImpl: async (url, init) => {
    calls++; assert.match(url, /\/api\/auth\/session$/); assert.equal(init.headers.cookie, cookie)
    return json({ user: { id: 'u', email: 'e' } })
  } })
  const api = methods.find((m) => m.type === 'api')
  const result = await api.authorize({ 'password': cookie })
  assert.deepEqual(result, { key: cookie, metadata: { cookieHeader: cookie, email: 'e', accountId: 'u' }, accountId: 'u', type: 'success' })
  assert.equal((await api.authorize({})).type, 'failed')
  assert.equal(calls, 1)
  assert.equal((await validateSession({ key: 'tok' }, { fetchImpl: async () => json({ success: false, user: { id: 'u' } }) })).type, 'failed')
})

test('CLI callback 401 继续轮询，authToken 字段可提取', async () => {
  let calls = 0
  const methods = createAuthMethods({ fetchImpl: async (url, init) => {
    calls++
    if (calls === 1) return json({ loginUrl: 'https://freebuff.com/login', expiresAt: Date.now() + 10000, fingerprintHash: 'hash' })
    if (calls === 2) return json({}, 401)
    return json({ user: { id: 'u', email: 'e', authToken: 'bearer-from-status' } })
  } })
  const flow = await methods[0].authorize({})
  const result = await flow.callback()
  assert.equal(result.type, 'success')
  assert.equal(result.key, 'bearer-from-status')
  assert.ok(calls >= 3, '401 应立即失败而不是继续轮询')
})

test('本机 CLI 导入读取 credentials 并经 /api/v1/me 验证', async () => {
  let seenUrl = ''
  const methods = createAuthMethods({
    readLocalCli: async () => ({ token: 'cli-local-tok', user: { id: 'u1', email: 'a@b.com' }, source: 'local' }),
    fetchImpl: async (url) => {
      seenUrl = String(url)
      return json({ id: 'u1', email: 'a@b.com' })
    },
  })
  const localMethod = methods.find((m) => /本机/.test(m.label))
  assert.ok(localMethod, '缺少本机 Freebuff CLI 导入方式')
  const flow = await localMethod.authorize({})
  const res = await flow.callback()
  assert.equal(res.type, 'success')
  assert.equal(res.key, 'cli-local-tok')
  assert.match(seenUrl, /\/api\/v1\/me\?fields=id,email$/)
})
