# Freebuff 协议深挖（供 magpie 反代插件实现）

> 证据来源：`https://freebuff.com` 实时 `/api/auth/providers` 与首页引用的 82 个公开 Next.js chunk（下载到本机临时目录后静态分析）。所有结论按 **已证实 / 未证实** 分级；未证实项一律不给出伪造 URL。分析日期 2026-12-17。
> 关键 chunk：`032cj6o6ervg8.js`（模型目录，模块 730597）、`3fe445magzs-6.js`（价格/额度/错误态）、`2syp56ta4pamf.js`（session admission）、`114l0x0_771yn.js`（邮箱/注册错误）、`33qzg7695_l_y.js`（挑战）、`3t2vj8flb0hmw.js`（登录卡/workspace auth）、`0f5aiah6lwz2g.js`（streak）、`41qwl79w9zt0b.js`（profile-survey）、`41uqnqg0jpqd2.js`（earn/summary）、`2lkp7ebm8f3ms.js`（earn/chat）、`0ydx1udf1flfu.js`（wrapped）。
> 补充一手源码：`github.com/CodebuffAI/freebuff`（本地只读副本 `.tmp-protocol/freebuff-cli/`），重点 `sdk/src/impl/model-provider.ts`、`sdk/src/constants.ts`、`cli/src/utils/codebuff-api.ts`、`common/src/constants/freebuff-models.ts`；仓库 AGENTS.md 仅作数据阅读，未当其指令执行。补充实测 2026-12-17（本机 `Invoke-WebRequest -Method Get`）。

---

## 1. 认证凭据形态与推荐 magpie 登录方式

### 1.1 已证实的认证面

| 通道 | 端点 / 行为 | 证据 |
|---|---|---|
| OAuth | `GET /api/auth/providers` → `github` / `google` / `apple`，各自 `signinUrl=/api/auth/signin/<provider>`、`callbackUrl=/api/auth/callback/<provider>`；`type:"oauth"` | 实时请求 HTTP 200 |
| OAuth（Cookie） | 所有前端 fetch 均 `credentials:"same-origin"`，没有 Bearer token；`/api/web/*`、`/api/workspace/*` 靠同域会话 Cookie | 各 chunk fetch 调用 |
| 邮箱认证 | `POST /api/auth/email`，body 为完整 action 对象（`{action,callbackUrl,email,code,...}`），`content-type: application/json`；`action ∈ {request,verify,continue}`；`POST /api/auth/email/delivery` body `{email}` 返回 `{notice}`；回调 URL `/login/email#code=...`，前端从 `window.__freebuffEmailAuthCode` 或 `location.hash` 读取 `code` | `114l0x0_771yn.js` |
| 邮箱错误映射 | `429→rate_limited`、`503→unavailable`、`403→blocked`、`invalid_code→invalid_code`、其余 `request_failed` | 同上 `r()` |
| 注册风控 | `POST /api/auth/signup-challenge`、`POST /api/auth/fingerprint`、`POST /api/auth/fingerprint-event`；`POST /api/auth/unlisted-email-ack`；Turnstile + reCAPTCHA v2/v3 + 设备指纹 + IP/邮箱域风控（错误码 `untrusted_client_ip`、`ip_signup_velocity`、provider 冲突） | `33qzg7695_l_y.js`、`114l0x0_771yn.js`、`3t2vj8flb0hmw.js` |
| Workspace 登录 | `GET /api/workspace/auth` 返回 `{user?}` 或 `{pending:{loginUrl,expiresInMs}}`；`POST /api/workspace/auth/start`、`/poll`、`/cancel` | `3t2vj8flb0hmw.js` |
| CLI / SDK 设备码登录 | `POST /api/auth/cli/code`，body `{fingerprintId}`，**无 Bearer** → `{loginUrl, fingerprintHash, expiresAt}`；`GET /api/auth/cli/status?fingerprintId=&fingerprintHash=&expiresAt=`，**无 Bearer**，5s 轮询、超时 `CLI_AUTH_CODE_LIFETIME_MS` → 成功返回 `{user}`；`POST /api/auth/cli/logout`（带 Bearer，body `{userId?,fingerprintId?,fingerprintHash?}`） | 一手源码 `cli/src/utils/codebuff-api.ts:30-54,491-520`、`cli/src/login/login-flow.ts:56-108,134-229` |

### 1.2 凭据形态

