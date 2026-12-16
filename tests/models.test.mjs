// 直接 import 真实 src/provider.mjs，断言完整目录与契约形状。
import { after, test } from "node:test"
import assert from "node:assert/strict"
import * as providerModule from "../src/provider.mjs"

const {
  PROVIDER, PROVIDER_NAME, BASE, ICON, SDK,
  MODEL_DEFS, modelEntry, modelsForConfig, modelsForProvider,
} = providerModule

let assertionCount = 0
const eq = (actual, expected, message) => { assertionCount++; assert.equal(actual, expected, message) }
const ok = (value, message) => { assertionCount++; assert.ok(value, message) }
const deepEq = (actual, expected, message) => { assertionCount++; assert.deepEqual(actual, expected, message) }
after(() => process.stdout.write(`ASSERTIONS=${assertionCount}\n`))

const MAIN_IDS = [
  "stealth/ox-alpha",
  "stealth/space-bunny-alpha",
  "deepseek/deepseek-v4-pro",
  "minimax/minimax-m3",
  "openai/gpt-5.6-luna",
  "openai/gpt-6-luna",
  "openai/gpt-6.1-sol",
  "openai/gpt-6.1-terra",
  "google/gemini-4-argon",
  "upstage/solar-pro4",
  "upstage/solar-mini4",
  "google/gemini-3.8-flash",
  "meta/muse-spark-1.3-contributor",
  "meta/muse-spark-1.2-contributor",
  "deepseek/deepseek-v4-flash",
  "deepseek/deepseek-v4-flash-fast",
  "mimo/mimo-v2.5",
  "mimo/mimo-v2.6-pro",
  "anthropic/claude-fable-5.1",
  "z-ai/glm-5.3-flash",
  "z-ai/glm-5.2",
  "crof/kimi-k3-eco",
  "openai/gpt-5.6-luna-es",
]

const FBC_IDS = [
  "fbc/deepseek-flash-slow",
  "fbc/mimo-slow",
  "fbc/muse-ember-1.1-free",
  "fbc/beam-free",
  "fbc/nemotron-3.5-lightning",
  "fbc/glyph-cluster",
  "fbc/deepseek-v4-flash-efficient",
  "fbc/flint-1.1",
  "fbc/claude-haiku-5.5-100k",
]

const ALL_IDS = [...MAIN_IDS, ...FBC_IDS]
const FREE_IDS = [
  "stealth/space-bunny-alpha",
  "upstage/solar-mini4",
  "fbc/deepseek-flash-slow",
  "fbc/mimo-slow",
  "fbc/muse-ember-1.1-free",
  "fbc/beam-free",
  "fbc/nemotron-3.5-lightning",
  "fbc/glyph-cluster",
  "fbc/flint-1.1",
]
const MODALITY_KEYS = ["text", "image", "audio", "video", "pdf"]
const REQUIRED_EXPORTS = [
  "BASE", "ICON", "MODEL_DEFS", "PROVIDER", "PROVIDER_NAME", "SDK",
  "modelEntry", "modelsForConfig", "modelsForProvider",
].sort()

const configModels = modelsForConfig()
const dynamicModels = modelsForProvider()

test("导出面包含规定项且没有任何 tool", () => {
  for (const key of REQUIRED_EXPORTS) ok(key in providerModule, `src/provider.mjs 导出 ${key}`)
  ok(!("tool" in providerModule), "没有 tool 导出")
  ok(!Object.keys(providerModule).some((key) => /tool/i.test(key)), "没有任何 tool/tools 命名导出")
})

test("provider 常量与站点一致", () => {
  eq(PROVIDER, "freebuff", "provider id")
  eq(PROVIDER_NAME, "Freebuff", "provider name")
  eq(BASE, "https://www.codebuff.com/api/v1", "base URL")
  eq(SDK, "@ai-sdk/openai-compatible", "SDK")
  ok(typeof ICON === "string" && ICON.startsWith("data:image/"), "ICON 是内联图标")
})

