#!/usr/bin/env node
// verify-release.mjs - seven live release gates for magpie-freebuff.
// Usage: node scripts/verify-release.mjs . <tag> [specSubstr]
// Every gate prints PASS or FAIL. Any FAIL sets exit code 1.
// An uninitialized git repo / missing gh / missing magpie is a FAIL, not a crash.
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

const argv = process.argv.slice(2)
let repoDir = "."
let tag = ""
let specNeedle = ""
if (argv[0] === "." || argv[0] === ".." || String(argv[0]).includes("/") || String(argv[0]).includes("\\")) {
  repoDir = argv[0]
  tag = argv[1] ?? ""
  specNeedle = argv[2] ?? ""
} else {
  tag = argv[0] ?? ""
  specNeedle = argv[1] ?? ""
}
if (!tag) {
  console.error("usage: node scripts/verify-release.mjs . <tag> [specSubstr]")
  process.exit(2)
}
repoDir = resolve(repoDir)

const fails = []
const cleanEnv = {
  ...process.env,
  HTTP_PROXY: "", HTTPS_PROXY: "", ALL_PROXY: "",
  http_proxy: "", https_proxy: "", all_proxy: "",
}
const VERSION_CODE = "JSON.parse(require('node:fs').readFileSync(process.argv[1],'utf8')).version"

function redact(s) {
  return String(s)
    .replace(/\x1b\[[0-9;]*m/g, "")
    .replace(/\bgh[pousr]_[A-Za-z0-9]{16,}/gi, "[REDACTED]")
    .replace(/github_pat_[A-Za-z0-9_]{16,}/gi, "[REDACTED]")
    .replace(/\bsk-[A-Za-z0-9_-]{16,}/g, "[REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]{16,}/g, "[REDACTED]")
    .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, "Bearer [REDACTED]")
}
function briefError(e) {
  const raw = String(e?.stderr || e?.stdout || e?.message || e)
  return redact(raw.split(/\r?\n/).filter(Boolean).slice(0, 3).join(" | ").slice(0, 400))
}
function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    cwd: opts.cwd,
    encoding: "utf8",
    env: cleanEnv,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    timeout: opts.timeout ?? 45_000,
    maxBuffer: 10 * 1024 * 1024,
  }).trim()
}
const git = (...args) => run("git", args, { cwd: repoDir })
const short = (s) => (s ? s.slice(0, 7) : "none")
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

console.log(`verify-release: tag=${tag} repoDir=${repoDir}`)

let pkg = null
let head = ""
let slug = "nircikt/magpie-freebuff"
try {
  pkg = JSON.parse(readFileSync(join(repoDir, "package.json"), "utf8"))
} catch (e) {
  // gate 3 and 7 report this precisely; do not crash here.
}
try {
  const remote = git("config", "--get", "remote.origin.url")
  const m = remote.match(/github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/)
  if (m) slug = m[1]
} catch { /* default target slug stays in place */ }

function gate(num, label, fn) {
  console.log(`\n== ${num}/7 ${label} ==`)
  try {
    const result = fn()
    if (result.ok) console.log(`PASS ${num}/7 ${label}: ${result.msg}`)
    else {
      fails.push(`${num}/7 ${label}: ${result.msg}`)
      console.log(`FAIL ${num}/7 ${label}: ${result.msg}`)
    }
  } catch (e) {
    const msg = briefError(e)
    fails.push(`${num}/7 ${label}: ${msg}`)
    console.log(`FAIL ${num}/7 ${label}: ${msg}`)
  }
}

function pluginLine() {
  const providerIds = Object.keys(pkg?.magpie?.providers ?? {})
  const needle = specNeedle || providerIds[0] || pkg?.name || "freebuff"
  const lines = run("magpie", ["plugin", "list"]).split(/\r?\n/)
  const idx = lines.findIndex((l) => l.includes(needle) && !/keepalive/i.test(l))
  return idx < 0 ? null : lines[idx].trim()
}
function parseSpec(line) {
  const m = String(line).match(/^(.*?)(?:\s+\(([^)]*)\))?\s+(on|off)\s*$/)
  const spec = (m?.[1] ?? String(line)).trim()
  const shown = m?.[2] ? (m[2].match(/\d+\.\d+\.\d+/) ?? [])[1] : undefined
  return { spec, shown, state: m?.[3] ?? "" }
}
function installedPackagePath(spec) {
  const home = process.env.USERPROFILE || process.env.HOME || ""
  return join(home, ".config", "magpie", "plugins", "node_modules", pkg?.name ?? "magpie-freebuff", "package.json")
}

gate(1, "working tree clean", () => {
  const dirty = git("status", "--porcelain")
  return dirty === ""
    ? { ok: true, msg: "clean" }
    : { ok: false, msg: dirty ? `dirty: ${dirty.split(/\r?\n/).slice(0, 5).join(" | ")}` : "git status produced no output" }
})

gate(2, "HEAD == tag commit", () => {
  head = git("rev-parse", "HEAD")
  const tagSha = git("rev-list", "-n1", `${tag}^{}`)
  return tagSha === head
    ? { ok: true, msg: `HEAD ${short(head)} == ${tag} ${short(tagSha)}` }
    : { ok: false, msg: `HEAD ${short(head)} != ${tag} ${short(tagSha)}` }
})

