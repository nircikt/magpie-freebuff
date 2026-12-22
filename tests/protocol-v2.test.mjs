// Freebuff v2.0 完整协议集成测试：
// 1) 官方目录 /api/v1/freebuff/models + freebucks.prices 实时合并 + 全 32 模型不隐藏
// 2) chat/completions 完整链路：handle 解析 -> multi-session admission -> agent-runs -> 设备签名 -> gzip -> SSE
// 3) third_party_client_warning strike 防封号熔断：命中一次立即熔断，不再触达上游
// 4) freebuff_catalog_stale 自动刷新一次句柄并重试成功
// 5) usage 窗口（Daily Freebucks + streakBonus + Wallet + Daily Sessions + Streak）+ 60s 缓存
// 6) checkin 如实上报 todayUsed（不伪造 claimed）
// 7) 未登录 loader 返回 401 + x-magpie-sign-in: kept
import { test } from "node:test"
import assert from "node:assert/strict"
import { gunzipSync } from "node:zlib"
import { FreebuffPlugin } from "../index.mjs"
import { createMemoryKeyStore } from "../src/device.mjs"
import { createMemoryGuardStore } from "../src/guard.mjs"
import { asApiError, CODES } from "../src/errors.mjs"

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json", ...headers },
})

test("v2 完整协议：目录合并实时价格 + chat 完整签名/gzip/metadata/SSE", async () => {
  const seen = []
  const hooks = await FreebuffPlugin({ client: {}, magpie: { cardActions: true } }, {
    deviceKeyStore: createMemoryKeyStore(),
    guardStore: createMemoryGuardStore(),
    fetch: async (url, init = {}) => {
      const u = String(url)
      const headers = Object.fromEntries(new Headers(init.headers ?? {}))
      let bodyText = ""
      if (init.body instanceof Uint8Array || Buffer.isBuffer(init.body)) {
        bodyText = headers["content-encoding"] === "gzip" ? gunzipSync(init.body).toString("utf8") : Buffer.from(init.body).toString("utf8")
      } else if (typeof init.body === "string") {
        bodyText = init.body
      }
      seen.push({ method: init.method ?? "GET", url: u, headers, bodyText })
      if (u.endsWith("/freebuff/device-keys")) return json({ keyId: "dk-v2" })
      if (u.endsWith("/freebuff/models")) {
        return json({
          protocol: 1, fetchId: "fbf1.live", refreshAt: Date.now() + 600_000,
          recommendedKey: "m-61c26317cc",
          rows: [
            { key: "m-9a7e098cc1", handle: "fbm1.solar4", displayName: "Solar Pro 4", access: "open", multimodal: false, contextWindow: 500_000, badges: [{ label: "Promotional" }] },
            { key: "m-61c26317cc", handle: "fbm1.eff", displayName: "DeepSeek V4.1 Flash Efficient", access: "open", multimodal: true, contextWindow: 1_048_576 },
          ],
        })
      }
      if (u.endsWith("/freebuff/session/admission")) {
        return json({
          status: "active",
          instanceId: headers["x-freebuff-instance-id"] || "cli:adm-1",
          model: "m-9a7e098cc1",
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        })
      }
      if (u.endsWith("/freebuff/session")) {
        return json({
          status: "none",
          accessTier: "limited",
          countryCode: "HU",
          freebucks: {
            balance: 10,
            daily: { limit: 25, spent: 15, remaining: 10, streakBonus: 15, resetAt: "2026-12-17T08:00:00.000Z" },
            wallet: { balance: 5, monthlyBonus: 0 },
            prices: { "m-9a7e098cc1": 0, "m-61c26317cc": 5 },
            priceNotices: { "m-9a7e098cc1": "Promotional" },
          },
          rateLimitsByModel: { "m-9a7e098cc1": { limit: 6, recentCount: 2, resetAt: "2026-12-17T08:00:00.000Z" } },
        })
      }
      if (u.endsWith("/freebuff/streak")) {
        return json({ streak: 7, todayUsed: true, freebucksDailyBonus: 15, nextResetAt: "2026-12-17T08:00:00.000Z" })
      }
      if (u.endsWith("/agent-runs")) {
        return json({ runId: "run-v2-1" })
      }
      if (u.endsWith("/chat/completions")) {
        return new Response('data: {"choices":[{"delta":{"content":"PONG"}}]}\n\ndata: [DONE]\n\n', {
          status: 200, headers: { "content-type": "text/event-stream" },
        })
      }
      return json({}, 404)
    },
  })

  const auth = { type: "api", key: "tok-v2" }
  // 1) 目录合并实时价格：Solar Pro 4 实时价 0 → free=true，且 32 个模型全在
  const models = await hooks.provider.models({}, { auth })
  assert.equal(Object.keys(models).length, 32)
  assert.equal(models["upstage/solar-pro4"].price, 0)
  assert.equal(models["upstage/solar-pro4"].free, true)
  assert.equal(models["fbc/deepseek-v4-flash-efficient"].rate, 1)

  // 2) chat 完整协议（>=1024B 触发 gzip + 先签名后压缩 + 官方 SDK UA + codebuff_metadata）
  const loader = await hooks.auth.loader(async () => auth)
  const longText = "hello ".repeat(300)
  const res = await loader.fetch("https://www.codebuff.com/api/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "upstage/solar-pro4", messages: [{ role: "user", content: longText }], stream: true }),
  })
  assert.equal(res.status, 200)
  assert.match(await res.text(), /PONG/)

  const chatCall = seen.find((c) => c.url.endsWith("/chat/completions"))
  assert.equal(chatCall.headers["user-agent"], "ai-sdk/openai-compatible/0.0.0-test/codebuff")
  assert.equal(chatCall.headers["x-freebuff-device-key"], "dk-v2")
  assert.equal(chatCall.headers["x-freebuff-catalog-fetch"], "fbf1.live")
  assert.equal(chatCall.headers["content-encoding"], "gzip")
  const sentBody = JSON.parse(chatCall.bodyText)
  assert.equal(sentBody.model, "fbm1.solar4")
  assert.equal(sentBody.codebuff_metadata.run_id, "run-v2-1")
  assert.equal(sentBody.codebuff_metadata.cost_mode, "free")
  assert.equal(sentBody.codebuff_metadata.surface, "cli")

  // 3) usage 窗口完整展示 + cardActions
  const usage = await hooks.auth.usage(async () => auth)
  assert.equal(usage.windows.length, 4)
  assert.equal(usage.windows[0].name, "Daily Freebucks")
  assert.equal(usage.windows[0].used, 60)
  assert.match(usage.windows[0].display, /\+15 streak/)
  assert.equal(usage.windows[3].name, "Streak")
  assert.match(usage.windows[3].display, /7d · today active/)
  assert.equal(usage.actions.length, 2)

  // 4) checkin 如实返回 already_claimed（todayUsed=true）
  const ck = await hooks.auth.checkin(async () => auth)
  assert.equal(ck.outcome, "already_claimed")
})

