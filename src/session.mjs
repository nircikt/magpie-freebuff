// Freebuff 会话准入：chat/completions 前先 admission，拿到 instanceId 再转发。
// 同一 token+model 在有效期内复用 instanceId，避免每次请求都买新会话。
import { createHash } from "node:crypto"

const ADMISSION_PATH = "/freebuff/session/admission"
const hash = (t) => createHash("sha256").update(String(t ?? "")).digest("hex").slice(0, 16)
const object = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {})

export function createSessionManager({ fetchImpl, base, authHeadersOf, getHeaders = () => ({}), tokenOf }) {
  const sessions = new Map() // hash -> {model, instanceId, expiresAt}

  async function admit(auth, model, signal) {
    const token = tokenOf(auth)
    const key = `${hash(token)}:${model}`
    const hit = sessions.get(key)
    if (hit && Date.now() < hit.expiresAt) return { ok: true, instanceId: hit.instanceId, reused: true }

    const headers = {
      ...getHeaders(),
      ...(authHeadersOf ? authHeadersOf(auth) : {}),
      "x-freebuff-model": model,
      "x-freebuff-wallet-spend-limit": "session",
    }
    const res = await fetchImpl(`${base}${ADMISSION_PATH}`, { method: "POST", headers, signal })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) return { ok: false, status: res.status, body }
    const b = object(body)
    if (b.status === "active" && b.instanceId) {
      const expiresAt = Date.parse(b.expiresAt) || Date.now() + 3600_000
      sessions.set(key, { model, instanceId: b.instanceId, expiresAt })
      while (sessions.size > 64) sessions.delete(sessions.keys().next().value)
      return { ok: true, instanceId: b.instanceId, reused: false }
    }
    // none / model_locked / country_blocked / rate_limited 等：交给错误归一。
    return { ok: false, status: res.status, body }
  }

  return { admit }
}
