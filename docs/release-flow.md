# magpie-freebuff 发布与装机流程（模板）

> 本文只定义命令模板与判据；审计会话不执行建仓、commit、push、tag、Release、`plugin add/rm`、`provider on`。
> 所有写操作必须由主 agent 明确发起。全程不重启 magpie。

## 审计基线（2026-12-17T03:01+08 实测）

- `magpie --version` → `magpie 0.1.6157`；`gh api user --jq .login` → `nircikt`。
- `gh api repos/nircikt/magpie-freebuff` → HTTP 404（`{"message":"Not Found"}`），仓库当前不存在，本会话不创建。
- `magpie plugin list | Select-String 'freebuff'` → 无匹配，freebuff 当前未装机，本会话不安装。
- 工作区 `magpie-freebuff` 尚无 `.git`（`git status` 报 `fatal: not a git repository`），需先初始化；安装必须走公开仓库 `github:` spec。
- `package.json` 当前仍是生产模板骨架：`name=magpie-acme-auth`、`version=0.1.0`、`magpie.name=Acme`、`providers.acme`；`src/provider.mjs` 仍是 `PROVIDER="acme"`、`PROVIDER_NAME="Acme"`、`BASE=https://api.acme.example/v1`、静态模型 `acme-coder`。发布前必须完成 Freebuff 身份与版本对齐，否则第 3/7 门必失败。
- 本机网关默认 `http://127.0.0.1:3425`；`~/.config/magpie/settings.json` 的 `lanKey` 存在（本文不记录其值）；`~/.config/magpie/routing/2026-12-17.jsonl` 存在。
- 实践依据：本机 `magpie-orcaterm`（package.json/CHANGELOG/CI）、`magpie-ima-plus`（registry-entry.json/publish.yml）、`magpie-082`（release.yml 从 CHANGELOG 抽 Release notes、强制非 draft）、`magpie--Loomy`（tag 触发 Release）；七项门实现为 `templates/production/scripts/verify-release.mjs`，本地副本 `scripts/verify-release.mjs` 与之相同。

变量约定（执行前由主 agent 填真值，不写入本文）：

```powershell
$REPO  = 'nircikt/magpie-freebuff'
$ROOT  = 'D:\DSH NEXT\Harness\workspace\default-workspace\magpie-freebuff'
$VERSION = '<X.Y.Z>'           # 例 0.1.0，必须与 package.json 完全一致
$TAG   = "v$VERSION"
$SHA   = '<40-char pushed commit sha>'  # 必须是远端 main 上真实存在的 commit
$MODEL = '<published freebuff model id>' # 不含 freebuff/ 前缀
$SPEC  = "github:$REPO#$SHA"
```

---

## 1. GitHub 仓库初始化与公开性检查命令

```powershell
# 登录身份必须是 nircikt；不要打印 token
gh api user --jq .login
# 期望：nircikt

# 仓库是否已存在；审计时实测 404
gh api "repos/$REPO" --jq '{full_name:.full_name,private:.private,html_url:.html_url,default_branch:.default_branch}'
# 期望：HTTP 200 且 private=false；404 表示尚未创建
```

若 404，初始化本地仓库并创建**公开**远端（仅模板，本会话不执行；不要在未获主 agent 指令时加 `--push`）：

```powershell
Set-Location $ROOT
git init
git remote add origin "https://github.com/$REPO.git"
gh repo create "$REPO" --public --source=. --remote=origin
```

若仓库已存在但为 private：

```powershell
gh repo edit "$REPO" --visibility public --accept-visibility-change-consequences
```

公开性复核：

```powershell
gh repo view "$REPO" --json nameWithOwner,visibility,url
# 期望 visibility=PUBLIC；github: spec 安装只支持公开仓库，私有仓 tarball 会 404
gh api "repos/$REPO" --jq '.private == false'
# 期望：true
```

发布前身份一致性（由图 7 门依赖，尤其包名决定装机 package.json 路径）：

```powershell
node -p "JSON.parse(require('fs').readFileSync('package.json','utf8')).name"                 # magpie-freebuff
node -p "JSON.parse(require('fs').readFileSync('package.json','utf8')).version"              # $VERSION
node -p "JSON.parse(require('fs').readFileSync('package.json','utf8')).magpie.name"          # freebuff
node -p "Object.keys(JSON.parse(require('fs').readFileSync('package.json','utf8')).magpie.providers).join(',')" # freebuff
Select-String -Path src\provider.mjs -Pattern 'PROVIDER|PROVIDER_NAME|BASE|MODEL_DEFS' | Select-Object -First 12
# 若存在 registry-entry.json：name/package/providers 三处同步；package 与 package.json name 一致
```