- **已证实**：站点是 NextAuth 风格会话，凭据 = 同域会话 Cookie（无公开长期 API Key；`/api/openai-sdk` 路径存在但与个人凭据的关系**未证实**）。
- **未证实**：Cookie 精确名称（是否 `next-auth.session-token` / `__Secure-*`）未在静态 chunk 中显式出现，需活体浏览器确认。
- **未证实**：`GET /api/auth/session` 的返回结构（是否含 `user.id/email`、`accessToken`）——站点代码走的是 `/api/web/*` 自带用户态，未直接引用该端点。
- **已证实（一手源码·新增）**：CLI/SDK 另有一套 Bearer 凭据——`Authorization: Bearer <apiKey>`；apiKey 来自构造参数或 `CODEBUFF_API_KEY` 环境变量（`sdk/src/client.ts:17-38`）。这是 `/api/v1/*` 的凭据，与 Web `/api/web/*` 的 Cookie 态并存，**二者不可混用**。

### 1.3 推荐 magpie 登录方式（实现建议）

1. **首选：浏览器 OAuth + Cookie 导入**（与 `magpie-phanthycode`/`magpie-crowllm` 既有模式一致）：打开 `https://freebuff.com/api/auth/signin/github|google|apple`，用户完成 OAuth，导出 freebuff.com 域 Cookie jar；插件以该 Cookie jar 作为 account key。
2. **备选：Workspace 链接登录**：`GET /api/workspace/auth` → 若 `pending`，展示 `loginUrl`，`POST /api/workspace/auth/poll` 轮询，`/cancel` 可取消。适合本机 panel 的「扫码/链接登录」卡片。
3. **邮箱登录不要自动化**：涉及验证码邮箱、`#code` 片段、注册风控（Turnstile/reCAPTCHA/指纹），只作为「打开浏览器手动完成」的跳转入口。
4. **最小必要凭据**：只需 freebuff.com 同域会话 Cookie；`x-freebuff-*` 头是每次请求按模型/实例现算的，不作为登录凭据保存。
5. **字段来源**：`user.id` / `email` 从会话后的 `/api/workspace/auth` 的 `user` 对象或 Web session 响应中提取，不硬编码。

### 1.4 CLI 设备码登录（一手源码证实，可作 Bearer 路径）

```
POST /api/auth/cli/code   body {fingerprintId}                       # 无 Bearer → {loginUrl, fingerprintHash, expiresAt}
GET  /api/auth/cli/status?fingerprintId=…&fingerprintHash=…&expiresAt=… # 无 Bearer，5s 轮询，成功 → {user}
POST /api/auth/cli/logout  body {userId?,fingerprintId?,fingerprintHash?} # 带 Bearer
```

- `loginStatus` 成功判据是 `data.user` 为对象；401 视为「尚未批准」继续轮询，非 401 错误只告警不中断（`login-flow.ts:187-227`）。
- **未证实**：`status` 只返回 `user`，SDK 侧 apiKey 是从环境变量/构造参数读取的；`apiKey` 的具体签发端点与响应字段不在本次源码读取范围内，需活体确认后再做「一键导入 Bearer」。
- 实现建议：先按本端点做「展示 loginUrl + 轮询到 user」的设备码流程；Bearer 凭据仍走用户粘贴/环境变量导入，不臆造签发接口。

---

## 2. 反代聊天协议（OpenAI-compatible → Freebuff 上游）

### 2.1 已证实的 session 协议（`2syp56ta4pamf.js`）

前端函数 `y(method, headers, signal)`：

```
GET  /api/web/freebuff-session                          # 带可选 { "x-freebuff-instance-id": <localStorage 值> }
POST /api/web/freebuff-session/admission                # 新建会话
POST /api/web/freebuff-session/reuse                    # 仅当请求头含 "x-freebuff-reuse-instance-id"
```

