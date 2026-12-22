// Freebuff 反代插件装配。index 只做接线，协议细节全在 src/。
// 严格遵守：唯一插件工厂导出；无 tool / MCP 工具导出；无侧边栏面板。
import { createHash } from "node:crypto"
import { createRequire } from "node:module"
import {
  PROVIDER, PROVIDER_NAME, BASE, ICON, SDK,
  modelsForConfig, modelsForProvider, modelEntry, MODEL_DEFS,
} from "./src/provider.mjs"
import {
  tokenOf, authHeaders, successOf, failedOf, mergedAuth,
  withAccountLock, dedupeByToken, createAuthMethods, validateSession,
} from "./src/auth.mjs"
import { createDeviceSigner } from "./src/device.mjs"
import { createRelay } from "./src/relay.mjs"
import { createCatalogReader } from "./src/catalog.mjs"
import { createTasks } from "./src/tasks.mjs"
import { createSessionManager } from "./src/session.mjs"
import { createGuard } from "./src/guard.mjs"
import { errorResponse, asApiError } from "./src/errors.mjs"

const VERSION = createRequire(import.meta.url)("./package.json").version
const log = (...args) => { /* 挂到 ctx.client.app.log；token 绝不进日志 */ }
// 官方 Freebuff CLI / SDK 固定版本字面量（packages/llm-providers/src/openai-compatible/version.ts），
// 服务端 sdk-build.ts 只接受该版本字面量。
const API_UA = "ai-sdk/openai-compatible/0.0.0-test/codebuff"
const TOKEN_TTL_MS = 90 * 24 * 3600_000
const USAGE_OK_TTL_MS = 60_000
const USAGE_FAIL_TTL_MS = 5_000
const USAGE_GUARD_TTL_MS = 10 * 60_000
const USAGE_TIMEOUT_MS = 10_000

const hashId = (t) => createHash("sha256").update(String(t ?? "")).digest("hex").slice(0, 16)