包清单参考本机生产仓库：`package.json` 的 `files` 至少包含 `index.mjs`、`src`、`scripts`、`tests`、`README.md`、`CHANGELOG.md`；若有市场条目则包含 `registry-entry.json`。`scripts` 至少保留 `test`、`check`，建议补 `verify-release`。CI 参考 `magpie-orcaterm/.github/workflows/ci.yml`：Node 22/24 双线跑 `node scripts/check.mjs` 与 `node --test --test-force-exit`；Release 参考 `magpie-082/.github/workflows/release.yml`：tag 必须等于 `v$(package.json.version)`，CHANGELOG 必须有该版本节，Release 必须非 draft。

---

## 2. commit / tag / Release 精确命令模板（含代理 fallback）

前置门（任一红即停止）：

```powershell
Set-Location $ROOT
node --test tests/*.test.mjs
node scripts/check.mjs
git status --porcelain
# 测试与 check 全绿；status 为空（本轮改动已全部落盘并纳入待提交）
```

CHANGELOG 必须有 `## $VERSION` 节（本机生产仓库惯例：CHANGELOG 是 Release notes 的唯一来源）。确认版本后提交：

```powershell
git add -A
git commit -m "release: v$VERSION"
git tag -a "$TAG" -m "$TAG"        # annotated tag，轻量 tag 不允许
```

推送 main；不要只看退出码，必须用 `git branch -vv` 或 `git ls-remote` 复核：

```powershell
git push origin main
# fallback A：代理 7897 + schannel + HTTP/1.1（本机实测可解 index-pack/TLS 报错）
git -c http.proxy=http://127.0.0.1:7897 -c http.sslBackend=schannel -c http.version=HTTP/1.1 push origin main
# 复核
git branch -vv
git ls-remote origin refs/heads/main
# 期望：无 ahead N；远端 sha == 本地 HEAD
```

推送 annotated tag；远端 tag 必须解引用到同一个 commit：

```powershell
git push origin "$TAG"
git -c http.proxy=http://127.0.0.1:7897 -c http.sslBackend=schannel -c http.version=HTTP/1.1 push origin "$TAG"
git ls-remote origin "refs/tags/$TAG" "refs/tags/$TAG^{}"
# 期望：^{} 行 sha == git rev-parse HEAD
```

建非 draft Release（先查，存在则纠正 draft，不重复建）：

```powershell
$notes = Join-Path $env:TEMP "magpie-freebuff-$TAG-notes.md"
$changelog = Get-Content (Join-Path $ROOT 'CHANGELOG.md')
$start = ($changelog | Select-String -Pattern "^##\s+$VERSION\b" | Select-Object -First 1).LineNumber
if (-not $start) { throw "CHANGELOG.md missing section $VERSION" }
$notesLines = for ($i = $start - 1; $i -lt $changelog.Count; $i++) {
  if ($i -gt ($start - 1) -and $changelog[$i] -match '^##\s+') { break }
  $changelog[$i]
}
$notesLines | Set-Content -Encoding UTF8 $notes

$existing = gh release view "$TAG" --repo "$REPO" --json tagName,isDraft,url 2>$null
if ($existing) {
  gh release edit "$TAG" --repo "$REPO" --draft=false
} else {
  gh release create "$TAG" --repo "$REPO" --title "$TAG" --notes-file $notes --verify-tag
}
gh release view "$TAG" --repo "$REPO" --json tagName,isDraft,url
# 期望：isDraft=false，url 非空，tagName=$TAG
```

---

## 3. magpie 装机命令模板（备份 → rm/add #sha → provider on → 异步等待）

备份四配置到 magpie 配置目录外（不重启 magpie）：

```powershell
$MAG = Join-Path $env:USERPROFILE '.config\magpie'
$STAMP = Get-Date -Format 'yyyyMMdd-HHmmss'
$BACKUP = Join-Path $env:USERPROFILE "magpie-config-backups\freebuff-$STAMP"
New-Item -ItemType Directory -Path $BACKUP -Force | Out-Null
foreach ($f in 'plugin-auth.json','providers.json','plugins.json','limit-notices.json') {
  Copy-Item (Join-Path $MAG $f) (Join-Path $BACKUP "$f.bak-$STAMP")
}
Get-ChildItem $BACKUP | Select-Object Name,Length
# 期望：四个 .bak 文件均非空
```

