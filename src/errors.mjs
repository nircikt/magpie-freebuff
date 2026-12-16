// 错误分层 —— 契约铁律：模型级错误绝不返回 401，第三方客户端警告绝不重试（避免累加 strike 封号）。
export const CODES = Object.freeze({
  sessionExpired: "session_expired",
  modelUnavailable: "model_unavailable",
  rateLimited: "rate_limited",
  concurrent: "concurrent_limit",
  adsRequired: "ads_required",
  thirdPartyBlocked: "third_party_client_warning",
  countryBlocked: "country_blocked",
  accountBanned: "account_banned",
  catalogStale: "freebuff_catalog_stale",
  sessionEnded: "session_ended",
  updateRequired: "freebuff_update_required",
  upstream: "upstream_error",
  invalidRequest: "invalid_request",
  requestCancelled: "request_cancelled",
})

export class ApiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message || code)
    this.status = status
    this.code = code
    Object.assign(this, extra)
  }
}

export function retryAfterSeconds(raw, fallback = 60) {
  if (raw == null || raw === "") return fallback
  const s = String(raw).trim()
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    const n = Math.ceil(Number(s))
    return Number.isFinite(n) && n > 0 ? Math.min(n, 60) : fallback
  }
  const at = Date.parse(s)
  if (Number.isFinite(at)) {
    const secs = Math.ceil((at - Date.now()) / 1000)
    return secs > 0 ? Math.min(secs, 60) : fallback
  }
  return fallback
}

// 401 只留给 auth/session；模型级错误映射到 404，绝不触发账号登出。
export function errorResponse(status, code, message, headers = {}) {
  const safe = status === 401 && code !== CODES.sessionExpired && code !== "sign_in_required" ? 404 : status
  return new Response(
    JSON.stringify({ error: { message: message || code, type: "api_error", code, status: safe } }),
    { status: safe, headers: { "content-type": "application/json", ...headers } },
  )
}

// 模型级错误：命中即 404，只搁置该模型，绝不动账号。
const MODEL_ONLY = /model_not_found|model_unavailable|model_locked|not_entitled|model_not_support|unsupported_model|freebuff_model_retired|模型不存在|模型不支持|无权限.*模型/i
// 真正的账号级认证失败码（仅 401 生效）。
const AUTH_FAIL = /invalid_token|invalid_grant|unauthorized|authentication_failed|token已失效|登录已过期/i
// 额度 / 限流 / 等待室排队 / 网络并发上限 —— 归一到 429 + retry-after。
const CREDIT = /insufficient_(?:balance|credit|quota|funds)|quota_exceeded|rate_limit|free_mode_rate_limited|free_mode_capacity_deferred|turn_spend_limit|spend_limited|waiting_room_queued|ip_capped|balance_(?:exhausted|depleted|low|insufficient)|model_requires_credits|积分不足|欠费|余额不足|次数用完/i
// 第三方客户端 / 代理封禁与警告（命中后必须立即熔断，严禁自动重试以免累加 strike）。
const THIRD_PARTY = /third_party_client_warning|free_mode_cli_required/i
// 会话失效 / 顶号 / 不匹配（可清 session 缓存重试准入，不杀账号）。
const SESSION_GATE = /^(?:waiting_room_required|session_expired|session_superseded|session_model_mismatch)$/i

export function extractErrorInfo(payload) {
  const rawError = payload?.error
  const code = String(
    payload?.code ??
    (typeof rawError === "string" ? rawError : rawError?.code) ??
    payload?.error_code ??
    payload?.status ??
    "",
  )
  const msg = String(
    payload?.message ??
    (typeof rawError === "string" ? "" : rawError?.message) ??
    payload?.error_msg ??
    payload?.availableHours ??
    "",
  )
  return { code, msg }
}

export function asApiError(status, payload, { retryAfter } = {}) {
  const { code, msg } = extractErrorInfo(payload)

  if (THIRD_PARTY.test(code)) {
    const strikes = Number.isFinite(payload?.strikes) ? payload.strikes : undefined
    const strikeLimit = Number.isFinite(payload?.strikeLimit) ? payload.strikeLimit : undefined
    return new ApiError(403, CODES.thirdPartyBlocked, msg || "Freebuff 拒绝第三方代理客户端请求", {
      strikes,
      strikeLimit,
      nonRetryable: true,
    })
  }

  if (/^banned$/i.test(code) || /account_suspended/i.test(code)) {
    return new ApiError(403, CODES.accountBanned, msg || "账号已被封禁", { nonRetryable: true })
  }

  if (/^country_blocked$/i.test(code)) {
    return new ApiError(403, CODES.countryBlocked, msg || "当前地区或网络不可用（country_blocked）", { nonRetryable: true })
  }

  if (/^freebuff_catalog_stale$/i.test(code)) {
    return new ApiError(409, CODES.catalogStale, msg || "模型目录句柄已过期，需刷新目录")
  }

  if (/^freebuff_update_required$/i.test(code) || /^codebuff_shut_down$/i.test(code)) {
    return new ApiError(410, CODES.updateRequired, msg || "客户端协议版本过旧", { nonRetryable: true })
  }

  if (SESSION_GATE.test(code)) {
    return new ApiError(status || 409, CODES.sessionEnded, msg || `会话状态失效（${code}）`, { gateCode: code })
  }

  if (/^session_limit_reached$/i.test(code)) {
    return new ApiError(429, CODES.concurrent, msg || "同账号并发会话已达上限", { retryAfter: retryAfter ?? 10 })
  }

  if (MODEL_ONLY.test(code) || MODEL_ONLY.test(msg)) {
    return new ApiError(404, CODES.modelUnavailable, msg || "模型不可用")
  }

  if (AUTH_FAIL.test(code) && status === 401) {
    return new ApiError(401, CODES.sessionExpired, msg || "登录失效")
  }

  if (status === 402 || CREDIT.test(code) || CREDIT.test(msg) || status === 429) {
    return new ApiError(429, CODES.rateLimited, msg || "额度或限流", { retryAfter: retryAfter ?? 60 })
  }

  if (/concurrent/i.test(code)) return new ApiError(429, CODES.concurrent, msg || "并发超限", { retryAfter: 1 })
  if (/ads_required/i.test(code)) return new ApiError(403, CODES.adsRequired, msg || "需要完成广告")
  if (/^model_at_capacity$/i.test(code) || /^service_overloaded$/i.test(code)) {
    return new ApiError(503, CODES.upstream, msg || "上游队列繁忙，请稍后重试", { retryAfter: retryAfter ?? 5 })
  }

  if (status >= 500) return new ApiError(status, CODES.upstream, msg || "上游错误")
  return new ApiError(status || 502, code || CODES.invalidRequest, msg || "请求失败")
}

export function errorResponseOf(err) {
  const headers = {}
  if (err.status === 429 || err.status === 503) {
    headers["retry-after"] = String(err.retryAfter ?? 60)
  }
  return errorResponse(err.status, err.code, err.message, headers)
}
