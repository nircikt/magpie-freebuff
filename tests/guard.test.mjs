// BI 防封护栏回归：封禁落盘、签名 fail-closed、指纹不伪造、run 生命周期成对、只读面不冒充 chat。
import { test } from "node:test"
import assert from "node:assert/strict"
import { gunzipSync } from "node:zlib"
import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FreebuffPlugin } from "../index.mjs"
import { createMemoryKeyStore } from "../src/device.mjs"
import { createFileGuardStore, createGuard, createMemoryGuardStore, guardCodeOf, GUARD_CODES } from "../src/guard.mjs"
import { createSseGuardScanner } from "../src/sse-scan.mjs"

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json", ...headers },
})

const fullFetch = (overrides = {}) => async (url, init = {}) => {
  const u = String(url)
  const headers = Object.fromEntries(new Headers(init.headers ?? {}))
  let bodyText = ""
  const raw = init.body
  if (raw instanceof Uint8Array || Buffer.isBuffer(raw)) {
    bodyText = headers["content-encoding"] === "gzip" ? gunzipSync(raw).toString("utf8") : Buffer.from(raw).toString("utf8")
  } else if (typeof raw === "string") bodyText = raw
  let parsed = {}
  try { parsed = JSON.parse(bodyText) } catch { /* 非 JSON */ }
  if (typeof overrides.before === "function") overrides.before({ u, headers, parsed, bodyText })
  if (overrides.handler) {
    const forced = await overrides.handler({ u, headers, parsed, bodyText })
    if (forced !== undefined) return forced
  }
  if (u.endsWith("/freebuff/device-keys")) return json({ keyId: "dk-guard" })
  if (u.endsWith("/freebuff/models")) return json({ fetchId: "fbf1.g", rows: [{ key: "m-9a7e098cc1", handle: "fbm1.g", displayName: "Solar Pro 4" }] })
  if (u.endsWith("/freebuff/session/admission")) return json({ status: "active", instanceId: "cli:g1", expiresAt: new Date(Date.now() + 3600_000).toISOString() })
  if (u.endsWith("/freebuff/session")) return json({ status: "none", freebucks: { daily: { limit: 25, spent: 1, remaining: 24 } } })
  if (u.endsWith("/freebuff/streak")) return json({ streak: 1, todayUsed: false })
  if (u.endsWith("/agent-runs")) {
    if (parsed.action === "FINISH") return json({ ok: true })
    return json({ runId: "run-guard" })
  }
  if (u.endsWith("/chat/completions")) return json({ choices: [{ message: { content: "OK" } }] })
  return json({}, 404)
}

const plugin = async (fetchImpl, guardStore = createMemoryGuardStore(), client = {}) =>
  FreebuffPlugin({ client, magpie: { cardActions: true } }, {
    fetch: fetchImpl,
    deviceKeyStore: createMemoryKeyStore(),
    guardStore,
  })

test("guard 码识别覆盖三种上游封禁文案与本地归一码", () => {
  for (const code of ["third_party_client_warning", "free_mode_cli_required", "account_suspended", "banned", "account_banned"]) {
    assert.equal(guardCodeOf({ error: code }), code)
    assert.equal(guardCodeOf({ error: { code, message: "x" } }), code)
  }
  assert.equal(GUARD_CODES.has("account_suspended"), true)
  assert.equal(guardCodeOf({ code: "model_not_found" }), null)
})

