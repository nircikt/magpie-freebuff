# magpie-freebuff 生产级 provider 插件模式（无 MCP / tool 导出）

> 审计对象：`templates/production`、`magpie-freepi`、`magpie-crowllm`、`references/contract.md`。
> 本机实测：`magpie 0.1.6157`，gateway `127.0.0.1:3425`（`magpie --version` / `magpie status` 实测）；技能契约基线 `0.1.5560`。
> 本任务约束：只读审计，唯一交付物为本文件；freebuff 不得导出 `tool`、不得注册 MCP 工具。

---

## 0. 版本漂移总原则

1. 开工先跑：

```powershell
magpie --version
magpie status
```

本机是 `0.1.6157` > 技能基线 `0.1.5560`。按 `contract.md` §0，发布前必须重读官方 plugin 文档，并重点复核：
- `auth.usage` 字段全集和窗口语义（contract §3.2 / §P4.3）；
- `auth.action`（`magpie <0.1.5169` 不调用，当前调用）；
- `auth.cli`、私有 `auth` 字段（`keyless/single/same/import/importFrom/keepAlive`）；
- `magpie.panels` / `magpie.page` / bridge 的 hello 形状；
- 入口导出规则（每个导出的函数都被当插件，同 id 后者胜出）。

2. 本任务明确禁止 tool 导出，因此 contract 中的 `tool` hook 与 MCP 面只作为“已知但 freebuff 不采用”的对照；不能因为模板注释里有 `// tool: {...}` 就启用。

证据：`references/contract.md:8-14`、`contract.md:75-99`、`contract.md:644-658`。

---

## 1. `index.mjs` 导出面与模块划分

### 1.1 导出面铁律

`index.mjs` 只导出一个工厂函数；helper 放 `src/`，测试面放 `_internal`。不要导出第二个函数（会被宿主当成第二个插件，同 id 后者覆盖前者）。

```js
// index.mjs —— 只做装配，不放协议细节
export const FreebuffPlugin = async (input = {}, options = {}) => {
  const fetchImpl = typeof options?.fetch === "function" ? options.fetch : globalThis.fetch
  // client / catalog / usage / checkin / relay 全部来自 src/
  return {
    config: async (cfg) => { /* ... */ },
    auth: { provider: "freebuff", methods: [], loader, usage /*, refresh?, checkin?, action? */ },
    provider: { id: "freebuff", async models(provider, { auth } = {}) { /* ... */ } },
    _internal: { PROVIDER, BASE, VERSION, modelsForConfig, modelsForProvider },
    // 禁止：tool: {...}
    // 禁止：_internal.toolsOf / export { helperFn }
  }
}
```

`_internal` 只挂纯函数与常量；不要挂 `tool` / `toolsOf` / MCP handler。模型层的 `capabilities.toolcall` 和请求体里的 `tool_calls` 是聊天协议能力，不是插件 tool 导出，必须保留。

### 1.2 建议目录

```text
magpie-freebuff/
├── index.mjs                 # 单工厂装配；无 tool
├── package.json              # type:module, main=exports=./index.mjs, magpie.{name,icon,providers,maxConcurrency}
├── src/
│   ├── provider.mjs          # PROVIDER/BASE/SDK/ICON/MODEL_DEFS + modelEntry()；静态/动态同形
│   ├── auth.mjs              # tokenOf/credentialToHeader/successOf/failedOf/uidOf
│   ├── client.mjs            # 统一 HTTP 出口（复用宿主注入 fetch）
│   ├── relay.mjs             # loader.fetch 转发、SSE/非SSE、错误映射、看门狗
│   ├── errors.mjs            # ApiError + errorResponse() + asApiError() + retryAfterSeconds()
│   ├── catalog.mjs           # 三层目录缓存 + 静态兜底 + fellBack
│   ├── usage.mjs             # 额度/积分/钱包窗口 + 60s/5s 缓存
│   ├── checkin.mjs           # 每日签到/积分自动化 keeper（无 tool 导出）
│   ├── state.mjs             # 跨冷启动落盘状态、uid 分桶、inflight 闸门
│   └── panel-service.mjs     # 仅在需要本机面板服务时加入（可选）
├── scripts/
│   ├── check.mjs             # 发布前自检
│   └── verify-release.mjs    # 七项发布门
└── tests/*.test.mjs          # 契约/运行时/行为/selfcheck
```

### 1.3 装配骨架