确认旧 spec（当前审计无匹配，则跳过 rm；有匹配才卸载旧 spec，不卸载其它插件）：

```powershell
magpie plugin list | Select-String 'freebuff'
# 若有旧行，把整行 spec 原样赋给 $OLD_SPEC（常见 github:nircikt/magpie-freebuff 或带旧 #sha）
if ($OLD_SPEC) { magpie plugin rm "$OLD_SPEC" }
magpie plugin add "$SPEC"
# $SPEC 必须是新 pushed commit 的 40 位 sha；裸 spec 会命中旧缓存
```

异步等待注册与 provider 出现；随后打开 provider。全程不重启 magpie：

```powershell
$registered = $false
for ($i = 1; $i -le 12; $i++) {
  $lines = magpie plugin list 2>&1 | Out-String
  if ($lines -match 'freebuff' -and $lines -match '\bon\b') { $registered = $true; break }
  Start-Sleep -Seconds 5
}
if (-not $registered) { throw 'freebuff plugin did not register within 60s' }

$providerSeen = $false
for ($i = 1; $i -le 12; $i++) {
  $providers = magpie providers 2>&1 | Out-String
  if ($providers -match '\sfreebuff\s') { $providerSeen = $true; break }
  Start-Sleep -Seconds 5
}
if (-not $providerSeen) { throw 'freebuff provider not visible yet; wait/retry, do not restart magpie' }

$onOk = $false
for ($i = 1; $i -le 12 -and -not $onOk; $i++) {
  $out = magpie provider on freebuff 2>&1 | Out-String
  if ($out -match 'switched on|is on|already on') { $onOk = $true; break }
  Start-Sleep -Seconds 5
}
if (-not $onOk) { throw 'magpie provider on freebuff failed' }

magpie plugin list | Select-String 'freebuff'
magpie providers | Select-String 'freebuff'
# 期望：spec 含 #$SHA、版本 $VERSION、插件 on、provider 行未出现 switched off
# rm/add/off/on 之后必做 provider on，否则网关请求 404
```

---

## 4. verify-release 七项门的命令与通过标准

统一入口（在仓库根目录，spec needle 用完整 `$SPEC`）：

```powershell
Set-Location $ROOT
node scripts/verify-release.mjs . "$TAG" "$SPEC"
# 退出码必须为 0，末行必须为 RESULT: 0 fail
```

逐门判据（脚本源码 `scripts/verify-release.mjs` 与模板一致）：

| 门 | 命令/脚本检查 | 通过标准 |
|---|---|---|
| 1 工作树干净 | `git status --porcelain` | 输出为空；无未提交 Release notes / 调试文件 |
| 2 tag 指向 HEAD | `git rev-list -n1 $TAG^{}` vs `git rev-parse HEAD` | 两个 sha 完全相等；annotated tag 必须解引用 |
| 3 版本一致 | 读 `package.json.version`，比较 `$TAG` 去 `v` | `$VERSION` 三者一致；当前骨架 `0.1.0` 需按实际发布版确认 |
| 4 Release 非 draft | `gh release view $TAG --repo $REPO --json tagName,isDraft,url` | `isDraft=false`，`url` 非空 |
| 5 远端 tag commit == HEAD | `gh api repos/$REPO/git/ref/tags/$TAG`，tag object 再解引用 | 最终 commit sha == 本地 HEAD；不能只验本地 tag |
| 6 magpie 注册且 provider on | `magpie plugin list`、`magpie providers` | 含 `$SPEC` 且插件 `on`；`freebuff` 在 providers 中且无 `switched off` |
| 7 装机版本 == 发布版本 | spec 中 `#sha` 与 HEAD 比对；读 `~/.config/magpie/plugins/node_modules/<pkg.name>/package.json` | `#$SHA` 属于 HEAD；装机 package.json 版本 == `$VERSION`；`pkg.name` 必须是 `magpie-freebuff` |

任何一门 FAIL 都不得写“已发布/已装机”；修复后重跑整条命令，不接受“预期输出”代替 exit 0。

---

## 5. 网关验证命令：provider test、curl SSE、/v1/models、routing 日志

```powershell
# Bearer 从 settings.json 读取但不回显
$cfg = Get-Content (Join-Path $env:USERPROFILE '.config\magpie\settings.json') -Raw | ConvertFrom-Json
$key = $cfg.lanKey
```

### 5.1 provider test

```powershell
magpie provider test freebuff
```