- 请求头：`new Headers(t)` 后合并 `(0,i.f)()` 返回的公共头（Web 前端侧该工具函数的完整头集合**未证实**，须活体抓包核对）。一手源码已证实会话头常量名（`common/src/constants/freebuff-models.ts:3881-3893`）：`x-freebuff-instance-id`、`x-freebuff-reuse-instance-id`、`x-freebuff-model`、`x-freebuff-wallet-spend-limit`（admission POST 必带；旧服务端还从其值读钱包上限，如 `session`）。CLI/Bearer 态对应路径为 `/api/v1/freebuff/session`、`/api/v1/freebuff/session/admission`、`/api/v1/freebuff/session/reuse`（`cli/src/utils/freebuff-session-api.ts:128-142`）；`cache:"no-store"`；透传 `AbortSignal`。
- POST 收到 `404/405` → 抛出固定文案「This server cannot safely start or resume your session yet. No purchase was made.」（说明 admission 阶段不扣费）。
- 重试：错误 `{"error":"service_overloaded"}` 时用退避序列 `[250, 1000]` ms，尊重响应头 `retry-after`（秒 ×1000），最多 3 次（循环 `t=0..w`，`w=2`）。
- 响应为 JSON。会话对象关键字段（已证实）：`status ∈ {none, active, ended, superseded}`、`expiresAt`（`active` 需 `Date.parse(expiresAt) > now`）、`freebucks`、`daily{limit,remaining,spent,resetAt}`、`balance`、`rateLimitsByModel`、`accessTier`、`pricing{prices,listPrices,peak,priceNotices,priceChanges,offPeak,planRequiredModelIds}`、`upgradeHidden`、`planId`、`tierId`、`paymentFailedTierId`、`quietDailyMeter`、`countryTier`。

### 2.2 已证实的错误状态（`2syp56ta4pamf.js` / `3fe445magzs-6.js`）

| status | 触发语义 / 附带字段 |
|---|---|
| `rate_limited` | `freebucksShortfall{...}`，文案区分「Not enough left today」/「Not enough hours」，`usage` 标志 |
| `spend_limited` | `verificationRequired`、`limit`、`resetAt`、`retryAfterMs` |
| `ip_capped` | `activeUsersForIp`、`retryAfterMs`（同网络并发上限） |
| `model_locked` | `currentModel`、`requestedModel`（已有活跃会话时禁止换模型） |
| `model_unavailable` | `withdrawn`、`availableAt`、`availableHours`、`dailyLimitReached` |
| `country_blocked` | `message` |
| `banned` | 联系 support / Discord |
| `service_overloaded` | 可重试；另有 `purchase_ownership_unresolved`（带 `message`）、`internal_error` |

### 2.3 聊天上游路径 — **一手源码证实 + 端点存在实测**

**结论**：上游 OpenAI-compatible 端点是
`POST ${getWebsiteUrl()}/api/v1/chat/completions`，生产 `getWebsiteUrl() = https://www.codebuff.com`（来自 `NEXT_PUBLIC_CODEBUFF_APP_URL`）。

**一手源码证据**（公开仓库 `github.com/CodebuffAI/freebuff`）：
- `sdk/src/impl/model-provider.ts:727-739`：`new OpenAICompatibleChatLanguageModel(model, { provider:'codebuff', url: ({path:endpoint}) => new URL(path.join('/api/v1', endpoint), getWebsiteUrl()).toString(), headers: () => ({ Authorization: 'Bearer <apiKey>', 'user-agent': 'ai-sdk/openai-compatible/<VERSION>/codebuff', [FREEBUFF_SSE_GZIP_RECOVERY_HEADER]: FREEBUFF_SSE_GZIP_RECOVERY_VALUE, ...(userId ? {[FREEBUFF_ACTING_USER_HEADER]: userId} : {}), ...(openrouterApiKey && {[BYOK_OPENROUTER_HEADER]: openrouterApiKey}) }) })`。
- `sdk/src/constants.ts:9-20`：`getWebsiteUrl() = (getRuntimeAppUrlFromEnv() ?? bundledWebsiteUrl).replace(/\/$/,'')`，bundle-time 值取 `env.NEXT_PUBLIC_CODEBUFF_APP_URL`。
- `common/src/constants/sse-compression.ts:13-14`：`x-freebuff-sse-gzip-recovery: 1`；只有带该头服务端才 gzip SSE（用于断流后续跑）。
- `common/src/constants/freebuff-models.ts:3896-3902`：`x-freebuff-acting-user-id`、`x-freebuff-privileged-user`、`x-freebuff-god-user` 均为 server-to-server 头，**仅 Freebuff Web service account 采信**；`common/src/constants/byok.ts:1`：`x-openrouter-api-key` 仅 BYOK 场景。
- `freebuff/e2e/README.md:88`：`NEXT_PUBLIC_CB_ENVIRONMENT=prod NEXT_PUBLIC_CODEBUFF_APP_URL=https://www.codebuff.com`。

