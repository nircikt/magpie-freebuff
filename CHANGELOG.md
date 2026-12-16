# Changelog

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

- 首版：Freebuff OpenAI-compatible 反代 provider、29 模型静态目录、倍率与能力标注。
- QQ / Discord / GitHub / Google / Apple / 邮箱多方式登录入口（宿主 OAuth 流程）。
- 设备码登录、粘贴 Cookie / Session token 登录、会话校验与自动刷新。
- chat 与 responses 请求反代、SSE 分帧、压缩请求体、去重与账号锁。
- admission 会话准入、instanceId 复用、wallet spend limit 与自动重入。
- 额度读取、只读签到/积分汇总。
- 无 MCP 工具导出；`_internal` 自测面与七项发布门。
