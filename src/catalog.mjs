// 动态模型目录 —— 对接官方 GET /api/v1/freebuff/models（含协议头 + Ed25519 设备签名），
// 并合入实时 freebucks.prices 与全部静态 MODEL_DEFS（全模型可见、永不隐藏、永不降级多模态）。
// 同时维护 O(1) 的 (modelId/key -> opaque handle, fetchId) 句柄解析表供 session / relay 使用。
import { createHash } from "node:crypto"
import { MODEL_DEFS, mergeCatalogRow, modelEntry, modelsForProvider, STATIC_BY_ID, STATIC_BY_KEY } from "./provider.mjs"
import { guardCodeOf } from "./guard.mjs"

export const CATALOG_PROTOCOL_HEADER = "x-freebuff-catalog-protocol"
export const CATALOG_PROTOCOL_VERSION = "1"
export const CATALOG_CLIENT_HEADER = "x-freebuff-client"
export const CATALOG_FETCH_HEADER = "x-freebuff-catalog-fetch"
export const MODEL_HANDLE_PREFIX = "fbm1."

const OK_TTL = 10 * 60_000        // 默认成功缓存 10 分钟（若有服务端 refreshAt 则按其收敛）
const MIN_TTL = 30_000
const MAX_TTL = 60 * 60_000
const FAIL_TTL = 30_000           // 失败短缓存 30 秒，避免反复敲打失败端点
const MAX_ENTRIES = 64
const CATALOG_TIMEOUT_MS = 10_000

const hashKey = (t) => createHash("sha256").update(String(t ?? "")).digest("hex").slice(0, 16)

function buildHandleMap(rows) {
  const byModel = new Map() // id or key -> { key, handle, displayName, access, premium }
  for (const row of rows) {
    if (!row || typeof row !== "object") continue
    const key = typeof row.key === "string" ? row.key : null
    const handle = typeof row.handle === "string" ? row.handle : null
    if (!key || !handle) continue
    const info = {
      key,
      handle,
      displayName: row.displayName ?? key,
      access: row.access ?? "open",
      premium: row.premium === true,
    }
    byModel.set(key, info)
    const staticDef = STATIC_BY_KEY.get(key)
    if (staticDef) byModel.set(staticDef.id, info)
    if (typeof row.id === "string" && row.id) byModel.set(row.id, info)
  }
  return byModel
}

