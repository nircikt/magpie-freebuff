# Guard 参考：账号级风控护栏

## 文件

默认路径：

```text
~/.config/magpie/freebuff-guard.json
```

Windows：

```text
%USERPROFILE%\.config\magpie\freebuff-guard.json
```

结构：

```json
{
  "version": 1,
  "accounts": {
    "<sha256(token) 前 16 位>": {
      "at": 1760000000000,
      "code": "third_party_client_warning",
      "status": 403,
      "message": "Freebuff 风控/封禁：已落盘停手，需人工解除",
      "until": null
    }
  }
}
```

约束：

- 只存 token 哈希，不存明文 token。
- `until: null` 表示永久停手，直到显式 clear。
- `status` 永远 >= 400；历史 200 记录在读取时归一为 403。
- 文件权限应保持 `0600`。

## 状态机

```text
clean
  │ 任一上游路径命中 guard 码
  ▼
blocked_in_memory
  │ 写盘成功
  ▼
blocked_persisted  ── 文件损坏/不可读 ──▶ blocked_fail_closed
  │                                           │
  │ clear_guard（写盘成功）                    │ clear_guard 隔离重建
  ▼                                           ▼
clean                                      clean
```

落盘失败：

```text
blocked_in_memory (persisted=false)
  │ 下一次 block/persist
  ▼
重新尝试写盘；成功后才 persisted=true
```

clear 落盘失败：

```text
clear_guard
  → 先写盘
  → 失败：回滚内存记录，返回 ok:false，继续停手
  → 成功：删内存记录，清 usage/catalog/strike/tasks 缓存
```

## 命中来源

guard 检查覆盖：

- `POST /chat/completions`（非流式与 SSE）
- catalog / models
- session admission / snapshot
- `agent-runs`
- device-keys 注册
- streak / earn-summary
- usage
- checkin
- auth refresh

SSE 是增量扫描，不依赖完整事件；命中即取消上游流。

## 识别码

```text
third_party_client_warning
free_mode_cli_required
account_suspended
banned
account_banned
```

归一化后比较，大小写不敏感。

## 恢复

只有两种情况可以恢复：

1. 上游确认账号已恢复，人工点卡片 `clear_guard`；
2. guard 文件损坏，`clear_guard` 隔离损坏文件并重建空 guard。

不能恢复：

- 上游仍在封禁；
- guard 文件不可写；
- 没有显式 clear；
- 只是重启 magpie。

## 关键代码

- `src/guard.mjs` — 文件存储、状态、fail-closed、clear/recover。
- `src/relay.mjs` — chat/SSE 的 guard 检测与取消。
- `src/sse-scan.mjs` — 增量扫描。
- `src/session.mjs` — admission/agent-runs 的 guard 检查。
- `src/catalog.mjs` — 目录读取的 guard 检查。
- `src/tasks.mjs` — streak/earn-summary 的 guard 检查。

## 回归测试

- `tests/guard.test.mjs` — 封禁落盘、全端点零上游、签名 fail-closed、稳定元数据、run 生命周期、手动解除。
- `tests/behavior.test.mjs` — SSE 错误信封、重试、终局判定。
- `tests/contract.test.mjs` — 插件契约面。

## 运维检查

```powershell
$g = Join-Path $env:USERPROFILE '.config\magpie\freebuff-guard.json'
if (Test-Path $g) {
  $j = Get-Content $g -Raw | ConvertFrom-Json
  $j.accounts.PSObject.Properties |
    Select-Object Name, @{n='code';e={$_.Value.code}}, @{n='status';e={$_.Value.status}}, @{n='until';e={$_.Value.until}}
}
```

不要输出 token；只需要哈希、code、status。
