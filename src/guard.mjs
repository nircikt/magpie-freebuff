// 账号级风控护栏（BI1–BI6）：第三方警告 / 封禁一旦命中，落盘停手，不自动短周期恢复。
// 状态按 token 哈希隔离，绝不存明文 token。解除必须显式 clear（卡片动作或人工删文件）。
import { createHash } from "node:crypto"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

export const GUARD_PATH_DEFAULT = join(homedir(), ".config", "magpie", "freebuff-guard.json")

export const GUARD_CODES = new Set([
  "third_party_client_warning",
  "free_mode_cli_required",
  "account_suspended",
  "banned",
  "account_banned",
])

export function isGuardCode(code) {
  return typeof code === "string" && GUARD_CODES.has(code.toLowerCase())
}

export function guardCodeOf(payload) {
  const candidates = [
    payload?.error,
    payload?.code,
    payload?.status,
    payload?.error?.code,
    payload?.error_code,
  ]
  for (const c of candidates) {
    if (typeof c === "string" && isGuardCode(c)) return c.toLowerCase()
    if (c && typeof c === "object") {
      const nested = guardCodeOf(c)
      if (nested) return nested
    }
  }
  return null
}

const hashOf = (token) => createHash("sha256").update(String(token ?? "")).digest("hex").slice(0, 16)

export function defaultGuardPath() {
  return GUARD_PATH_DEFAULT
}

export function createFileGuardStore(filePath = defaultGuardPath()) {
  return {
    async load() {
      let text
      try {
        text = await readFile(filePath, "utf8")
      } catch (error) {
        if (error?.code === "ENOENT") return { version: 1, accounts: {} }
        throw error
      }
      try {
        const raw = JSON.parse(text)
        const plain = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v)
        if (!raw || raw.version !== 1 || !plain(raw.accounts) || Object.values(raw.accounts).some((v) => !plain(v))) {
          throw new Error("invalid guard file schema")
        }
        return { version: 1, accounts: raw.accounts }
      } catch (error) {
        // 文件损坏/被截断不能当成“没有封禁”；让上层 fail-closed。
        throw new Error(`freebuff guard file unreadable: ${error?.message ?? error}`)
      }
    },
    async save(record) {
      const dir = dirname(filePath)
      await mkdir(dir, { recursive: true })
      const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
      await writeFile(tmp, JSON.stringify(record, null, 2), { encoding: "utf8", mode: 0o600 })
      await rename(tmp, filePath)
    },
    async quarantine() {
      const dest = `${filePath}.corrupt-${Date.now()}`
      await rename(filePath, dest)
      return dest
    },
  }
}

export function createMemoryGuardStore(initial = null) {
  let state = initial && initial.version === 1 ? { version: 1, accounts: { ...initial.accounts } } : { version: 1, accounts: {} }
  return {
    async load() { return { version: 1, accounts: { ...state.accounts } } },
    async save(record) { state = { version: 1, accounts: { ...record.accounts } } },
  }
}

export function createGuard({ store = createFileGuardStore(), now = () => Date.now() } = {}) {
  let accounts = null
  let loading = null
  let saving = Promise.resolve()
  let lastPersistError = null
  let lastLoadError = null
  let lastReloadAt = 0

  async function ensureLoaded() {
    if (accounts) return accounts
    if (!loading) {
      loading = store.load()
        .then((rec) => {
          accounts = rec?.accounts ?? {}
          lastLoadError = null
          return accounts
        })
        .catch((error) => {
          lastLoadError = error
          accounts = null
          lastReloadAt = now()
          return null
        })
        .finally(() => { loading = null })
    }
    return loading
  }

  function persist() {
    const snapshot = { version: 1, accounts: { ...accounts } }
    // 失败后清空 rejected 队列，下一次 persist 必须重新尝试写盘。
    saving = saving.catch(() => {})
      .then(() => store.save(snapshot))
      .then(() => { lastPersistError = null }, (error) => {
        lastPersistError = error
        // 落盘失败必须向上暴露，绝不能静默吞掉后假装已停手。
        throw error
      })
    return saving
  }

  return {
    async load() { await ensureLoaded() },
    async state(token) {
      if (!token) return null
      await ensureLoaded()
      if (lastLoadError) return { code: "guard_store_unreadable", status: 503, message: lastLoadError.message ?? String(lastLoadError), until: null }
      return accounts[hashOf(token)] ?? null
    },
    // 同步查询：只在已 load 后使用；未加载时返回 null，调用方应先 await state/load。
    blocked(token) {
      if (!token) return null
      if (lastLoadError) {
        return { code: "guard_store_unreadable", status: 503, message: `Freebuff 风控护栏文件不可读，已 fail-closed：${lastLoadError.message ?? lastLoadError}`, until: null }
      }
      if (!accounts) return null
      const rec = accounts[hashOf(token)] ?? null
      if (!rec) return null
      // 老版本可能写入 200；本地阻断永远不能返回 2xx。
      return rec.status >= 400 ? rec : { ...rec, status: 403 }
    },
    persistFailed() { return lastPersistError },
    loadFailed() { return lastLoadError },
    // 文件修好后无需重启：失败后的请求路径可按 30s 退避重试加载。
    async retryLoad() {
      if (!lastLoadError) return true
      if (now() - lastReloadAt < 30_000) return false
      lastReloadAt = now()
      await ensureLoaded()
      return !lastLoadError
    },
    // 损坏文件隔离：clear_guard 用它从“只进不出”的 fail-closed 状态恢复。
    async recover() {
      if (!lastLoadError) return true
      if (typeof store.quarantine !== "function") return false
      try {
        await store.quarantine()
      } catch {
        return false
      }
      accounts = {}
      lastLoadError = null
      lastPersistError = null
      saving = Promise.resolve()
      return true
    },
    async block(token, { code, status, message } = {}) {
      if (!token) return null
      await ensureLoaded()
      if (lastLoadError) {
        return { code: "guard_store_unreadable", status: 503, message: lastLoadError.message ?? String(lastLoadError), until: null, persisted: false }
      }
      const key = hashOf(token)
      const prev = accounts[key]
      const rec = {
        at: now(),
        code: code || prev?.code || "account_suspended",
        // 200 信封里的 guard 码也必须落成 4xx，避免本地阻断响应被伪装成成功。
        status: status >= 400 ? status : 403,
        message: message || prev?.message || "Freebuff 风控/封禁：已落盘停手，需人工解除",
        // 不自动短周期恢复；until=null 表示永久停手，直到 clear。
        until: null,
      }
      accounts[key] = rec
      // 落盘失败时仍保留内存阻断（fail-closed），但明确标记未确认落盘。
      try { await persist() } catch { return { ...rec, persisted: false } }
      return { ...rec, persisted: true }
    },
    async clearDetailed(token) {
      if (!token) return { cleared: false, reason: "absent" }
      await ensureLoaded()
      if (lastLoadError || !accounts) return { cleared: false, reason: "store_unreadable" }
      const key = hashOf(token)
      if (!(key in accounts)) return { cleared: false, reason: "absent" }
      const prev = accounts[key]
      delete accounts[key]
      try {
        await persist()
      } catch {
        // 落盘失败必须回滚内存，绝不提前恢复上游。
        accounts[key] = prev
        return { cleared: false, reason: "persist_failed" }
      }
      return { cleared: true, reason: "cleared" }
    },
    async clear(token) {
      return (await this.clearDetailed(token)).cleared
    },
    settled: () => saving,
  }
}
