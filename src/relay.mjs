// 请求转发 —— TTFB 看门狗 + 流式透传 + 业务码归一 + 保守重试 + Freebuff 完整协议适配
// 修复记录：
//   B1  超时/取消真正 abort 底层 fetch；重试仅限 GET 连接层错误（POST 重发 = 双倍计费 + 60s 挂死）
//   B2  200 响应按【响应】content-type 决定路径，不再由请求体 stream 标志决定
//   B3  字符串成功码 "200"/"0" 归一放行
//   B13 /models 错误路径也读 body 拿 code/message，不把上游诊断丢成"请求失败"
//   B14 text/plain 承载的 JSON 错误信封也 sniff；二进制 content-type 不读 body
//   B15 idle 续期只认真实 "data:" chunk，SSE keepalive 注释不续期；所有 timer unref
//   U2  sniff 重包 Response 删压缩头
//   W2  input 可能是 Request：统一 new Request(input, init) 合并；已取消先短路 499
//   O9  429 透传上游 Retry-After
//   V2  完整接入 Freebuff catalog handle 解析、multi-session admission、agent-runs runId、
//       Ed25519 设备签名、codebuff_metadata、可选 gzip 压缩（先签明文后压缩）与 strike 防封号熔断
import { createHash, randomUUID } from "node:crypto"
import { gzipSync } from "node:zlib"
import { asApiError, errorResponse, errorResponseOf, retryAfterSeconds, CODES } from "./errors.mjs"
import { CATALOG_FETCH_HEADER } from "./catalog.mjs"
import { CLI_VERSION } from "./session.mjs"
import { guardCodeOf } from "./guard.mjs"

const TTFB_TIMEOUT_MS = 30_000            // 等 headers 的上限（首字节前）
const IDLE_TIMEOUT_MS = 120_000           // body 两帧真实 data: 之间的最大空闲
const RETRY_DELAY_MS = 300
const IDLE_POLL_MS = 5_000
const MIN_GZIP_BYTES = 1024
const GZIP_REFUSED_COOLDOWN_MS = 10 * 60_000

const SUCCESS_CODES = new Set(["0", "200", "ok", "success", "okay"])
const BINARY_CT = /(image|audio|video|octet-stream)/i

async function sniffBusinessError(res) {
  const text = await res.text().catch(() => "")
  const repack = () => {
    const headers = new Headers(res.headers)
    headers.delete("content-encoding")
    headers.delete("content-length")
    headers.delete("transfer-encoding")
    return new Response(text, { status: res.status, statusText: res.statusText, headers })
  }
  try {
    const payload = JSON.parse(text)
    const gcode = guardCodeOf(payload)
    if (gcode) {
      return asApiError(403, payload)
    }
    const code = payload?.code ?? payload?.error_code ?? payload?.error?.code
    const codeIsBad = code !== undefined && code !== null && !SUCCESS_CODES.has(String(code).toLowerCase())
    const errObjIsBad = payload?.error && typeof payload.error === "object" &&
      !!(payload.error.message || payload.error.code)
    if (codeIsBad || errObjIsBad) {
      return asApiError(res.status, payload, { retryAfter: retryAfterSeconds(res.headers.get("retry-after")) })
    }
  } catch { /* 非 JSON：原样透传文本 */ }
  return repack()
}