test("封禁落盘：命中后所有端点零上游，usage/checkin 不冒充可用", async () => {
  const guardStore = createMemoryGuardStore()
  const guard = createGuard({ store: guardStore })
  await guard.block("tok-banned", { code: "account_suspended", status: 403, message: "banned" })
  let upstream = 0
  const hooks = await plugin(fullFetch({ before: () => { upstream++ } }), guardStore)
  const auth = { type: "api", key: "tok-banned" }
  const loader = await hooks.auth.loader(async () => auth)
  const res = await loader.fetch("https://www.codebuff.com/api/v1/chat/completions", {
    method: "POST", body: JSON.stringify({ model: "upstage/solar-pro4", messages: [] }),
  })
  assert.equal(res.status, 403)
  assert.equal((await res.json()).error.code, "account_suspended")
  assert.equal(upstream, 0, "封禁后仍打上游")

  const usage = await hooks.auth.usage(async () => auth)
  assert.ok(usage.guarded)
  assert.equal(upstream, 0)
  const ck = await hooks.auth.checkin(async () => auth)
  assert.equal(ck.outcome, "inactive")
  assert.equal(upstream, 0)
  const models = await hooks.provider.models({}, { auth })
  assert.ok(Object.keys(models).length > 0)
  assert.equal(upstream, 0)
})

test("chat 命中 account_suspended 后落盘，第二次请求本地快速失败", async () => {
  let chatCalls = 0
  const hooks = await plugin(fullFetch({
    handler: ({ u }) => {
      if (u.endsWith("/chat/completions")) {
        chatCalls++
        return json({ error: "account_suspended", message: "suspended" }, 403)
      }
    },
  }))
  const auth = { type: "api", key: "tok-live-ban" }
  const loader = await hooks.auth.loader(async () => auth)
  const body = JSON.stringify({ model: "upstage/solar-pro4", messages: [] })
  const r1 = await loader.fetch("https://www.codebuff.com/api/v1/chat/completions", { method: "POST", body })
  const r2 = await loader.fetch("https://www.codebuff.com/api/v1/chat/completions", { method: "POST", body })
  assert.equal(r1.status, 403)
  assert.equal(r2.status, 403)
  assert.equal(chatCalls, 1, "封禁后第二次仍打上游")
  await r2.text()
})

test("设备签名注册失败时 chat 直接 503，绝不发无签名请求", async () => {
  let chatCalls = 0
  const hooks = await plugin(fullFetch({
    handler: ({ u }) => {
      if (u.endsWith("/freebuff/device-keys")) return json({ error: "register_failed", message: "no key" }, 403)
      if (u.endsWith("/chat/completions")) { chatCalls++; return json({ choices: [] }) }
    },
  }))
  const auth = { type: "api", key: "tok-nosign" }
  const loader = await hooks.auth.loader(async () => auth)
  const res = await loader.fetch("https://www.codebuff.com/api/v1/chat/completions", {
    method: "POST", body: JSON.stringify({ model: "upstage/solar-pro4", messages: [] }),
  })
  assert.equal(res.status, 503)
  assert.equal((await res.json()).error.code, "device_signing_unavailable")
  assert.equal(chatCalls, 0, "签名失败仍发了 chat")
})

test("元数据稳定、不伪造 env，run START/FINISH 成对", async () => {
  const seen = []
  let runSeq = 0
  const hooks = await plugin(fullFetch({
    before: ({ u, headers, parsed }) => { seen.push({ u, headers, parsed }) },
    handler: ({ u, parsed }) => {
      if (u.endsWith("/agent-runs")) {
        if (parsed.action === "FINISH") return json({ ok: true })
        return json({ runId: `run-meta-${++runSeq}` })
      }
    },
  }))
  const auth = { type: "api", key: "tok-meta" }
  const loader = await hooks.auth.loader(async () => auth)
  const body = JSON.stringify({ model: "upstage/solar-pro4", messages: [{ role: "user", content: "hi" }] })
  for (let i = 0; i < 2; i++) {
    const r = await loader.fetch("https://www.codebuff.com/api/v1/chat/completions", { method: "POST", body })
    assert.equal(r.status, 200)
    await r.json()
  }
  const chats = seen.filter((s) => s.u.endsWith("/chat/completions"))
  assert.equal(chats.length, 2)
  const meta1 = chats[0].parsed.codebuff_metadata
  const meta2 = chats[1].parsed.codebuff_metadata
  assert.equal(meta1.client_id, meta2.client_id)
  assert.equal(meta1.trace_session_id, meta2.trace_session_id)
  assert.equal("freebuff_client_env" in meta1, false)
  assert.equal(chats[0].headers["x-freebuff-env"], undefined)
  assert.match(meta1.run_id, /^run-meta-\d+$/)
  const starts = seen.filter((s) => s.u.endsWith("/agent-runs") && s.parsed.action !== "FINISH")
  const finishes = seen.filter((s) => s.u.endsWith("/agent-runs") && s.parsed.action === "FINISH")
  assert.equal(starts.length >= 1, true)
  assert.equal(finishes.length, chats.length, "每个 run 必须有 FINISH")
})