export const FreebuffPlugin = async (input, options) => {
  const fetchImpl = typeof options?.fetch === "function" ? options.fetch : globalThis.fetch
  const client = input?.client
  const actionsEnabled = input?.magpie?.cardActions === true

  const guard = createGuard(options?.guardStore ? { store: options.guardStore } : {})
  await guard.load()

  const deviceSigner = createDeviceSigner({
    fetchImpl,
    base: BASE,
    ...(options?.deviceKeyStore ? { store: options.deviceKeyStore } : {}),
    guard,
  })

  const session = createSessionManager({
    fetchImpl,
    base: BASE,
    authHeadersOf: authHeaders,
    tokenOf,
    deviceSigner,
    getHeaders: () => ({ "user-agent": API_UA }),
    guard,
  })

  const catalog = createCatalogReader({
    fetchImpl,
    endpoint: `${BASE}/freebuff/models`,
    log,
    deviceSigner,
    guard,
    getHeaders: () => ({ "user-agent": API_UA }),
    readLivePrices: async (token, signal) => {
      const snap = await session.snapshot({ key: token }, { signal })
      if (!snap || snap.__httpError) return null
      return snap.freebucks ?? null
    },
  })

  const makeRelay = (getAuth) => createRelay({
    fetchImpl,
    getAuth,
    tokenOf,
    authHeadersOf: authHeaders,
    getHeaders: () => ({ "user-agent": API_UA }),
    session,
    catalog,
    deviceSigner,
    compressBodies: options?.compressBodies !== false,
    guard,
  })

  const tasks = createTasks({
    fetchImpl,
    authHeadersOf: authHeaders,
    getHeaders: () => ({ "user-agent": API_UA }),
    guard,
  })

  const usageCache = new Map() // hash -> { at, ttl, value }
  const usageInflight = new Map()

  const CARD_ACTIONS = [
    {
      id: "refresh_quota",
      label: "Refresh Quota & Streak",
      labels: { zh: "刷新额度与连击" },
    },
    {
      id: "clear_guard",
      label: "Clear risk guard (manual only)",
      labels: { zh: "手动解除风控护栏" },
    },
  ]

  async function readUsageLive(a, signal) {
    const ctrl = new AbortController()
    const merged = signal ? AbortSignal.any([signal, ctrl.signal]) : ctrl.signal
    let timer
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => { ctrl.abort(new Error("usage timeout")); reject(new Error("usage timeout")) }, USAGE_TIMEOUT_MS)
      if (typeof timer.unref === "function") timer.unref()
    })

    const work = (async () => {
      const guarded = guard.blocked(tokenOf(a))
      if (guarded) {
        const out = { error: guarded.message, windows: [], guarded: true }
        if (actionsEnabled) out.actions = CARD_ACTIONS
        return out
      }
      const [snap, streak] = await Promise.all([
        session.snapshot(a, { signal: merged, force: true }),
        tasks.streak(a, { signal: merged }).catch(() => ({ available: false })),
      ])
      if (snap?.__httpError === 401) {
        const e = asApiError(401, snap.__body ?? {})
        if (e.code === "model_unavailable") return { error: e.message, windows: [] }
        return { signIn: "expired", windows: [] }
      }
      if (snap?.__httpError) return { error: `Freebuff ${snap.__httpError}`, windows: [] }
      const u = snap ?? {}
      const fb = u.freebucks
      const windows = []

      if (fb?.daily) {
        const { limit, spent, remaining, resetAt, streakBonus } = fb.daily
        const used = Number.isFinite(limit) && limit > 0 && Number.isFinite(spent)
          ? Math.min(100, Math.max(0, (spent / limit) * 100))
          : undefined
        const bonusNote = Number.isFinite(streakBonus) && streakBonus > 0 ? ` (+${streakBonus} streak)` : ""
        windows.push({
          name: "Daily Freebucks",
          ...(Number.isFinite(used) ? { used } : {}),
          display: `${remaining ?? "—"}/${limit ?? "—"} FB${bonusNote}`,
          ...(resetAt ? { resetsAt: resetAt } : {}),
          span: 86400,
        })
      }

      if (fb?.wallet && Number.isFinite(fb.wallet.balance)) {
        const monthly = Number.isFinite(fb.wallet.monthlyBonus) && fb.wallet.monthlyBonus > 0
          ? ` (+${fb.wallet.monthlyBonus}/mo)`
          : ""
        windows.push({ name: "Wallet", display: `${fb.wallet.balance} FB${monthly}` })
      }

      if (u.rateLimitsByModel && typeof u.rateLimitsByModel === "object") {
        const first = Object.values(u.rateLimitsByModel)[0]
        if (first && Number.isFinite(first.limit) && first.limit > 0) {
          const usedCount = Number.isFinite(first.recentCount) ? first.recentCount : undefined
          const usedPct = usedCount !== undefined ? Math.min(100, (usedCount / first.limit) * 100) : undefined
          windows.push({
            name: "Daily Sessions",
            ...(Number.isFinite(usedPct) ? { used: usedPct } : {}),
            display: `${usedCount ?? "—"}/${first.limit} sessions`,
            ...(first.resetAt ? { resetsAt: first.resetAt } : {}),
            span: 86400,
          })
        }
      }

      if (streak?.available) {
        const days = Number.isFinite(streak.streak) ? streak.streak : 0
        const status = streak.todayUsed ? "today active" : "not active today"
        const bonus = Number.isFinite(streak.freebucksDailyBonus) && streak.freebucksDailyBonus > 0
          ? ` · +${streak.freebucksDailyBonus} FB/d`
          : ""
        windows.push({
          name: "Streak",
          display: `${days}d · ${status}${bonus}`,
          ...(streak.nextResetAt ? { resetsAt: streak.nextResetAt } : {}),
        })
      }

      const out = {
        plan: fb?.planId ?? u.accessTier ?? "free",
        windows,
        session: { status: u.status, model: u.model, expiresAt: u.expiresAt, countryCode: u.countryCode },
      }
      if (actionsEnabled) out.actions = CARD_ACTIONS
      return out
    })()

    try {
      return await Promise.race([work, timeout])
    } catch (error) {
      return { error: String(error?.message ?? error), windows: [] }
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    config: async (cfg) => {
      if (cfg == null || typeof cfg !== "object") return
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= {
        name: PROVIDER_NAME,
        npm: SDK,
        api: BASE,
        models: modelsForConfig(),
        searches: false,
      }
    },

    auth: {
      provider: PROVIDER,
      icon: ICON,
      maxConcurrency: 1,
      refreshLead: Math.min(TOKEN_TTL_MS / 3, 40 * 60_000),
      methods: createAuthMethods({ fetchImpl, providerId: PROVIDER }),

      async loader(getAuth) {
        const base = { baseURL: BASE, headers: { "user-agent": API_UA } }
        // 未登录 / getAuth 非函数一律返回 x-magpie-sign-in: kept（不毒化已有账号）
        if (typeof getAuth !== "function") {
          return { ...base, fetch: () => errorResponse(401, "sign_in_required", "请先登录 Freebuff", { "x-magpie-sign-in": "kept" }) }
        }
        let a
        try { a = await getAuth() } catch {
          return { ...base, fetch: () => errorResponse(503, "auth_unavailable", "暂时无法读取登录凭据", { "x-magpie-sign-in": "kept" }) }
        }
        if (!tokenOf(a)) {
          return { ...base, fetch: () => errorResponse(401, "sign_in_required", "请先登录 Freebuff", { "x-magpie-sign-in": "kept" }) }
        }
        return { ...base, fetch: makeRelay(getAuth) }
      },

        async refresh(auth) {
          if (!auth?.refresh) return
          if (guard.blocked(tokenOf(auth))) return auth
          return withAccountLock(client, tokenOf(auth), async (stored) => {
          if (stored?.refresh && auth.refresh && stored.refresh !== auth.refresh) return stored
          return dedupeByToken(auth.refresh, async () => {
            const result = await validateSession(auth, { fetchImpl, guard, tokenForGuard: tokenOf(auth) })
            if (result.type === "failed") {
              const err = new Error("会话已过期，请重新登录")
              err.signIn = "expired"
              throw err
            }
            return mergedAuth(auth, result)
          })
        })
      },

      async usage(getAuth, _provider, opts = {}) {
        const a = typeof getAuth === "function" ? await getAuth().catch(() => null) : null
        const token = tokenOf(a)
        if (!token) return { windows: [] }
        const key = hashId(token)
        const now = Date.now()
        const hit = usageCache.get(key)
        if (!opts?.force && hit && now - hit.at < hit.ttl) return hit.value
        if (usageInflight.has(key)) return usageInflight.get(key)

        const p = (async () => {
          const out = await readUsageLive(a, opts?.signal)
          const ttl = out?.guarded ? USAGE_GUARD_TTL_MS : out?.error || out?.signIn === "expired" ? USAGE_FAIL_TTL_MS : USAGE_OK_TTL_MS
          usageCache.set(key, { at: Date.now(), ttl, value: out })
          while (usageCache.size > 64) usageCache.delete(usageCache.keys().next().value)
          return out
        })().finally(() => usageInflight.delete(key))
        usageInflight.set(key, p)
        return p
      },

      async checkin(getAuth, _provider, opts = {}) {
        const a = typeof getAuth === "function" ? await getAuth().catch(() => null) : null
        if (!tokenOf(a)) return { outcome: "inactive" }
        const guarded = guard.blocked(tokenOf(a))
        if (guarded) return { outcome: "inactive", detail: { guarded: true, message: guarded.message } }
        try {
          const summary = await tasks.summary(a, { signal: opts?.signal, force: true })
          if (summary.streak?.available) {
            // Freebuff 连击由当日首条 free-mode 对话自动记账，无手动点击领奖接口；如实上报状态
            return {
              outcome: summary.streak.todayUsed ? "already_claimed" : "inactive",
              detail: summary,
            }
          }
          return { outcome: "inactive", detail: summary }
        } catch {
          return { outcome: "inactive" }
        }
      },

      ...(actionsEnabled ? {
        async action(getAuth, _provider, { id, signal } = {}) {
          const a = typeof getAuth === "function" ? await getAuth().catch(() => null) : null
          const token = tokenOf(a)
          if (!token) return { ok: false, message: "请先登录 Freebuff" }
          if (id === "clear_guard") {
            if (guard.loadFailed()) {
              const recovered = await guard.recover()
              if (!recovered) {
                return { ok: false, message: "清除本地风控护栏失败：护栏文件不可读且无法隔离，仍保持停手，未清缓存。" }
              }
              usageCache.delete(hashId(token))
              catalog.invalidate(token)
              session.clearStrike?.(a)
              tasks.invalidate?.(a)
              return { ok: true, message: "已隔离损坏的护栏文件并重建为空护栏，相关缓存已清空；账号封禁仍需上游解除。" }
            }
            const result = typeof guard.clearDetailed === "function"
              ? await guard.clearDetailed(token)
              : { cleared: await guard.clear(token), reason: "cleared" }
            if (!result.cleared && result.reason !== "absent") {
              return { ok: false, message: "清除本地风控护栏失败：护栏文件不可写，仍保持停手，未清缓存。" }
            }
            usageCache.delete(hashId(token))
            catalog.invalidate(token)
            session.clearStrike?.(a)
            tasks.invalidate?.(a)
            return {
              ok: true,
              message: result.cleared
                ? "已清除本地风控护栏并清空相关缓存；账号封禁由上游解除，需官方客户端或付费 API，本插件不会自动重试。"
                : "当前账号没有本地风控护栏，相关缓存已清空。",
            }
          }
          if (id !== "refresh_quota") return { ok: false, message: `未知操作: ${id}` }
          if (guard.blocked(token)) return { ok: false, message: guard.blocked(token).message }
          usageCache.delete(hashId(token))
          catalog.invalidate(token)
          const [usage, summary] = await Promise.all([
            readUsageLive(a, signal),
            tasks.summary(a, { signal, force: true }).catch(() => null),
          ])
          return { ok: !usage?.error, message: usage?.error || "已刷新 Freebuff 额度与连击状态", usage, summary }
        },
      } : {}),
    },

    provider: {
      id: PROVIDER,
      async models(_provider, ctx = {}) {
        const auth = ctx?.auth
        if (auth && tokenOf(auth)) return catalog.read(tokenOf(auth))
        return modelsForProvider()
      },
    },

    _internal: { PROVIDER, BASE, VERSION, API_UA, modelsForConfig, modelsForProvider, successOf, failedOf, guard },
  }
}
