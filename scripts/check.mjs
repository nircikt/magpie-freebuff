// Freebuff pre-release self-check. Run from anywhere: node scripts/check.mjs
// No git/gh/magpie required; a missing or incomplete repo is reported as FAIL, never a crash.
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "coverage", ".tmp-protocol", "tmp", "temp", "scratch",
])
const problems = []
const ok = []
const check = (cond, label) => (cond ? ok : problems).push(label)
const rel = (p) => relative(root, p).replace(/\\/g, "/")
const brief = (e) => String(e?.message ?? e).split(/\r?\n/)[0].slice(0, 240)

function walk(dir, exts) {
  const out = []
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    let st
    try { st = statSync(p) } catch { continue }
    if (st.isDirectory()) {
      if (!SKIP_DIRS.has(name)) out.push(...walk(p, exts))
    } else if (exts.some((ext) => name.endsWith(ext))) {
      out.push(p)
    }
  }
  return out
}

function toolSurfaceProblems(value, seen = new Set(), path = "hooks", out = []) {
  if (!value || typeof value !== "object" || seen.has(value)) return out
  seen.add(value)
  for (const [key, val] of Object.entries(value)) {
    const here = `${path}.${key}`
    if (key === "tool" || key === "tools" || key === "toolsOf") out.push(here)
    if (typeof val === "string" && val === "tool") out.push(`${here}="tool"`)
    if (val && typeof val === "object") toolSurfaceProblems(val, seen, here, out)
  }
  return out
}