test("clear_guard 只清本地护栏，不宣称解除上游封禁", async () => {
  const guardStore = createMemoryGuardStore()
  const guard = createGuard({ store: guardStore })
  await guard.block("tok-clear", { code: "account_banned", message: "banned" })
  const hooks = await plugin(fullFetch(), guardStore)
  const auth = { type: "api", key: "tok-clear" }
  const out = await hooks.auth.action(async () => auth, {}, { id: "clear_guard" })
  assert.equal(out.ok, true)
  assert.match(out.message, /本地风控护栏/)
  assert.match(out.message, /缓存/)
  const persisted = await guardStore.load()
  assert.equal(Object.keys(persisted.accounts).length, 0)
})

test("H1 落盘失败不静默：block 标记 persisted=false，内存仍 fail-closed，clear 返回 false", async () => {
  const failingStore = {
    async load() { return { version: 1, accounts: {} } },
    async save() { throw new Error("disk full") },
  }
  const guard = createGuard({ store: failingStore })
  const rec = await guard.block("tok-disk", { code: "account_suspended" })
  assert.equal(rec.persisted, false)
  assert.ok(guard.persistFailed())
  assert.ok(guard.blocked("tok-disk"), "落盘失败后内存必须继续阻断")
  assert.equal(await guard.clear("tok-disk"), false)
  assert.ok(guard.blocked("tok-disk"), "clear 落盘失败必须回滚内存，不能提前恢复上游")
})

test("H2 畸形/缺 model 的 chat 返回 400，且不发上游", async () => {
  let chatCalls = 0
  const hooks = await plugin(fullFetch({
    handler: ({ u }) => {
      if (u.endsWith("/chat/completions")) { chatCalls++; return json({ choices: [] }) }
    },
  }))
  const auth = { type: "api", key: "tok-malformed" }
  const loader = await hooks.auth.loader(async () => auth)
  for (const body of ["{bad json", JSON.stringify({ messages: [] })]) {
    const res = await loader.fetch("https://www.codebuff.com/api/v1/chat/completions", { method: "POST", body })
    assert.equal(res.status, 400)
    assert.equal((await res.json()).error.code, "invalid_request")
  }
  assert.equal(chatCalls, 0)
})

test("H3 命中封禁后 FINISH 仍发出，run 不残留", async () => {
  const seen = []
  const hooks = await plugin(fullFetch({
    before: ({ u, parsed }) => seen.push({ u, parsed }),
    handler: ({ u }) => {
      if (u.endsWith("/chat/completions")) return json({ error: "account_suspended" }, 403)
    },
  }))
  const auth = { type: "api", key: "tok-finish-after-ban" }
  const loader = await hooks.auth.loader(async () => auth)
  const res = await loader.fetch("https://www.codebuff.com/api/v1/chat/completions", {
    method: "POST", body: JSON.stringify({ model: "upstage/solar-pro4", messages: [] }),
  })
  assert.equal(res.status, 403)
  const finishes = seen.filter((s) => s.u.endsWith("/agent-runs") && s.parsed.action === "FINISH")
  assert.equal(finishes.length, 1, "封禁后 FINISH 被护栏自身拦截")
  assert.equal(finishes[0].parsed.status, "error")
})