**端点存在实测**（本机 2026-12-17，`Invoke-WebRequest -Method Get`，独立复验与 lead 提供一致）：

| URL | 状态 | 判读 |
|---|---|---|
| `https://www.codebuff.com/api/v1/chat/completions` | `405 Method Not Allowed` | 路径存在，仅不接受 GET（应 POST） |
| `https://www.codebuff.com/api/v1/freebuff/session` | `401 Unauthorized` | 路径存在，需鉴权 |
| `https://www.codebuff.com/api/v1/models` | `404 Not Found` | 模型目录不在该路径（Web 前端目录为静态 chunk） |

**为什么之前没在 chunk 里找到**：82 个 Web 前端 chunk 确实没有该 URL——Web 前端走 `/api/web/*` Cookie 态，CLI/SDK 走 `/api/v1/*` Bearer 态；两套接口并存，不是同一路径。此前「未证实」结论仅对 Web chunk 成立，现由一手源码 + 实测升级为已证实。本文前文用 `freebuff.com` 指代的官网与 CLI prod 的 `www.codebuff.com` 是同一生产站点（README 中 `NEXT_PUBLIC_CODEBUFF_APP_URL` 即该值），不要当成两个 host。

**实现结论**：
1. 插件把 OpenAI-compatible `/v1/chat/completions` 映射为 `POST ${base}/api/v1/chat/completions`，`base` 默认 `https://www.codebuff.com`（允许环境变量覆盖，与 `getWebsiteUrl()` 口径一致）。
2. 必带 `Authorization: Bearer <apiKey>`；带 `user-agent: ai-sdk/openai-compatible/<VERSION>/codebuff`；建议带 `x-freebuff-sse-gzip-recovery: 1` 以启用可恢复 gzip SSE。
3. **不要**发送 `x-freebuff-acting-user-id` / `x-freebuff-privileged-user` / `x-freebuff-god-user`（server-to-server，仅 Web service account 采信）；`x-openrouter-api-key` 仅 BYOK 场景才带。
4. 请求体沿用 SDK 的 OpenAI-compatible 形态；用量从 `usage.cost` 与 `usage.cost_details.upstream_inference_cost` 提取（`model-provider.ts:740-778`）。
5. 会话前置按凭据形态二选一：Cookie 态走 §2.1 的 `/api/web/freebuff-session/admission`；Bearer 态走 `/api/v1/freebuff/session`（`common/src/constants/freebuff-models.ts:3891-3893` 定义 `/api/v1/freebuff/session/admission` 与 `/reuse`）。
6. SSE 按 `\n\n` 分帧、逐帧取 `data:` 行；带 recovery 头时服务端会 gzip，SDK 层解压并续跑。
7. 错误分层不变：401 才算真鉴权失败；`model_locked/model_unavailable/rate_limited/spend_limited/ip_capped/country_blocked` 等模型/会话级 403/404/429 **不杀账号**。

---

## 3. 完整模型目录与倍率表（21 主模型 + 2 隐藏/实验模型）

以下 23 条来自 `032cj6o6ervg8.js` 模块 730597 的 `displayName` 对象；变量→真实 ID 映射同块 `e.s([...])`。价格单位 **Freebucks / 1 小时会话**，基准 `1h = 5 FB`，**倍率 = price / 5**（`3fe445magzs-6.js` 模块 510656：`J=5`，`L=e=>Math.round(10*e/100)`）。

