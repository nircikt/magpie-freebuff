// Freebuff Ed25519 设备密钥与请求签名（对齐官方 common/src/util/freebuff-device-signing.ts）。
// 每台安装实例持久化一对 Ed25519 密钥到 ~/.config/magpie/freebuff-device-key.json（0600），
// 按 (host, sha256(token)) 作用域注册公钥拿 keyId，并对 catalog / session / chat 请求做签名。
import { createHash } from "node:crypto"
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { guardCodeOf } from "./guard.mjs"

export const DEVICE_KEYS_PATH = "/freebuff/device-keys"
export const DEVICE_KEY_HEADER = "x-freebuff-device-key"
export const DEVICE_TS_HEADER = "x-freebuff-device-ts"
export const DEVICE_SIG_HEADER = "x-freebuff-device-sig"

const REGISTER_TIMEOUT_MS = 8_000
const RETRY_BACKOFF_MS = 60_000

const b64u = (bytes) => Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
const fromB64u = (str) => Buffer.from(String(str).replace(/-/g, "+").replace(/_/g, "/"), "base64")
const sha256Hex = (input) => createHash("sha256").update(input).digest("hex")

export function defaultDeviceKeyPath() {
  return join(homedir(), ".config", "magpie", "freebuff-device-key.json")
}

export function deviceSignaturePayload({ method, path, timestampMs, bodySha256, fetchId }) {
  return [
    "freebuff-device-v1",
    String(method ?? "GET").toUpperCase(),
    String(path ?? "/"),
    String(timestampMs),
    String(bodySha256 ?? ""),
    fetchId ?? "",
  ].join("\n")
}

function parseRecord(raw) {
  if (!raw || typeof raw !== "object" || raw.version !== 1) return null
  if (typeof raw.publicKey !== "string" || typeof raw.privateKey !== "string") return null
  const registrations = raw.registrations && typeof raw.registrations === "object" && !Array.isArray(raw.registrations)
    ? Object.fromEntries(Object.entries(raw.registrations).filter(([, v]) => typeof v === "string" && v))
    : {}
  return { version: 1, publicKey: raw.publicKey, privateKey: raw.privateKey, registrations }
}

export function createFileKeyStore(filePath = defaultDeviceKeyPath()) {
  return {
    async load() {
      try {
        return parseRecord(JSON.parse(await readFile(filePath, "utf8")))
      } catch {
        return null
      }
    },
    async save(record) {
      const dir = dirname(filePath)
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
      await writeFile(tmp, JSON.stringify(record, null, 2), { encoding: "utf8", mode: 0o600 })
      await rename(tmp, filePath)
      if (process.platform !== "win32") await chmod(filePath, 0o600).catch(() => {})
    },
  }
}

export function createMemoryKeyStore(initial = null) {
  let state = parseRecord(initial)
  return {
    async load() { return state ? { ...state, registrations: { ...state.registrations } } : null },
    async save(record) { state = parseRecord(record) },
  }
}