test("H4 SSE 帧命中 guard 码：落盘停手，FINISH 记为 error", async () => {
  const seen = []
  const hooks = await plugin(fullFetch({
    before: ({ u, parsed }) => seen.push({ u, parsed }),
    handler: ({ u }) => {
      if (u.endsWith("/chat/completions")) {
        return new Response('data: {"error":"account_suspended"}\n\n', {
          status: 200, headers: { "content-type": "text/event-stream" },
        })
      }
    },
  }))
  const auth = { type: "api", key: "tok-sse-ban" }
  const loader = await hooks.auth.loader(async () => auth)
  const res = await loader.fetch("https://www.codebuff.com/api/v1/chat/completions", {
    method: "POST", body: JSON.stringify({ model: "upstage/solar-pro4", messages: [] }),
  })
  assert.equal(res.status, 200)
  await res.text().catch(() => {})
  await new Promise((r) => setTimeout(r, 50))
  const finishes = seen.filter((s) => s.u.endsWith("/agent-runs") && s.parsed.action === "FINISH")
  assert.equal(finishes.length, 1)
  assert.equal(finishes[0].parsed.status, "error")
  const guardStore = await hooks._internal.guard.state("tok-sse-ban")
  assert.ok(guardStore)
})

test("H5 200 JSON 信封里的 guard 码同样落盘停手", async () => {
  let chatCalls = 0
  const hooks = await plugin(fullFetch({
    handler: ({ u }) => {
      if (u.endsWith("/chat/completions")) {
        chatCalls++
        return json({ error: "account_suspended", message: "suspended in 200" })
      }
    },
  }))
  const auth = { type: "api", key: "tok-200-ban" }
  const loader = await hooks.auth.loader(async () => auth)
  const body = JSON.stringify({ model: "upstage/solar-pro4", messages: [] })
  const r1 = await loader.fetch("https://www.codebuff.com/api/v1/chat/completions", { method: "POST", body })
  assert.equal(r1.status, 403)
  const r2 = await loader.fetch("https://www.codebuff.com/api/v1/chat/completions", { method: "POST", body })
  assert.equal(r2.status, 403)
  assert.equal(chatCalls, 1, "200 信封 guard 码未拦截第二次上游")
  await r2.text()
})

test("M1 refresh 命中 guard 码时落盘，不只当登录过期", async () => {
  const guardStore = createMemoryGuardStore()
  const hooks = await plugin(fullFetch({
    handler: ({ u }) => {
      if (u.includes("/api/v1/me") || u.includes("/api/auth/session") || u.includes("/api/workspace/auth")) {
        return json({ error: "account_suspended", message: "suspended" }, 403)
      }
    },
  }), guardStore, { auth: { lock: async (_key, fn) => fn(null) } })
  await assert.rejects(
    () => hooks.auth.refresh({ type: "api", key: "tok-refresh", refresh: "refresh-1" }),
    /会话已过期/,
  )
  const persisted = await guardStore.load()
  assert.equal(Object.keys(persisted.accounts).length, 1)
})

test("P0-1 落盘失败后恢复磁盘，下一次 block 必须重新写盘", async () => {
  let calls = 0
  let record = { version: 1, accounts: {} }
  const store = {
    async load() { return record },
    async save(next) {
      calls++
      if (calls === 1) throw new Error("transient disk failure")
      record = next
    },
  }
  const guard = createGuard({ store })
  const first = await guard.block("tok-recover", { code: "account_suspended" })
  assert.equal(first.persisted, false)
  const second = await guard.block("tok-recover", { code: "account_suspended" })
  assert.equal(second.persisted, true)
  assert.equal(calls, 2, "第一次失败后保存链被毒化，未重新写盘")
  assert.equal(await guard.persistFailed(), null)
})

test("P0-4 护栏文件损坏时必须 fail-closed，不得当成空记录", async () => {
  const dir = await mkdtemp(join(tmpdir(), "freebuff-guard-"))
  const file = join(dir, "guard.json")
  await writeFile(file, "{broken", "utf8")
  const guard = createGuard({ store: createFileGuardStore(file) })
  await guard.load()
  const blocked = guard.blocked("tok-corrupt")
  assert.equal(blocked?.code, "guard_store_unreadable")
  assert.equal(blocked?.status, 503)
})

