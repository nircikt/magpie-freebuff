// Bundled skill regressions: the operational knowledge must ship and stay aligned
// with the guard/protocol code. These tests are intentionally static.
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync, statSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const skillDir = join(root, "skills", "magpie-freebuff")
const skillPath = join(skillDir, "SKILL.md")
const skill = existsSync(skillPath) ? readFileSync(skillPath, "utf8") : ""
const refs = ["guard.md", "troubleshooting.md", "protocol.md"]

test("skill is bundled and shipped", () => {
  assert.ok(existsSync(skillPath), "SKILL.md exists")
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  assert.ok(pkg.files.includes("skills"), "package.json files includes skills")
  assert.ok(pkg.keywords.includes("skill"), "package keywords includes skill")
})

test("skill frontmatter is valid and discoverable", () => {
  const fm = skill.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/)
  assert.ok(fm, "YAML frontmatter")
  assert.match(fm[1], /^name:\s*magpie-freebuff\s*$/m)
  const desc = (fm[1].match(/^description:\s*"([\s\S]*?)"\s*$/m) ?? [])[1] ?? ""
  assert.ok(desc.length >= 80, "description is long enough")
  assert.match(desc, /freebuff/i)
  assert.match(fm[1], /^allowed-tools:\s*.+$/m)
})

test("skill references exist and are non-empty", () => {
  for (const ref of refs) {
    const p = join(skillDir, "references", ref)
    assert.ok(existsSync(p), `${ref} exists`)
    assert.ok(statSync(p).size > 500, `${ref} is non-empty`)
    assert.ok(skill.includes(`references/${ref}`), `SKILL.md links ${ref}`)
  }
})

test("skill covers every guard code and the manual-clear contract", () => {
  for (const code of [
    "third_party_client_warning",
    "free_mode_cli_required",
    "account_suspended",
    "banned",
    "account_banned",
  ]) {
    assert.ok(skill.includes(code), `skill covers ${code}`)
  }
  assert.match(skill, /freebuff-guard\.json/)
  assert.match(skill, /clear_guard/)
  assert.match(skill, /不要自动重试/)
  assert.match(skill, /HTTP 200/)
  assert.match(skill, /8 MiB/)
})
