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
      try {
        const raw = JSON.parse(await readFile(filePath, "utf8"))
        if (!raw || raw.version !== 1 || typeof raw.accounts !== "object" || !raw.accounts) return { version: 1, accounts: {} }
        return { version: 1, accounts: raw.accounts }
      } catch {
        return { version: 1, accounts: {} }
      }
    },
    async save(record) {
      const dir = dirname(filePath)
      await mkdir(dir, { recursive: true })
      const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
      await writeFile(tmp, JSON.stringify(record, null, 2), { encoding: "utf8", mode: 0o600 })
      await rename(tmp, filePath)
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

  async function ensureLoaded() {
    if (accounts) return accounts
    if (!loading) {
      loading = store.load()
        .then((rec) => { accounts = rec?.accounts ?? {}; return accounts })
        .catch(() => { accounts = {}; return accounts })
        .finally(() => { loading = null })
    }
    return loading
  }

  function persist() {
    const snapshot = { version: 1, accounts: { ...accounts } }
    saving = saving.then(() => store.save(snapshot)).catch(() => {})
    return saving
  }

  return {
    async load() { await ensureLoaded() },
    async state(token) {
      if (!token) return null
      await ensureLoaded()
      return accounts[hashOf(token)] ?? null
    },
    // 同步查询：只在已 load 后使用；未加载时返回 null，调用方应先 await state/load。
    blocked(token) {
      if (!token || !accounts) return null
      return accounts[hashOf(token)] ?? null
    },
    async block(token, { code, status, message } = {}) {
      if (!token) return null
      await ensureLoaded()
      const key = hashOf(token)
      const prev = accounts[key]
      const rec = {
        at: now(),
        code: code || prev?.code || "account_suspended",
        status: status ?? prev?.status ?? 403,
        message: message || prev?.message || "Freebuff 风控/封禁：已落盘停手，需人工解除",
        // 不自动短周期恢复；until=null 表示永久停手，直到 clear。
        until: null,
      }
      accounts[key] = rec
      await persist()
      return rec
    },
    async clear(token) {
      if (!token) return false
      await ensureLoaded()
      const key = hashOf(token)
      if (!(key in accounts)) return false
      delete accounts[key]
      await persist()
      return true
    },
    settled: () => saving,
  }
}