test("P0-5 空 body 的 chat 也不能绕过签名闸门", async () => {
  let chatCalls = 0
  const hooks = await plugin(fullFetch({
    handler: ({ u }) => {
      if (u.endsWith("/chat/completions")) { chatCalls++; return json({ choices: [] }) }
    },
  }))
  const auth = { type: "api", key: "tok-empty-body" }
  const loader = await hooks.auth.loader(async () => auth)
  const res = await loader.fetch("https://www.codebuff.com/api/v1/chat/completions", { method: "POST", body: "" })
  assert.equal(res.status, 400)
  assert.equal(chatCalls, 0)
})

test("P0-6 签名预检失败时，不产生 models/session/admission/START 副作用", async () => {
  const seen = []
  const hooks = await plugin(fullFetch({
    before: ({ u }) => seen.push(u),
    handler: ({ u }) => {
      if (u.endsWith("/freebuff/device-keys")) return json({ error: "register_failed" }, 403)
    },
  }))
  const auth = { type: "api", key: "tok-preflight" }
  const loader = await hooks.auth.loader(async () => auth)
  const res = await loader.fetch("https://www.codebuff.com/api/v1/chat/completions", {
    method: "POST", body: JSON.stringify({ model: "upstage/solar-pro4", messages: [] }),
  })
  assert.equal(res.status, 503)
  assert.equal(seen.some((u) => u.includes("/freebuff/models")), false)
  assert.equal(seen.some((u) => u.includes("/freebuff/session")), false)
  assert.equal(seen.some((u) => u.endsWith("/agent-runs")), false)
})

test("SSE CR-only / 多行 data / 无结尾换行 都能识别 guard 码", async () => {
  const bodies = [
    'data: {"error":"account_suspended"}\r\r',
    'data: {"error":\ndata: "account_suspended"}\n\n',
    'data: {"error":"account_suspended"}',
  ]
  for (const [i, body] of bodies.entries()) {
    const seen = []
    const hooks = await plugin(fullFetch({
      before: ({ u, parsed }) => seen.push({ u, parsed }),
      handler: ({ u }) => {
        if (u.endsWith("/chat/completions")) {
          return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })
        }
      },
    }))
    const auth = { type: "api", key: `tok-sse-variant-${i}` }
    const loader = await hooks.auth.loader(async () => auth)
    const res = await loader.fetch("https://www.codebuff.com/api/v1/chat/completions", {
      method: "POST", body: JSON.stringify({ model: "upstage/solar-pro4", messages: [] }),
    })
    await res.text().catch(() => {})
    await new Promise((r) => setTimeout(r, 30))
    assert.ok(await hooks._internal.guard.state(`tok-sse-variant-${i}`), `SSE variant ${i} 未落盘`)
    const finishes = seen.filter((s) => s.u.endsWith("/agent-runs") && s.parsed.action === "FINISH")
    assert.equal(finishes.length, 1, `SSE variant ${i} FINISH 不成对`)
    assert.equal(finishes[0].parsed.status, "error")
  }
})