async function main() {
  // ---------- 1. manifest ----------
  let pkg = null
  try {
    pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
    check(pkg.type === "module", "package.json type=module")
    check(!!pkg.main && pkg.main === pkg.exports, "main 与 exports 指向同一入口")
    const providerIds = Object.keys(pkg.magpie?.providers ?? {})
    check(providerIds.length === 1 && providerIds[0] === "freebuff",
      `magpie.providers 只有 freebuff（实际 ${providerIds.join(",") || "空"}）`)
    check(String(pkg.magpie?.name ?? "").toLowerCase() === "freebuff",
      `magpie.name 与 provider id 一致（实际 ${pkg.magpie?.name ?? "空"}）`)
    check((pkg.magpie?.providers?.freebuff?.id ?? "freebuff") === "freebuff",
      "provider 对象 id=freebuff")
    check(/nircikt\/magpie-freebuff/i.test(String(pkg.repository?.url ?? "")),
      "repository 指向 nircikt/magpie-freebuff")
    check((pkg.engines?.node ?? "") !== "", "engines.node 已声明")
    check(Array.isArray(pkg.files) && pkg.files.includes("skills"),
      "package.json files 包含 skills")
  } catch (e) {
    check(false, `package.json 读取失败：${brief(e)}`)
  }
  if (!pkg) return

  // ---------- 2. icon ----------
  const icon = String(pkg.magpie?.icon ?? "")
  if (icon.startsWith("data:image/svg+xml")) {
    let svg = ""
    try { svg = Buffer.from(icon.slice(icon.indexOf(",") + 1), "base64").toString("utf8") } catch { /* 留空 */ }
    check(svg.includes("<svg") && svg.includes("</svg>"), "SVG 图标可 base64 解码且闭合")
    const doubleQ = (svg.match(/"/g) ?? []).length
    const singleQ = (svg.match(/'/g) ?? []).length
    check(doubleQ % 2 === 0 && singleQ % 2 === 0, `SVG 引号成对 (":${doubleQ} ',:${singleQ})`)
    check(!/[\w-]+="[^">]*'[^">]*"/.test(svg), "SVG 属性值无混用未转义引号")
    check(!svg.includes("\uFFFD"), "SVG 图标无 U+FFFD")
  } else {
    check(icon === "" || icon.startsWith("https://"), "图标是 https 或 data:image")
  }

  // ---------- 3. bundled skill ----------
  const skillDir = join(root, "skills", "magpie-freebuff")
  const skillPath = join(skillDir, "SKILL.md")
  check(existsSync(skillPath), "skills/magpie-freebuff/SKILL.md 存在")
  let skillText = ""
  if (existsSync(skillPath)) {
    skillText = readFileSync(skillPath, "utf8")
    const fm = skillText.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/)
    check(Boolean(fm), "SKILL.md 有 YAML frontmatter")
    if (fm) {
      check(/^name:\s*magpie-freebuff\s*$/m.test(fm[1]), "skill name = magpie-freebuff")
      const desc = (fm[1].match(/^description:\s*"([\s\S]*?)"\s*$/m) ?? [])[1] ?? ""
      check(desc.length >= 80 && /freebuff/i.test(desc), "skill description 足够长且含 freebuff 触发词")
      check(/^allowed-tools:\s*.+$/m.test(fm[1]), "skill 声明 allowed-tools")
    }
    const refs = ["guard.md", "troubleshooting.md", "protocol.md"]
    for (const ref of refs) {
      const p = join(skillDir, "references", ref)
      check(existsSync(p) && statSync(p).size > 500, `references/${ref} 存在且非空`)
      check(skillText.includes(`references/${ref}`), `SKILL.md 引用 references/${ref}`)
    }
    for (const code of ["third_party_client_warning", "free_mode_cli_required", "account_suspended", "banned", "account_banned"]) {
      check(skillText.includes(code), `skill 记录 guard 码 ${code}`)
    }
    check(skillText.includes("freebuff-guard.json"), "skill 记录 guard 文件路径")
    check(skillText.includes("clear_guard"), "skill 记录 clear_guard 人工解除")
    check(skillText.includes("不要自动重试"), "skill 记录 guard 不自动重试")
  }

  // ---------- 4. src/*.mjs 逐文件动态 import ----------
  const srcDir = join(root, "src")
  const srcFiles = walk(srcDir, [".mjs"]).sort()
  check(srcFiles.length > 0, "src/*.mjs 存在")
  for (const file of srcFiles) {
    try {
      await import(pathToFileURL(file).href)
      check(true, `${rel(file)} 可动态 import`)
    } catch (e) {
      check(false, `${rel(file)} 动态 import 失败：${brief(e)}`)
    }
  }
  check(!existsSync(join(root, "src", "tools.mjs")), "src/tools.mjs 不存在")

  // ---------- 5. 入口导出面 + hooks 真调用 ----------
  let hooks = null
  let head = ""
  try {
    const entry = pathToFileURL(join(root, pkg.main || "./index.mjs")).href
    const mod = await import(entry)
    const factories = Object.entries(mod).filter(([, v]) => typeof v === "function")
    check(factories.length === 1,
      `入口只导出一个插件工厂（发现 ${factories.length}: ${factories.map(([n]) => n).join(",")}）`)
    check(!Object.prototype.hasOwnProperty.call(mod, "tool"), "入口无 tool 导出")
    if (factories.length === 1) {
      head = factories[0][0]
      hooks = await factories[0][1]({ client: {} }, { fetch: globalThis.fetch })
      check(!!hooks && typeof hooks.config === "function" && !!hooks.auth &&
        typeof hooks.provider === "object" && typeof hooks.provider.models === "function",
        `${head} 返回 config/auth/provider 钩子`)
      if (hooks) {
        check(hooks.auth?.provider === "freebuff", "auth.provider=freebuff")
        check(hooks.provider?.id === "freebuff", "provider.id=freebuff")
        check(hooks.tool === undefined && hooks._internal?.toolsOf === undefined,
          "hooks 无 tool / _internal.toolsOf")
        const surface = toolSurfaceProblems(hooks)
        check(surface.length === 0,
          `导出的 hooks 无 tool/tools/toolsOf 字面量${surface.length ? `（${surface.slice(0, 5).join(", ")}）` : ""}`)

        const cfg = {}
        await hooks.config(cfg)
        const models = cfg.provider?.freebuff?.models ?? {}
        const ids = Object.keys(models)
        check(ids.length === 32, `config 静态模型 32 个（实际 ${ids.length}）`)
        check(ids.filter((id) => !id.startsWith("fbc/")).length === 23,
          `config 主模型 23 个（实际 ${ids.filter((id) => !id.startsWith("fbc/")).length}）`)
        check(ids.filter((id) => id.startsWith("fbc/")).length === 9,
          `config fbc 路由/目录行 9 个（实际 ${ids.filter((id) => id.startsWith("fbc/")).length}）`)

        const pm = await hooks.provider.models(cfg.provider?.freebuff ?? {}, { auth: { type: "api", key: "" } })
        const pmIds = Object.keys(pm ?? {})
        check(pmIds.length === 32, `provider.models 未登录回退 32 个（实际 ${pmIds.length}）`)
        check(pmIds.every((id) => "toolcall" in (pm[id] ?? {})), "动态模型顶层均为 toolcall")
        check(hooks._internal?.API_UA === "ai-sdk/openai-compatible/0.0.0-test/codebuff", "官方 SDK UA 字面量正确")
        check(!pkg.magpie?.page && !pkg.magpie?.permissions, "无多余 page 与 permissions 声明")
        const loader = await hooks.auth.loader(async () => ({ type: "api", key: "" }))
        const unauthRes = await loader.fetch("https://www.codebuff.com/api/v1/chat/completions", { method: "POST", body: "{}" })
        check(unauthRes.status === 401 && unauthRes.headers.get("x-magpie-sign-in") === "kept",
          "未登录 loader 返回 401 且 x-magpie-sign-in=kept")
      }
    }
  } catch (e) {
    check(false, `入口动态 import / 工厂调用失败：${brief(e)}`)
  }

  // ---------- 6. MODEL_DEFS 与价格换算 ----------
  try {
    const providerUrl = pathToFileURL(join(srcDir, "provider.mjs")).href
    const mod = await import(providerUrl)
    const defs = mod.MODEL_DEFS
    check(Array.isArray(defs), "src/provider.mjs 导出 MODEL_DEFS 数组")
    if (Array.isArray(defs)) {
      const fbc = defs.filter((d) => String(d.id).startsWith("fbc/"))
      check(defs.length === 32, `MODEL_DEFS 32 个（实际 ${defs.length}）`)
      check(defs.length - fbc.length === 23, `MODEL_DEFS 主模型 23 个（实际 ${defs.length - fbc.length}）`)
      check(fbc.length === 9, `MODEL_DEFS fbc 路由/目录行 9 个（实际 ${fbc.length}）`)
      const bad = defs.filter((d) => {
        if (typeof d.price === "number") return d.rate !== d.price / 5
        return d.rate !== "unknown"
      }).map((d) => d.id)
      check(bad.length === 0, `倍率=price/5 且未知价格保 unknown${bad.length ? `（异常 ${bad.join(",")}）` : ""}`)
    }
  } catch (e) {
    check(false, `MODEL_DEFS 校验失败：${brief(e)}`)
  }

  // ---------- 7. 源码纪律：本机路径 / token / localhost 上游 ----------
  // Tests may deliberately contain probe placeholders; token scanning targets runtime source.
  const sourceFiles = [
    join(root, "index.mjs"),
    ...walk(srcDir, [".mjs"]),
    ...walk(join(root, "scripts"), [".mjs"]),
    join(root, "package.json"),
    join(root, "README.md"),
    ...walk(join(root, "skills"), [".md"]),
  ].filter((p) => existsSync(p))
  const forbidden = [
    [/[A-Za-z]:\\Users\\/, "本机用户路径"],
    [/D:\\DSH/i, "本机 DSH 路径"],
    [/\bsk-[A-Za-z0-9_-]{20,}/, "疑似 API key"],
    [/\beyJ[A-Za-z0-9_-]{20,}/, "疑似 JWT"],
    [/\bgh[pousr]_[A-Za-z0-9]{20,}/, "疑似 GitHub token"],
    [/github_pat_[A-Za-z0-9_]{20,}/, "疑似 GitHub fine-grained token"],
  ]
  for (const file of sourceFiles) {
    const text = readFileSync(file, "utf8")
    for (const [re, label] of forbidden) check(!re.test(text), `${rel(file)} 无 ${label}`)
  }

  const upstreamFiles = [
    join(root, "index.mjs"),
    join(root, "package.json"),
    join(root, "README.md"),
    ...walk(srcDir, [".mjs"]),
    ...walk(join(root, "page"), [".js", ".html"]),
    ...walk(join(root, "skills"), [".md"]),
  ].filter((p) => existsSync(p))
  const localhostRe = /(?:https?:\/\/)?(?:localhost|127\.0\.0\.1)(?::\d+)?/i
  for (const file of upstreamFiles) {
    check(!localhostRe.test(readFileSync(file, "utf8")), `${rel(file)} 无硬编码 localhost 上游`)
  }

  // ---------- 8. 编码纪律（U+FFFD / 控制字符）----------
  const textFiles = [
    join(root, "index.mjs"),
    join(root, "package.json"),
    join(root, "README.md"),
    ...walk(srcDir, [".mjs"]),
    ...walk(join(root, "scripts"), [".mjs"]),
    ...walk(join(root, "tests"), [".mjs"]),
    ...walk(join(root, "page"), [".js", ".html", ".css"]),
    ...walk(join(root, "docs"), [".md", ".txt"]),
    ...walk(join(root, "skills"), [".md"]),
  ].filter((p) => existsSync(p))
  for (const file of textFiles) {
    const text = readFileSync(file, "utf8")
    check(!text.includes("\uFFFD"), `${rel(file)} 无 U+FFFD`)
    const ctrl = text.match(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/)
    check(!ctrl, `${rel(file)} 无控制字符${ctrl ? ` U+${ctrl[0].codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}` : ""}`)
  }
}

await main().catch((e) => problems.push(`check.mjs 自身异常：${brief(e)}`))

console.log("PASS:")
ok.forEach((x) => console.log("  ✓", x))
if (problems.length) {
  console.log("\nFAIL:")
  problems.forEach((x) => console.log("  ✗", x))
  process.exitCode = 1
} else {
  console.log(`\n全部 ${ok.length} 项通过。`)
}
