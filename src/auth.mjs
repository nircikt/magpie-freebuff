import { createHash, randomUUID } from 'node:crypto'

const SITE = 'https://' + 'freebuff.com'
const CLI_SITE = 'https://www.codebuff.com'
const UA = 'Mozilla/5.0'
const text = (value) => typeof value === 'string' && value.trim() ? value.trim() : null
const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {}
const digest = (value) => createHash('sha256').update(value).digest('hex')

export function normalizeToken(raw) {
  return text(raw)?.replace(/^Bearer\s+/i, '').trim() || null
}

function cookiesOf(raw) {
  const value = text(raw)?.replace(/^Cookie:\s*/i, '')
  if (!value) return null
  const cookies = value.split(/;\s*/).map((part) => part.trim()).filter((part) => {
    const match = /^([^=\s]+)=(.+)$/.exec(part)
    return match && /^(?:(?:__Secure-|__Host-)?(?:next-auth|authjs)\.session-token(?:\.\d+)?|(?:freebuff|codebuff)[._-]session(?:[._-]token)?|session(?:[._-]token)?|sessionToken)$/i.test(match[1])
  })
  return cookies.length ? cookies.join('; ') : null
}

export function tokenOf(auth) {
  const a = object(auth)
  return normalizeToken(text(a.key) || text(a.access) || text(a.cookieHeader) || text(object(a.metadata).cookieHeader) || text(object(a.session).cookie))
}

export function normalizeAuth(auth) {
  const a = object(auth)
  const token = tokenOf(a)
  if (!token) return null
  const { session: _session, cookieHeader: _cookie, ...rest } = a
  const metadata = { ...object(a.metadata) }
  // Top-level credentials win over a stale saved session.
  const cookie = cookiesOf(token)
  if (cookie) metadata.cookieHeader = text(a.key) || text(a.access) || text(a.cookieHeader) || text(metadata.cookieHeader) || text(object(a.session).cookie)
  else delete metadata.cookieHeader
  return { ...rest, key: text(a.key) || token, ...(text(a.access) ? { access: text(a.access) } : {}), metadata }
}

export function authHeaders(auth) {
  const token = tokenOf(auth)
  const cookie = cookiesOf(token)
  return {
    ...(cookie ? { cookie } : token ? { authorization: `Bearer ${token}` } : {}),
    'user-agent': UA,
    accept: 'application/json',
    'content-type': 'application/json',
  }
}

export function successOf(creds = {}) {
  const { type: _type, ...rest } = object(creds)
  return { ...rest, type: 'success' }
}

export function failedOf(error) {
  return { type: 'failed', error: String(error?.message ?? error ?? '登录失败').slice(0, 500) }
}

export function mergedAuth(oldAuth, fresh) {
  const { type: _type, ...patch } = object(fresh)
  return { ...object(oldAuth), ...patch }
}

// Never serialize a credential in a host lock name. Identity is per token, not provider.
export function withAccountLock(client, token, fn) {
  const identity = typeof token === 'string' ? normalizeToken(token) : tokenOf(token)
  if (!identity) throw new Error('缺少账号凭据')
  if (typeof client?.auth?.lock !== 'function') throw new Error('宿主不支持 client.auth.lock')
  return client.auth.lock({ path: { id: `freebuff#${digest(identity)}` } }, async (stored) => fn(stored))
}

const inflight = new Map()
const replay = new Map()
export async function dedupeByToken(token, fn) {
  const identity = normalizeToken(token)
  if (!identity) return fn()
  const key = digest(identity)
  const hit = replay.get(key)
  if (hit && Date.now() - hit.at < 60_000) return hit.result
  if (inflight.has(key)) return inflight.get(key)
  const pending = Promise.resolve().then(fn)
  inflight.set(key, pending)
  try {
    const result = await pending
    // Do not cache failures or empty refresh patches.
    if (result != null && result.type !== 'failed') {
      replay.set(key, { result, at: Date.now() })
      while (replay.size > 128) replay.delete(replay.keys().next().value)
    }
    return result
  } finally { inflight.delete(key) }
}

