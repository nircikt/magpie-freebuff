// Freebuff 反代插件装配。index 只做接线，协议细节在 src/。
// 无 tool / MCP 工具导出；签到与积分只读汇总在 usage/checkin/panel。
import { createRequire } from "node:module"
import {
  PROVIDER, PROVIDER_NAME, BASE, ICON, SDK,
  modelsForConfig, modelsForProvider, modelEntry, MODEL_DEFS,
} from "./src/provider.mjs"
import {
  tokenOf, authHeaders, successOf, failedOf, mergedAuth,
  withAccountLock, dedupeByToken, createAuthMethods, validateSession,
} from "./src/auth.mjs"
import { createRelay } from "./src/relay.mjs"
import { createCatalogReader } from "./src/catalog.mjs"
import { createTasks } from "./src/tasks.mjs"
import { createSessionManager } from "./src/session.mjs"
import { errorResponse, asApiError } from "./src/errors.mjs"

const VERSION = createRequire(import.meta.url)("./package.json").version
const log = (...args) => { /* 挂到 ctx.client.app.log；token 绝不进日志 */ }
// 与 Freebuff CLI 的 openai-compatible  provider 保持一致，避免自造 UA 被上游风控。
const API_UA = `ai-sdk/openai-compatible/${VERSION}/codebuff`
const TOKEN_TTL_MS = 90 * 24 * 3600_000
const USAGE_TIMEOUT_MS = 10_000

export const FreebuffPlugin = async (input, options) => {
  const fetchImpl = typeof options?.fetch === "function" ? options.fetch : globalThis.fetch
  const client = input?.client

  const catalog = createCatalogReader({
    fetchImpl,
    endpoint: `${BASE}/models`,
    parse: (payload) => {
      const staticDefs = Object.fromEntries(MODEL_DEFS.map((d) => [d.id, d]))
      return Object.fromEntries(
        (payload.data ?? payload.models ?? []).map((m) => {
          const base = staticDefs[m.id] ?? {}
          const def = {
            ...base,
            id: m.id,
            name: m.name ?? base.name,
            context: m.context ?? base.context,
            output: m.output ?? base.output,
          }
          return [m.id, modelEntry(def, { dynamic: true })]
        }),
      )
    },
    log,
    getHeaders: () => ({ "user-agent": API_UA }),
  })

  const session = createSessionManager({
    fetchImpl,
    base: BASE,
    authHeadersOf: authHeaders,
    tokenOf,
    getHeaders: () => ({ "user-agent": API_UA }),
  })

  const makeRelay = (getAuth) => createRelay({
    fetchImpl,
    getAuth,
    tokenOf,
    authHeadersOf: authHeaders,
    getHeaders: () => ({ "user-agent": API_UA }),
    session,
  })

  const tasks = createTasks({
    fetchImpl,
    authHeadersOf: authHeaders,
    getHeaders: () => ({ "user-agent": API_UA }),
  })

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
        if (typeof getAuth !== "function") {
          return { ...base, fetch: () => errorResponse(401, "sign_in_required", "请先登录 Freebuff", { "x-magpie-sign-in": "expired" }) }
        }
        const a = await getAuth()
        if (!tokenOf(a)) {
          return { ...base, fetch: () => errorResponse(401, "sign_in_required", "请先登录 Freebuff", { "x-magpie-sign-in": "expired" }) }
        }
        return { ...base, fetch: makeRelay(getAuth) }
      },

      async refresh(auth) {
        if (!auth?.refresh) return
        return withAccountLock(client, tokenOf(auth), async (stored) => {
          if (stored?.refresh && auth.refresh && stored.refresh !== auth.refresh) return stored
          return dedupeByToken(auth.refresh, async () => {
            // Freebuff 没有公开 refresh_token 端点；续期即重新验证会话。
            const result = await validateSession(auth, { fetchImpl })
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
        const a = await getAuth()
        if (!tokenOf(a)) return { windows: [] }
        const signal = opts?.signal
        const ctrl = new AbortController()
        const merged = signal ? AbortSignal.any([signal, ctrl.signal]) : ctrl.signal
        let timer
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => { ctrl.abort(new Error("usage timeout")); reject(new Error("usage timeout")) }, USAGE_TIMEOUT_MS)
        })
        const work = (async () => {
          const res = await fetchImpl(`${BASE}/freebuff/session`, {
            headers: { ...authHeaders(a), "user-agent": API_UA },
            signal: merged,
          })
          if (res.status === 401) {
            const body = await res.json().catch(() => ({}))
            const e = asApiError(401, body)
            if (e.code === "model_unavailable") return { error: e.message, windows: [] }
            return { signIn: "expired", windows: [] }
          }
          if (!res.ok) return { error: `Freebuff ${res.status}`, windows: [] }
          const u = await res.json()
          const fb = u.freebucks
          const windows = []
          if (fb?.daily) {
            const { limit, spent, remaining, resetAt } = fb.daily
            const used = Number.isFinite(limit) && limit > 0 && Number.isFinite(spent) ? (spent / limit) * 100 : undefined
            windows.push({
              name: "Daily Freebucks",
              ...(Number.isFinite(used) ? { used } : {}),
              display: `${remaining ?? "—"}/${limit ?? "—"} FB`,
              ...(resetAt ? { resetsAt: resetAt } : {}),
              span: 86400,
            })
          }
          if (fb?.wallet && Number.isFinite(fb.wallet.balance)) {
            windows.push({ name: "Wallet", display: `${fb.wallet.balance} FB` })
          }
          return {
            plan: fb?.planId ?? u.accessTier,
            windows,
            session: { status: u.status, model: u.model, expiresAt: u.expiresAt },
          }
        })()
        try {
          return await Promise.race([work, timeout])
        } catch (error) {
          return { error: String(error?.message ?? error), windows: [] }
        } finally {
          clearTimeout(timer)
        }
      },

      async checkin(getAuth) {
        const a = await getAuth()
        if (!tokenOf(a)) return { outcome: "inactive" }
        try {
          const summary = await tasks.summary(a)
          const available = summary.streak?.available || summary.earn?.available
          return { outcome: available ? "claimed" : "inactive", detail: summary }
        } catch {
          return { outcome: "inactive" }
        }
      },
    },

    provider: {
      id: PROVIDER,
      async models(provider, ctx = {}) {
        const auth = ctx?.auth
        if (auth && tokenOf(auth)) return catalog.read(tokenOf(auth))
        return modelsForProvider()
      },
    },

    _internal: { PROVIDER, BASE, VERSION, modelsForConfig, modelsForProvider, successOf, failedOf },
  }
}
