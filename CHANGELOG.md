# Changelog

## 1.0.2

- 登录/会话验证请求在宿主 fetch 因代理/TLS 失败时回退到运行时 fetch（取消除外）。

## 1.0.1

- 修复 CLI 设备码登录：401 继续轮询而不是立即失败；提取 `user.authToken`。
- 会话管理器提升到插件工厂级，跨请求复用 instanceId。

## 1.0.0

- 初始发布：Freebuff 反代 provider，23 主模型 + 6 fbc 路由。
- 浏览器 CLI / 工作区 / Cookie 登录；会话准入与 instanceId 复用。
- 额度读取、只读签到/积分汇总、本机面板。
- 无 tool / MCP 导出；完整测试与自检。