test("P0-7 catalog stale 重试非 200 时，旧 run 与新 run 都要 FINISH", async () => {
  const seen = []
  let chatCalls = 0
  let starts = 0
  const hooks = await plugin(fullFetch({
    before: ({ u, parsed }) => seen.push({ u, parsed }),
    handler: ({ u, parsed }) => {
      if (u.endsWith("/chat/completions")) {
        chatCalls++
        return chatCalls === 1
          ? json({ code: "freebuff_catalog_stale" }, 409)
          : json({ error: "upstream_error" }, 500)
      }
      if (u.endsWith("/agent-runs")) {
        if (parsed.action === "FINISH") return json({ ok: true })
        starts++
        return json({ runId: `run-${starts}` })
      }
    },
  }))
  const auth = { type: "api", key: "tok-stale-retry" }
  const loader = await hooks.auth.loader(async () => auth)
  const res = await loader.fetch("https://www.codebuff.com/api/v1/chat/completions", {
    method: "POST", body: JSON.stringify({ model: "upstage/solar-pro4", messages: [] }),
  })
  assert.equal(res.status, 500)
  const finishes = seen.filter((s) => s.u.endsWith("/agent-runs") && s.parsed.action === "FINISH")
  assert.equal(starts, 2)
  assert.equal(finishes.length, 2, "catalog stale 重试非 200 时旧 run 漏 FINISH")
})

test("P0-2 clear_guard 落盘失败时返回失败、回滚护栏且不清缓存", async () => {
  const base = createMemoryGuardStore()
  const seed = createGuard({ store: base })
  await seed.block("tok-clear-fail", { code: "account_suspended", status: 403, message: "banned" })
  const failing = {
    async load() { return base.load() },
    async save() { throw new Error("readonly") },
  }
  const hooks = await plugin(fullFetch(), failing)
  const auth = { type: "api", key: "tok-clear-fail" }
  const out = await hooks.auth.action(async () => auth, {}, { id: "clear_guard" })
  assert.equal(out.ok, false)
  assert.match(out.message, /仍保持停手/)
  assert.ok(await hooks._internal.guard.state("tok-clear-fail"), "clear 失败后护栏被提前清掉")
})

test("R2-1 chat 网络异常/超时，已 START 的 run 必须 FINISH", async () => {
  const seen = []
  const hooks = await plugin(fullFetch({
    before: ({ u, parsed }) => seen.push({ u, parsed }),
    handler: ({ u }) => {
      if (u.endsWith("/chat/completions")) throw new Error("ECONNRESET")
    },
  }))
  const auth = { type: "api", key: "tok-net-error" }
  const loader = await hooks.auth.loader(async () => auth)
  await assert.rejects(
    () => loader.fetch("https://www.codebuff.com/api/v1/chat/completions", {
      method: "POST", body: JSON.stringify({ model: "upstage/solar-pro4", messages: [] }),
    }),
    /ECONNRESET/,
  )
  const finishes = seen.filter((s) => s.u.endsWith("/agent-runs") && s.parsed.action === "FINISH")
  assert.equal(finishes.length, 1, "chat 网络异常留下孤儿 START")
  assert.equal(finishes[0].parsed.status, "error")
})

test("R2-2 stale 重试 rawFetch 抛错，旧 run 与新 run 都要 FINISH", async () => {
  const seen = []
  let chatCalls = 0
  let starts = 0
  const hooks = await plugin(fullFetch({
    before: ({ u, parsed }) => seen.push({ u, parsed }),
    handler: ({ u, parsed }) => {
      if (u.endsWith("/chat/completions")) {
        chatCalls++
        if (chatCalls === 1) return json({ code: "freebuff_catalog_stale" }, 409)
        throw new Error("ETIMEDOUT")
      }
      if (u.endsWith("/agent-runs")) {
        if (parsed.action === "FINISH") return json({ ok: true })
        return json({ runId: `retry-run-${++starts}` })
      }
    },
  }))
  const auth = { type: "api", key: "tok-stale-net" }
  const loader = await hooks.auth.loader(async () => auth)
  await assert.rejects(
    () => loader.fetch("https://www.codebuff.com/api/v1/chat/completions", {
      method: "POST", body: JSON.stringify({ model: "upstage/solar-pro4", messages: [] }),
    }),
    /ETIMEDOUT/,
  )
  const finishes = seen.filter((s) => s.u.endsWith("/agent-runs") && s.parsed.action === "FINISH")
  assert.equal(starts, 2)
  assert.equal(finishes.length, 2, "stale 重试网络异常留下孤儿 run")
})