```js
import { createRequire } from "node:module"
import { PROVIDER, PROVIDER_NAME, BASE, ICON, SDK, modelsForConfig, modelsForProvider } from "./src/provider.mjs"
import { tokenOf, successOf, failedOf } from "./src/auth.mjs"
import { createClient } from "./src/client.mjs"
import { createRelay } from "./src/relay.mjs"
import { createCatalogReader } from "./src/catalog.mjs"
import { createUsageReader } from "./src/usage.mjs"
import { createCheckinKeeper } from "./src/checkin.mjs"

const VERSION = createRequire(import.meta.url)("./package.json").version

export const FreebuffPlugin = async (input = {}, options = {}) => {
  const fetchImpl = typeof options?.fetch === "function" ? options.fetch : globalThis.fetch
  const logger = (entry) => { try { input?.client?.app?.log?.(entry) } catch {} }
  const client = createClient({ fetchImpl })
  const catalog = createCatalogReader({ fetchImpl, baseURL: BASE, getHeaders: () => ({ "user-agent": `magpie-freebuff/${VERSION}` }) })
  const checkin = createCheckinKeeper({ client, logger })
  const usageReader = createUsageReader({ client, checkin })
  const relayFor = (getAuth) => createRelay({ fetchImpl, getAuth, tokenOf, baseURL: BASE })

  return {
    config: async (cfg) => {
      if (cfg == null || typeof cfg !== "object") return
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= {
        name: PROVIDER_NAME, npm: SDK, api: BASE,
        models: modelsForConfig(), searches: false,
      }
    },
    auth: {
      provider: PROVIDER,
      icon: ICON,
      maxConcurrency: 1,
      methods: [
        // OAuth / api / cookie 的具体选择见 §4
      ],
      async loader(getAuth) {
        const base = { baseURL: BASE, headers: { "user-agent": `magpie-freebuff/${VERSION}` } }
        if (typeof getAuth !== "function") {
          return { ...base, apiKey: "sign-in-required", fetch: () => signInRequired() }
        }
        let auth
        try { auth = await getAuth() } catch (error) {
          return { ...base, apiKey: "account-unreadable", fetch: () => errorResponse(503, "upstream_error", `账号读取失败：${error?.message ?? error}`, { "x-magpie-sign-in": "kept" }) }
        }
        if (!tokenOf(auth)) return { ...base, apiKey: "sign-in-required", fetch: () => signInRequired() }
        checkin.kick(getAuth)
        return { ...base, apiKey: headerSafeToken(auth), fetch: relayFor(getAuth) }
      },
      async usage(getAuth, provider, opts = {}) {
        checkin.kick(getAuth)
        return usageReader.read(await getAuth(), provider, opts)
      },
      // async refresh(auth, provider) { /* 有短期 token 才实现 */ },
      // async checkin(getAuth, provider) { /* 站点有明确签到端点才实现 */ },
      // async action(getAuth, provider, { id, signal }) { /* 需 input.magpie.cardActions === true */ },
    },
    provider: {
      id: PROVIDER,
      async models(provider, ctx = {}) {
        const auth = ctx?.auth
        if (auth && tokenOf(auth)) {
          const live = await catalog.read(tokenOf(auth))
          if (live && Object.keys(live).length) return live
        }
        return modelsForProvider() // 动态形态：顶层 toolcall + fellBack 短缓存
      },
    },
    _internal: { PROVIDER, BASE, VERSION, modelsForConfig, modelsForProvider, tokenOf, successOf, failedOf },
  }
}

function signInRequired() {
  return errorResponse(401, "sign_in_required", "请先登录 Freebuff", { "x-magpie-sign-in": "kept" })
}
```

自检断言（必须有，见 §6）：

```js
const factories = Object.entries(mod).filter(([, v]) => typeof v === "function")
check(factories.length === 1, "入口只导出一个工厂")
const hooks = await factories[0][1]({}, { fetch: globalThis.fetch })
check(hooks.tool === undefined, "禁止 tool 导出")
check(hooks._internal?.toolsOf === undefined, "禁止 _internal.toolsOf")
```

证据：`contract.md:25-27, 29-48`；`templates/production/index.mjs:1-2, 30-31, 64-80, 222-240`；`magpie-freepi/index.mjs:29-54, 54-166`；`magpie-crowllm/index.mjs:24-25, 170-340`。

---

## 2. `config/auth/provider/usage` 最小正确形状

### 2.1 `package.json` 最小字段

```json
{
  "name": "@nircikt/magpie-freebuff",
  "version": "0.1.0",
  "type": "module",
  "main": "./index.mjs",
  "exports": "./index.mjs",
  "engines": { "node": "^22.19.0 || >=24.0.0" },
  "license": "MIT",
  "files": ["index.mjs", "src", "scripts/check.mjs", "tests", "README.md"],
  "magpie": {
    "name": "Freebuff",
    "icon": "data:image/svg+xml;base64,...",
    "providers": { "freebuff": { "id": "freebuff", "name": "Freebuff", "website": "https://TARGET.example" } },
    "maxConcurrency": 1
  },
  "scripts": { "test": "node --test tests/*.test.mjs", "check": "node scripts/check.mjs" }
}
```

- `magpie.name` 是显示名；`auth.provider` / `provider.id` 是凭据 key，一旦上线不可变。
- `maxConcurrency` 默认 1；只有实测上游能承受再调高。
- `registry-entry.json` 不是官方契约；如保留，只作社区发布产物，不能当宿主识别依据。

### 2.2 `config()`：未登录也必须给静态模型

```js
config: async (cfg) => {
  if (cfg == null || typeof cfg !== "object") return
  cfg.provider ??= {}
  cfg.provider[PROVIDER] ??= {
    name: PROVIDER_NAME, npm: SDK, api: BASE,
    models: modelsForConfig(), searches: false,
  }
}
```

用 `??=`，不要覆盖用户配置；静态表为空会导致卡片显示 `0 models`。

### 2.3 模型对象：两种形态、五类布尔、`api.id`、`free`

```js
export const TEXT_ONLY = { text: true, image: false, audio: false, video: false, pdf: false }

export function modelEntry(def, { dynamic = false } = {}) {
  const topToolKey = dynamic ? "toolcall" : "tool_call" // 位置不同，拼写不同
  const upstreamId = def.upstreamId ?? def.id
  return {
    id: def.id,
    name: def.name ?? def.id,
    api: { id: upstreamId, url: def.url ?? BASE, npm: SDK }, // 旧字段 apiId 在 0.1.5560 不识别
    status: "active",
    limit: { context: def.context, output: def.output },
    [topToolKey]: def.toolcall ?? true,
    attachment: def.attachment ?? false,
    free: def.free === true,        // 判据：是否消耗这份订阅额度；不是 rate===0
    ...(def.free ? { cost: { input: 0, output: 0 } } : {}),
    capabilities: {
      reasoning: def.reasoning ?? false,
      attachment: def.attachment ?? false,
      toolcall: def.toolcall ?? true,
      input: { ...TEXT_ONLY, ...(def.inputCaps ?? {}) },  // 五类布尔必须显式
      output: { ...TEXT_ONLY, ...(def.outputCaps ?? {}) },
    },
    modalities: { input: def.inputModalities ?? ["text"], output: ["text"] },
    ...(def.rate ? { rate: def.rate } : {}),
    ...(def.variants ? { variants: def.variants } : {}),
  }
}
```

硬规则：
- `config.models` 顶层写 `tool_call`；`provider.models` 顶层写 `toolcall`；`capabilities` 内恒为 `toolcall`。
- `capabilities.input/output` 五类 `text/image/audio/video/pdf` 都要写布尔；只写 `{text:true}` 会被 models.dev 投票误判。
- `free` 只能来自厂商声明/权益组判定；`rate===0` 不等于 free。
- `limit.context` 用实测值或上游原值，禁止凭印象填小。
- freepi 当前 `provider.mjs:86-87` 同时写 `tool_call` 和 `toolcall`；freebuff 应改用 production 的 `dynamic` 分支二选一，避免掩盖位置写错。

