# Freebuff 排障索引

## 先做三件事

```powershell
magpie plugin list | Select-String 'freebuff'
magpie providers | Select-String 'Freebuff'
magpie provider on freebuff
```

然后确认：

- 插件 spec 是本版本或更新的 `github:nircikt/magpie-freebuff#<sha>`；
- 插件状态是 `on`；
- provider 行没有 `switched off`；
- 没有 guard 记录阻止该账号。

## 症状表

| 症状 | 最可能原因 | 动作 |
|---|---|---|
| `401 sign_in_required` | 未登录 / token 失效 | 重新登录；不要重试旧 token |
| `401 session_expired` | 会话过期 | 重新登录 |
| `401 session_superseded` | 同账号新会话取代旧会话 | 重新登录或使用当前会话 |
| `403` + guard 码 | 账号级风控 | 停手；按 guard runbook 处理 |
| `404 switched off` | provider 未开启 | `magpie provider on freebuff` |
| `503 device_signing_unavailable` | 设备注册/签名失败 | 检查设备密钥与网络；不要无签名硬发 |
| `503 guard_store_unreadable` | guard 文件损坏/不可读 | `clear_guard` 隔离重建；不可写则修权限 |
| 空回答 | 流式错误、上游空响应、模型问题 | 看 SSE 错误帧；不要盲目重放 |
| `model_unavailable` | 模型不可用 | 换模型，不是封号 |
| `429` | 限流 | 退避，不并发轰炸 |
| `catalog_stale` 循环 | 目录句柄反复过期 | 只刷新一次；仍失败则停止重试 |
| 插件 on 但 provider 不在 | 宿主异步加载未完成 | 等待并重试 `provider on` |
| 安装 tarball 404 | 仓库不是 public / sha 未推送 | 确认公开仓库和远端 sha |

## 401 与 403 的分界

- 401：认证问题。重新登录，不要清 guard。
- 403 + guard：账号风控。停手，不要重新登录后继续打。
- 403 非 guard：看 `error.code` 与服务端消息，按具体错误处理。

## guard 阻断

```powershell
$g = Join-Path $env:USERPROFILE '.config\magpie\freebuff-guard.json'
if (Test-Path $g) {
  (Get-Content $g -Raw | ConvertFrom-Json).accounts.PSObject.Properties |
    Select-Object Name, @{n='code';e={$_.Value.code}}, @{n='status';e={$_.Value.status}}
}
```

只能看到哈希、code、status；不要打印 token。

处理：

1. 停止所有请求。
2. 确认 code 是 guard 码，而不是模型不可用。
3. 确认上游是否已恢复；本地 clear 不会解除上游封禁。
4. 使用卡片 `clear_guard`。
5. 只发一次最小请求验证。

## 流式问题

- 先确认 HTTP 200 且是 `text/event-stream`。
- 看是否有 `data:` 帧、`delta.content`、`data: [DONE]`。
- 如果流中断，检查是否命中 guard、是否客户端断开、是否上游超时。
- 不要因为空回答就清 guard；guard 与空回答是两类问题。

## 目录/模型问题

- `/v1/models` 里有 `freebuff/<id>` 才说明目录已投影。
- 目录是 live 的，不要用固定 32 个 id 做断言。
- `fbc/*` 是条件免费路由，可能受额度/地区/实验开关影响。
- `model_unavailable` 先换模型，不要换账号。

## 安装/升级问题

- 仓库必须 public；private 仓库的 `github:` tarball 会 404。
- 用真实远端 commit sha，不用占位或旧缓存。
- `rm`/`add` 之后必须 `provider on`。
- 不重启 magpie；等待异步加载。
- 升级前备份 magpie 四份配置。

## 发布门

```powershell
node --test tests/*.test.mjs
node scripts/check.mjs
node scripts/verify-release.mjs . v<version> 'github:nircikt/magpie-freebuff#<sha>'
```

七项门全部 PASS，最后一行必须是 `RESULT: 0 fail`。
