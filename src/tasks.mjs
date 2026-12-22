// 签到连击与积分任务汇总：
//   - Bearer 态走官方 GET https://www.codebuff.com/api/v1/freebuff/streak（已活体验证 200）
//   - Cookie 态可额外读取 https://freebuff.com/api/web/streak 与 /api/web/earn/summary
//   - 所有缓存 key 一律用 SHA-256 哈希，内存 Map 绝不留存明文 token/cookie
//   - 写操作（问卷提交 / sponsored earn chat）绝不自动触发，仅做只读汇总与如实状态汇报
import { createHash } from "node:crypto"
import { isCookieAuth, tokenOf } from "./auth.mjs"
import { BASE, WEB_ORIGIN } from "./provider.mjs"
import { guardCodeOf } from "./guard.mjs"

const STREAK_TTL_MS = 10 * 60_000
const EARN_TTL_MS = 60_000
const FAIL_TTL_MS = 30_000
const TIMEOUT_MS = 10_000

const object = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {})
const hashKey = (raw) => createHash("sha256").update(String(raw ?? "")).digest("hex").slice(0, 16)

async function getJson(fetchImpl, url, headers, signal) {
  const ctrl = new AbortController()
  const merged = signal ? AbortSignal.any([signal, ctrl.signal]) : ctrl.signal
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => { ctrl.abort(new Error("task timeout")); reject(new Error("task timeout")) }, TIMEOUT_MS)
    if (typeof timer.unref === "function") timer.unref()
  })
  try {
    const res = await Promise.race([
      fetchImpl(url, { headers, signal: merged }),
      timeout,
    ])
    const body = await res.json().catch(() => ({}))
    return { ok: res.ok, status: res.status, body }
  } finally {
    clearTimeout(timer)
  }
}

export function createTasks({ fetchImpl = globalThis.fetch, getHeaders = () => ({}), authHeadersOf = null, base = BASE, webOrigin = WEB_ORIGIN, guard = null } = {}) {
  const cache = new Map() // hashedKey -> { at, ttl, value }
  const inflight = new Map()

  async function cached(key, ttl, work) {
    const now = Date.now()
    const hit = cache.get(key)
    if (hit && now - hit.at < hit.ttl) return hit.value
    if (inflight.has(key)) return inflight.get(key)
    const p = (async () => {
      try {
        const value = await work()
        const effectiveTtl = value?.available === false && value?.error ? FAIL_TTL_MS : ttl
        cache.set(key, { at: Date.now(), ttl: effectiveTtl, value })
        while (cache.size > 64) cache.delete(cache.keys().next().value)
        return value
      } finally {
        inflight.delete(key)
      }
    })()
    inflight.set(key, p)
    return p
  }

  function headersFor(auth) {
    return { ...getHeaders(), ...(authHeadersOf ? authHeadersOf(auth) : {}) }
  }

  function identityOf(auth, headers) {
    return tokenOf(auth) || headers.cookie || headers.authorization || null
  }

  async function noteGuard(identity, status, body) {
    const code = guardCodeOf(body)
    if (code && guard) await guard.block(identity, { code, status, message: body?.message })
    return code
  }

  return {
    invalidate(auth) {
      const identity = tokenOf(auth)
      if (!identity) return
      const key = hashKey(identity)
      cache.delete(`streak:${key}`)
      cache.delete(`earn:${key}`)
    },

    async streak(auth, { signal, force = false } = {}) {
      const headers = headersFor(auth)
      const identity = identityOf(auth, headers)
      if (!identity) return { available: false }
      if (guard?.blocked(identity)) return { available: false, guarded: true }
      const key = `streak:${hashKey(identity)}`
      if (force) cache.delete(key)
      return cached(key, STREAK_TTL_MS, async () => {
        const cookieMode = isCookieAuth(auth) || Boolean(headers.cookie && !headers.authorization)
        const endpoint = cookieMode ? `${webOrigin}/api/web/streak` : `${base}/freebuff/streak`
        const { ok, status, body } = await getJson(fetchImpl, endpoint, headers, signal)
        await noteGuard(identity, status, body)
        if (guard?.blocked(identity)) return { available: false, guarded: true }
        if (status === 403 || status === 404) return { available: false }
        if (!ok) return { available: false, error: `streak ${status}` }
        const b = object(body)
        return {
          available: true,
          streak: Number.isFinite(b.streak) ? b.streak : 0,
          todayUsed: Boolean(b.todayUsed),
          todayCredited: b.todayCredited ?? null,
          freebucksDailyBonus: b.freebucksDailyBonus ?? null,
          nextResetAt: b.nextResetAt ?? null,
          timeZone: b.timeZone ?? null,
          streakThemeUnlocked: Boolean(b.streakThemeUnlocked),
          ...b,
        }
      })
    },

    async earnSummary(auth, { signal, force = false } = {}) {
      const headers = headersFor(auth)
      const identity = identityOf(auth, headers)
      if (!identity) return { available: false }
      if (guard?.blocked(identity)) return { available: false, guarded: true }
      // /api/web/earn/summary 是 Web Cookie 端点；纯 Bearer 态直接返回不可用，省去无效请求。
      const cookieMode = isCookieAuth(auth) || Boolean(headers.cookie && !headers.authorization)
      if (!cookieMode) return { available: false, reason: "web_cookie_only" }
      const key = `earn:${hashKey(identity)}`
      if (force) cache.delete(key)
      return cached(key, EARN_TTL_MS, async () => {
        const { ok, status, body } = await getJson(fetchImpl, `${webOrigin}/api/web/earn/summary`, headers, signal)
        await noteGuard(identity, status, body)
        if (guard?.blocked(identity)) return { available: false, guarded: true }
        if (status === 403 || status === 404) return { available: false }
        if (!ok) return { available: false, error: `earn ${status}` }
        const b = object(body)
        return {
          available: true,
          open: Array.isArray(b.open) ? b.open : [],
          held: Number.isFinite(b.held) ? b.held : 0,
        }
      })
    },

    async summary(auth, { signal, force = false } = {}) {
      const [streak, earn] = await Promise.all([
        this.streak(auth, { signal, force }).catch(() => ({ available: false })),
        this.earnSummary(auth, { signal, force }).catch(() => ({ available: false })),
      ])
      return { streak, earn }
    },
  }
}
