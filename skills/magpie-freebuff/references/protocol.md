# Freebuff 协议合规参考

## 目标

插件不靠“改 header 伪装”解决问题，而是让请求在协议层与官方 Freebuff CLI 保持一致，并在任何风控信号出现时立即停手。

## 1. 设备签名

- 每个安装持久化一把 Ed25519 设备密钥：

```text
~/.config/magpie/freebuff-device-key.json
```

- 文件权限 `0600`。
- 首次使用向 `POST /api/v1/freebuff/device-keys` 注册。
- 请求签名使用 `freebuff-device-v1`。
- 签名针对**明文 body**，之后才 gzip。
- 注册失败或签名为空时 fail-closed：不发送未签名 chat。

## 2. 多会话 admission

- 使用 `cli:<uuid>` 作为会话标识。
- 携带 `x-freebuff-multi-session` 与 `x-freebuff-catalog-fetch`。
- admission 有 inflight 去重与 handle 缓存。
- `client_id` / `trace_session_id` 按账号稳定复用，不每次随机。

## 3. agent-runs

- 请求前 `POST /api/v1/agent-runs` 注册 `runId`。
- 请求结束（成功、失败、取消、超时）都要 FINISH。
- 同一个 `runId` 只 FINISH 一次。
- 流式响应在收尾时 FINISH；客户端断开也要收口。
- `codebuff_metadata` 使用 `cost_mode: "free"`，不伪造付费模式。

## 4. 压缩

- body >= 1024B 时 gzip。
- 先签名明文，再压缩。
- 上游拒绝 gzip 时，10 分钟内回退明文。
- 回退请求仍要签名，不能因为回退就跳过设备签名。

## 5. catalog

- 目录端点：`GET /api/v1/freebuff/models`。
- 使用上游返回的 handle，例如 `fbm1.*`，不要自己构造。
- 实时倍率来自 `freebucks.prices`：`1h = 5 FB`，`rate = price / 5`。
- `freebuff_catalog_stale`：刷新目录并重试一次；不循环。
- 目录刷新保留 `capabilities.input/output` 五键布尔值。

## 6. 错误归一

- HTTP 200 但 JSON 内有 `error.code`：按业务错误处理。
- guard 码统一映射为 4xx；本地阻断不能返回 2xx。
- `model_unavailable` 是模型级，不是账号级。
- `session_expired` / `session_superseded` 是认证级，不是 guard。
- 429 是限流；退避，不清 guard。

## 7. 不伪造

不要添加没有上游依据的字段：

- 固定 `x-freebuff-env`；
- `freebuff_client_env`；
- 伪造终端描述；
- 伪造设备指纹；
- 伪造官方客户端版本之外的 UA。

协议一致性来自真实签名、真实 admission、真实 run 生命周期，不是 header 堆砌。

## 8. 代码位置

- `src/device.mjs` — 设备密钥、注册、签名。
- `src/session.mjs` — admission、agent-runs、snapshot。
- `src/relay.mjs` — chat、gzip、错误归一、run 收口。
- `src/catalog.mjs` — 目录、handle、价格。
- `src/errors.mjs` — 错误映射。
- `src/sse-scan.mjs` — 增量 guard 扫描。