通过：出现 `✓ chat`；无 `no provider`、`switched off`、`plugin host quit`。若思考型模型出现 `✗ no answer in 3-5s`，以 5.2 的真实 SSE 为最终判据，不据短预算假 ✗ 改代码。

### 5.2 curl SSE（原始流，不用 Invoke-RestMethod）

```powershell
$body = @{
  model = "freebuff/$MODEL"
  messages = @(@{ role = 'user'; content = 'Reply with exactly: OK' })
  max_tokens = 32
  stream = $true
} | ConvertTo-Json -Depth 8 -Compress
curl.exe -sS -N --noproxy '*' -w "`nHTTP_CODE=%{http_code}`n" -X POST `
  http://127.0.0.1:3425/v1/chat/completions `
  -H "Authorization: Bearer $key" -H 'Content-Type: application/json' -d $body
```

通过：`HTTP_CODE=200`；出现连续 `data:` 帧、真实 `delta.content`/正文；以 `data: [DONE]` 收口；无 `error` 信封、无 404 `switched off`。

### 5.3 /v1/models

```powershell
curl.exe -sS --noproxy '*' http://127.0.0.1:3425/v1/models `
  -H "Authorization: Bearer $key" | Select-String 'freebuff/'
```

通过：返回 `freebuff/<id>` 模型 id，数量与发布的目标目录一致；无旧版本残留 id、无 0 模型。

### 5.4 routing 日志

```powershell
$day = Get-Date -Format 'yyyy-MM-dd'
$log = Join-Path $env:USERPROFILE ".config\magpie\routing\$day.jsonl"
Get-Content $log -Tail 200 | Select-String 'freebuff'
# 辅助：magpie 路由可观测面
curl.exe -sS --noproxy '*' http://127.0.0.1:3425/v1/magpie/trace -H "Authorization: Bearer $key" | Select-String 'freebuff'
```

通过：本轮探针对应 `tries` 为 1，`again` 为 false/0，无 `fail`；没有隐藏的 429 重试链。日志缺失或无 freebuff 记录不算通过。

---

## 6. 失败恢复清单

| 症状 | 判据 | 恢复命令/动作 |
|---|---|---|
| push `index-pack failed` / TLS `unexpected eof` | `git branch -vv` 仍 `ahead N`；`git ls-remote origin refs/heads/main` 不含 HEAD | 确认 7897 存活后用 `git -c http.proxy=http://127.0.0.1:7897 -c http.sslBackend=schannel -c http.version=HTTP/1.1 push origin main`；tag 同理加 `push origin "$TAG"`；再以 ls-remote 复核，不按退出码宣称成功 |
| `magpie plugin add` 后 codeload 404 | `gh api repos/$REPO/commits/$SHA` 404，或仓库 private，或 `$SHA` 未 pushed | 仓库必须 public；改用真实远端 sha：`git ls-remote origin refs/heads/main` 取 sha，确认 `gh api repos/$REPO/commits/$SHA` 200 后重新 `plugin rm` 旧 spec + `plugin add github:$REPO#$SHA`；不复用旧/占位 sha，不手改缓存 |
| `magpie provider on freebuff` 报 no provider | `magpie plugin list` 已有 on 但 `magpie providers` 无 freebuff | add/rm 后宿主异步重载 4–10 秒乃至数分钟；按第 3 节循环等待并重试 on；仍失败才 `magpie plugin off/on` + `provider on`；若 providers.json 条目丢失，从 `$BACKUP` 恢复/重建 id/name/key/models/pickedFrom 后再 on；不重启 magpie |
| 版本不匹配（门 3/7 红） | `package.json.version` ≠ `$VERSION`，或装机 package.json 版本 ≠ 发布版本 | 先查包名是否仍为 `magpie-acme-auth`（会读错装机路径）；修正身份与版本，bump 新版本后重新 commit/tag/Release/add #sha；不原地改写 annotated tag，不靠同版本重打包碰缓存 |
| Release 是 draft（门 4 红） | `gh release view "$TAG" --json isDraft` 为 true | `gh release edit "$TAG" --repo "$REPO" --draft=false`；重查 isDraft=false 后重跑 verify-release |
| 插件 off / provider off，网关 404 `switched off` | `magpie plugin list` 行尾 `off`，或 `magpie providers` 含 `switched off` | `magpie plugin on "$SPEC"`（若插件 off）后必须 `magpie provider on freebuff`；再跑 provider test、curl SSE、`/v1/models`；不把插件 on 当 provider on |