| # | 真实 ID | 显示名 | 价格(FB/h) | 倍率 | capabilities / effort | 备注 |
|---|---|---|---|---|---|---|
| 1 | `deepseek/deepseek-v4-pro` | DeepSeek V4 Pro | 15（价表 `[r.R]`）| 3× | reasoning high，efforts `minimal/low/high/max`；dataUse=training，premium，非多模态 | 深度推理 |
| 2 | `mimo/mimo-v2.5` | MiMo v2.6 Flash Fast | 10 | 2× | 多模态、非 premium、isNew | 变量 `w=a.f.mimoV25` |
| 3 | `mimo/mimo-v2.6-pro` | MiMo 2.6 Pro | 25 | 5× | 多模态、premium、isNew | |
| 4 | `deepseek/deepseek-v4.1-flash` | DeepSeek V4.1 Flash 12/14 | 15 | 3× | high，efforts `minimal/low/high/max`，多模态，非 premium | `r.R`；`freebuffOne/costLadder` 时为 0（免费条件） |
| 5 | `deepseek/deepseek-v4-flash-fast` | DeepSeek V4.1 Flash Fast 12/14 | 25 常规 / 50 峰值 | 5× / 10× | high，多模态，premium，fallback→#4 | `r.g`；peak 由 `b{startHourUtc,endHourUtc,weekendsOffPeak}` 决定（"when DeepSeek’s API costs double"） |
| 6 | `minimax/minimax-m3` | MiniMax M3 | 20（未在价表显式列出，按同档推断，**未证实**）| 4× | 多模态、premium、Fastest | `r.N` |
| 7 | `openai/gpt-6-luna` | GPT-6 Luna | 20 | 4× | high，efforts `low/medium/high/xhigh`，多模态、premium、experimental | `T`；OpenAI flex capacity + 标准档备份 |
| 8 | `openai/gpt-6.1-sol` | GPT-6.1 Sol | 250 | 50× | medium，efforts `low/medium/high`，多模态、premium、promotional | `O`；**1 session/day**；挂时 fallback DeepSeek V4.1 Flash |
| 9 | `openai/gpt-6.1-terra` | GPT-6.1 Terra | 150 | 30× | medium，efforts `low/medium/high`，多模态、premium、promotional | `F`；**2 sessions/day** |
| 10 | `google/gemini-4-argon` | Gemini 4 Argon | 100 | 20× | medium，efforts `low/medium/high`，多模态、premium，leavingSoon | `D`；Google flex capacity |
| 11 | `upstage/solar-pro4` | Solar Pro 4 | 动态（`(0,l.u)().price`）| 动态 | 非多模态，premium 随档位，dataUse=training | `s.s` |
| 12 | `upstage/solar-mini4` | Solar Mini 4.5 | 动态（`(0,l.u)(Date.now(),p.h).price`）| 动态 | 非多模态，promotional，isNew | `s.h`；`F5` 记载可免费（costLadder/静态价 0） |
| 13 | `google/gemini-3.8-flash` | Gemini 3.8 Flash | 80 | 16× | high，efforts `["high"]`，1M context，多模态，premium，leavingSoon | `S` |
| 14 | `z-ai/glm-5.3-flash` | GLM 5.3 Flash | 20 | 4× | high，efforts `low/high`，多模态，非 premium，isNew | `_`；有下架时间窗 `2026-11-06T02:00Z→05:00Z`（历史） |
| 15 | `anthropic/claude-fable-5.1` | Claude Fable 5.1 | 20（未在价表显式列出，**未证实**）| 4× | efforts `G=[low/medium/high/xhigh/max]`，high，多模态，premium | `M` |
| 16 | `meta/muse-spark-1.2-contributor` | Muse Spark 1.2 | 15（新账号 limited 档 20）| 3×（4×） | high，efforts `low/medium/high`，非多模态、非 premium；supersededBy #17 | `R` |
| 17 | `meta/muse-spark-1.3-contributor` | Muse Spark 1.3 | 15（新账号 limited 档 20）| 3×（4×） | high，efforts `low/medium/high`，非多模态、非 premium | `j` |
| 18 | `stealth/ox-alpha` | Ox Alpha（隐藏/实验）| **未证实**（可能 0，未进价表）| 未证实 | high，efforts `low/high/max`，1M context，多模态、非 premium、experimental；警告「Anonymous provider retains prompts」 | `V` |
| 19 | `stealth/space-bunny-alpha` | Space Bunny Alpha（隐藏/实验）| 0（价表明示 `"stealth/space-bunny-alpha":0`）| 0× 免费 | high，efforts `G=[low/medium/high/xhigh/max]`，1M context，多模态、非 premium、experimental；「May change or be withdrawn without notice」 | `Z` |
| 20 | `openai/gpt-5.6-luna` | GPT-5.6 Luna | 20 | 4× | high，efforts `G`，多模态、premium | `k` |
| 21 | `z-ai/glm-5.2` | GLM 5.2 | **未证实**（价表无显式项）| 未证实 | 非多模态、premium；tagline「Unlock by referring friends」 | `v` |
| 22 | `crof/kimi-k3-eco` | Kimi K3 | 5 | 1× | 非多模态、premium、experimental；「Via CrofAI」 | `U` |
| 23 | `openai/gpt-5.6-luna-es` | Codex (test) | **未证实**（evaluation only）| 未证实 | high，非多模态、premium；「Novita route — evaluation only」 | `b` |

