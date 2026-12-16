// Freebuff self-check regressions. Direct imports of real plugin source.
// Temporary red while other agents finish the implementation is expected; this file itself must parse.
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const moduleUrl = (p) => pathToFileURL(join(root, p)).href
const SKIP = new Set(["node_modules", ".git", "dist", "coverage", ".tmp-protocol", "tmp", "temp", "scratch"])

async function safeImport(p) {
  try { return await import(moduleUrl(p)) }
  catch (e) { return { __error: e } }
}
const indexMod = await safeImport("index.mjs")
const providerMod = await safeImport("src/provider.mjs")
const errorsMod = await safeImport("src/errors.mjs")
const authMod = await safeImport("src/auth.mjs")

function importFailure(mod, label) {
  return mod?.__error ? `${label} import failed: ${mod.__error?.message ?? mod.__error}` : ""
}
function factories(mod) {
  return Object.entries(mod).filter(([key, value]) => key !== "__error" && typeof value === "function")
}
let hooksCache = null
async function hooksOf() {
  if (hooksCache) return hooksCache
  const fs = factories(indexMod)
  assert.equal(fs.length, 1, "index.mjs must export exactly one plugin factory")
  hooksCache = await fs[0][1]({ client: {} }, { fetch: globalThis.fetch })
  return hooksCache
}
function walk(dir, exts) {
  const out = []
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    let st
    try { st = statSync(p) } catch { continue }
    if (st.isDirectory()) {
      if (!SKIP.has(name)) out.push(...walk(p, exts))
    } else if (exts.some((e) => name.endsWith(e))) {
      out.push(p)
    }
  }
  return out
}
const rel = (p) => relative(root, p).replace(/\\/g, "/")

test("entry exports exactly one factory and no tool surface", async () => {
  assert.equal(importFailure(indexMod, "index.mjs"), "", importFailure(indexMod, "index.mjs"))
  const fs = factories(indexMod)
  assert.equal(fs.length, 1, `factory count was ${fs.length}`)
  assert.ok(!Object.prototype.hasOwnProperty.call(indexMod, "tool"), "index.mjs exported tool")
  const hooks = await fs[0][1]({ client: {} }, { fetch: globalThis.fetch })
  assert.ok(hooks && typeof hooks.config === "function", "config hook missing")
  assert.ok(hooks?.auth && typeof hooks.auth === "object", "auth hook missing")
  assert.ok(hooks?.provider && typeof hooks.provider.models === "function", "provider.models missing")
  assert.equal(hooks.tool, undefined, "hooks.tool must be absent")
  assert.equal(hooks._internal?.toolsOf, undefined, "hooks._internal.toolsOf must be absent")
})

test("exported hooks contain no tool/tools/toolsOf key or literal", async () => {
  const hooks = await hooksOf()
  const seen = new Set()
  const found = []
  const visit = (value, path) => {
    if (!value || typeof value !== "object" || seen.has(value)) return
    seen.add(value)
    for (const [key, val] of Object.entries(value)) {
      const here = `${path}.${key}`
      if (key === "tool" || key === "tools" || key === "toolsOf") found.push(here)
      if (typeof val === "string" && val === "tool") found.push(`${here}="tool"`)
      if (val && typeof val === "object") visit(val, here)
    }
  }
  visit(hooks, "hooks")
  assert.deepEqual(found, [], `tool surface found at ${found.join(", ")}`)
})

test("model catalog has 23 primary models plus 9 fbc/catalog routes", async () => {
  assert.equal(importFailure(providerMod, "src/provider.mjs"), "", importFailure(providerMod, "src/provider.mjs"))
  const defs = providerMod.MODEL_DEFS
  assert.ok(Array.isArray(defs), "MODEL_DEFS is not an array")
  const fbc = defs.filter((d) => String(d.id).startsWith("fbc/"))
  assert.equal(fbc.length, 9, `fbc route count was ${fbc.length}`)
  assert.equal(defs.length - fbc.length, 23, `primary model count was ${defs.length - fbc.length}`)
  assert.equal(defs.length, 32, `MODEL_DEFS length was ${defs.length}`)
  assert.ok(fbc.every((d) => (d.tags ?? []).includes("fbc-route") || (d.tags ?? []).includes("catalog")), "fbc/catalog tag missing")
})

test("price conversion follows rate = price / 5", async () => {
  assert.equal(importFailure(providerMod, "src/provider.mjs"), "", importFailure(providerMod, "src/provider.mjs"))
  const defs = providerMod.MODEL_DEFS ?? []
  for (const d of defs) {
    if (typeof d.price === "number") {
      assert.equal(d.rate, d.price / 5, `${d.id}: rate != price/5`)
    } else {
      assert.equal(d.rate, "unknown", `${d.id}: unknown price must keep unknown rate`)
    }
  }
})

test("auth methods expose a non-empty prompt surface", async () => {
  const hooks = await hooksOf()
  const methods = hooks.auth?.methods
  assert.ok(Array.isArray(methods) && methods.length > 0, "auth.methods is empty")
  const hasPrompts = methods.some((m) =>
    (Array.isArray(m?.prompts) && m.prompts.length > 0) ||
    (Array.isArray(m?.questions) && m.questions.length > 0))
  assert.ok(hasPrompts, "no auth method declares non-empty prompts/questions")
})

test("error mapping keeps model/auth/rate/server statuses distinct", async () => {
  assert.equal(importFailure(errorsMod, "src/errors.mjs"), "", importFailure(errorsMod, "src/errors.mjs"))
  assert.equal(errorsMod.asApiError(404, { code: "model_not_found" }).status, 404)
  assert.equal(errorsMod.asApiError(401, { code: "invalid_token" }).status, 401)
  const rate = errorsMod.asApiError(429, {})
  assert.equal(rate.status, 429)
  assert.equal(rate.retryAfter, 60)
  assert.equal(errorsMod.asApiError(500, {}).status, 500)
  assert.equal(errorsMod.retryAfterSeconds("12"), 12)
  assert.equal(errorsMod.retryAfterSeconds("120"), 60)
})

test("token helpers are key-first and empty key falls back to access", async () => {
  assert.equal(importFailure(authMod, "src/auth.mjs"), "", importFailure(authMod, "src/auth.mjs"))
  assert.equal(authMod.tokenOf({ key: "K", access: "A" }), "K")
  assert.equal(authMod.tokenOf({ key: "", access: "A" }), "A")
  assert.ok(!authMod.tokenOf(null), "tokenOf(null) must be falsy")
  assert.equal(authMod.successOf({ type: "api", key: "K" }).type, "success")
})

test("README has no old cat-clash repository name", () => {
  const readme = readFileSync(join(root, "README.md"), "utf8")
  assert.ok(!/cat-clash/i.test(readme), "README still mentions cat-clash")
})

test("no hardcoded localhost upstream outside gateway docs", () => {
  const files = [
    join(root, "index.mjs"),
    join(root, "package.json"),
    join(root, "README.md"),
    ...walk(join(root, "src"), [".mjs"]),
  ].filter((p) => existsSync(p))
  const re = /(?:https?:\/\/)?(?:localhost|127\.0\.0\.1)(?::\d+)?/i
  const hits = files.filter((p) => re.test(readFileSync(p, "utf8"))).map(rel)
  assert.deepEqual(hits, [], `hardcoded loopback upstream in ${hits.join(", ")}`)
})