gate(3, "package version == tag", () => {
  const want = tag.replace(/^v/, "")
  const version = run("node", ["-p", VERSION_CODE, join(repoDir, "package.json")])
  return version === want
    ? { ok: true, msg: `package.json ${version} == ${want}` }
    : { ok: false, msg: `package.json ${version} != ${want}` }
})

gate(4, "GitHub Release published", () => {
  const rel = JSON.parse(run("gh", ["release", "view", tag, "--repo", slug, "--json", "tagName,isDraft,url"]))
  const ok = rel.tagName === tag && rel.isDraft === false && !!rel.url
  return { ok, msg: ok ? `${slug} ${tag} published (${rel.url})` : `tagName=${rel.tagName} isDraft=${rel.isDraft} url=${rel.url ?? "none"}` }
})

gate(5, "remote tag commit == HEAD", () => {
  if (!head) head = git("rev-parse", "HEAD")
  const ref = JSON.parse(run("gh", ["api", `repos/${slug}/git/ref/tags/${encodeURIComponent(tag)}`]))
  let sha = ref?.object?.sha ?? ""
  if (ref?.object?.type === "tag") {
    const obj = JSON.parse(run("gh", ["api", `repos/${slug}/git/tags/${encodeURIComponent(sha)}`]))
    sha = obj?.object?.sha ?? ""
  }
  return sha && sha === head
    ? { ok: true, msg: `remote tag commit ${short(sha)} == HEAD ${short(head)}` }
    : { ok: false, msg: `remote tag commit ${short(sha)} != HEAD ${short(head)}` }
})

gate(6, "magpie registered and on", () => {
  const line = pluginLine()
  if (!line) return { ok: false, msg: `plugin not registered for ${specNeedle || "freebuff"}` }
  const { state } = parseSpec(line)
  if (!/\bon\b/.test(String(line)) || state === "off") {
    return { ok: false, msg: `plugin registered but off: ${line.slice(0, 200)}` }
  }
  const providerIds = Object.keys(pkg?.magpie?.providers ?? {})
  if (providerIds.length === 0) {
    return { ok: false, msg: "package.json declares no providers" }
  }
  const providerText = run("magpie", ["providers"])
  const bad = []
  for (const id of providerIds) {
    const re = new RegExp(`\\b${escapeRe(id)}\\b`, "i")
    const pl = providerText.split(/\r?\n/).find((l) => re.test(l))
    if (!pl) bad.push(`${id}: not listed`)
    else if (/switched off/i.test(pl)) bad.push(`${id}: switched off`)
  }
  return bad.length === 0
    ? { ok: true, msg: `plugin on; providers on: ${providerIds.join(",")}` }
    : { ok: false, msg: bad.join("; ") }
})

gate(7, "installed version == release version", () => {
  const want = tag.replace(/^v/, "")
  const line = pluginLine()
  if (!line) return { ok: false, msg: `plugin line missing for ${specNeedle || "freebuff"}` }
  const { spec, shown } = parseSpec(line)
  if (!head) head = git("rev-parse", "HEAD")
  const problems = []
  if (shown && shown !== want) problems.push(`magpie shows ${shown} != ${want}`)

  if (/^[A-Za-z]:[\\/]/.test(spec)) {
    const pj = join(spec, "package.json")
    if (!existsSync(pj)) problems.push(`local spec package.json missing: ${pj}`)
    else {
      const v = run("node", ["-p", VERSION_CODE, pj])
      if (v !== want) problems.push(`local spec version ${v} != ${want}`)
      const skill = join(dirname(pj), "skills", "magpie-freebuff", "SKILL.md")
      if (!existsSync(skill)) problems.push(`local spec skill missing: ${skill}`)
    }
    try {
      const installedHead = run("git", ["rev-parse", "HEAD"], { cwd: spec })
      if (installedHead !== head) problems.push(`local spec HEAD ${short(installedHead)} != ${short(head)}`)
    } catch (e) {
      problems.push(`local spec HEAD unreadable: ${briefError(e)}`)
    }
  } else {
    const sha = (spec.match(/#([0-9a-f]{7,40})/i) ?? [])[1]
    if (!sha || !head.toLowerCase().startsWith(sha.toLowerCase())) {
      problems.push(`spec sha ${sha ?? "none"} does not match HEAD ${short(head)}`)
    }
    const pj = installedPackagePath(spec)
    if (!existsSync(pj)) problems.push(`installed package.json missing: ${pj}`)
    else {
      const v = run("node", ["-p", VERSION_CODE, pj])
      if (v !== want) problems.push(`installed package version ${v} != ${want}`)
      const skill = join(dirname(pj), "skills", "magpie-freebuff", "SKILL.md")
      if (!existsSync(skill)) problems.push(`installed skill missing: ${skill}`)
    }
  }
  return problems.length === 0
    ? { ok: true, msg: `spec resolves to ${want}` }
    : { ok: false, msg: problems.join("; ") }
})

console.log(`\nRESULT: ${fails.length} fail`)
if (fails.length) process.exitCode = 1