### 2.4 `auth` 最小形状

```js
auth: {
  provider: PROVIDER,
  icon: ICON,
  maxConcurrency: 1,
  refreshLead: Math.min(TOKEN_TTL_MS / 3, 40 * 60_000), // 有短期 token 才声明；guard > lead
  methods: [], // OAuth / api / cookie，见 §4
  loader,      // (getAuth, provider) => { baseURL?, apiKey?, headers?, fetch }
  usage,       // (getAuth, provider, opts) => { plan, user, windows, actions?, signIn? }
  // refresh(auth, provider) => 合并字段
  // checkin(getAuth, provider)
  // action(getAuth, provider, {id, signal})
}
```

凭据顶层字段：

```js
// 静态 API key：无 authorize 时宿主原样存
{ type: "api", key: "sk-...", metadata: { user, savedAt } }

// OAuth / 短期 token：top-level access/refresh，type 最后写
{ ...recordOf(creds), access, refresh: "", expires, accountId, uid, metadata: { ... }, type: "success" }

// Cookie：放 metadata，不放顶层 session（顶层 session 会被宿主丢）
{ type: "api", key: "<opaque>", metadata: { cookieHeader: "a=1; b=2", csrfToken: "...", user } }
```

读取兼容：`tokenOf = key ?? access ?? access.cookie ?? metadata.cookieHeader`；`key` 优先但空串要回退 `access`。

`refresh()` 合并语义：
- 返回值只给变化字段：`{ access, refresh?, expires }`；**绝不带 `type:"success"`**（那是 callback 成功项专用，混进续期写回会被宿主当新账号结构丢弃）。
- `client.auth.set(...)` 是整体替换，必须 `{...old, ...fresh}`。
- 一次性 refresh_token 用 `client.auth.lock({path:{id}}, fn)` 串行；去重 key 用 refresh_token/uid，不用 provider id。
- 网络失败/5xx/200 业务错误信封：保留旧 token，返回 `undefined` 或 `kept`；只有终局码才 `signIn:"expired"`。
- 200 也必须校验业务码与 `access_token`，坏 body 不合并 `undefined/NaN` 进账号。

### 2.5 `usage()` 窗口规则

最小返回：

```js
{
  plan: "free",
  user: "user-id",
  windows: [
    {
      name: "今日额度",
      used: 42.5,                 // 厂商报了才写；有限数
      amount: 425, limit: 1000, unit: "积分",
      display: "575 / 1000 积分",
      resetsAt: "2026-12-17T16:00:00.000Z",
      span: 86400,
    },
    {
      name: "奖励钱包", balance: 120, unit: "积分", display: "120 积分（签到奖励）", aside: true,
    },
  ],
  actions: [],                  // 宿主硬截前 4，且仅 cardActions===true 时声明
  signIn: "kept",               // 403/读不到额度时用；无 signIn + 无 error 才是干净读取
}
```

铁律：
1. 厂商报了 `used` 就必须原样给出；漏报会让耗尽账号排到队首（256 次错排里 255 次源于此），`used>=98` 视为 spent 排最后。
2. 厂商确实没报额度则省略 `used`（宿主转 null，路由不读），改用 `display`/`aside`/`balance`；**绝不填 0**（0 = 已用尽）。
3. 多钱包 bonus/premium/USD 只给 `balance`，不参与路由；恒 0 钱包隐藏（>0 才显示）；`visible_allowance:false` 只改 display，`used` 仍参与路由。
4. 成功缓存 60s，失败仅 5s；console/billing 双路径按账号 `who` 做 inflight 去重，搭车方取消不得写 `failedAt`。
5. 403/读不到额度 → `signIn:"kept"` 或 `X-Magpie-Sign-In: kept`；429/5xx 原样透传让用户换号/重试；只有 key 鉴权端点终局 401 才 expired。
6. `actions` 最多声明 4 个可达按钮；超出静默丢成死按钮。

可用骨架：

```js
function windowOf({ name, used, balance, amount, limit, unit, display, resetsAt, aside }) {
  return {
    name,
    ...(Number.isFinite(used) ? { used } : {}),
    ...(Number.isFinite(balance) ? { balance } : {}),
    ...(Number.isFinite(amount) ? { amount } : {}),
    ...(Number.isFinite(limit) ? { limit } : {}),
    ...(unit ? { unit } : {}),
    ...(display ? { display } : {}),
    ...(resetsAt ? { resetsAt } : {}),
    ...(aside ? { aside: true } : {}),
  }
}
```

证据：`contract.md:126-142, 231-232, 273-288, 314-328`；`templates/production/index.mjs:171-212`；`magpie-freepi/src/usage.mjs:31-120, 163-191`；`magpie-crowllm/src/usage.mjs:45-98`。

---

## 3. `loader.fetch` 转发模板

### 3.1 入口与 base/headers

base 优先级：`loader.baseURL` → model `api.url` → provider `api` → SDK 默认。freebuff 由 `config` 固定 `api: BASE`，`loader` 固定 `baseURL: BASE`。

头覆盖顺序：apiKey 生成的头 → `loader.headers` → 网关头 → `chat.headers` 钩子（最后）。不要 import node-fetch；用 `options.fetch || globalThis.fetch`。

### 3.2 骨架