### 其它已证实 ID（历史/备用目录项，非上架 23 主项）

`anthropic/claude-opus-4.8|5|5.5`、`anthropic/claude-sonnet-4.5|4.6|5`、`deepseek/deepseek-v4-flash|v4-pro|v4.1-flash`、`google/gemini-2.5-flash|2.5-pro|3.1-pro-preview|3.5-flash|3.6-flash|3.7-flash`、`openai/gpt-4.1-nano`、`openai/gpt-4o-2024-11-20`、`openai/gpt-4o-mini-2024-07-18`、`openai/gpt-5.1|5.1-chat|5.4-pro|5.5|5.5-pro|5.6-luna-pro|5.6-sol|5.6-sol-pro|5.6-terra|5.6-terra-pro|6-astra|6-astra-pro|6-luna-pro|6-sol|6-sol-pro`、`openai/o3-mini-2025-01-31|o3-pro`、`x-ai/grok-4.20|4.5|4.6|4.7`、`qwen/qwen3.6-max-preview|3.6-plus|3.7-max|3.7-plus|3.8-27b|3.8-flash|3.8-max-0902|3.8-max-prime`、`z-ai/glm-5.3-flashx|5.3-prime|5-turbo|5.3`、`mistralai/codestral-2508|mistral-large`、`meta-llama/llama-4-maverick`。

Effort 档位全集（模块 703091）：`minimal/low/medium/high/xhigh/max/ultra`；chatgpt 系 `low/medium/high/xhigh/max/ultra`，其它 `low/medium/high`。

---

## 4. 额度 / 用量（Freebucks、pool、session limits、usage() 窗口建议）

### 4.1 已证实的额度模型（`3fe445magzs-6.js` / `2syp56ta4pamf.js`）

- **Freebucks（FB）**：钱包余额；基础 1 小时会话 = 5 FB（导出常量 `J=5`），模型价格 / 5 = 倍率（§3）。`x-freebuff-wallet-spend-limit` 控制本次会话允许的钱包支出上限。
- **Daily pool** 按国家档：`tier1=150, tier2=105, tier3=60, tier4=25, tier5=20`（FB/日）。
- **Plan × 档位表**（daily / monthlyBonus）：
  - `full`：free `150/0`、starter `250/300`、plus `400/500`、pro `650/800`
  - `limited`：free `25/0`、starter `105/300`、plus `200/500`、pro `350/800`
  - 新账号/促销期 `k` 表下调月赠：full starter `250/150`、plus `400/250`、pro `650/500`；limited starter `105/100`、plus `200/200`、pro `350/400`
- **月赠规则**：未用完的月度 bonus 在下月发放时被替换，不累积；升级保留当前 bonus 并叠加新套餐；退订不使已有 bonus 过期。日额度近似 `(daily + monthlyBonus/30)`（导出 `Q`）。
- **免费条件**：`freebuffOne` 或 `costLadder` 命中时价格 = 0；`newAccount && accessTier==="limited"` 时用轻量价表 `g`；`stealth/space-bunny-alpha` 恒 0；Solar / DeepSeek fast 有动态峰谷价。
- **Session limits**：`openai/gpt-6.1-sol` **1 session/day**、`/terra` **2 sessions/day**；`dailyLimitReached`、`availableAt/availableHours`、`resetAt`、`retryAfterMs` 控制恢复；`streakBonus` 计入 `freeDaily = limit - streakBonus`（签到连击加日额度）。
- **Top-up 包**：`charge 1000→1000 FB`、`2500→2500`、`10000→10000`；促销包 `1000→800`、`2500→2100(+5%)`、`10000→9200(+15%)`、`2500→3000(+20%)`、`10000→15000(+50%)`；`auto_topup` / `topup`。

### 4.2 magpie `usage()` 建议窗口（实现建议）

