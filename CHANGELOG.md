# Changelog

## 2.1.0

- **防封全部落到插件本体（BI1–BI6 复盘）**：
  - 新增 `src/guard.mjs`：账号级风控护栏落盘到 `~/.config/magpie/freebuff-guard.json`，只存 token 哈希；命中 `third_party_client_warning` / `free_mode_cli_required` / `account_suspended` / `banned` / `account_banned` 后永久停手（无自动短恢复），直到用户显式 `clear_guard`。
  - 所有上游路径接入护栏：chat、models/catalog、session/admission/snapshot、agent-runs、device-keys 注册、streak/earn-summary、usage、checkin 与刷新动作。封禁后零上游调用，不以只读面冒充可用。
  - 设备签名 fail-closed：注册失败/护栏命中时直接返回 503 `device_signing_unavailable`，绝不发送无签名 chat。
  - 元数据去伪造：移除固定 `x-freebuff-env` / `freebuff_client_env`，`client_id` 与 `trace_session_id` 按账号稳定复用；`agent-runs` START/FINISH 成对，流式在收尾时 FINISH。
  - 新增两个卡片动作：`refresh_quota`、`clear_guard`（明确只清本地护栏，不宣称解除上游封禁）。
  - 新增 `tests/guard.test.mjs` 的 6 条回归：封禁落盘、全端点零上游、签名 fail-closed、稳定元数据、run 生命周期、手动解除。
  - 验收边界：上游已确认免费模式仅供官方客户端，本版本不再宣称第三方反代 free chat 「可用」；真实 chat 验收必须由未封禁账号或付费 API 证据完成。

## 2.0.0

- **重大协议重构（对齐官方 Freebuff CLI 一手源码与活体实测）**：
  - 修正动态目录端点为官方 `GET /api/v1/freebuff/models`（原 `/api/v1/models` 恒 404），支持 `fbm1.*` 不透明句柄解析、实时 `freebucks.prices` 合入与 `refreshAt` 调度。
  - 新增 `src/device.mjs`：持久化 Ed25519 设备密钥（`~/.config/magpie/freebuff-device-key.json`，0600），自动 `POST /api/v1/freebuff/device-keys` 注册并产出 `freebuff-device-v1` 请求签名。
  - 修正官方 SDK `user-agent` 字面量为 `ai-sdk/openai-compatible/0.0.0-test/codebuff`，修复 `authHeaders()` 曾用 `Mozilla/5.0` 覆盖 SDK UA 的严重 bug。
  - 重构 `src/session.mjs` 与 `src/relay.mjs`：完整接入 multi-session CLI admission（`cli:<uuid>` + 并发去重 + session snapshot 缓存）、`POST /api/v1/agent-runs` `runId` 注册、`codebuff_metadata`（`cost_mode: "free"`）、请求体 gzip 压缩（先签明文后压缩 + 拒绝回退）、`freebuff_catalog_stale` 自动刷新一次重试。
  - 新增 **strike 防封号熔断器**：命中 `third_party_client_warning` 立即本地熔断 30 分钟，绝不重试消耗账号 5 次 strike 限额。
  - 补齐 3 个实时目录活跃模型（`fbc/deepseek-v4-flash-efficient`、`fbc/flint-1.1`、`fbc/claude-haiku-5.5-100k`），全目录 32 模型公开不隐藏，修正多模态能力位。
  - 修正 `validateSession` 走官方 `GET /api/v1/me?fields=id,email`，新增“从本机 Freebuff CLI 导入”（`~/.config/manicode/credentials.json`）。
  - 修正 `src/tasks.mjs`：Bearer 态走官方 `GET /api/v1/freebuff/streak`，缓存键全部改 SHA-256 哈希，不留明文凭据；`auth.checkin` 如实汇报 `todayUsed`。
  - 升级 `auth.usage`：60s/5s 账号隔离缓存 + 并行读取 Daily Freebucks（含 streakBonus）/ Wallet / Daily Sessions / Streak + `cardActions` 门控。
  - 修复未登录 `auth.loader` 为 `x-magpie-sign-in: kept`（防毒化账号），所有定时器 `.unref()`，移除残留 `tests/tools.test.mjs` 与 `page/` 目录、`package.json` 多余 `permissions`。

## 1.0.4

- 错误映射保留上游字符串 `error` / `status` / `availableHours` 诊断，不再丢成“请求失败”；`freebuff_model_retired` 归为模型不可用。

## 1.0.3

- 移除 magpie 侧边栏的 Freebuff 本地面板入口与 `page/` 资源；插件只保留 provider、额度、签到与积分自动化。

## 1.0.2

- 登录/会话验证请求在宿主 fetch 因代理/TLS 失败时回退到运行时 fetch（取消除外）。

## 1.0.1

- 修复 CLI 设备码登录：401 继续轮询而不是立即失败；提取 `user.authToken`。
- 会话管理器提升到插件工厂级，跨请求复用 instanceId。

## 1.0.0

- 首版发布。