test("strike 熔断：命中 third_party_client_warning 后本地熔断，不再打上游", async () => {
  let chatCalls = 0
  const hooks = await FreebuffPlugin({ client: {} }, {
    deviceKeyStore: createMemoryKeyStore(),
    guardStore: createMemoryGuardStore(),
    fetch: async (url) => {
      const u = String(url)
      if (u.endsWith("/freebuff/device-keys")) return json({ keyId: "dk-s" })
      if (u.endsWith("/freebuff/models")) return json({ rows: [{ key: "m-9a7e098cc1", handle: "fbm1.s", displayName: "Solar Pro 4" }] })
      if (u.endsWith("/freebuff/session/admission")) return json({ status: "active", instanceId: "cli:s1", expiresAt: new Date(Date.now() + 3600_000).toISOString() })
      if (u.endsWith("/agent-runs")) return json({ runId: "run-s" })
      if (u.endsWith("/chat/completions")) {
        chatCalls++
        return json({ error: "third_party_client_warning", message: "strike 1 of 5", strikes: 1, strikeLimit: 5 }, 403)
      }
      return json({})
    },
  })
  const auth = { type: "api", key: "tok-strike" }
  const loader = await hooks.auth.loader(async () => auth)
  const r1 = await loader.fetch("https://www.codebuff.com/api/v1/chat/completions", {
    method: "POST", body: JSON.stringify({ model: "upstage/solar-pro4", messages: [] }),
  })
  const r2 = await loader.fetch("https://www.codebuff.com/api/v1/chat/completions", {
    method: "POST", body: JSON.stringify({ model: "upstage/solar-pro4", messages: [] }),
  })
  assert.equal(r1.status, 403)
  assert.equal(r2.status, 403)
  assert.equal(chatCalls, 1, "触发 strike 后第二次请求必须在本地快速失败，绝不再打上游")
})