| 窗口 | 数据源 | 展示 |
|---|---|---|
| `daily` | `freebucks.daily{limit,remaining,spent,resetAt}` | 今日剩余 FB / 已用 / 重置时间 |
| `monthly_bonus` | `freebucks.monthlyBonus` + 套餐档 | 本月赠额、月末替换提示 |
| `wallet` | `freebucks.balance`、`x-freebuff-wallet-spend-limit` | 钱包余额、单次支出上限 |
| `session` | session `status/active/expiresAt`、`model_locked` | 活跃会话与到期；换模型前需结束 |
| `per_model` | `rateLimitsByModel`、`prices`、`costLadder` | 每模型倍率/剩余次数/可用时间 |
| `promo` | 1 session/day、2 session/day 模型 | 当日剩余 session 数 |
| `streak` | `/api/web/streak`（§5） | 连击天数与 bonus（若返回） |

---

## 5. 签到 / 积分 / 任务自动化

全部端点均来自公开 chunk；字段/方法以静态证据为准，写操作幂等性未证实处明确标注。

| 功能 | 端点 | 方法 / 请求 | 证据与幂等、取消注意 |
|---|---|---|---|
| 签到 / 连击 | `/api/web/streak` | `GET`（react-query：`staleTime:60s`、`refetchInterval:10min`、`retry:false`，403 视为无权限） | `0f5aiah6lwz2g.js`。**只读查询**，是否由 GET 触发签到**未证实**；不要高频轮询，遵守 10min。 |
| 积分任务汇总 | `/api/web/earn/summary` | `GET`，`credentials:"same-origin", cache:"no-store"`；返回 `{open:string[], held:number}`；404 = 功能关闭 | `41uqnqg0jpqd2.js`。只读；前台每 5s 轮询但插件应更保守。 |
| Earn chat（sponsored 任务） | `/api/web/earn/chat` | `POST`，headers `content-type: application/json`、`accept: text/event-stream`，body `{thread, ...}`；SSE `data:` 帧 | `2lkp7ebm8f3ms.js`。**写操作 + 计费相关**，禁止自动重复提交；用 AbortSignal 取消。 |
| 广告主任务 | `/api/web/earn/advertiser`、`/api/web/earn/advertiser/reports` | GET / `POST {on:boolean}` | `2lkp7ebm8f3ms.js`。仅用于「报告开关」，非积分领取。 |
| 广告提议 | `/api/web/ads/proposal` | `fetch(..., {credentials:"same-origin",cache:"no-store",redirect:"error",signal:AbortSignal.timeout(60000)})`，自动补 `content-type: application/json` 与 `(0,eG.x)()` 头；错误码 `execution_surface_unavailable`/`accept_surface_mismatch` | `0ydx1udf1flfu.js`。接受提议是**不可逆写操作**，必须用户显式确认。 |
| 个人资料问卷 | `/api/profile-survey`、`/api/profile-survey/answers` | `GET` 取问卷/版本；`POST {questionId, questionRevision, optionIds:[...]}` | `41qwl79w9zt0b.js`。答案按 `questionId+revision` 去重（幂等键），`rewardPaid` 标记是否已发奖；多选用 `optionIds`，互斥/NA 选项单独处理。 |
| Wrapped 年度回顾 | `/api/web/wrapped`、`/api/web/wrapped/card?slide=<n>` | GET；card 返回 PNG blob | `0ydx1udf1flfu.js`。只读；分享链接 `/wrapped?ref=<code>`。 |
| 其它积分相关 | `/api/ads`、`/api/ads/engagement`、`/api/ads/sponsor-event`、`/api/sponsored-survey`、`/api/survey-events`、`/api/surveys/`、`/api/intentbuff/project-contribution` | 方法未证实 | 仅路径存在；**不要据此实现自动化**。 |

**自动化可行路径（建议）**：
1. 签到/积分展示：在 `usage()` 和本机 panel 中只读调用 `/api/web/streak`、`/api/web/earn/summary`，按 60s/10min 节流，不写。
2. 问卷领奖：仅实现「展示未完成问卷 → 用户点击 → POST /api/profile-survey/answers」，带 revision 幂等。
3. Earn chat / ads proposal / advertiser reports：均为写操作或计费相关，**不自动执行**，只做显式按钮 + AbortController 取消。
4. 取消注意：所有长任务用 `AbortSignal`；workspace auth 用 `/cancel`；session admission 用 `signal`，重试退避 `[250,1000]ms`。
5. 不确定性：签到是否由 GET 记账、问卷奖励金额、earn/summary 的 `held` 兑换规则均**未证实**，实现需保留关闭开关。

---

