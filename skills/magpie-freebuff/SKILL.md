---
name: magpie-freebuff
description: "操作与排障 magpie-freebuff provider（provider id = freebuff）：防封护栏、封禁码判断、guard 落盘与人工解除、Ed25519 设备签名、多会话 admission、agent-runs、额度与连击、SSE 增量扫描、32 模型目录、安装升级与发布门。Also use for 'freebuff 封号/防封/guard/额度/连击/模型列表/登录失败/流式报错/插件装不上'。"
compatibility: "magpie 0.1.6157（本机实测基线）；Node ^22.19.0 || >=24.0.0；PowerShell 示例按 Windows 路径写成，跨平台时替换为用户目录。"
allowed-tools: Bash, Read, PowerShell
---

# Magpie Freebuff — 运行、防封与排障

Freebuff 是 **provider-only** 插件：它把 32 个 Freebuff 模型接进 magpie 网关，没有 MCP 工具、没有侧边栏 panel、没有可被 agent 直接调用的 `freebuff_*` 函数。因此本 skill 不是“调用工具”，而是**判断状态、解释错误、决定是否停手**的操作手册。

## 0. 先判边界

- 模型入口：`freebuff/<model-id>`，走 OpenAI 兼容网关。
- 插件只在 magpie 内工作，不绕过上游；上游封禁不能靠本地清 guard 解除。
- guard 是账号级、按 token 哈希隔离；同一台机器上不同账号互不覆盖。
- **guard 命中后没有自动冷却、没有自动恢复、没有上游轮询。**
- 不要把“额度还能读”当成“聊天还能用”；封禁账号的所有上游路径都必须停手。

## 1. 60 秒分诊

```powershell
magpie plugin list | Select-String 'freebuff'
magpie providers | Select-String 'Freebuff'
magpie provider on freebuff
```

判据：

- 插件行必须是 `on`，并且带 `magpie-freebuff 2.2.x` 或更高版本；
- provider 行必须是 `Freebuff`，不能是 `switched off`；
- 如果插件 `on` 但 provider 不在列表里，先等宿主异步加载，再 `provider on`，不要重启 magpie。

guard 文件（只查看哈希、code、status，不打印 token）：

```powershell
$g = Join-Path $env:USERPROFILE '.config\magpie\freebuff-guard.json'
if (Test-Path $g) {
  (Get-Content $g -Raw | ConvertFrom-Json).accounts.PSObject.Properties |
    Select-Object Name, @{n='code';e={$_.Value.code}}, @{n='status';e={$_.Value.status}}, @{n='at';e={$_.Value.at}}
}
```

## 2. 封禁码矩阵

| 上游信号 | 含义 | 正确动作 |
|---|---|---|
| `third_party_client_warning` | 被判第三方客户端或反向代理 | 立即停手；不重试、不换 token 硬试、不继续读额度 |
| `free_mode_cli_required` | 免费模式要求官方 CLI 协议 | 停手；检查设备签名、UA、admission，不要伪造环境 |
| `account_suspended` | 账号被暂停 | 本地 `clear_guard` 无效；等上游解除、申诉或改用官方客户端/付费 API |
| `banned` / `account_banned` | 账号封禁 | 同上；不要自动重试、不要自动切号 |
| `model_unavailable` | 模型不可用 | 换模型，不是封号 |
| `session_expired` / `session_superseded` | 登录态过期或被新会话取代 | 重新登录；不是封号 |
| HTTP 429 | 限流 | 退避；不要并发轰炸，不要清 guard |
| `freebuff_catalog_stale` | 目录句柄过期 | 只刷新一次并重试一次，不循环 |
| HTTP 200 但 JSON 内有 `error.code` | 业务层风控 | 按 guard 码处理，不能只看 HTTP 状态码 |

判定优先级：**guard 码 > 401 登录态 > 429 限流 > 5xx/网络 > 模型不可用**。同时出现时先按 guard 停手。

## 3. Guard 生命周期

```text
任一上游路径命中 guard 码
→ 按 token 哈希写 ~/.config/magpie/freebuff-guard.json
→ 内存标记 blocked
→ chat / catalog / admission / agent-runs / usage / checkin 全部零上游
→ 当前 SSE 立即取消
→ 当前 agent run FINISH 记为 error
→ 只有显式 clear_guard 才解除
```

事实：

- guard 记录形如 `{ at, code, status, message, until: null }`；`until: null` 表示永久停手，不是“等一会自动恢复”。
- 只存 token 的 SHA-256 前 16 位，不存明文 token。
- 文件损坏、不可读、schema 非法时 **fail-closed**：返回 `guard_store_unreadable`，继续停手。
- 落盘失败仍保留内存阻断，但会标记 `persisted: false`；不要假装已经安全落盘。
- `clear_guard` 是卡片动作，不是 CLI 命令。文件损坏时它会隔离损坏文件并重建空 guard；文件不可写时返回 `ok:false`，继续停手。

## 4. 封禁事件 Runbook

1. **停**：不再发 chat、usage、checkin、catalog、agent-runs 请求。
2. **记**：记录 `code`、触发端点、时间、token 哈希；日志里绝不能出现明文 token。
3. **查**：确认 guard 文件是否落盘，是否所有路径都已 blocked。
4. **判**：区分“本地 guard 误触/文件损坏”与“上游账号封禁”。
5. **清**：只有在上游确认恢复后，才使用卡片 `clear_guard`；不要在封禁仍在时反复清。
6. **验**：清后只发一次最小请求，不并发、不批量、不循环。
7. **禁**：不自动切号、不自动重试、不伪造设备/终端/签名。

如果只是文件损坏：用 `clear_guard` 隔离重建；如果文件不可写，修权限前保持停手，不要手动删掉后继续打上游。

