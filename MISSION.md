# MISSION — Freebuff 反代插件

## GOAL
构建并发布一个无 MCP 工具的 Freebuff 反向代理 magpie 插件：所有模型与倍率全列、登录/额度/签到/积分任务自动化、零工具导出、完整测试与装机验证。

## CONSTRAINTS
- 只导出一个插件工厂；不得导出 `tool` / MCP 工具对象。
- provider id 固定 `freebuff`；仓库 `nircikt/magpie-freebuff`，公开，以便 github spec 安装。
- 遵守宿主注入 `options.fetch`；错误分层：401 只给真鉴权失败，模型级 403/404 不杀账号。
- 不重启 magpie；装机只走 `magpie plugin add/rm/off/on` + `magpie provider on freebuff`。
- 发布必须七项门全绿：clean tree、HEAD==tag、版本一致、Release 非 draft、远端 tag==HEAD、magpie 注册且 on、装机版本==发布版本。
- 每个阶段先写验收命令，再实现，再以真实输出判定。

## FINDINGS
| id | 事实 | 证据 | 置信度 |
|---|---|---|---|
| F1 | 本机 magpie 0.1.6157 | `magpie --version` 输出 | 高 |
| F2 | 官网登录有 Google / Apple / GitHub / 邮箱四路 | `/api/auth/providers` 实时返回 + `/login` DOM | 高 |
| F3 | 前端模型目录含 21 个主模型 + 2 个隐藏/实验模型 | `032cj6o6ervg8.js` 模块 730597 | 高 |
| F4 | 价格单位是 Freebucks，1h=5 FB，倍率=price/5 | `3fe445magzs-6.js` / `510656` 模块 | 高 |
| F5 | 低档 `fbc/*` 路由与 `space-bunny-alpha`、`solar-mini4` 可免费 | 静态价格表 0 / costLadder | 高 |
| F6 | 注册门槛含 Turnstile + reCAPTCHA v2/v3 + fingerprint + IP/邮箱域/设备风控 | `114l0x0_771yn.js`、`33qzg7695_l_y.js` | 高 |

## DECISIONS
- D1：仓库名 `nircikt/magpie-freebuff`，provider id `freebuff`。
- D2：不导出 `tool`；签到/积分自动化放在 provider 生命周期与 `usage()` 中，不提供本机 panel。
- D3：以 `magpie-freepi` + `magpie-crowllm` 生产源码为主模板，生产模板为契约骨架。

## DEAD_ENDS
- 无。

## NEXT
建立插件目录与验收文件，并并行完成 Freebuff 协议深挖、插件模式审计、发布流程审计。

## EVIDENCE_LOG
`events.jsonl`