```js
const TTFB_MS = 25_000
const STREAM_IDLE_MS = 120_000
const BODY_MS = 30_000
const BINARY_CT = /(image|audio|video|octet-stream)/i
const SUCCESS_CODES = new Set(["0", "200", "ok", "success", "okay"])

function stripHopHeaders(headers) {
  headers.delete("content-encoding")
  headers.delete("content-length")
  headers.delete("transfer-encoding")
  return headers
}

function retryAfterSeconds(value, fallback = 60) {
  const s = String(value ?? "").trim()
  if (/^\d+$/.test(s)) return Math.min(86400, Math.max(1, Number(s)))
  const t = Date.parse(s)
  if (Number.isFinite(t)) return Math.min(86400, Math.max(1, Math.ceil((t - Date.now()) / 1000)))
  return fallback
}

async function boundedText(res, ms = BODY_MS) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(new Error("body timeout")), ms)
  try {
    const text = await res.text() // 生产实现用 reader + idle 看门狗，见 3.4
    return text
  } finally { clearTimeout(timer) }
}

function repack(res, text, status = res.status) {
  const headers = stripHopHeaders(new Headers(res.headers))
  return new Response(text, { status, statusText: res.statusText, headers })
}

export function createRelay({ fetchImpl, getAuth, tokenOf, baseURL, getHeaders = () => ({}) }) {
  async function rawFetch(url, init) {
    const ctrl = new AbortController()
    const outer = init?.signal
    const onOuter = () => ctrl.abort(outer?.reason)
    if (outer?.aborted) ctrl.abort(outer.reason)
    else if (outer) outer.addEventListener("abort", onOuter, { once: true })
    const timer = setTimeout(() => ctrl.abort(new Error("upstream TTFB timeout")), TTFB_MS)
    const abortPromise = new Promise((_, reject) => {
      ctrl.signal.addEventListener("abort", () => reject(ctrl.signal.reason ?? new Error("aborted")), { once: true })
    })
    try {
      return await Promise.race([fetchImpl(url, { ...init, signal: ctrl.signal }), abortPromise])
    } finally {
      clearTimeout(timer)
      if (outer) outer.removeEventListener("abort", onOuter)
    }
  }

  return async function relay(input, init) {
    try {
      // W2：string/URL/Request 统一 new Request(input, init)；不能 instanceof Request 短路
      let request
      try { request = new Request(input, init) } catch {
        return errorResponse(400, "invalid_request", "请求无法构造")
      }
      if (request.signal?.aborted) return errorResponse(499, "request_cancelled", "请求已取消")

      const auth = await getAuth()
      const token = tokenOf(auth)
      if (!token) return errorResponse(401, "sign_in_required", "请先登录 Freebuff", { "x-magpie-sign-in": "kept" })

      const url = new URL(request.url)
      const method = request.method
      const headers = new Headers(request.headers)
      for (const [k, v] of Object.entries(getHeaders())) headers.set(k, v)
      headers.set("authorization", `Bearer ${token}`)
      const body = method === "GET" || method === "HEAD" ? undefined : await request.text()
      const outbound = { method, headers, body, signal: request.signal }

      let res
      try {
        res = await rawFetch(url, outbound)
      } catch (error) {
        // 只读 GET 的连接层错误最多重试一次；POST/超时/取消绝不重试（双倍计费）
        const isGet = method === "GET"
        const aborted = request.signal?.aborted || /abort|timeout/i.test(String(error?.message ?? error))
        if (!isGet || aborted) throw error
        await new Promise((r) => setTimeout(r, 250))
        res = await rawFetch(url, outbound)
      }

      if (!res.ok) {
        const text = await boundedText(res)
        let payload
        try { payload = JSON.parse(text) } catch { payload = { message: text } }
        const err = asApiError(res.status, payload, { retryAfter: retryAfterSeconds(res.headers.get("retry-after")) })
        return errorResponseOf(err)
      }

      const ct = (res.headers.get("content-type") ?? "").toLowerCase()
      if (ct.includes("text/event-stream")) return streamWithWatchdog(res, request.signal)
      if (BINARY_CT.test(ct)) return res
      const text = await boundedText(res)
      let payload
      try { payload = JSON.parse(text) } catch { return repack(res, text) }
      const code = payload?.code ?? payload?.error_code ?? payload?.error?.code
      const bad = (code !== undefined && !SUCCESS_CODES.has(String(code).toLowerCase())) ||
        (payload?.error && typeof payload.error === "object" && !!(payload.error.message || payload.error.code)) ||
        payload?.success === false
      if (bad) return errorResponseOf(asApiError(res.status, payload, { retryAfter: retryAfterSeconds(res.headers.get("retry-after")) }))
      return repack(res, text) // 200 非 SSE 重包也必须删压缩头
    } catch (error) {
      const msg = String(error?.message ?? error)
      const status = /abort/i.test(error?.name ?? "") ? 499 : 502
      return errorResponse(status, status === 499 ? "request_cancelled" : "upstream_error", msg,
        { "x-magpie-sign-in": "kept" })
    }
  }
}
```

`streamWithWatchdog(res, signal)` 要点：
- 按响应 `content-type` 判断 SSE，不看请求 `stream:true`；stream 请求收到 200 JSON 错误信封必须归一成真实错误码。
- 只认真实 `data:` chunk 续期；`: ping` / keepalive 不续期。
- 改写流式 body 时删 `content-length` / `content-encoding` / `transfer-encoding`。
- 外层 cancel 立即 `reader.cancel().catch(() => {})` 并 `controller.error(new Error("aborted"))`，早退不泄漏。
- 看门狗 interval 必须 `unref()` 或在 cleanup 清掉；Node 22 测试里给等待超时的用例挂 ref'd 锚点，避免 `cancelledByParent` 假红。

### 3.3 错误分层

| 场景 | 返回 | 说明 |
|---|---|---|
| `input` 非法 / body 非 JSON | 400 `invalid_request` | 不裸抛 TypeError |
| 已 abort / 用户取消 | 499 `request_cancelled` | 零上游、不算失败 |
| 未登录 / `getAuth` null | 401 `sign_in_required` + `x-magpie-sign-in: kept` | 不毒化账号 |
| `getAuth` 抛错 / 存储抖动 | 503 + `kept` | 不是 key 吊销 |
| 真 key 鉴权终局 401 | 401 + `signIn:"expired"` | 只认真码，不用泛化正则 |
| 403 模型/套餐无权 | 403/404 + `kept` | 只搁置该模型；账号级能力 403 可转 429 + Retry-After 1 短 rest |
| 429 限流/额度 | 原状态 + `retry-after` | 文案含 credit+broke 词时让网关 fail-fast；头仍必带 |
| 5xx / 上游 RST | 503/502 + `kept` | 429/5xx 原样透传让宿主换号 |
| 等待首字/body 超时 | 504 或 503 + `kept` | 真正 abort 底层 fetch |
| 200 + 错误信封 | 业务码映射真实状态 | 禁止吞成 200 正文造成 `provider test` 假 ✓ |