function streamWithWatchdog(res, signal, onSettled = null, onFrame = null) {
  const body = res.body
  if (!body) return res
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let settled = false
  let controllerRef
  let onAbort
  let lastDataAt = Date.now()
  let sseBuffer = ""
  let idleReject
  const idlePromise = new Promise((_, reject) => { idleReject = reject })
  const watchdog = setInterval(() => {
    if (Date.now() - lastDataAt > IDLE_TIMEOUT_MS) idleReject(new Error("upstream idle timeout"))
  }, IDLE_POLL_MS)
  if (typeof watchdog.unref === "function") watchdog.unref()

  const headers = new Headers(res.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")

  const cleanup = (status) => {
    const done = onSettled
    onSettled = null
    clearInterval(watchdog)
    if (onAbort) signal?.removeEventListener("abort", onAbort)
    if (done) done(status)
  }
  onAbort = () => {
    if (settled) return
    settled = true
    cleanup("error")
    reader.cancel().catch(() => {})
    controllerRef?.error(new Error("aborted"))
  }

  const pump = async () => {
    const MAX_SSE_CARRY = 8 * 1024 * 1024
    let scanDisabled = false

    const handleEvent = async (raw) => {
      if (!onFrame) return false
      const dataLines = []
      for (const line of raw.split("\n")) {
        if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart())
      }
      if (!dataLines.length) return false
      const data = dataLines.join("\n").trim()
      if (!data || data === "[DONE]") return false
      let parsed = null
      try { parsed = JSON.parse(data) } catch { return false }
      return await onFrame(parsed)
    }

    const scanEvents = async (final = false) => {
      if (scanDisabled) return false
      // 支持 LF / CRLF / CR-only，多行 data 按 SSE 规范拼接，EOF 时 flush 残帧。
      sseBuffer = sseBuffer.replace(/\r\n/g, "\n").replace(final ? /\r/g : /\r(?!$)/g, "\n")
      // CR-only 事件在 chunk 末尾形成 `\n\r` 时，第二段 CR 不能等 CRLF 配对；
      // 这是完整空行，立即转成 `\n\n` 以便及时落盘 guard 码。
      if (!final && sseBuffer.endsWith("\n\r")) sseBuffer = sseBuffer.slice(0, -1) + "\n"
      let idx
      while ((idx = sseBuffer.indexOf("\n\n")) >= 0) {
        const raw = sseBuffer.slice(0, idx)
        sseBuffer = sseBuffer.slice(idx + 2)
        if (await handleEvent(raw)) return true
      }
      if (final && sseBuffer.trim()) {
        const raw = sseBuffer
        sseBuffer = ""
        if (await handleEvent(raw)) return true
      }
      if (sseBuffer.length > MAX_SSE_CARRY) {
        // 合法大事件不能被打死：停止 guard 扫描但继续透传。
        scanDisabled = true
        sseBuffer = ""
      }
      return false
    }

    try {
      while (true) {
        const { value, done } = await Promise.race([reader.read(), idlePromise])
        if (done) {
          const tripped = await scanEvents(true)
          settled = true
          cleanup(tripped ? "error" : "completed")
          if (tripped) controllerRef.error(new Error("freebuff guard tripped"))
          else controllerRef.close()
          return
        }
        let chunk = ""
        try {
          chunk = decoder.decode(value, { stream: true })
          if (chunk.includes("data:")) lastDataAt = Date.now()
        } catch { lastDataAt = Date.now() }
        if (onFrame && !scanDisabled) {
          sseBuffer += chunk
          if (await scanEvents()) {
            settled = true
            cleanup("error")
            reader.cancel().catch(() => {})
            controllerRef.error(new Error("freebuff guard tripped"))
            return
          }
        }
        controllerRef.enqueue(value)
      }
    } catch (error) {
      if (!settled) { settled = true; cleanup("error"); reader.cancel().catch(() => {}); controllerRef.error(error) }
    }
  }

  const stream = new ReadableStream({
    start(controller) {
      controllerRef = controller
      signal?.addEventListener("abort", onAbort, { once: true })
      pump()
    },
    cancel(reason) { if (!settled) { settled = true; cleanup("error") } return reader.cancel(reason) },
  })
  return new Response(stream, { status: res.status, statusText: res.statusText, headers })
}

