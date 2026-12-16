// Freebuff 模型目录事实源。只描述模型，不含登录、转发、额度或任何 tool 导出。
// 价格单位：Freebucks/小时；1 小时 = 5 FB，因此倍率 rate = price / 5。
// price=null 表示厂商未公开价格：rate 保持字符串 "unknown"，绝不伪造 free/cost=0。
import { createRequire } from "node:module"

export const PROVIDER = "freebuff"
export const PROVIDER_NAME = "Freebuff"
export const BASE = "https://www.codebuff.com/api/v1"
export const SDK = "@ai-sdk/openai-compatible"
export const ICON = createRequire(import.meta.url)("../package.json").magpie.icon

const TEXT_ONLY = { text: true, image: false, audio: false, video: false, pdf: false }
const EFFORTS_BASIC = ["low", "efficient", "high", "max", "ultra"]
const EFFORTS_REASONING = ["low", "medium", "high", "xhigh", "max", "ultra"]

const rateFor = (price) => {
  if (price === null || price === undefined) return "unknown"
  if (typeof price === "number") return price / 5
  return price
}

function defineModel(fields) {
  const { id, name, price = null, efforts = EFFORTS_BASIC, ...rest } = fields
  return {
    ...rest,
    id,
    name,
    price,
    priceLabel: rest.priceLabel ?? (price === null ? "unknown" : `${price} Freebucks/hour`),
    rate: rateFor(price),
    free: price === 0,
    context: rest.context ?? 1_000_000,
    output: rest.output ?? 32_000,
    efforts: [...efforts],
    reasoning: rest.reasoning ?? false,
    attachment: rest.attachment ?? false,
    multimodal: rest.multimodal ?? false,
    tags: rest.tags ?? [],
    rateWas: rest.rateWas ?? null,
  }
}

// 23 个主模型 + 6 个 fbc 条件免费路由，全部公开列出，不做隐藏或过滤。
export const MODEL_DEFS = [
  defineModel({
    id: "stealth/ox-alpha", name: "Ox Alpha", price: null,
    context: 1_000_000, multimodal: true, attachment: true,
    tags: ["experimental", "server-side", "multimodal", "anonymous-retains-prompts"],
    warning: "Anonymous provider retains prompts",
  }),
  defineModel({
    id: "stealth/space-bunny-alpha", name: "Space Bunny Alpha", price: 0,
    context: 1_000_000, multimodal: true, attachment: true,
    tags: ["free", "multimodal", "experimental"],
  }),
  defineModel({
    id: "deepseek/deepseek-v4-pro", name: "DeepSeek V4 Pro", price: null,
    reasoning: true, efforts: EFFORTS_REASONING,
    tags: ["premium", "reasoning-high"],
  }),
  defineModel({
    id: "minimax/minimax-m3", name: "MiniMax M3", price: null,
    tags: ["premium", "fastest"],
  }),
  defineModel({ id: "openai/gpt-5.6-luna", name: "GPT-5.6 Luna", price: 20, efforts: EFFORTS_REASONING, tags: ["frontier"] }),
  defineModel({ id: "openai/gpt-6-luna", name: "GPT-6 Luna", price: 20, efforts: EFFORTS_REASONING, tags: ["frontier"] }),
  defineModel({
    id: "openai/gpt-6.1-sol", name: "GPT-6.1 Sol", price: 250, efforts: EFFORTS_REASONING,
    tags: ["frontier", "one-session-per-day"], sessionLimit: "1 session/day",
  }),
  defineModel({
    id: "openai/gpt-6.1-terra", name: "GPT-6.1 Terra", price: 150, efforts: EFFORTS_REASONING,
    tags: ["frontier", "two-sessions-per-day"], sessionLimit: "2 sessions/day",
  }),
  defineModel({
    id: "google/gemini-4-argon", name: "Gemini 4 Argon", price: 100, efforts: EFFORTS_REASONING,
    tags: ["frontier", "leaving-soon"], leavingSoon: true,
  }),
  defineModel({
    id: "upstage/solar-pro4", name: "Solar Pro 4", price: 10,
    reasoning: true, efforts: EFFORTS_REASONING, tags: ["reasoning"],
  }),
  defineModel({ id: "upstage/solar-mini4", name: "Solar Mini 4.5", price: 0, tags: ["free"] }),
  defineModel({
    id: "google/gemini-3.8-flash", name: "Gemini 3.8 Flash", price: 80,
    context: 1_000_000, efforts: EFFORTS_REASONING,
    tags: ["frontier", "long-context", "leaving-soon"], leavingSoon: true,
  }),
  defineModel({
    id: "meta/muse-spark-1.3-contributor", name: "Muse Spark 1.3", price: 15,
    tags: ["new-account-limited"], newAccountPrice: 20,
  }),
  defineModel({
    id: "meta/muse-spark-1.2-contributor", name: "Muse Spark 1.2", price: 15,
    tags: ["superseded"], superseded: true,
  }),
  defineModel({
    id: "deepseek/deepseek-v4-flash", name: "DeepSeek V4.1 Flash", price: 15,
    reasoning: true, efforts: EFFORTS_REASONING, tags: ["flash", "reasoning"],
  }),
  defineModel({
    id: "deepseek/deepseek-v4-flash-fast", name: "DeepSeek V4.1 Flash Fast", price: 25,
    reasoning: true, efforts: EFFORTS_REASONING,
    tags: ["flash", "offpeak-peak"], peakPrice: 50,
  }),
  defineModel({ id: "mimo/mimo-v2.5", name: "MiMo v2.6 Flash Fast", price: 10, tags: ["fast"] }),
  defineModel({
    id: "mimo/mimo-v2.6-pro", name: "MiMo 2.6 Pro", price: 25,
    reasoning: true, efforts: EFFORTS_REASONING, tags: ["pro", "reasoning"],
  }),
  defineModel({
    id: "anthropic/claude-fable-5.1", name: "Claude Fable 5.1", price: null,
    multimodal: true, attachment: true, reasoning: true, efforts: EFFORTS_REASONING,
    tags: ["premium", "multimodal", "reasoning"],
  }),
  defineModel({ id: "z-ai/glm-5.3-flash", name: "GLM 5.3 Flash", price: 20, tags: ["flash"] }),
  defineModel({
    id: "z-ai/glm-5.2", name: "GLM 5.2", price: null,
    tags: ["referral-unlock"], referralUnlock: true,
  }),
  defineModel({
    id: "crof/kimi-k3-eco", name: "Kimi K3", price: 5,
    reasoning: true, efforts: EFFORTS_REASONING,
    tags: ["hidden", "experimental", "via-crofai"], via: "CrofAI",
  }),
  defineModel({
    id: "openai/gpt-5.6-luna-es", name: "Codex (test)", price: 20,
    efforts: EFFORTS_REASONING,
    tags: ["hidden", "evaluation-only", "novita-route"], evaluationOnly: true, via: "Novita",
  }),

  defineModel({
    id: "fbc/deepseek-flash-slow", name: "DeepSeek Flash Slow (Free Route)", price: 0,
    tags: ["free-conditional", "low-endless-usage", "fbc-route"],
    freeCondition: "conditional routing; low endless usage",
  }),
  defineModel({
    id: "fbc/mimo-slow", name: "MiMo Slow (Free Route)", price: 0,
    tags: ["free-conditional", "low-endless-usage", "fbc-route"],
    freeCondition: "conditional routing; low endless usage",
  }),
  defineModel({
    id: "fbc/muse-ember-1.1-free", name: "Muse Ember 1.1 Free Route", price: 0,
    tags: ["free-conditional", "low-endless-usage", "fbc-route"],
    freeCondition: "conditional routing; low endless usage",
  }),
  defineModel({
    id: "fbc/beam-free", name: "Beam Free Route", price: 0,
    tags: ["free-conditional", "low-endless-usage", "fbc-route"],
    freeCondition: "conditional routing; low endless usage",
  }),
  defineModel({
    id: "fbc/nemotron-3.5-lightning", name: "Nemotron 3.5 Lightning Free Route", price: 0,
    tags: ["free-conditional", "low-endless-usage", "fbc-route"],
    freeCondition: "conditional routing; low endless usage",
  }),
  defineModel({
    id: "fbc/glyph-cluster", name: "Glyph Cluster Free Route", price: 0,
    tags: ["free-conditional", "low-endless-usage", "fbc-route"],
    freeCondition: "conditional routing; low endless usage",
  }),
]