`loader.fetch` 必须最外层 `try/catch`：上游 RST 在 Bun 里是 promise reject，冒到宿主会导致整个 plugin host 退出。模块级 `debugLog` 供冷路径调用，日志绝不打 token。

证据：`contract.md:336-404, 612-640`；`templates/production/src/relay.mjs:24-198`；`magpie-freepi/src/relay.mjs:37-49, 64-92, 194, 236-544`；`magpie-crowllm/src/relay.mjs:112-196, 377-583`。

---

## 4. 登录方式建议与凭据形状

### 4.1 选择矩阵

| 站点提供 | 首选 | 理由 | 注意 |
|---|---|---|---|
| 标准 OAuth / 设备码 | `type:"oauth"` + `authorize()` 秒回 + `callback()` 轮询 | 宿主能调度 `auth.refresh`；短期 token 可续期 | loopback 只绑 `127.0.0.1`；state 一次性消费；`method:"auto"`；long-lived refresh 按形状分类，不按字段名信任 |
| API key / sk- | `type:"api"` 无 authorize | 简单、卡片可移除、无续期 | 静态 key 不声明 refreshLead；有 prompts 的 api 登录必须提供 `password` prompt |
| 浏览器会话 Cookie | `type:"api"` 存 opaque key + `metadata.cookieHeader` | 仅当无 OAuth/API key | 不要存顶层 `session`；逐个 `/me` 验证归属；401/200 信封共用 `isAuthCode()`；Set-Cookie 只在 2xx 成功信封吸收 |
| 混合 | methods 数组多项 | freepi 设备码 + 粘贴 token；crowllm sk-key + console token + refresh cookie 都是可复用范例 | 所有成功项都走顶层字段，`type:"success"` 最后写 |

`authorize()` 秒回；网络等待放 `callback()`，否则登录 UI 死锁。多步问答用 `prompts` / `ask()`，不要阻塞 authorize。

### 4.2 成功项构造（BUG #3）

```js
function successOf(record, extra = {}) {
  return { ...record, ...extra, type: "success" } // type 最后写
}

// OAuth/token 示例
successOf({ access: token, refresh: "", expires: Date.now() + ttl, accountId, uid }, { metadata: { user } })

// API key 示例（无 authorize 时宿主原样存 {type:"api", key}）
successOf({ key: "sk-..." }, { metadata: { user, savedAt: new Date().toISOString() } })
```

`keptAs()` 只认顶层 `key` / `refresh` / 字符串 `access`；把 key 塞进 `{auth:{key}}` 会 `gave nothing to keep`。`accountId` 是显示名，`uid` 是身份（合并去重）。

### 4.3 refresh 合并语义

```js
async refresh(auth, provider) {
  if (!auth?.refresh) return
  return withAccountLock(input.client, `${PROVIDER}#${auth.uid ?? auth.accountId}`, async (stored) => {
    if (stored?.refresh && stored.refresh !== auth.refresh) return stored // CAS
    return dedupeByToken(auth.refresh, async () => {
      const res = await fetchImpl(`${BASE}/oauth/token`, { method: "POST", /* UA/body */ })
      const fresh = await res.json().catch(() => ({}))
      if (isTerminalExpiry(fresh.code ?? fresh.error, res.status)) {
        const err = new Error("会话已过期，请重新登录")
        err.signIn = "expired"
        throw err
      }
      if (!fresh?.access_token) return // 200 坏信封不合并
      return {
        access: fresh.access_token,
        ...(fresh.refresh_token ? { refresh: fresh.refresh_token } : {}),
        ...(Number.isFinite(fresh.expires_in) ? { expires: Date.now() + fresh.expires_in * 1000 } : {}),
      }
    })
  })
}
```

`refreshLead` 取 TTL 的 1/4 并 clamp（如 `min(TTL/3, 40min)`）；另有 guard 时断言 `guard > lead`。终局码被拒但本地 JWT 未过期 → `kept` + `metadata.lastRefreshError.code`；真过期才 expired。

### 4.4 未登录 loader：401 + signIn kept

```js
function signInRequired() {
  return errorResponse(401, "sign_in_required", "请先登录 Freebuff", {
    "x-magpie-sign-in": "kept", // 空登录态不是 key 吊销；别把有效账号标死
  })
}