export function createRelay({
  fetchImpl,
  getAuth,
  tokenOf,
  getHeaders = () => ({}),
  authHeadersOf = null,
  session = null,
  catalog = null,
  deviceSigner = null,
  compressBodies = false,
  guard = null,
} = {}) {
  let gzipRefusedUntil = 0
  const stableIds = new Map() // tokenHash -> { clientId, traceSessionId }
  const finishingRuns = new Set() // tokenHash:runId，防止同一 run FINISH 两次

  const tokenHash = (token) => createHash("sha256").update(String(token ?? "")).digest("hex").slice(0, 16)

  function idsFor(token) {
    const key = tokenHash(token)
    let ids = stableIds.get(key)
    if (!ids) {
      ids = { clientId: randomUUID(), traceSessionId: randomUUID() }
      stableIds.set(key, ids)
      while (stableIds.size > 64) stableIds.delete(stableIds.keys().next().value)
    }
    return ids
  }

  async function noteGuard(token, status, payload) {
    const code = guardCodeOf(payload)
    if (code && guard) await guard.block(token, { code, status, message: payload?.message })
    return code
  }

  async function finishRun(auth, runId, ok) {
    if (!runId || typeof session?.finishAgentRun !== "function") return
    const key = `${tokenHash(tokenOf(auth))}:${runId}`
    if (finishingRuns.has(key)) return
    finishingRuns.add(key)
    try {
      await session.finishAgentRun(auth, runId, { status: ok ? "completed" : "error" })
    } catch {
      finishingRuns.delete(key)
    }
  }

  async function sseGuardFrame(token, payload) {
    const code = guardCodeOf(payload)
    if (!code || !guard) return false
    await noteGuard(token, 200, payload)
    return true
  }

  async function rawFetch(url, init, auth, token) {
    const headers = new Headers(init?.headers ?? {})
    // 先写认证头，再写 getHeaders()，保证官方 SDK user-agent 不被通用 authHeaders 覆盖
    if (authHeadersOf) {
      for (const [k, v] of Object.entries(authHeadersOf(auth) ?? {})) {
        if (!headers.has(k) || k.toLowerCase() === "authorization" || k.toLowerCase() === "cookie") {
          headers.set(k, v)
        }
      }
    } else if (token) {
      headers.set("authorization", `Bearer ${token}`)
    }
    for (const [k, v] of Object.entries(getHeaders())) headers.set(k, v)

    const outer = init?.signal
    const ctrl = new AbortController()
    const onOuterAbort = () => ctrl.abort(outer.reason)
    if (outer?.aborted) ctrl.abort(outer.reason)
    else if (outer) outer.addEventListener("abort", onOuterAbort, { once: true })
    let timer
    const abortPromise = new Promise((_, reject) => {
      ctrl.signal.addEventListener("abort", () => reject(ctrl.signal.reason ?? new Error("aborted")), { once: true })
      timer = setTimeout(() => ctrl.abort(new Error("upstream TTFB timeout")), TTFB_TIMEOUT_MS)
      if (typeof timer.unref === "function") timer.unref()
    })
    try {
      return await Promise.race([
        fetchImpl(url, { ...init, headers, signal: ctrl.signal }),
        abortPromise,
      ])
    } finally {
      clearTimeout(timer)
      if (outer) outer.removeEventListener("abort", onOuterAbort)
    }
  }

  async function prepareChatOutbound({ auth, token, url, request, rawBody, forceCatalogRefresh = false }) {
    let parsed
    try { parsed = JSON.parse(rawBody) } catch {
      return { ok: false, response: errorResponse(400, CODES.invalidRequest, "Freebuff chat 请求体必须是含 model 的 JSON") }
    }
    const requestedModel = typeof parsed?.model === "string" ? parsed.model : null
    if (!requestedModel) {
      return { ok: false, response: errorResponse(400, CODES.invalidRequest, "Freebuff chat 请求体缺少 model 字段") }
    }
    if (!deviceSigner || !token) {
      return { ok: false, response: errorResponse(503, "device_signing_unavailable", "Freebuff 设备签名未就绪：已拒绝发送无签名请求", { "x-magpie-sign-in": "kept" }) }
    }
    // 在任何 catalog / admission / agent-runs 上游副作用之前先做签名预检。
    if (typeof deviceSigner.ensure === "function" && !(await deviceSigner.ensure(token))) {
      return { ok: false, response: errorResponse(503, "device_signing_unavailable", "Freebuff 设备签名注册失败：已拒绝发送无签名请求", { "x-magpie-sign-in": "kept" }) }
    }

    // 1. 解析实时 catalog handle（若有 catalog）
    const resolved = catalog?.resolve
      ? await catalog.resolve(token, requestedModel, { force: forceCatalogRefresh })
      : { model: requestedModel, handle: requestedModel, fetchId: null }

    // 2. 会话准入（复用缓存时 0 RTT）+ agent-runs runId 注册
    const admission = await session.admit(auth, requestedModel, {
      handle: resolved.handle,
      fetchId: resolved.fetchId,
      signal: request.signal,
    })
    if (!admission.ok) {
      return {
        ok: false,
        response: errorResponseOf(asApiError(admission.status ?? 502, admission.body ?? {}, {
          retryAfter: retryAfterSeconds(admission.retryAfter),
        })),
      }
    }

    const existingMeta = parsed.codebuff_metadata && typeof parsed.codebuff_metadata === "object"
      ? parsed.codebuff_metadata
      : {}
    let runId = existingMeta.run_id ?? parsed.runId ?? null
    if (!runId && typeof session.startAgentRun === "function") {
      runId = await session.startAgentRun(auth, resolved.handle || requestedModel, { signal: request.signal })
    }

    const instId = admission.instanceId
    const ids = idsFor(token)
    const nextBodyObj = {
      ...parsed,
      ...(resolved.handle ? { model: resolved.handle } : {}),
      ...(runId ? {
        codebuff_metadata: {
          ...existingMeta,
          freebuff_instance_id: instId,
          ...(String(instId).startsWith("cli:") ? { freebuff_multi_session: "1", surface: "cli" } : {}),
          run_id: runId,
          client_id: existingMeta.client_id ?? ids.clientId,
          cost_mode: existingMeta.cost_mode ?? "free",
          trace_session_id: existingMeta.trace_session_id ?? ids.traceSessionId,
        },
      } : {}),
    }
    const plainBody = runId || resolved.handle !== requestedModel ? JSON.stringify(nextBodyObj) : rawBody

    const headers = new Headers(request.headers)
    headers.set("x-freebuff-instance-id", instId)
    headers.set("x-freebuff-sse-gzip-recovery", "1")
    headers.set("x-freebuff-client-version", CLI_VERSION)
    if (resolved.fetchId) headers.set(CATALOG_FETCH_HEADER, resolved.fetchId)

    // 先对明文 JSON 签名，再按需 gzip 压缩（与官方 withCodebuffRequestHeaders -> withGzipRequestBody 顺序一致）
    if (deviceSigner && token) {
      const sigHeaders = await deviceSigner.headers(token, {
        method: "POST",
        url: url.toString(),
        body: plainBody,
        fetchId: resolved.fetchId,
      })
      if (!Object.keys(sigHeaders).length) {
        await finishRun(auth, runId, false)
        return {
          ok: false,
          response: errorResponse(503, "device_signing_unavailable", "Freebuff 设备签名未就绪：已拒绝发送无签名请求", {
            "x-magpie-sign-in": "kept",
          }),
        }
      }
      for (const [k, v] of Object.entries(sigHeaders)) headers.set(k, v)
    }

    let wireBody = plainBody
    const canGzip = compressBodies && Date.now() >= gzipRefusedUntil && !headers.has("content-encoding") && Buffer.byteLength(plainBody, "utf8") >= MIN_GZIP_BYTES
    if (canGzip) {
      wireBody = gzipSync(Buffer.from(plainBody, "utf8"), { level: 6 })
      headers.set("content-encoding", "gzip")
      headers.delete("content-length")
    }

    return {
      ok: true,
      requestedModel,
      plainBody,
      runId,
      wasGzipped: canGzip,
      outbound: { method: "POST", headers, body: wireBody, signal: request.signal },
    }
  }

  return async function relay(input, init) {
    const auth = await getAuth()
    const token = tokenOf(auth)
    let guarded = guard?.blocked(token)
    if (guarded?.code === "guard_store_unreadable" && typeof guard.retryLoad === "function" && await guard.retryLoad()) {
      guarded = guard.blocked(token)
    }
    if (guarded) {
      return errorResponse(guarded.status ?? 403, guarded.code, guarded.message, { "x-magpie-sign-in": "kept" })
    }
    let request
    try { request = new Request(input, init) } catch {
      return errorResponse(400, CODES.invalidRequest, "请求无法构造")
    }
    if (request.signal?.aborted) return errorResponse(499, CODES.requestCancelled, "请求已取消")
    const url = new URL(request.url)
    const path = url.pathname
    const method = request.method
    const rawBody = method === "GET" || method === "HEAD" ? undefined : await request.text()

    // chat 闸门只看 method + path：空 body 也必须进签名/解析闸门，不能绕过。
    const isChat = Boolean(session && method === "POST" && path.endsWith("/chat/completions"))

    // 第三方客户端 strike 熔断：已触发警告则本地快速失败，绝不再打上游以免封号
    if (isChat && typeof session.strikeState === "function") {
      const tripped = session.strikeState(auth)
      if (tripped) {
        await guard?.block(token, { code: CODES.thirdPartyBlocked, status: 403, message: tripped.message })
        return errorResponse(403, CODES.thirdPartyBlocked, tripped.message, { "x-magpie-sign-in": "kept" })
      }
    }

    let outbound = { method, headers: request.headers, body: rawBody, signal: request.signal }
    let chatCtx = null
    if (isChat) {
      chatCtx = await prepareChatOutbound({ auth, token, url, request, rawBody })
      if (!chatCtx.ok) return chatCtx.response
      outbound = chatCtx.outbound
    }

    let res
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        res = await rawFetch(url, outbound, auth, token)
        break
      } catch (error) {
        const isGet = method === "GET"
        const aborted = request.signal?.aborted || /timeout|abort/i.test(String(error?.message ?? ""))
        if (attempt === 1 || !isGet || aborted) {
          await finishRun(auth, chatCtx?.runId, false)
          throw error
        }
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS))
      }
    }
    if (!res) return errorResponseOf(asApiError(502, {}))

    // 若服务端拒绝 gzip 请求体（400 Invalid JSON），进入 10 分钟冷却并以明文重发一次
    if (isChat && chatCtx?.wasGzipped && res.status === 400) {
      const checkText = await res.clone().text().catch(() => "")
      if (/invalid json/i.test(checkText)) {
        gzipRefusedUntil = Date.now() + GZIP_REFUSED_COOLDOWN_MS
        const plainHeaders = new Headers(outbound.headers)
        plainHeaders.delete("content-encoding")
        try {
          res = await rawFetch(url, { ...outbound, headers: plainHeaders, body: chatCtx.plainBody }, auth, token)
        } catch (error) {
          await finishRun(auth, chatCtx?.runId, false)
          throw error
        }
      }
    }

    if (path.endsWith("/models")) {
      if (!res.ok) {
        const text = await res.text().catch(() => "")
        let payload
        try { payload = JSON.parse(text) } catch { payload = { message: text } }
        await noteGuard(token, res.status, payload)
        return errorResponseOf(asApiError(res.status, payload, { retryAfter: retryAfterSeconds(res.headers.get("retry-after")) }))
      }
      const text = await res.clone().text().catch(() => "")
      try { await noteGuard(token, res.status, JSON.parse(text)) } catch { /* 非 JSON 目录响应忽略 */ }
      return res
    }

    if (res.status !== 200) {
      const text = await res.text().catch(() => "")
      let payload
      try { payload = JSON.parse(text) } catch { payload = { message: text } }
      const apiErr = asApiError(res.status, payload, { retryAfter: retryAfterSeconds(res.headers.get("retry-after")) })
      await noteGuard(token, res.status, payload)
      const blockedNow = guard?.blocked(token)
      if (blockedNow) {
        await finishRun(auth, chatCtx?.runId, false)
        return errorResponse(blockedNow.status ?? 403, blockedNow.code, blockedNow.message, { "x-magpie-sign-in": "kept" })
      }

      // 命中第三方客户端警告 -> 立即熔断保护账号
      if (isChat && apiErr.code === CODES.thirdPartyBlocked) {
        session.noteStrike?.(auth, { strikes: apiErr.strikes, strikeLimit: apiErr.strikeLimit, message: apiErr.message })
      }
      // 会话失效 -> 清缓存以便下次重新准入
      if (isChat && apiErr.code === CODES.sessionEnded) {
        session.invalidate?.(auth, chatCtx?.requestedModel ?? null)
      }
      // catalog handle 过期 -> 强制刷新一次目录再重试一次
      if (isChat && apiErr.code === CODES.catalogStale && catalog?.invalidate) {
        catalog.invalidate(token)
        const refreshed = await prepareChatOutbound({ auth, token, url, request, rawBody, forceCatalogRefresh: true })
        if (refreshed.ok) {
          const sameRun = Boolean(refreshed.runId) && refreshed.runId === chatCtx?.runId
          let retryRes
          try {
            retryRes = await rawFetch(url, refreshed.outbound, auth, token)
          } catch (error) {
            await finishRun(auth, chatCtx?.runId, false)
            await finishRun(auth, refreshed.runId, false)
            throw error
          }
          if (retryRes.status === 200) {
            const ct = (retryRes.headers.get("content-type") ?? "").toLowerCase()
            if (ct.includes("text/event-stream")) {
              if (!sameRun) await finishRun(auth, chatCtx?.runId, false)
              return streamWithWatchdog(retryRes, request.signal,
                (status) => finishRun(auth, refreshed.runId, status === "completed"),
                (frame) => sseGuardFrame(token, frame))
            }
            if (!sameRun) await finishRun(auth, chatCtx?.runId, false)
            if (BINARY_CT.test(ct)) {
              await finishRun(auth, refreshed.runId, true)
              return retryRes
            }
            const text = await retryRes.clone().text().catch(() => "")
            try { await noteGuard(token, retryRes.status, JSON.parse(text)) } catch { /* 非 JSON */ }
            const out = await sniffBusinessError(retryRes)
            await finishRun(auth, refreshed.runId, out instanceof Response)
            return out instanceof Response ? out : errorResponseOf(out)
          }
          const retryText = await retryRes.text().catch(() => "")
          let retryPayload
          try { retryPayload = JSON.parse(retryText) } catch { retryPayload = { message: retryText } }
          await noteGuard(token, retryRes.status, retryPayload)
          if (!sameRun) await finishRun(auth, chatCtx?.runId, false)
          await finishRun(auth, refreshed.runId, false)
          return errorResponseOf(asApiError(retryRes.status, retryPayload, { retryAfter: retryAfterSeconds(retryRes.headers.get("retry-after")) }))
        }
      }

      await finishRun(auth, chatCtx?.runId, false)
      return errorResponseOf(apiErr)
    }

    const ct = (res.headers.get("content-type") ?? "").toLowerCase()
    if (ct.includes("text/event-stream")) {
      return streamWithWatchdog(res, request.signal,
        (status) => finishRun(auth, chatCtx?.runId, status === "completed"),
        (frame) => sseGuardFrame(token, frame))
    }
    if (BINARY_CT.test(ct)) return res
    const text = await res.clone().text().catch(() => "")
    try { await noteGuard(token, res.status, JSON.parse(text)) } catch { /* 非 JSON */ }
    const out = await sniffBusinessError(res)
    if (!(out instanceof Response)) {
      await noteGuard(token, res.status, { code: out.code, message: out.message })
      await finishRun(auth, chatCtx?.runId, false)
    } else {
      await finishRun(auth, chatCtx?.runId, true)
    }
    return out instanceof Response ? out : errorResponseOf(out)
  }
}