test("23 个主模型与 9 个 fbc/目录路由全部存在，静态与动态都可见", () => {
  eq(MAIN_IDS.length, 23, "主模型数")
  eq(FBC_IDS.length, 9, "fbc/目录路由数")
  eq(ALL_IDS.length, 32, "总模型数")
  for (const id of ALL_IDS) {
    ok(Object.prototype.hasOwnProperty.call(configModels, id), `config 含 ${id}`)
    ok(Object.prototype.hasOwnProperty.call(dynamicModels, id), `provider.models 含 ${id}`)
    eq(configModels[id].api.id, id, `config api.id=${id}`)
    eq(dynamicModels[id].api.id, id, `provider api.id=${id}`)
  }
})

test("所有 id 唯一，没有重名覆盖或隐藏", () => {
  eq(MODEL_DEFS.length, 32, "MODEL_DEFS 长度")
  eq(new Set(MODEL_DEFS.map((d) => d.id)).size, 32, "MODEL_DEFS id 唯一")
  eq(Object.keys(configModels).length, 32, "config 模型数")
  eq(Object.keys(dynamicModels).length, 32, "provider 模型数")
  deepEq(Object.keys(configModels).sort(), [...ALL_IDS].sort(), "config 目录与清单一致")
  deepEq(Object.keys(dynamicModels).sort(), [...ALL_IDS].sort(), "provider 目录与清单一致")
})

test("free 只给已知免费模型，未知价格不冒充免费", () => {
  const actualFree = MODEL_DEFS.filter((d) => d.free === true).map((d) => d.id).sort()
  deepEq(actualFree, [...FREE_IDS].sort(), "free 集合精确匹配")
  for (const def of MODEL_DEFS) {
    const expected = FREE_IDS.includes(def.id)
    eq(def.free, expected, `def free ${def.id}`)
    eq(configModels[def.id].free, expected, `config free ${def.id}`)
    eq(dynamicModels[def.id].free, expected, `provider free ${def.id}`)
  }
  const unknownDefs = MODEL_DEFS.filter((d) => d.price === null)
  eq(unknownDefs.length, 5, "未知价格模型数")
  for (const def of unknownDefs) {
    eq(typeof def.rate, "string", `未知价格 rate 是字符串 ${def.id}`)
    eq(def.free, false, `未知价格不 free ${def.id}`)
    eq(configModels[def.id].free, false, `config 未知价格不 free ${def.id}`)
    eq(dynamicModels[def.id].free, false, `provider 未知价格不 free ${def.id}`)
    ok(!configModels[def.id].cost || configModels[def.id].cost.input !== 0, `未知价格不写 cost=0 ${def.id}`)
  }
})

test("已知倍率严格等于 price/5，含峰值与新账号价", () => {
  const priced = MODEL_DEFS.filter((d) => typeof d.price === "number")
  eq(priced.length, 27, "数值价格模型数")
  for (const def of priced) {
    const expected = def.price / 5
    eq(def.rate, expected, `def rate ${def.id}`)
    eq(configModels[def.id].rate, expected, `config rate ${def.id}`)
    eq(dynamicModels[def.id].rate, expected, `provider rate ${def.id}`)
  }
  eq(configModels["deepseek/deepseek-v4-flash-fast"].peakRate, 10, "offpeak 25 FB -> 5x，peak 50 FB -> 10x")
  eq(configModels["meta/muse-spark-1.3-contributor"].newAccountRate, 4, "新账号 20 FB -> 4x")
})

