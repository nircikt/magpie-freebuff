// Freebuff 会话准入、agent-runs 注册与第三方客户端 strike 熔断器。
// 对齐官方 cli/src/utils/freebuff-session-api.ts + sdk/src/impl/database.ts：
//   - multi-session CLI claim（cli:<uuid> + x-freebuff-multi-session + x-freebuff-purchase-continuity + x-freebuff-desktop-attempt-id）
//   - catalog 协议头（x-freebuff-catalog-protocol + x-freebuff-catalog-fetch）与 Ed25519 设备签名
//   - 按 (tokenHash, model) 并发去重，绝不重复购买会话
//   - 命中 third_party_client_warning 立刻打开账号级熔断器，绝不自动重试以免累加 strike 封号
import { createHash, randomUUID } from "node:crypto"
import { CATALOG_FETCH_HEADER, CATALOG_PROTOCOL_HEADER, CATALOG_PROTOCOL_VERSION, MODEL_HANDLE_PREFIX } from "./catalog.mjs"
import { guardCodeOf } from "./guard.mjs"

export const SESSION_PATH = "/freebuff/session"
export const ADMISSION_PATH = "/freebuff/session/admission"
export const AGENT_RUNS_PATH = "/agent-runs"
export const CLI_VERSION = "0.2.39"
// BI4：不再伪造固定终端环境描述符。采不到官方 parity 的真实环境就省略。
export const CLIENT_ENV_DESCRIPTOR = null
export const CATALOG_ROOT_AGENT_ID = "base3-free-catalog"

// 经典模型 -> 官方 base3 root agentId 映射（用于无 catalog handle 时的回退）
const LEGACY_AGENT_ID_BY_MODEL = Object.freeze({
  "deepseek/deepseek-v4-pro": "base3-free-deepseek",
  "deepseek/deepseek-v4-flash": "base3-free-deepseek-flash",
  "deepseek/deepseek-v4-flash-fast": "base3-fast-free-deepseek-flash",
  "mimo/mimo-v2.5": "base3-free-mimo",
  "mimo/mimo-v2.6-pro": "base3-free-mimo-2-6-pro",
  "minimax/minimax-m3": "base3-free-minimax-m3",
  "openai/gpt-5.6-luna": "base3-free-luna",
  "openai/gpt-6-luna": "base3-free-luna-6",
  "openai/gpt-6.1-sol": "base3-free-gpt-6-1-sol",
  "openai/gpt-6.1-terra": "base3-free-gpt-6-1-terra",
  "google/gemini-4-argon": "base3-free-gemini-4-argon",
  "google/gemini-3.8-flash": "base3-free-gemini-3-8-flash",
  "z-ai/glm-5.2": "base3-free-glm",
  "z-ai/glm-5.3-flash": "base3-free-glm-5-3-flash",
  "crof/kimi-k3-eco": "base3-free-kimi-k3-eco",
  "openai/gpt-5.6-luna-es": "base3-free-luna-es",
  "meta/muse-spark-1.2-contributor": "base3-free-muse-spark",
  "meta/muse-spark-1.3-contributor": "base3-free-muse-spark-1-3",
  "stealth/ox-alpha": "base3-free-ox-alpha",
  "stealth/space-bunny-alpha": "base3-free-space-bunny-alpha",
  "upstage/solar-pro4": "base3-free-solar-pro4",
  "upstage/solar-mini4": "base3-free-solar-mini4",
})

const SNAPSHOT_TTL_MS = 60_000
const SESSION_MARGIN_MS = 60_000
const STRIKE_COOLDOWN_MS = 30 * 60_000
const TIMEOUT_MS = 15_000

const hash = (t) => createHash("sha256").update(String(t ?? "")).digest("hex").slice(0, 16)
const object = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {})

function localTimeZone() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (tz && tz !== "Etc/Unknown" && !/^Etc\/GMT/i.test(tz)) return tz
  } catch { /* ignore */ }
  return null
}

async function fetchWithTimeout(fetchImpl, url, init, signal, timeoutMs = TIMEOUT_MS) {
  const ctrl = new AbortController()
  const merged = signal ? AbortSignal.any([signal, ctrl.signal]) : ctrl.signal
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => { ctrl.abort(new Error("session timeout")); reject(new Error("session timeout")) }, timeoutMs)
    if (typeof timer.unref === "function") timer.unref()
  })
  try {
    return await Promise.race([fetchImpl(url, { ...init, signal: merged }), timeout])
  } finally {
    clearTimeout(timer)
  }
}

export function agentIdForModel(modelOrHandle) {
  if (typeof modelOrHandle === "string" && modelOrHandle.startsWith(MODEL_HANDLE_PREFIX)) {
    return CATALOG_ROOT_AGENT_ID
  }
  return LEGACY_AGENT_ID_BY_MODEL[modelOrHandle] ?? CATALOG_ROOT_AGENT_ID
}

