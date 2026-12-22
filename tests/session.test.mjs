import { test } from "node:test"
import assert from "node:assert/strict"
import { createSessionManager } from "../src/session.mjs"
import { createRelay } from "../src/relay.mjs"

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const auth = { type: "api", key: "tok" }
const tokenOf = (a) => a.key
const authHeadersOf = () => ({ authorization: "Bearer tok" })

test("session admission 成功后缓存 instanceId，同模型复用不再 POST", async () => {
  let calls = 0
  const mgr = createSessionManager({
    fetchImpl: async () => { calls++; return json({ status: "active", instanceId: "inst-1", expiresAt: new Date(Date.now() + 3600_000).toISOString() }) },
    base: "https://api.example/v1",
    authHeadersOf,
    tokenOf,
  })
  const a = await mgr.admit(auth, "m1")
  const b = await mgr.admit(auth, "m1")
  assert.equal(a.ok, true)
  assert.equal(a.instanceId, "inst-1")
  assert.equal(b.reused, true)
  assert.equal(calls, 1)
})

test("session admission 失败返回状态与 body，不缓存", async () => {
  const mgr = createSessionManager({
    fetchImpl: async () => json({ status: "country_blocked", countryCode: "XX" }, 403),
    base: "https://api.example/v1",
    authHeadersOf,
    tokenOf,
  })
  const out = await mgr.admit(auth, "m1")
  assert.equal(out.ok, false)
  assert.equal(out.status, 403)
  assert.equal(out.body.status, "country_blocked")
})

test("relay chat/completions 先 admission 并带 x-freebuff-instance-id", async () => {
  const seen = []
  const session = { admit: async () => ({ ok: true, instanceId: "inst-9" }) }
  const relay = createRelay({
    fetchImpl: async (url, init) => {
      seen.push({ url: String(url), headers: Object.fromEntries(new Headers(init.headers)) })
      return json({ choices: [] })
    },
    getAuth: async () => auth,
    tokenOf,
    authHeadersOf,
    session,
    deviceSigner: { headers: async () => ({ "x-freebuff-device-key": "test" }) },
  })
  const out = await relay("https://api.example/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "m1", messages: [] }),
  })
  assert.equal(out.status, 200)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].headers["x-freebuff-instance-id"], "inst-9")
})

test("relay admission 失败 → 归一错误，不打 chat 上游", async () => {
  let chatCalls = 0
  const session = { admit: async () => ({ ok: false, status: 429, body: { code: "rate_limited", message: "slow down" } }) }
  const relay = createRelay({
    fetchImpl: async () => { chatCalls++; return json({}) },
    getAuth: async () => auth,
    tokenOf,
    authHeadersOf,
    session,
    deviceSigner: { headers: async () => ({ "x-freebuff-device-key": "test" }) },
  })
  const out = await relay("https://api.example/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "m1" }),
  })
  assert.equal(out.status, 429)
  assert.equal(chatCalls, 0)
})