test("provider.models 能力位五类布尔齐全，api.id 等于上游 id", () => {
  for (const [id, model] of Object.entries(dynamicModels)) {
    for (const key of MODALITY_KEYS) {
      eq(typeof model.capabilities.input[key], "boolean", `input.${key} 布尔 ${id}`)
      eq(typeof model.capabilities.output[key], "boolean", `output.${key} 布尔 ${id}`)
    }
    eq(typeof model.capabilities.reasoning, "boolean", `reasoning 布尔 ${id}`)
    eq(typeof model.capabilities.attachment, "boolean", `attachment 布尔 ${id}`)
    eq(typeof model.capabilities.toolcall, "boolean", `capabilities.toolcall 布尔 ${id}`)
    eq(typeof model.reasoning, "boolean", `顶层 reasoning 布尔 ${id}`)
    eq(typeof model.attachment, "boolean", `顶层 attachment 布尔 ${id}`)
    eq(model.toolcall, true, `顶层 toolcall ${id}`)
    ok(!("tool_call" in model), `动态模型无 tool_call ${id}`)
    eq(model.api.id, id, `api.id=${id}`)
    ok(Array.isArray(model.tag) && model.tag.length > 0, `tag 非空 ${id}`)
    ok("rateWas" in model, `rateWas 字段存在 ${id}`)
  }
})

test("config 静态形态用 modalities 数组、tool_call、variants、limit", () => {
  for (const def of MODEL_DEFS) {
    const model = configModels[def.id]
    eq(model.tool_call, true, `静态 tool_call ${def.id}`)
    ok(!("toolcall" in model), `静态模型无 toolcall ${def.id}`)
    ok(Array.isArray(model.modalities.input), `modalities.input 是数组 ${def.id}`)
    ok(Array.isArray(model.modalities.output), `modalities.output 是数组 ${def.id}`)
    eq(model.modalities.input.includes("image"), def.multimodal === true, `多模态声明 ${def.id}`)
    deepEq(Object.keys(model.variants), def.efforts, `effort variants ${def.id}`)
    eq(typeof model.limit.context, "number", `limit.context ${def.id}`)
    eq(typeof model.limit.output, "number", `limit.output ${def.id}`)
    eq(typeof model.free, "boolean", `free 布尔 ${def.id}`)
    eq(typeof model.capabilities.input.image, "boolean", `input.image 布尔 ${def.id}`)
  }
})

test("关键元数据完整：实验/隐藏/条件免费/退出/封禁理由都可见", () => {
  eq(configModels["stealth/ox-alpha"].warning, "Anonymous provider retains prompts", "匿名保留提示可见")
  eq(configModels["openai/gpt-6.1-sol"].sessionLimit, "1 session/day", "每日 1 会话")
  eq(configModels["openai/gpt-6.1-terra"].sessionLimit, "2 sessions/day", "每日 2 会话")
  eq(configModels["google/gemini-4-argon"].leavingSoon, true, "Gemini 4 Argon 即将下线")
  eq(configModels["google/gemini-3.8-flash"].leavingSoon, true, "Gemini 3.8 Flash 即将下线")
  eq(configModels["meta/muse-spark-1.2-contributor"].superseded, true, "Muse Spark 1.2 已被取代")
  eq(configModels["z-ai/glm-5.2"].referralUnlock, true, "GLM 5.2 邀请解锁")
  eq(configModels["crof/kimi-k3-eco"].via, "CrofAI", "Kimi K3 走 CrofAI")
  eq(configModels["openai/gpt-5.6-luna-es"].evaluationOnly, true, "Codex test 仅评估")
  for (const id of FBC_IDS.slice(0, 6)) {
    ok(configModels[id].tag.includes("free-conditional"), `条件免费 tag ${id}`)
    ok(configModels[id].tag.includes("low-endless-usage"), `低用量无限 tag ${id}`)
  }
})

test("modelEntry 不产生 tool 字段，也不使用过时 apiId", () => {
  for (const dynamic of [true, false]) {
    const entry = modelEntry(MODEL_DEFS[0], { dynamic })
    ok(!("tool" in entry), `模型条目无 tool 字段 dynamic=${dynamic}`)
    ok(!("apiId" in entry), `模型条目无 apiId dynamic=${dynamic}`)
  }
})