test("R2-3 客户端自带 run_id + catalog_stale 重试成功，FINISH 恰好一次且 completed", async () => {
  const seen = []
  let chatCalls = 0
  const hooks = await plugin(fullFetch({
    before: ({ u, parsed }) => seen.push({ u, parsed }),
    handler: ({ u, parsed }) => {
      if (u.endsWith("/chat/completions")) {
        chatCalls++
        return chatCalls === 1
          ? json({ code: "freebuff_catalog_stale" }, 409)
          : json({ choices: [{ message: { content: "OK" } }] })
      }
      if (u.endsWith("/agent-runs") && parsed.action === "FINISH") return json({ ok: true })
    },
  }))
  const auth = { type: "api", key: "tok-client-run" }
  const loader = await hooks.auth.loader(async () => auth)
  const res = await loader.fetch("https://www.codebuff.com/api/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({
      model: "upstage/solar-pro4",
      messages: [],
      codebuff_metadata: { run_id: "run-client" },
    }),
  })
  assert.equal(res.status, 200)
  const finishes = seen.filter((s) => s.u.endsWith("/agent-runs") && s.parsed.action === "FINISH")
  assert.equal(finishes.length, 1, "同一个 runId 被 FINISH 两次")
  assert.equal(finishes[0].parsed.status, "completed")
})

test("R2-4 clear_guard 对无护栏账号不因历史 persistFailed 误报", async () => {
  let failOnce = true
  let record = { version: 1, accounts: {} }
  const store = {
    async load() { return record },
    async save(next) {
      if (failOnce) { failOnce = false; throw new Error("transient") }
      record = next
    },
  }
  const hooks = await plugin(fullFetch({
    handler: ({ u }) => {
      if (u.endsWith("/chat/completions")) return json({ error: "account_suspended" }, 403)
    },
  }), store)
  const a = { type: "api", key: "tok-a" }
  const loader = await hooks.auth.loader(async () => a)
  const r = await loader.fetch("https://www.codebuff.com/api/v1/chat/completions", {
    method: "POST", body: JSON.stringify({ model: "upstage/solar-pro4", messages: [] }),
  })
  assert.equal(r.status, 403)
  assert.ok(hooks._internal.guard.persistFailed(), "首次落盘应失败")
  const out = await hooks.auth.action(async () => ({ type: "api", key: "tok-b" }), {}, { id: "clear_guard" })
  assert.equal(out.ok, true, "无护栏账号被历史 persistFailed 误报")
})

test("R2-5 非法 accounts 数组/坏条目必须 fail-closed", async () => {
  for (const text of ['{"version":1,"accounts":[]}', '{"version":1,"accounts":{"x":[]}}']) {
    const dir = await mkdtemp(join(tmpdir(), "freebuff-guard-schema-"))
    const file = join(dir, "guard.json")
    await writeFile(file, text, "utf8")
    const guard = createGuard({ store: createFileGuardStore(file) })
    await guard.load()
    assert.equal(guard.blocked("tok-schema")?.code, "guard_store_unreadable")
  }
})

test("R2-6 大 SSE 事件分块投递必须完整透传，不被 guard 扫描打断", async () => {
  const big = "x".repeat(1_600_000)
  const body = `data: {"choices":[{"delta":{"content":"${big}"}}]}\n\n`
  const bytes = Buffer.from(body, "utf8")
  const stream = new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 64 * 1024) controller.enqueue(bytes.subarray(i, i + 64 * 1024))
      controller.close()
    },
  })
  const hooks = await plugin(fullFetch({
    handler: ({ u }) => {
      if (u.endsWith("/chat/completions")) return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } })
    },
  }))
  const auth = { type: "api", key: "tok-big-sse" }
  const loader = await hooks.auth.loader(async () => auth)
  const res = await loader.fetch("https://www.codebuff.com/api/v1/chat/completions", {
    method: "POST", body: JSON.stringify({ model: "upstage/solar-pro4", messages: [] }),
  })
  const got = Buffer.from(await res.arrayBuffer())
  assert.equal(got.length, bytes.length)
  assert.equal(got.equals(bytes), true, "大 SSE 事件被 guard 扫描截断")
})