export function isTerminalExpiry(code, status) {
  let value = code
  for (let depth = 0; depth < 8 && value && typeof value === 'object'; depth++) value = value.code ?? value.error ?? value.error_code
  const label = text(value) || ''
  // A model-level refusal on a 401 is not account revocation.
  if (status === 401) return !/^(model[_ ]|not_entitled|insufficient_scope)/i.test(label)
  if (status === 0 || status === 403 || status >= 500) return false
  // A 200 envelope only carries a terminal code for an explicit invalid_grant.
  if (status === 200) return label === 'invalid_grant'
  return /^(invalid_grant|session_expired|token_expired|authorization_revoked|invalid_refresh_token)$/i.test(label)
}

function userOf(body) {
  const b = object(body)
  const candidate = object(b.user ?? object(b.data).user ?? b.session?.user)
  return text(candidate.email) || text(candidate.id) || text(candidate.accountId) ? candidate : null
}

function recordOf(raw, user = {}, cookieHeader) {
  const accountId = text(user.id) || text(user.accountId) || text(user.email)
  return {
    key: raw,
    metadata: { ...(cookieHeader ? { cookieHeader } : {}), ...(text(user.email) ? { email: user.email } : {}), ...(accountId ? { accountId } : {}) },
    ...(accountId ? { accountId } : {}),
  }
}

function responseToken(body, response) {
  const b = object(body)
  const sources = [b, object(b.data), object(b.user), object(b.session), object(b.data?.user)]
  for (const source of sources) {
    for (const name of ['authToken', 'apiKey', 'token', 'accessToken', 'access_token', 'cookieHeader', 'sessionToken']) {
      if (text(source[name])) return source[name]
    }
  }
  const setCookies = response.headers?.getSetCookie?.() ?? [response.headers?.get?.('set-cookie')].filter(Boolean)
  return cookiesOf(setCookies.map((cookie) => cookie.split(';')[0]).join('; '))
}

async function bounded(work, signal, timeoutMs = 10_000) {
  const controller = new AbortController()
  const merged = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  let timer, abortHandler
  const stop = new Promise((_, reject) => {
    abortHandler = () => reject(new Error('登录已取消或超时'))
    merged.addEventListener('abort', abortHandler, { once: true })
    timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs))
  })
  try {
    if (merged.aborted) throw new Error('登录已取消或超时')
    return await Promise.race([work(merged), stop])
  } finally {
    clearTimeout(timer)
    merged.removeEventListener('abort', abortHandler)
  }
}

async function request(fetchImpl, url, init, signal, timeoutMs) {
  return bounded(async (merged) => {
    let response
    try {
      response = await fetchImpl(url, { ...init, signal: merged })
    } catch (error) {
      // A host-injected fetch may carry a broken proxy/TLS setup. Login is a
      // browser-facing flow, so fall back to the runtime fetch unless cancelled.
      if (merged.aborted || fetchImpl === globalThis.fetch) throw error
      response = await globalThis.fetch(url, { ...init, signal: merged })
    }
    const body = await response.json().catch(() => ({}))
    return { response, body }
  }, signal, timeoutMs)
}

export async function validateSession(auth, { fetchImpl = globalThis.fetch, signal } = {}) {
  const normalized = normalizeAuth(auth)
  if (!normalized) return failedOf('请输入 Cookie 或 Session token')
  const cookie = cookiesOf(tokenOf(normalized))
  const endpoints = cookie ? [`${SITE}/api/auth/session`, `${SITE}/api/workspace/auth`] : [`${CLI_SITE}/api/v1/user`, `${SITE}/api/auth/session`, `${SITE}/api/workspace/auth`]
  for (const endpoint of endpoints) {
    if (signal?.aborted) return failedOf('登录已取消')
    try {
      const { response, body } = await request(fetchImpl, endpoint, { headers: authHeaders(normalized) }, signal)
      const user = userOf(body) || (text(body?.email) || text(body?.id) ? body : null)
      if (response.ok && body?.success !== false && !body?.error && user) {
        const raw = text(object(auth).key) || tokenOf(auth)
        return successOf(recordOf(raw, user, cookie ? raw : undefined))
      }
    } catch { /* A transient endpoint failure is not revocation. Try the other documented session endpoint. */ }
  }
  return failedOf('无法验证登录态，请复制已登录 Freebuff 的 Cookie 或有效 CLI token 后重试')
}