export function createCatalogReader({
  fetchImpl = globalThis.fetch,
  endpoint,
  parse = null,
  log = () => {},
  getHeaders = null,
  deviceSigner = null,
  readLivePrices = null,
  guard = null,
} = {}) {
  const cache = new Map()    // hashKey -> { at, expiresAt, models, fetchId, handles, recommendedKey, fallbackKey }
  const failures = new Map() // hashKey -> at
  const inflight = new Map() // hashKey -> Promise

  function prune() {
    const now = Date.now()
    if (cache.size > MAX_ENTRIES) {
      for (const [k, v] of cache) if (now > v.expiresAt) cache.delete(k)
    }
    while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value)
    for (const [k, at] of failures) if (now - at > FAIL_TTL) failures.delete(k)
    while (failures.size > MAX_ENTRIES) failures.delete(failures.keys().next().value)
  }

  function defaultParse(payload, priceSnap) {
    // 兼容两种返回格式：官方 Freebuff catalog ({ rows: [...] }) 与通用 OpenAI ({ data/models: [...] })
    if (Array.isArray(payload?.rows)) {
      const livePrices = priceSnap?.prices ?? null
      const priceNotices = priceSnap?.priceNotices ?? null
      const merged = new Map()
      // 先放静态全表，保证永不隐藏任何模型
      for (const def of MODEL_DEFS) {
        const livePrice = def.catalogKey && livePrices && typeof livePrices[def.catalogKey] === "number"
          ? livePrices[def.catalogKey]
          : undefined
        const effective = livePrice !== undefined
          ? { ...def, price: livePrice, priceLabel: `${livePrice} Freebucks/hour`, rate: livePrice / 5, free: livePrice === 0 }
          : def
        merged.set(def.id, modelEntry(effective, { dynamic: true }))
      }
      // 再用实时目录覆盖/新增，保留真实价格、模态与 access 状态
      for (const row of payload.rows) {
        const def = mergeCatalogRow(row, livePrices, priceNotices)
        if (def) merged.set(def.id, modelEntry(def, { dynamic: true }))
      }
      return Object.fromEntries(merged)
    }
    const list = payload?.data ?? payload?.models
    if (Array.isArray(list)) {
      return Object.fromEntries(list.map((m) => {
        const base = STATIC_BY_ID.get(m.id) ?? {}
        const def = {
          ...base,
          id: m.id,
          name: m.name ?? base.name,
          context: m.context ?? base.context,
          output: m.output ?? base.output,
        }
        return [m.id, modelEntry(def, { dynamic: true })]
      }))
    }
    return null
  }

  async function load(key, token) {
    const now = Date.now()
    if (guard?.blocked(token)) return null
    const hit = cache.get(key)
    if (hit && now < hit.expiresAt) return hit
    const failedAt = failures.get(key)
    if (failedAt && now - failedAt < FAIL_TTL) return null
    if (inflight.has(key)) return inflight.get(key)

    const p = (async () => {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(new Error("catalog timeout")), CATALOG_TIMEOUT_MS)
      if (typeof timer.unref === "function") timer.unref()
      try {
        const extra = typeof getHeaders === "function" ? getHeaders(token) : {}
        const sig = deviceSigner
          ? await deviceSigner.headers(token, { method: "GET", url: endpoint }, { register: true })
          : {}
        if (deviceSigner && !Object.keys(sig).length) {
          throw new Error("device signing unavailable: refusing unsigned catalog request")
        }
        const headers = {
          accept: "application/json",
          [CATALOG_PROTOCOL_HEADER]: CATALOG_PROTOCOL_VERSION,
          [CATALOG_CLIENT_HEADER]: "cli",
          ...extra,
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...sig,
        }
        const [res, priceSnap] = await Promise.all([
          fetchImpl(endpoint, { headers, signal: ctrl.signal }),
          typeof readLivePrices === "function" ? readLivePrices(token, ctrl.signal).catch(() => null) : Promise.resolve(null),
        ])
        if (!res.ok) {
          const text = await res.text().catch(() => "")
          let body = null
          try { body = JSON.parse(text) } catch { body = { message: text } }
          const code = guardCodeOf(body)
          if (code && guard) await guard.block(token, { code, status: res.status, message: body?.message })
          throw new Error(`HTTP ${res.status}`)
        }
        const payload = await res.json()
        const code = guardCodeOf(payload)
        if (code && guard) await guard.block(token, { code, status: res.status, message: payload?.message })
        const models = parse ? parse(payload, priceSnap) : defaultParse(payload, priceSnap)
        if (!models || typeof models !== "object" || Object.keys(models).length === 0) {
          throw new Error("empty catalog")
        }
        const rows = Array.isArray(payload?.rows) ? payload.rows : []
        const refreshAt = Number(payload?.refreshAt)
        const ttl = Number.isFinite(refreshAt) && refreshAt > Date.now()
          ? Math.max(MIN_TTL, Math.min(MAX_TTL, refreshAt - Date.now()))
          : OK_TTL
        const entry = {
          at: Date.now(),
          expiresAt: Date.now() + ttl,
          models,
          fetchId: typeof payload?.fetchId === "string" ? payload.fetchId : null,
          recommendedKey: typeof payload?.recommendedKey === "string" ? payload.recommendedKey : null,
          fallbackKey: typeof payload?.fallbackKey === "string" ? payload.fallbackKey : null,
          handles: buildHandleMap(rows),
        }
        cache.set(key, entry)
        failures.delete(key)
        prune()
        return entry
      } catch (e) {
        failures.set(key, Date.now())
        prune()
        log(`catalog failed for #${key}: ${e?.message ?? e}`)
        return null
      } finally {
        clearTimeout(timer)
        inflight.delete(key)
      }
    })()
    inflight.set(key, p)
    return p
  }

  return {
    async read(token, { force = false } = {}) {
      const key = hashKey(token)
      if (force) { cache.delete(key); failures.delete(key) }
      const live = await load(key, token)
      return live && Object.keys(live.models).length > 0 ? live.models : modelsForProvider()
    },

    // 解析 model id/key 为服务端实时 handle（fbm1.*）+ fetchId；未命中或已离线时原样透传。
    async resolve(token, modelId, { force = false } = {}) {
      if (!token) return { model: modelId, handle: modelId, fetchId: null, catalogKey: null }
      if (typeof modelId === "string" && modelId.startsWith(MODEL_HANDLE_PREFIX)) {
        const hit = cache.get(hashKey(token))
        return { model: modelId, handle: modelId, fetchId: hit?.fetchId ?? null, catalogKey: null }
      }
      const key = hashKey(token)
      if (force) { cache.delete(key); failures.delete(key) }
      const entry = await load(key, token)
      const matched = entry?.handles?.get(modelId) ?? null
      if (matched) {
        return {
          model: modelId,
          handle: matched.handle,
          catalogKey: matched.key,
          displayName: matched.displayName,
          fetchId: entry.fetchId,
          inCatalog: true,
        }
      }
      return {
        model: modelId,
        handle: modelId,
        catalogKey: STATIC_BY_ID.get(modelId)?.catalogKey ?? null,
        fetchId: entry?.fetchId ?? null,
        inCatalog: false,
      }
    },

    invalidate(token) {
      const key = hashKey(token)
      cache.delete(key)
      failures.delete(key)
    },
  }
}