test("freebuff_catalog_stale 自动刷新一次句柄并重试成功", async () => {
  let catCalls = 0
  let chatCalls = 0
  const hooks = await FreebuffPlugin({ client: {} }, {
    deviceKeyStore: createMemoryKeyStore(),
    guardStore: createMemoryGuardStore(),
    fetch: async (url, init) => {
      const u = String(url)
      if (u.endsWith("/freebuff/device-keys")) return json({ keyId: "dk-r" })
      if (u.endsWith("/freebuff/models")) {
        catCalls++
        return json({ fetchId: `fbf1.v${catCalls}`, rows: [{ key: "m-9a7e098cc1", handle: `fbm1.h${catCalls}`, displayName: "Solar Pro 4" }] })
      }
      if (u.endsWith("/freebuff/session/admission")) return json({ status: "active", instanceId: "cli:r1", expiresAt: new Date(Date.now() + 3600_000).toISOString() })
      if (u.endsWith("/agent-runs")) return json({ runId: "run-r" })
      if (u.endsWith("/chat/completions")) {
        chatCalls++
        if (chatCalls === 1) return json({ error: "freebuff_catalog_stale", message: "stale handle" }, 409)
        const sent = JSON.parse(init.body)
        assert.equal(sent.model, "fbm1.h2")
        return json({ choices: [{ message: { content: "OK" } }] })
      }
      return json({})
    },
  })
  const auth = { type: "api", key: "tok-stale" }
  const loader = await hooks.auth.loader(async () => auth)
  const out = await loader.fetch("https://www.codebuff.com/api/v1/chat/completions", {
    method: "POST", body: JSON.stringify({ model: "upstage/solar-pro4", messages: [] }),
  })
  assert.equal(out.status, 200)
  assert.equal(catCalls, 2)
  assert.equal(chatCalls, 2)
})

test("未登录 loader 返回 401 且 x-magpie-sign-in=kept，不毒化账号", async () => {
  const hooks = await FreebuffPlugin({ client: {} }, { guardStore: createMemoryGuardStore() })
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: "" }))
  const res = await loader.fetch("https://www.codebuff.com/api/v1/chat/completions", { method: "POST", body: "{}" })
  assert.equal(res.status, 401)
  assert.equal(res.headers.get("x-magpie-sign-in"), "kept")
})

test("错误映射完整覆盖 Freebuff 专有错误码", () => {
  assert.equal(asApiError(403, { error: "third_party_client_warning", strikes: 2 }).code, CODES.thirdPartyBlocked)
  assert.equal(asApiError(403, { status: "country_blocked" }).code, CODES.countryBlocked)
  assert.equal(asApiError(409, { error: "freebuff_catalog_stale" }).code, CODES.catalogStale)
  assert.equal(asApiError(410, { error: "freebuff_model_retired" }).status, 404)
  assert.equal(asApiError(429, { error: "free_mode_capacity_deferred" }).status, 429)
  assert.equal(asApiError(503, { error: "model_at_capacity" }).status, 503)
})
