import { test } from "node:test"
import assert from "node:assert/strict"
import { createTasks } from "../src/tasks.mjs"

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const auth = { type: "api", key: "tok" }
const authHeadersOf = () => ({ cookie: "session=abc" })

test("tasks.summary 只读 GET streak 与 earn，且缓存节流", async () => {
  const calls = []
  const tasks = createTasks({
    fetchImpl: async (url) => {
      calls.push(String(url))
      if (String(url).endsWith("/streak")) return json({ streak: 3 })
      return json({ open: ["survey"], held: 5 })
    },
    authHeadersOf,
  })
  const a = await tasks.summary(auth)
  const b = await tasks.summary(auth)
  assert.equal(a.streak.available, true)
  assert.equal(a.streak.streak, 3)
  assert.equal(a.earn.available, true)
  assert.deepEqual(a.earn.open, ["survey"])
  assert.equal(a.earn.held, 5)
  assert.deepEqual(a, b)
  assert.equal(calls.length, 2, "TTL 内不应重复请求")
})

test("tasks 无凭据不请求上游", async () => {
  let calls = 0
  const tasks = createTasks({ fetchImpl: async () => { calls++; return json({}) }, authHeadersOf: () => ({}) })
  const out = await tasks.summary({})
  assert.equal(out.streak.available, false)
  assert.equal(out.earn.available, false)
  assert.equal(calls, 0)
})

test("tasks 403/404 视为不可用而非崩溃", async () => {
  const tasks = createTasks({
    fetchImpl: async (url) => json({}, String(url).endsWith("/streak") ? 403 : 404),
    authHeadersOf,
  })
  const out = await tasks.summary(auth)
  assert.equal(out.streak.available, false)
  assert.equal(out.earn.available, false)
})

test("Bearer 凭据走官方 /api/v1/freebuff/streak，且不无效请求 /api/web/earn/summary", async () => {
  const urls = []
  const tasks = createTasks({
    fetchImpl: async (url) => {
      urls.push(String(url))
      return json({ streak: 5, todayUsed: true, freebucksDailyBonus: 15 })
    },
    authHeadersOf: () => ({ authorization: "Bearer cli-tok" }),
  })
  const out = await tasks.summary({ type: "api", key: "cli-tok" })
  assert.equal(out.streak.available, true)
  assert.equal(out.streak.streak, 5)
  assert.equal(out.streak.todayUsed, true)
  assert.equal(out.earn.available, false)
  assert.equal(urls.length, 1)
  assert.match(urls[0], /\/api\/v1\/freebuff\/streak$/)
})