// config 静态形态顶层是 tool_call；provider.models 动态形态顶层是 toolcall。
// capabilities.input/output 永远给满五类布尔，避免宿主按 models.dev 投票误判多模态。
export function modelEntry(def, { dynamic = false } = {}) {
  const topToolKey = dynamic ? "toolcall" : "tool_call"
  const multimodal = def.multimodal === true || def.inputCaps?.image === true
  const inputCaps = { ...TEXT_ONLY, ...(def.inputCaps ?? {}), image: multimodal }
  const outputCaps = { ...TEXT_ONLY }
  const efforts = Array.isArray(def.efforts) && def.efforts.length ? def.efforts : EFFORTS_BASIC
  const tags = Array.isArray(def.tags) ? def.tags : []
  const context = typeof def.context === "number" ? def.context : 1_000_000
  const output = typeof def.output === "number" ? def.output : 32_000
  const entry = {
    id: def.id,
    name: def.name ?? def.id,
    api: { id: def.id, url: BASE, npm: SDK },
    status: "active",
    limit: { context, output },
    [topToolKey]: true,
    attachment: def.attachment === true,
    reasoning: def.reasoning === true,
    free: def.free === true,
    rate: def.rate,
    rateWas: def.rateWas ?? null,
    price: def.price,
    priceLabel: def.priceLabel,
    tag: [...tags],
    variants: Object.fromEntries(efforts.map((effort) => [effort, {}])),
    efforts: [...efforts],
    cost: def.free === true ? { input: 0, output: 0 } : undefined,
    capabilities: {
      reasoning: def.reasoning === true,
      attachment: def.attachment === true,
      toolcall: true,
      input: inputCaps,
      output: outputCaps,
    },
    modalities: {
      input: multimodal ? ["text", "image"] : ["text"],
      output: ["text"],
    },
  }
  if (def.warning) entry.warning = def.warning
  if (def.sessionLimit) entry.sessionLimit = def.sessionLimit
  if (def.freeCondition) entry.freeCondition = def.freeCondition
  if (def.via) entry.via = def.via
  if (def.leavingSoon) entry.leavingSoon = true
  if (def.superseded) entry.superseded = true
  if (def.referralUnlock) entry.referralUnlock = true
  if (def.evaluationOnly) entry.evaluationOnly = true
  if (typeof def.peakPrice === "number") entry.peakRate = def.peakPrice / 5
  if (typeof def.newAccountPrice === "number") entry.newAccountRate = def.newAccountPrice / 5
  return entry
}

export const modelsForConfig = () => Object.fromEntries(MODEL_DEFS.map((d) => [d.id, modelEntry(d)]))
export const modelsForProvider = () => Object.fromEntries(MODEL_DEFS.map((d) => [d.id, modelEntry(d, { dynamic: true })]))