## 5. 认证与账号

四种登录方式：

1. Freebuff CLI 浏览器 device-code；
2. Freebuff workspace 浏览器登录；
3. 从本机官方 CLI 凭据导入；
4. 粘贴 Cookie / Session token。

判断：

- `401` / `session_expired`：重新登录；不要重试旧 token。
- `session_superseded`：同一账号在别处开了新会话；旧会话失效，重新登录或使用当前会话。
- `403` + guard 码：账号级停手，不是普通登录过期。
- 切换账号不会清除旧账号的 guard；每个 token 哈希独立。
- 重新登录后先做一次最小请求，确认没有再命中 guard，再恢复正常使用。

## 6. 协议合规清单

这些不是“可选优化”，而是避免被判定为第三方客户端的基本条件：

- Ed25519 设备密钥存在，文件权限 `0600`；
- 设备注册失败时拒绝发送未签名 chat（fail-closed）；
- 签名针对**明文**，之后才 gzip；
- 多会话 admission 使用稳定 `client_id` / `trace_session_id`；
- `agent-runs` 的 START 与 FINISH 成对，`runId` 不重复；
- catalog 使用上游返回的 handle，不写死假目录；
- UA 使用官方 SDK 字面量；
- 不伪造终端环境、不伪造设备指纹、不添加无依据的 `x-freebuff-*` 头。

## 7. 额度与连击

- `auth.usage` 并行读取 session 与 streak：Daily Freebucks、Wallet、Daily Sessions、Streak。
- 成功缓存 60 秒，失败缓存 5 秒；guard 命中时缓存 10 分钟并直接返回停手状态。
- `auth.checkin` 只如实上报 `todayUsed`，不伪造领取。
- 卡片 `refresh_quota` 会同时刷新额度与连击，并清 usage/catalog 缓存。
- 额度还能读，不代表 chat 可用；guard 优先。

## 8. SSE 与流式

- guard 扫描是增量的：SSE 按行、JSON 按字符，不依赖完整事件。
- 单事件超过 8 MiB 也不会漏检；不再有 `scanDisabled` 盲区。
- 只检查协议路径：顶层 `error` / `code` / `status` / `error_code`，以及 `error` 对象链；正文同名内容不误判。
- 命中 guard 后立即取消上游流，不把封禁响应继续透传给客户端。
- 正常结束以 `data: [DONE]` 收口；客户端断开时也要确保 run 收口。

## 9. 模型目录

- 32 个模型，包含 23 个主/实验模型、6 个 `fbc/*` 条件免费路由、3 个 live catalog 模型。
- 不要硬编码模型列表；始终读 live `GET /api/v1/freebuff/models`。
- 实时倍率来自 `freebucks.prices`：`1h = 5 FB`，`rate = price / 5`。
- 目录刷新保留 `capabilities.input/output` 五键布尔值，不要自己猜模态。
- `model_unavailable` 时换模型；不要因为一个模型不可用就清 guard 或换账号。

## 10. 安装与升级

```powershell
magpie plugin list | Select-String 'freebuff'
magpie plugin add github:nircikt/magpie-freebuff#<sha>
magpie provider on freebuff
```

规则：

- 仓库必须是公开的，否则 `github:` tarball 会 404；
- 升级用新的 commit/版本 spec，不复用旧缓存；
- `rm` / `add` / `off` / `on` 之后必须重新 `provider on freebuff`，否则网关 404；
- 不重启 magpie；宿主会异步重载；
- 升级前备份 `plugin-auth.json`、`providers.json`、`plugins.json`、`limit-notices.json`。

发布验证：

```powershell
node --test tests/*.test.mjs
node scripts/check.mjs
node scripts/verify-release.mjs . v<version> 'github:nircikt/magpie-freebuff#<sha>'
```

七项门必须 `RESULT: 0 fail`，不能拿“预期输出”代替 exit 0。

## 11. 排障索引

| 症状 | 先查 | 处理 |
|---|---|---|
| 401 | 登录态 | 重新登录；不要重试旧 token |
| 403 + guard 码 | guard 文件 | 停手；人工 `clear_guard` 只清本地 |
| 404 `switched off` | provider 是否 on | `magpie provider on freebuff` |
| 空回答 / 流断 | SSE、网络、run 收口 | 查上游错误帧，不要盲目重放 |
| 无 provider | 插件注册但未加载 | 等异步加载，再 `provider on` |
| guard 文件损坏 | `guard_store_unreadable` | `clear_guard` 隔离重建；不可写则修权限 |
| 签名失败 | 设备密钥/注册 | fail-closed；不要无签名硬发 |
| `catalog_stale` | 目录 handle | 只刷新一次，不循环 |
| 429 | 限流 | 退避，不并发轰炸 |

更细的分诊见 [references/troubleshooting.md](references/troubleshooting.md)。

## 12. 绝对不要做

- 不要自动重试任何 guard 码。
- 不要在封禁后自动切换账号“试试”。
- 不要把 `clear_guard` 当成解除上游封禁。
- 不要在没有设备签名时发 chat。
- 不要伪造官方客户端环境、设备指纹或签名。
- 不要把 HTTP 200 当成功；先看 JSON 内的 `error.code`。
- 不要在 `catalog_stale` 上无限循环。
- 不要在 429 上并发轰炸。
- 不要把 token、Cookie、邮箱、账号标识写进日志或 skill。

## References

- [references/guard.md](references/guard.md) — guard 文件、状态机、fail-closed 与人工解除
- [references/troubleshooting.md](references/troubleshooting.md) — 症状到动作的排障表
- [references/protocol.md](references/protocol.md) — 设备签名、admission、agent-runs、gzip、catalog