async loader(getAuth) {
  const base = { baseURL: BASE, headers: { "user-agent": USER_AGENT } }
  if (typeof getAuth !== "function") return { ...base, apiKey: "sign-in-required", fetch: () => signInRequired() }
  let auth
  try { auth = await getAuth() } catch (error) {
    return { ...base, apiKey: "account-unreadable", fetch: () => errorResponse(503, "upstream_error", `账号读取失败：${error?.message ?? error}`, { "x-magpie-sign-in": "kept" }) }
  }
  if (!tokenOf(auth)) return { ...base, apiKey: "sign-in-required", fetch: () => signInRequired() }
  return { ...base, apiKey: headerSafeToken(auth), fetch: relayFor(getAuth) }
}
```

`kept` 用于空登录态/会话端点错误/存储抖动；只有带 Bearer 的 key 鉴权端点返回终局 401 且业务码命中 `invalid_token/invalid_grant` 等，才 `signIn:"expired"`。生产模板 `index.mjs:112-119` 用的是 expired；freebuff 按本任务采用 kept，必须在测试中锁死，防止后续误改。

证据：`contract.md:108-124, 157-166, 199-229`；`templates/production/index.mjs:124-169`；`magpie-freepi/src/auth.mjs:4-5, 185-202`；`magpie-crowllm/src/auth.mjs:4-27, 60-71`。

---

## 5. 无 `tool` 导出时的签到/积分自动化落点

### 5.1 四个可用落点

1. **生命周期启动（推荐主路径）**
   - 在工厂 / `auth.loader` / `provider.models` 里调用 keeper 的 `kick(getAuth)`；keeper 自己起 `setInterval` + 短延迟首轮，`timer.unref()`。
   - 按 `uid` 分桶，落盘 `signedDate`，跨冷启动不重复；失败按 interval 重试；与对话共用 `globalThis` inflight 闸门，检查与登记之间无 await。
   - freepi `src/checkin.mjs:64-199` 是可直接移植的 keeper 模式：每天 UTC 一次、免费模型最小请求、读 body 判定真实回答（不是只看 200）、`firstDelayMs=10s` 补首轮。
   - 积分/看广告保活可参考 `src/ads.mjs`：按账号 LRU、turnId 去重、广告 slot inflight 合并。

2. **`usage()` 内节流（推荐与 1 配合）**
   - 宿主会周期性读额度卡片；在 `usage()` 里 `checkin.kick(getAuth)`，但真正执行由 keeper 的 TTL/日切/inflight 决定，不在 usage 内无脑打上游。
   - 成功缓存 60s、失败 5s；双路径（console + billing）按 `who` inflight 去重；`refresh:true` 强制回源；写操作成功后失效。
   - 签到结果只进 `usage.windows` / `auth.checkin` 的显示，不通过 tool 暴露。

3. **panel 本机服务（需要用户手动触发时）**
   - 在 provider 卡片放一个入口：`magpie.panels:[{slot:"provider", file:"./ui/freebuff.html", title:"每日奖励"}]`。
   - 用户点击后 iframe `location.replace(http://localhost:<port>/)` 到插件自托管 loopback 服务，由服务端调用同包 keeper / `auth.action`；仍不注册 `tool`。
   - 非幂等写（领取/兑换/签到提交）必须先落盘 claim（`wx` + fsync）、无 TTL 解锁；写结果未知标 `ambiguous` + `do_not_retry`，不要引导用户重载重放。
   - 刷新卡片不等于刷新签到；`host_refresh:"notified"` 不代表新读数。

4. **hooks / gateway（观测和派生任务）**
   - `magpie.hooks`（Bun 异步）可 `onRequest/onResponse/onSignIn`，能 I/O 但不能拒绝请求；适合用量观测、状态落盘、触发“之后再说”的轻量派生任务。
   - `magpie.gateway.onUsage(row, options)` 请求后记录 provider/账号/模型/token/状态，250ms 预算，请求不等它；适合喂自动化节流账本。
   - 非幂等写不要放在 hooks 里裸跑；必须有前置 claim + 幂等键。需要宿主调用的活动入口优先 `auth.checkin` / `auth.action`。

### 5.2 panel / files / bridge 必须核对的字段

| 面 | 字段 / 形状 | 核对动作 |
|---|---|---|
| `magpie.panels` | `[{slot:"provider"|"settings", file, title?, titles?}]`，≤8 | provider slot 在 0.1.5560/Windows 实测可用，但每个宿主版本重验真实 GUI；复杂整页用 settings slot |
| `magpie.page` | `{title,file,icon?,titles?,service:{port,option},replaces?}` | 官方 page 形态；`service.option` 注入 `options.port`，端口单一真源；`server()` 必须 await 到监听 |
| `magpie.permissions` | 如 `["usage:summary","providers:list"]` | page 读宿主数据的白名单；不要越权读账号密钥 |
| `magpie.files` | `contract.md` 未列为 provider 插件契约；`package.json.files` 只是 npm 打包白名单 | 若某版本宿主真提供 files 能力，先从 hello/bridge 实测字段名再写；本任务不依赖 |
| bridge | `_magpie/bridge.js`；`window.magpie.{ready,read,options.get/set,theme,service,visible}`；`parent.postMessage({magpie:1,id,method,params},"*")` | provider panel hello 的 `service()` 在 0.1.5560 源码注记中“不带地址”，不要硬依赖；`ready` 是属性还是方法按目标版本实测 |
| context | `magpie.context?.provider?.id` 可能是 `<id>-plugin` | UI guard 接受 `freebuff` 与 `freebuff-plugin`；服务端仍按 `freebuff` 查凭据 |
| options | `await magpie.options.get()` / `options.set()` | `options.set` 是整份替换；读时整份存、只在 submit 写一次；`magpie.options` 不是运行时默认值 |
| bridge → 服务页 | 点击后 `location.replace`；不 `history.back`；高度 `postMessage({magpie:1,method:"size",params:{height}})` | 沙箱 iframe 的 `connect-src 'none'` 使 bridge 页不能 fetch；导航后 sandbox 仍生效，服务页 fetch 是 CORS |
| 本机服务闸 | Host 白名单（`127.0.0.1:port` / `localhost:port`，必要时 `[::1]`）；Origin 允许缺失/`"null"`/回环；`OPTIONS` 在 token 闸前；64hex `x-ui-token`；`/health` 三要素 `service/version/storeIdentity` | 缺失 Origin 时 CORS 回显用 `origin || "null"` + `Vary: Origin`；只有 `listen` 成功才授予 owned；切 spec 后查监听/health/装机版本三一致 |

无 tool 的 cardActions 示例：

```js
usageReader = createUsageReader({
  client,
  actionsEnabled: input?.magpie?.cardActions === true,
})

// usage.mjs
...(actionsEnabled ? {
  actions: [
    { id: "claim_today", label: "领取今日奖励", confirm: "确认领取今日奖励？" },
    { id: "open_rewards", label: "打开奖励页" },
  ],
} : {})

async action(getAuth, provider, { id, signal } = {}) {
  if (id === "open_rewards") return { url: "https://TARGET.example/rewards" }
  if (id === "claim_today") return runner.claimToday({ getAuth, signal }) // 幂等 claim，无 tool
}
```

证据：`contract.md:503-528`；`panel-service.md:7-80, 145, 198, 228, 321, 335`；`magpie-crowllm/index.mjs:278-310`；`magpie-crowllm/src/usage.mjs:290-310`；`magpie-freepi/src/checkin.mjs:1-199`；`magpie-freepi/src/ads.mjs:42-180`。

---

## 6. 测试与自检清单

### 6.1 具体命令

在 `D:\DSH NEXT\Harness\workspace\default-workspace\magpie-freebuff` 下执行：

```powershell
# 版本与环境
magpie --version
magpie status
# 期望：0.1.6157 或已按 §0 复核过更高版本的漂移

# 单元测试（用显式文件列表，不传目录）
node --test tests/*.test.mjs

# 发布前自检（动态 import 真源码 + 行为断言 + 源码扫描）
node scripts/check.mjs

# 发布门：七项全绿才宣称“已发布/已装机”
node scripts/verify-release.mjs . v0.1.0 "github:nircikt/magpie-freebuff#<pushed_sha>"

# 装机/重载（provider id 不变）
magpie plugin rm github:nircikt/magpie-freebuff#<old_sha>
magpie plugin add github:nircikt/magpie-freebuff#<pushed_sha>
magpie provider on freebuff
magpie provider test freebuff
magpie quota freebuff

# 真网关 SSE（不要用 Invoke-RestMethod）
curl.exe -sS -N http://127.0.0.1:3425/v1/chat/completions `
  -H "Authorization: Bearer <GATEWAY_KEY>" `
  -H "Content-Type: application/json" `
  -d '{"model":"freebuff/<model>","stream":true,"messages":[{"role":"user","content":"ping"}]}'
```

发布动作：

```powershell
# 核验 SHA 真是远端 pushed commit
gh api repos/nircikt/magpie-freebuff/commits/<sha> --jq .sha

# 推不上去时按本机实测用代理 + schannel + HTTP/1.1
git -c http.proxy=http://127.0.0.1:7897 -c http.sslBackend=schannel -c http.version=HTTP/1.1 push origin main

# Release 必须是 annotated tag + 非 draft Release
git tag -a v0.1.0 -m "v0.1.0"
gh release create v0.1.0 --title "v0.1.0" --notes-file CHANGELOG.md
```

### 6.2 必测用例

- [ ] 入口 `Object.values(mod).filter(v => typeof v === "function").length === 1`。
- [ ] `plugin.tool === undefined`、`plugin._internal?.toolsOf === undefined`、`src/tools.mjs` 不存在；模型 `capabilities.toolcall` 仍为布尔。
- [ ] `config({})` 后静态模型非空；动态 `provider.models` 未登录回退非空且用 `toolcall`；静态用 `tool_call`；无 `apiId`。
- [ ] 每个模型五类 input/output 布尔齐全；`free` 是厂商声明布尔，不由 `rate===0` 反推；`api.id` 存在。
- [ ] 未登录 loader：401 + `sign_in_required` + `x-magpie-sign-in: kept`；`getAuth` 抛错：503 + kept；终局 key 401：expired。
- [ ] `successOf` 顶层 `key/access`；`type` 最后写；refresh 返回值不含 `type:"success"`；refresh 200 坏 body 返回 undefined。
- [ ] usage：厂商报 used 时原样给；没报时省略 used 而非 0；钱包只给 balance；恒 0 隐藏；403 kept；60s/5s 缓存。
- [ ] 429 恒带 `retry-after`；数字串/日期串/缺失/0/负/非法串解析有界；credit+broke 文案 fail-fast。
- [ ] stream:true 收到 200 JSON 错误信封 → 真实错误码，不当 SSE 透传；SSE 三态 + 只有 data 帧续期；早退 cancel。
- [ ] 任何读 body 后重建 Response 的路径都删 `content-encoding` / `content-length` / `transfer-encoding`。
- [ ] `new Request(input, init)` + 已 abort signal → 499 且上游 0 次；GET 连接错误恰好重试一次；POST 连接错误绝不重试。
- [ ] `fetchImpl` 直接 reject / 首包读取抛错 / 响应头读取抛错三条冷路径都返回 Response，宿主不退出。
- [ ] 签到：按 uid 分桶、日切去重、200 错误信封不算成功、取消不吞成 done/claimed、与对话共用 inflight。
- [ ] 源码扫描：无本机绝对路径、无疑似 token/JWT、无 U+FFFD/控制字符；`files` 白名单含 tests 与 scripts/check.mjs，不含 verify-release.mjs。
- [ ] Node 22 跑一遍（Node 24 全绿不等于 CI 绿）；等待 unref 计时器的用例带 ref'd 锚点，`cancelled 0`。
- [ ] 网关 SSE 真流：从 `[DONE]` 前能看到正文；`provider test` 假 ✗ 时以网关 SSE 为准（思考型模型 3–5s CLI 预算可能不够）。
- [ ] `provider on` / `quota refresh` / `plugin off/on` 之后都再 `provider on freebuff`，并验证 provider 未 off（陷阱 #6）。

### 6.3 `scripts/check.mjs` 与 `scripts/verify-release.mjs`

`check.mjs` 至少做五件事：
1. manifest/icon/provider id/version/files 白名单；
2. 动态 import 真调用工厂，断言单导出、无 tool、config/auth/provider 形状；
3. 行为断言（stub fetch）覆盖 POST 不重试、GET 一次重试、200 JSON 错误信封、refresh 坏 body、usage 超时、未登录 401 kept、压缩头、Request abort、Retry-After；
4. 全源码扫本机路径/真 token/U+FFFD/控制字符；
5. 退出码：全过 0，任一失败 1。

`verify-release.mjs` 七项门（exit 0 才写进报告）：
1. 工作树干净；
2. HEAD == tag commit；
3. `package.json.version` == tag 去 `v`；
4. GitHub Release 存在且非 draft；
5. 远端 tag commit == 本地 HEAD（annotated tag 要解引用 `^{}` / tags API）；
6. magpie 注册且插件 on、每个声明 provider 都 switched on；
7. 装机 spec 解析到该版本（本地路径读 package.json / github spec 校验 `#sha` 与安装目录版本）。

证据：`templates/production/scripts/check.mjs:1-254`、`templates/production/scripts/verify-release.mjs:1-125`、`magpie-crowllm/scripts/check.mjs:47-135`、`magpie-freepi/scripts/check.mjs:75-121`、`contract.md:75-125`。

---

## 7. 从 freepi / crowllm 可复用的文件清单与需删除的 MCP/tool 部分

### 7.1 可直接复用（改名改常量后）

| 来源 | 文件 | 复用价值 | 适配点 |
|---|---|---|---|
| production 模板 | `index.mjs`, `package.json`, `src/{provider,auth,catalog,relay,errors}.mjs`, `scripts/check.mjs`, `scripts/verify-release.mjs`, `tests/*.test.mjs` | 最稳的骨架与自检门 | 删除注释里的 tool 钩子示例；把 `??=` 静态表、五类布尔、单导出/无 tool 断言保留 |
| freepi | `index.mjs` | OAuth 设备码 + 粘贴 token 双登录；loader/usage/models 里 kick 自动化 | provider id 改 `freebuff`；未登录 401 改 kept；去掉 `opened` 依赖（未证实字段） |
| freepi | `src/auth.mjs` | `tokenOf`、`jwtPayload/uidOf/sessionIdOf`、设备码轮询、成功项顶层 access/uid/metadata | 登录方式按站点协议替换；成功项 `type` 最后写 |
| freepi | `src/client.mjs`, `src/relay.mjs`, `src/errors.mjs` | 统一 HTTP 出口、SSE 看门狗、429/body retry-after、业务码归一、压缩头处理 | baseURL/UA/业务码表按 freebuff 上游改；`tools` 文案仅出现在 message part 时保留 |
| freepi | `src/catalog.mjs`, `src/provider.mjs` | 三层目录缓存、静态兜底、模型元数据 | 不要照搬同时写 `tool_call` + `toolcall`；改用 production 的 `dynamic` 二选一 |
| freepi | `src/checkin.mjs`, `src/ads.mjs`, `src/state.mjs` | 无 tool 的每日活跃/积分保活、uid 分桶、落盘去重、inflight 闸门 | 站点协议不同则只复用 keeper 框架；非幂等写加前置 claim |
| freepi | `src/usage.mjs` | 多窗口 balance-only、streak、bonus/premium/USD、5s 负缓存 | 保留 used 两条铁律；403 kept；actions ≤4 且需 cardActions |
| freepi | `tests/{usage,relay,checkin,catalog,auth,mount,ads}.test.mjs`, `scripts/check.mjs` | 行为级回归 | 改 provider id/域名/token 形状；加无 tool 断言 |
| crowllm | `index.mjs` | **纯 provider 无 tool 的入口范例**：config/auth/usage/checkin/action/provider 并列；`maxConcurrency` 实测可调 | 保留 `action` 的 cardActions 闸门；不要引入 tool |
| crowllm | `src/{auth,catalog,console,session,credstore,usage,relay,checkin,errors,provider}.mjs` | API key + console token + refresh cookie 三形状；控制台会话 LRU；按凭据指纹隔离；额度/活动自动化 | 按 freebuff 站点裁剪；cookie 存 metadata；200 信封认证失败共用码表 |
| crowllm | `scripts/check.mjs`, `tests/runtime.test.mjs` | 已有“no tool surface”断言与 MCP 精简回归 | 直接移植并把 provider id 改 freebuff |
| crowllm | `docs/protocol-coverage.md`, `CHANGELOG.md` | 记录“哪些端点覆盖/哪些已删”的写法 | 历史里出现 tools 字样是记录，不是代码导出；freebuff 文档写清当前无 tool |

### 7.2 必须删除 / 不得引入

- `tool:` 钩子：`tool: { status: {...}, quota: {...}, ... }` 整块删除。
- `_internal.toolsOf` / `_internal.tools` / 任何 `tools` 工厂：删除。
- `src/tools.mjs`、`tests/tools.test.mjs`、`tests/*tool*.test.mjs`：不复制。
- `package.json` 的 `exports["./tools"]` / `exports["./mcp"]` / `magpie.tools` 子入口：不写。
- 文档里的 `/mcp/magpie/tools`、host prefix 逻辑、`55s tool timeout` 讲解：作为历史可保留在 CHANGELOG，但不能出现在实现路径。
- `scripts/check.mjs` 中旧的“tool names legal”断言：改成“no tool surface”。

### 7.3 不能误删的“tool 字样”

- 模型能力：`capabilities.toolcall`、`tool_call`（静态）/`toolcall`（动态）。
- 请求体：`tools`、`tool_choice`、`tool_calls`、`finish_reason:"tool_calls"` 的协议字段；crowllm relay 注释明确并行 tool call 需要稳定 id，否则宿主会把多个调用折叠成一个。
- freepi relay 注释里的 `assistant/tool` message part：是历史消息片段，不是插件 tool 注册。
- `auth.action` / `auth.checkin` / `magpie.panels`：这些是 provider 卡片与宿主钩子，不是 MCP tool 导出，freebuff 可以使用。

证据：`magpie-crowllm/index.mjs:1-9`（声明 0.4.0 起不再注册 tool）、`magpie-crowllm/README.md:118-119`、`magpie-crowllm/docs/protocol-coverage.md:53-54`、`magpie-crowllm/CHANGELOG.md:5-20`、`magpie-crowllm/scripts/check.mjs:91-94`、`magpie-crowllm/tests/runtime.test.mjs:292-294`、`magpie-freepi/index.mjs:73-117`（双登录）、`magpie-freepi/src/checkin.mjs:64-199`。

---

## 附：本次审计证据清单

- 本机探针：`magpie 0.1.6157`；gateway `127.0.0.1:3425`。
- `D:\DSH NEXT\Harness\dsh-home\skills\magpie-plugin\references\contract.md`
- `D:\DSH NEXT\Harness\dsh-home\skills\magpie-plugin\templates\production\**`
- `D:\DSH NEXT\Harness\dsh-home\plugin-src\magpie-freepi\**`（package v0.2.8）
- `D:\DSH NEXT\Harness\dsh-home\plugin-src\magpie-crowllm\**`（package v0.4.0，无 tool 面）

本文件是模式报告，不含任何真实 token/cookie；实现时所有 `TARGET` / `<sha>` / `<GATEWAY_KEY>` 按实际发布填。