export function createDeviceSigner({
  fetchImpl = globalThis.fetch,
  base,
  store = createFileKeyStore(),
  client = "cli",
  now = () => Date.now(),
  guard = null,
} = {}) {
  let loaded = null
  let loading = null
  let saving = Promise.resolve()
  const inflightReg = new Map() // scope -> Promise<string|null>
  const retryAfter = new Map()  // scope -> timestamp

  const scopeOf = (token) => `${new URL(base).host}:${sha256Hex(String(token ?? "")).slice(0, 24)}`

  function persist(record) {
    const snapshot = { ...record, registrations: { ...record.registrations } }
    saving = saving.then(() => store.save(snapshot)).catch(() => {})
    return saving
  }

  async function importKey(record) {
    const subtle = globalThis.crypto?.subtle
    if (!subtle) return null
    const privateKey = await subtle.importKey("pkcs8", fromB64u(record.privateKey), { name: "Ed25519" }, false, ["sign"])
    return { record, privateKey }
  }

  async function ensureKey() {
    if (loaded) return loaded
    if (loading) return loading
    loading = (async () => {
      const subtle = globalThis.crypto?.subtle
      if (!subtle) return null
      const existing = await store.load().catch(() => null)
      if (existing) {
        try {
          loaded = await importKey(existing)
          return loaded
        } catch { /* 损坏的密钥重新生成 */ }
      }
      const pair = await subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])
      const publicKey = b64u(new Uint8Array(await subtle.exportKey("raw", pair.publicKey)))
      const privateKey = b64u(new Uint8Array(await subtle.exportKey("pkcs8", pair.privateKey)))
      const record = { version: 1, publicKey, privateKey, registrations: {} }
      loaded = { record, privateKey: pair.privateKey }
      await persist(record)
      return loaded
    })().finally(() => { loading = null })
    return loading
  }

  async function registerKey(token, key) {
    const scope = scopeOf(token)
    const existing = key.record.registrations[scope]
    if (existing) return existing
    if (guard?.blocked(token)) return null
    const until = retryAfter.get(scope) ?? 0
    if (now() < until) return null
    if (inflightReg.has(scope)) return inflightReg.get(scope)

    const work = (async () => {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), REGISTER_TIMEOUT_MS)
      if (typeof timer.unref === "function") timer.unref()
      try {
        const res = await fetchImpl(`${base}${DEVICE_KEYS_PATH}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({ publicKey: key.record.publicKey, client }),
          signal: ctrl.signal,
        })
        if (!res.ok) {
          const body = await res.json().catch(() => ({}))
          const code = guardCodeOf(body)
          if (code && guard) await guard.block(token, { code, status: res.status, message: body?.message })
          retryAfter.set(scope, now() + RETRY_BACKOFF_MS)
          return null
        }
        const body = await res.json().catch(() => ({}))
        const keyId = typeof body?.keyId === "string" && body.keyId.trim() ? body.keyId.trim() : null
        if (!keyId) {
          retryAfter.set(scope, now() + RETRY_BACKOFF_MS)
          return null
        }
        key.record.registrations[scope] = keyId
        retryAfter.delete(scope)
        await persist(key.record)
        return keyId
      } catch {
        retryAfter.set(scope, now() + RETRY_BACKOFF_MS)
        return null
      } finally {
        clearTimeout(timer)
        inflightReg.delete(scope)
      }
    })()
    inflightReg.set(scope, work)
    return work
  }

  return {
    // 只做“密钥 + 注册”预检，不签名具体 body；chat/admission 前的 fail-closed 闸门用。
    async ensure(token) {
      if (!token || typeof token !== "string") return null
      if (guard?.blocked(token)) return null
      const key = await ensureKey()
      if (!key) return null
      return registerKey(token, key)
    },

    async headers(token, { method = "GET", url, body = null, fetchId = null } = {}, { register = true } = {}) {
      if (!token || typeof token !== "string") return {}
      if (guard?.blocked(token)) return {}
      try {
        const subtle = globalThis.crypto?.subtle
        if (!subtle) return {}
        const key = register ? await ensureKey() : (loaded ?? await ensureKey())
        if (!key) return {}
        const scope = scopeOf(token)
        const keyId = register ? await registerKey(token, key) : (key.record.registrations[scope] ?? null)
        if (!keyId) return {}
        const pathname = url ? new URL(url, base).pathname : "/"
        const bytes = body == null
          ? new Uint8Array(0)
          : typeof body === "string"
            ? new TextEncoder().encode(body)
            : body instanceof Uint8Array
              ? body
              : new Uint8Array(body)
        const ts = now()
        const payload = deviceSignaturePayload({
          method,
          path: pathname,
          timestampMs: ts,
          bodySha256: sha256Hex(bytes),
          fetchId,
        })
        const sig = b64u(new Uint8Array(await subtle.sign({ name: "Ed25519" }, key.privateKey, new TextEncoder().encode(payload))))
        return {
          [DEVICE_KEY_HEADER]: keyId,
          [DEVICE_TS_HEADER]: String(ts),
          [DEVICE_SIG_HEADER]: sig,
        }
      } catch {
        return {}
      }
    },

    forget(token) {
      if (!loaded || !token) return
      const scope = scopeOf(token)
      retryAfter.delete(scope)
      if (scope in loaded.record.registrations) {
        delete loaded.record.registrations[scope]
        void persist(loaded.record)
      }
    },

    settled: () => saving,
  }
}