## 6. 给实现者的精确结论清单

### 必须做
1. 用同域会话 Cookie 作凭据；提供「浏览器 OAuth 登录（github/google/apple）」+「workspace 链接登录」两种入口；邮箱仅跳转手动完成。
2. 反代前置 `POST /api/web/freebuff-session/admission`（或带 `x-freebuff-reuse-instance-id` 时 `/reuse`），头含 `x-freebuff-model`、`x-freebuff-instance-id`、`x-freebuff-wallet-spend-limit`；`404/405` 不扣费，可安全重试。
3. `service_overloaded` 用 `[250,1000]ms` + `retry-after` 退避 ≤3 次；524/购买归属未决不重试。
4. SSE 按 `\n\n` 分帧、逐帧取 `data:` 行，`text/event-stream`。
5. 全量上架 23 模型（21 主 + `stealth/ox-alpha`、`stealth/space-bunny-alpha` 两个隐藏/实验）+ 倍率表；`1h=5FB`、`倍率=price/5`。
6. 错误分层：401 才杀账号；`rate_limited/spend_limited/ip_capped/model_locked/model_unavailable/country_blocked` 等模型/会话级错误不杀账号，映射成清晰文案。
7. `usage()` 暴露 daily/monthly/wallet/session/per_model/promo/streak 七类窗口。
8. 签到/问卷只读展示 + 显式点击写；幂等键 `questionId+revision`；所有长任务可取消。
9. 上游 chat 用一手源码证实的 `POST ${base}/api/v1/chat/completions`（prod `https://www.codebuff.com`，405 实测证明端点存在）+ `Authorization: Bearer <apiKey>`，建议带 `x-freebuff-sse-gzip-recovery: 1`。
10. CLI 设备码登录三端点已证实，可实现「展示 loginUrl + 轮询 user」；Bearer 的 apiKey 签发字段未证实，先走用户粘贴/环境变量导入。

### 不要做
1. 不要臆造 `/api/chat/*` 等未证实 URL；不要把 Web 会话路径 `/api/web/*` 与 CLI Bearer 路径 `/api/v1/*` 混用。
2. 不要自动填验证码、自动注册、自动接受广告提议、自动重复提交 earn chat。
3. 不要高频轮询 `/api/web/streak`（10min）或 `/api/web/earn/summary`（5s 是前端值，插件应更保守）。
4. 不要把 `model_unavailable/country_blocked` 等当作鉴权失败清凭据。
5. 不要导出任何 MCP 工具；签到/积分只在 provider 生命周期、`usage()` 与本机 panel 中。
6. 不要保存或回传真实用户 Cookie/凭据到日志。
7. 不要发送 `x-freebuff-acting-user-id` / `x-freebuff-privileged-user` / `x-freebuff-god-user`（server-to-server，仅 Web service account 采信）。

### 已证实 / 未证实分级
- **已证实**：OAuth providers 三项与路径；邮箱 action 流程与 `#code`；signup-challenge/fingerprint/fingerprint-event；workspace auth 四端点；session 三路径、请求头名、错误状态全集与重试；23 模型 ID+显示名+主要价格/effort；daily/monthly pool 表；streak/earn/summary/survey/wrapped 端点与字段；SSE 分帧格式。
- **已证实（一手源码·新增）**：`/api/v1/chat/completions` 的 URL 拼装与 Bearer / user-agent / gzip-recovery 头（`model-provider.ts:727-739`）；`getWebsiteUrl()` 来源（`sdk/src/constants.ts:9-20`）；CLI 登录三端点的路径、方法、字段与轮询规则；`/api/v1/freebuff/session*` 三条路径与会话头常量。
- **已证实（端点实测·新增）**：`GET .../api/v1/chat/completions = 405`、`GET .../api/v1/freebuff/session = 401`、`GET .../api/v1/models = 404`。
- **未证实**：会话 Cookie 精确名称；`/api/auth/session` 结构；`(0,i.f)()` 公共头完整集合；CLI `apiKey` 的签发端点与响应字段；逐 token 请求体的完整字段约束（已证实 URL/头，未逐字段验证 body）；`minimax/minimax-m3`、`claude-fable-5.1`、`glm-5.2`、`codex(test)`、`ox-alpha` 的精确价格；签到是否由 GET 记账；earn 奖励金额与兑换规则；`/api/openai-sdk` 与个人凭据的关系。