async function delay(ms, signal) {
  return bounded(() => new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
  }), signal, ms + 100)
}

export function createAuthMethods({ fetchImpl = globalThis.fetch, providerId = 'freebuff' } = {}) {
  function browserMethod(workspace = false) {
    return {
      type: 'oauth',
      label: workspace ? 'Freebuff 工作区浏览器登录' : 'Freebuff 浏览器登录（CLI）',
      async authorize(_inputs, options = {}) {
        const signal = options?.signal
        const fingerprintId = randomUUID()
        try {
          const startUrl = workspace ? `${SITE}/api/workspace/auth/start` : `${CLI_SITE}/api/auth/cli/code`
          const { response, body } = await request(fetchImpl, startUrl, { method: 'POST', headers: authHeaders(null), body: JSON.stringify(workspace ? {} : { fingerprintId }) }, signal)
          if (!response.ok || !text(body.loginUrl)) return failedOf('无法启动浏览器登录')
          const expiresAt = Number.isFinite(Number(body.expiresAt)) ? Number(body.expiresAt) : Date.parse(body.expiresAt)
          const deadline = Number.isFinite(expiresAt) ? expiresAt : Date.now() + (Number.isFinite(body.expiresInMs) ? body.expiresInMs : 300_000)
          const fingerprintHash = text(body.fingerprintHash) || digest(fingerprintId)
          return {
            url: body.loginUrl,
            method: 'auto',
            instructions: `${providerId}：在浏览器完成登录，可选择 Google / GitHub / Apple。若无法取得会话，请选择“粘贴 Cookie 登录”。`,
            callback: async (callbackOptions = {}) => {
              const callbackSignal = callbackOptions?.signal || signal
              try {
                while (Date.now() < deadline) {
                  const query = new URLSearchParams({ fingerprintId, fingerprintHash, expiresAt: String(body.expiresAt ?? deadline) })
                  const url = workspace ? `${SITE}/api/workspace/auth/poll` : `${CLI_SITE}/api/auth/cli/status?${query}`
                  const { response: poll, body: result } = await request(fetchImpl, url, { method: workspace ? 'POST' : 'GET', headers: authHeaders(null), ...(workspace ? { body: '{}' } : {}) }, callbackSignal, Math.min(10_000, deadline - Date.now()))
                  if (poll.status === 410) return failedOf('登录链接已过期，请重新登录')
                  if (poll.status === 403) return failedOf('浏览器登录被拒绝，请重新登录')
                  if (poll.status === 401) {
                    await delay(Math.min(1000, Math.max(1, deadline - Date.now())), callbackSignal)
                    continue
                  }
                  if (!poll.ok) return failedOf('登录状态读取失败，请重试')
                  const raw = responseToken(result, poll)
                  if (raw && result?.success !== false && !result?.error) return successOf(recordOf(raw, userOf(result) || {}, cookiesOf(raw) ? raw : undefined))
                  if (userOf(result)) return failedOf('浏览器已登录，但无法取得 Cookie；请选择“粘贴 Cookie 登录”')
                  await delay(Math.min(1000, Math.max(1, deadline - Date.now())), callbackSignal)
                }
                return failedOf('登录已超时，请重新登录')
              } catch { return failedOf('登录已取消、超时或网络失败，请重试') }
            },
          }
        } catch { return failedOf('登录启动失败或已取消，请重试') }
      },
    }
  }
  return [browserMethod(), browserMethod(true), {
    type: 'api',
    label: '粘贴 Cookie / Session token',
    prompts: [{ type: 'text', key: 'password', label: 'Cookie / Session token', placeholder: 'Cookie 请求头、裸 token 或 Bearer token', validate: (value) => text(value) ? undefined : '请输入 Cookie 或 Session token' }],
    async authorize(inputs, options = {}) {
      const raw = text(object(inputs)['password'])
      return validateSession({ key: raw }, { fetchImpl, signal: options?.signal })
    },
  }]
}
