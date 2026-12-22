# Changelog

## 2.2.0

- **新增内置操作 skill**：`skills/magpie-freebuff/`，把代码里的防封、认证、额度、流式、模型目录、安装排障知识蒸馏成 agent 可读的运行手册。
  - `SKILL.md`：60 秒分诊、封禁码矩阵、guard 生命周期、封禁事件 Runbook、协议合规清单、额度/连击、SSE、模型目录、安装升级、排障索引、禁止操作。
  - `references/guard.md`：guard 文件 schema、状态机、落盘失败/损坏隔离/clear 回滚、命中来源、关键代码与回归测试。
  - `references/troubleshooting.md`：401/403/404/429/503、空回答、流式中断、guard 阻断、插件/ provider 未加载、发布门失败的症状到动作表。
  - `references/protocol.md`：Ed25519 设备签名、multi-session admission、agent-runs、gzip、catalog stale、错误归一与“不伪造”清单。
- **skill 纳入交付物**：`package.json files` 增加 `skills`；README 增加 skill 说明；自检增加 frontmatter、引用文件、guard 码覆盖、`clear_guard` 与“不自动重试”检查。
- **新增 `tests/skill.test.mjs`**：校验 skill 随包发布、frontmatter 可发现、三份 reference 非空、五个 guard 码与关键运行约束全部有记录。

## 2.1.2

- **SSE guard 改为增量扫描**：
  - 新增 `src/sse-scan.mjs`：SSE 按行增量解析，JSON 按字符增量扫描，不再等完整事件、不再缓存正文。
  - 只检查 `guardCodeOf` 会看的协议路径：顶层 `error` / `code` / `status` / `error_code`，以及 `error` 对象链；正文内容中的同名值不误判，数组元素和非 error 链对象不误判。
  - 取消 8 MiB carry 上限和 `scanDisabled`；单事件 9 MiB 仍能命中 guard 码，同时不打断正常大事件透传。
  - 支持 guard key/value 跨 chunk、CRLF/CR-only/LF 跨 chunk、多行 `data:`、EOF 无结尾换行。
  - 回归测试增至 128，新增超大事件命中、正文误判、嵌套 `error.code`、数组/非 error 链排除。

## 2.1.1

- **防封护栏红队复审修复**：
  - 落盘失败不再毒化保存链，后续 `block` 恢复写盘；落盘失败时 `block` 标记 `persisted=false`，内存继续 fail-closed。
  - `clear` 先落盘成功再删内存；落盘失败回滚护栏并返回 `false`，`clear_guard` 返回失败且不清 usage/catalog/strike 缓存。
  - 200 信封里的 guard 码统一归一为 403，本地阻断不再返回 HTTP 200。
  - 护栏文件损坏/权限错误/非法 schema（含 `accounts: []`、坏条目）时 fail-closed（`guard_store_unreadable` 503），不再当成空记录放行；`clear_guard` 可隔离损坏文件并重建，文件修复后按 30s 退避自动重载。
  - 空 body 的 `POST /chat/completions` 也进入解析/签名闸门，返回 400，不再绕过。
  - 设备签名预检提前到 catalog/admission/agent-runs 之前；预检失败零上游副作用，START 后签名失败补 FINISH。
  - `catalog_stale` 重试非 200/网络异常时同时收口旧 run 与新 run；同一个 `run_id` 只 FINISH 一次，避免重复/孤儿 run。
  - chat 主请求与 gzip 重发明文请求的网络异常/超时都会 FINISH 已 START 的 run。
  - `clear_guard` 不再被历史 `persistFailed` 粘性状态误报；无护栏账号正常返回成功；同时清 tasks 缓存。
  - admission/catalog 在设备签名头为空时拒绝无签名出网。
  - SSE guard 帧解析支持 LF/CRLF/CR-only、多行 `data:`、EOF 无结尾换行；8 MiB carry 上限超限后只停止 guard 扫描并继续透传，不打断合法大事件。
  - 回归测试从 104 增至 125，覆盖落盘失败恢复、clear 回滚、护栏 schema/损坏与隔离重建、空 body、签名预检副作用、SSE 变体/大事件透传、网络异常 run 收口与 stale 重试去重。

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
