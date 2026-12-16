# 任务验收 — Freebuff 反代插件

## 总完成条件
`nircikt/magpie-freebuff` 公开仓库存在；Release/tag 与源码版本一致；`magpie plugin list` 显示 `freebuff` 已注册且 signed in/on；`magpie provider test freebuff` 通过；网关 `/v1/models` 与 `/v1/chat/completions` 对 `freebuff` 模型实测通过；无 `tool` 导出；所有模型与倍率可见；签到/积分自动化有可复现验证；`node --test` 与 `node scripts/check.mjs` 全绿；`verify-release` 七项门 exit 0。

## 分段
| 段 | 可交付物 | 验收命令 | 期望 | 判定 |
|---|---|---|---|---|
| 1 | 工作区、MISSION、accept、环境探针 | `magpie --version; gh auth status; git -C magpie-freebuff status --short` | 版本输出、gh 登录 nircikt、目录可写 | exit=0 |
| 2 | Freebuff 协议文档 | `node --check` 不适用；人工核对 `docs/frebuff-protocol.md` 必填字段 | 认证/聊天/额度/签到/积分端点与字段齐全 | 章节齐全 |
| 3 | 插件骨架与全模型目录 | `node scripts/check.mjs; node --test tests/*.test.mjs` | 全部 exit=0 | exit=0 |
| 4 | 反代、额度、自动化与面板 | `node --test tests/*.test.mjs` | 全部 exit=0 | exit=0 |
| 5 | 发布与装机 | `node scripts/verify-release.mjs . vX.Y.Z github:nircikt/magpie-freebuff#<sha>` | exit=0 | exit=0 |

## 总验收（发布后执行）
```powershell
node --test tests/*.test.mjs
node scripts/check.mjs
magpie plugin list
magpie provider test freebuff
curl.exe -s http://127.0.0.1:3425/v1/models -H "Authorization: Bearer $env:MAGPIE_GATEWAY_KEY"
node scripts/verify-release.mjs . <tag> github:nircikt/magpie-freebuff#<sha>
```
通过判定：所有命令 exit=0；输出含 `freebuff` signed in/on；模型中至少包含全部 23 个模型 id；无 `tool` 导出；verify-release 七项全 PASS。