export function createSessionManager({
  fetchImpl = globalThis.fetch,
  base,
  authHeadersOf = null,
  getHeaders = () => ({}),
  tokenOf,
  deviceSigner = null,
  now = () => Date.now(),
  guard = null,
} = {}) {
  const sessions = new Map()       // `${tokenHash}:${modelKey}` -> { instanceId, model, expiresAt, fetchId }
  const inflightAdmit = new Map()  // `${tokenHash}:${modelKey}` -> Promise
  const snapshots = new Map()      // tokenHash -> { at, data }
  const inflightSnap = new Map()   // tokenHash -> Promise
  const strikeBreakers = new Map() // tokenHash -> { at, until, strikes, strikeLimit, message }

  function pruneMap(map, max = 64) {
    while (map.size > max) map.delete(map.keys().next().value)
  }

  function baseHeaders(auth) {
    const tz = localTimeZone()
    return {
      ...getHeaders(),
      ...(authHeadersOf ? authHeadersOf(auth) : {}),
      "x-freebuff-client-version": CLI_VERSION,
      ...(tz ? { "x-fb-timezone": tz } : {}),
    }
  }

  function guardBlock(token) {
    const rec = guard?.blocked(token)
    if (!rec) return null
    return { ok: false, status: rec.status ?? 403, body: { error: rec.code, message: rec.message }, local: true, retryAfter: null }
  }

  async function noteGuard(token, status, body) {
    const code = guardCodeOf(body)
    if (code && guard) await guard.block(token, { code, status, message: body?.message })
    return code
  }

  async function admit(auth, model, options = {}) {
    // 兼容旧两参/三参调用：admit(auth, model, signal) 或 admit(auth, model, { handle, fetchId, signal })
    const opts = options instanceof AbortSignal ? { signal: options } : object(options)
    const token = tokenOf(auth)
    const tHash = hash(token)
    const wireModel = opts.handle || model
    const cacheKey = `${tHash}:${model}`

    const blocked = guardBlock(token)
    if (blocked) return blocked

    const hit = sessions.get(cacheKey)
    if (hit && now() + SESSION_MARGIN_MS < hit.expiresAt && (!opts.fetchId || !hit.fetchId || hit.fetchId === opts.fetchId)) {
      return { ok: true, instanceId: hit.instanceId, reused: true, model: hit.model, fetchId: hit.fetchId }
    }
    if (inflightAdmit.has(cacheKey)) return inflightAdmit.get(cacheKey)

    const work = (async () => {
      const claimId = `cli:${randomUUID()}`
      const attemptId = claimId.slice(4)
      const url = `${base}${ADMISSION_PATH}`
      const headers = {
        ...baseHeaders(auth),
        "x-freebuff-multi-session": "1",
        "x-freebuff-purchase-continuity": "1",
        "x-freebuff-desktop-attempt-id": attemptId,
        "x-freebuff-instance-id": claimId,
        "x-freebuff-model": wireModel,
        "x-freebuff-wallet-spend-limit": "session",
      }
      if (opts.fetchId || String(wireModel).startsWith(MODEL_HANDLE_PREFIX)) {
        headers[CATALOG_PROTOCOL_HEADER] = CATALOG_PROTOCOL_VERSION
        if (opts.fetchId) headers[CATALOG_FETCH_HEADER] = opts.fetchId
      }
      if (deviceSigner && token) {
        const sig = await deviceSigner.headers(token, { method: "POST", url, fetchId: opts.fetchId ?? null })
        if (!Object.keys(sig).length) {
          return { ok: false, status: 503, body: { error: "device_signing_unavailable", message: "Freebuff 设备签名不可用：拒绝无签名 admission" } }
        }
        Object.assign(headers, sig)
      }
      const res = await fetchWithTimeout(fetchImpl, url, { method: "POST", headers }, opts.signal)
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        await noteGuard(token, res.status, body)
        return { ok: false, status: res.status, body, retryAfter: res.headers?.get?.("retry-after") }
      }
      await noteGuard(token, res.status, body)
      const b = object(body)
      if (b.freebucks || b.accessTier || b.rateLimitsByModel) {
        snapshots.set(tHash, { at: now(), data: b })
        pruneMap(snapshots)
      }
      if (b.status === "active" && b.instanceId) {
        const parsed = Date.parse(b.expiresAt)
        const expiresAt = Number.isFinite(parsed) ? parsed : now() + 3600_000
        sessions.set(cacheKey, {
          model: b.model ?? model,
          instanceId: b.instanceId,
          expiresAt,
          fetchId: opts.fetchId ?? null,
        })
        pruneMap(sessions)
        return { ok: true, instanceId: b.instanceId, reused: false, model: b.model ?? model, fetchId: opts.fetchId ?? null }
      }
      return { ok: false, status: res.status, body, retryAfter: res.headers?.get?.("retry-after") }
    })().finally(() => inflightAdmit.delete(cacheKey))

    inflightAdmit.set(cacheKey, work)
    return work
  }

  async function snapshot(auth, { signal, force = false } = {}) {
    const token = tokenOf(auth)
    if (!token) return null
    const rec = guard?.blocked(token)
    if (rec) return { __httpError: rec.status ?? 403, __body: { error: rec.code, message: rec.message }, __local: true }
    const tHash = hash(token)
    const hit = snapshots.get(tHash)
    if (!force && hit && now() - hit.at < SNAPSHOT_TTL_MS) return hit.data
    if (inflightSnap.has(tHash)) return inflightSnap.get(tHash)

    const work = (async () => {
      const url = `${base}${SESSION_PATH}`
      const headers = {
        ...baseHeaders(auth),
        [CATALOG_PROTOCOL_HEADER]: CATALOG_PROTOCOL_VERSION,
        "x-freebuff-include-unused-rate-limits": "1",
      }
      const res = await fetchWithTimeout(fetchImpl, url, { method: "GET", headers }, signal)
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        await noteGuard(token, res.status, body)
        return { __httpError: res.status, __body: body }
      }
      const data = await res.json().catch(() => ({}))
      await noteGuard(token, res.status, data)
      snapshots.set(tHash, { at: now(), data })
      pruneMap(snapshots)
      return data
    })().finally(() => inflightSnap.delete(tHash))

    inflightSnap.set(tHash, work)
    return work
  }

  async function startAgentRun(auth, modelOrHandle, { signal } = {}) {
    const token = tokenOf(auth)
    if (!token) return null
    if (guard?.blocked(token)) return null
    const url = `${base}${AGENT_RUNS_PATH}`
    const headers = {
      ...baseHeaders(auth),
      "content-type": "application/json",
    }
    const res = await fetchWithTimeout(fetchImpl, url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        action: "START",
        agentId: agentIdForModel(modelOrHandle),
        ancestorRunIds: [],
      }),
    }, signal)
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      await noteGuard(token, res.status, body)
      return null
    }
    const body = await res.json().catch(() => ({}))
    return typeof body?.runId === "string" && body.runId ? body.runId : null
  }

  async function finishAgentRun(auth, runId, { status = "completed", signal } = {}) {
    const token = tokenOf(auth)
    if (!token || !runId) return false
    // FINISH 是收尾清理，不受已封禁护栏阻断，否则上游会残留未关闭 run。
    const url = `${base}${AGENT_RUNS_PATH}`
    const headers = {
      ...baseHeaders(auth),
      "content-type": "application/json",
    }
    try {
      const res = await fetchWithTimeout(fetchImpl, url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          action: "FINISH",
          runId,
          status,
          totalSteps: 1,
          directCredits: 0,
          totalCredits: 0,
        }),
      }, signal)
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        await noteGuard(token, res.status, body)
      }
      return res.ok
    } catch {
      return false
    }
  }

  async function release(auth, model, { signal } = {}) {
    const token = tokenOf(auth)
    if (!token) return false
    if (guard?.blocked(token)) return false
    const tHash = hash(token)
    const cacheKey = `${tHash}:${model}`
    const hit = sessions.get(cacheKey)
    sessions.delete(cacheKey)
    if (!hit?.instanceId) return false
    const isCli = hit.instanceId.startsWith("cli:")
    const url = `${base}${SESSION_PATH}${isCli ? "/attempt" : ""}`
    const headers = {
      ...baseHeaders(auth),
      "x-freebuff-instance-id": hit.instanceId,
      ...(isCli ? { "x-freebuff-multi-session": "1", "x-freebuff-desktop-attempt-id": hit.instanceId.slice(4) } : {}),
    }
    try {
      const res = await fetchWithTimeout(fetchImpl, url, { method: "DELETE", headers }, signal)
      return res.ok
    } catch {
      return false
    }
  }

  function invalidate(auth, model = null) {
    const token = tokenOf(auth)
    if (!token) return
    const tHash = hash(token)
    if (model) {
      sessions.delete(`${tHash}:${model}`)
    } else {
      for (const k of sessions.keys()) if (k.startsWith(`${tHash}:`)) sessions.delete(k)
    }
  }

  function noteStrike(auth, { strikes, strikeLimit, message } = {}) {
    const token = tokenOf(auth)
    if (!token) return
    const tHash = hash(token)
    strikeBreakers.set(tHash, {
      at: now(),
      until: now() + STRIKE_COOLDOWN_MS,
      strikes,
      strikeLimit,
      message: message || "Freebuff 拒绝第三方代理客户端请求（已触发防封号熔断）",
    })
    pruneMap(strikeBreakers)
  }

  function strikeState(auth) {
    const token = tokenOf(auth)
    if (!token) return null
    const tHash = hash(token)
    const hit = strikeBreakers.get(tHash)
    if (!hit) return null
    if (now() >= hit.until) {
      strikeBreakers.delete(tHash)
      return null
    }
    return hit
  }

  function clearStrike(auth) {
    const token = tokenOf(auth)
    if (token) strikeBreakers.delete(hash(token))
  }

  return { admit, snapshot, startAgentRun, finishAgentRun, release, invalidate, noteStrike, strikeState, clearStrike }
}
