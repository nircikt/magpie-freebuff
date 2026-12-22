// BI 防封护栏回归：封禁落盘、签名 fail-closed、指纹不伪造、run 生命周期成对、只读面不冒充 chat。
import { test } from "node:test"
import assert from "node:assert/strict"
import { gunzipSync } from "node:zlib"
import { FreebuffPlugin } from "../index.mjs"
import { createMemoryKeyStore } from "../src/device.mjs"
import { createGuard, createMemoryGuardStore, guardCodeOf, GUARD_CODES } from "../src/guard.mjs"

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

const plugin = async (fetchImpl, guardStore = createMemoryGuardStore()) =>
  FreebuffPlugin({ client: {}, magpie: { cardActions: true } }, {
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
  const hooks = await plugin(fullFetch({ before: ({ u, headers, parsed }) => {
    seen.push({ u, headers, parsed })
  } }))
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
  assert.equal(meta1.run_id, "run-guard")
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
  const persisted = await guardStore.load()
  assert.equal(Object.keys(persisted.accounts).length, 0)
})