test("R2-7 损坏护栏文件可由 clear_guard 隔离重建", async () => {
  const dir = await mkdtemp(join(tmpdir(), "freebuff-guard-recover-"))
  const file = join(dir, "guard.json")
  await writeFile(file, "{broken", "utf8")
  const hooks = await plugin(fullFetch(), createFileGuardStore(file))
  assert.ok(hooks._internal.guard.loadFailed())
  const auth = { type: "api", key: "tok-recover" }
  const out = await hooks.auth.action(async () => auth, {}, { id: "clear_guard" })
  assert.equal(out.ok, true)
  assert.equal(hooks._internal.guard.loadFailed(), null)
})

test("R2-8 stale 重试返回 200 业务错误时，新 run 必须记 error 而非 completed", async () => {
  const seen = []
  let chatCalls = 0
  let starts = 0
  const hooks = await plugin(fullFetch({
    before: ({ u, parsed }) => seen.push({ u, parsed }),
    handler: ({ u, parsed }) => {
      if (u.endsWith("/chat/completions")) {
        chatCalls++
        return chatCalls === 1
          ? json({ code: "freebuff_catalog_stale" }, 409)
          : json({ error: "account_suspended", message: "suspended" })
      }
      if (u.endsWith("/agent-runs")) {
        if (parsed.action === "FINISH") return json({ ok: true })
        return json({ runId: `err-run-${++starts}` })
      }
    },
  }))
  const auth = { type: "api", key: "tok-stale-200-error" }
  const loader = await hooks.auth.loader(async () => auth)
  const res = await loader.fetch("https://www.codebuff.com/api/v1/chat/completions", {
    method: "POST", body: JSON.stringify({ model: "upstage/solar-pro4", messages: [] }),
  })
  assert.equal(res.status, 403)
  const finishes = seen.filter((s) => s.u.endsWith("/agent-runs") && s.parsed.action === "FINISH")
  assert.equal(finishes.length, 2)
  assert.equal(finishes.every((s) => s.parsed.status === "error"), true, "200 业务错误被提前记为 completed")
})

test("R3-1 增量扫描器：单事件 >8MiB 仍能命中 guard 码", () => {
  const scanner = createSseGuardScanner()
  const big = "x".repeat(9 * 1024 * 1024)
  const body = `data: {"choices":[{"delta":{"content":"${big}"}}],"error":"account_suspended"}\n\n`
  let hit = null
  for (let i = 0; i < body.length && !hit; i += 64 * 1024) {
    hit = scanner.push(body.slice(i, i + 64 * 1024))
  }
  if (!hit) hit = scanner.end()
  assert.equal(hit, "account_suspended", "超大事件触发了 carry 上限/停止扫描")
})

test("R3-2 增量扫描器：正文里的 guard 字符串不误判，嵌套 error.code 能命中", () => {
  const content = createSseGuardScanner()
  assert.equal(content.push('data: {"choices":[{"delta":{"content":"account_suspended"}}]}\n\n'), null)
  assert.equal(content.end(), null)

  const nested = createSseGuardScanner()
  const chunks = ['data: {"error":', '{"code":"account_', 'suspended"}}', "\n\n"]
  let hit = null
  for (const chunk of chunks) hit = hit || nested.push(chunk)
  hit = hit || nested.end()
  assert.equal(hit, "account_suspended")
})

test("R3-3 增量扫描器：数组元素和非 error 链对象不误判", () => {
  const array = createSseGuardScanner()
  assert.equal(array.push('data: {"error":[{"code":"account_suspended"}]}\n\n'), null)
  assert.equal(array.end(), null)

  const data = createSseGuardScanner()
  assert.equal(data.push('data: {"data":{"code":"account_suspended"}}\n\n'), null)
  assert.equal(data.end(), null)
})
