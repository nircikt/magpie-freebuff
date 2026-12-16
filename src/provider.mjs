// Freebuff 模型目录事实源。只描述模型，不含登录、转发、额度或任何 tool 导出。
// 价格单位：Freebucks/小时；1 小时 = 5 FB，因此倍率 rate = price / 5。
// price=null 表示厂商未公开价格：rate 保持字符串 "unknown"，绝不伪造 free/cost=0。
// 2026-12-17 实测同步：保留全部 23 主模型 + 6 fbc 条件免费路由，同时补齐实时目录新增行与准确多模态标注。
import { createRequire } from "node:module"

export const PROVIDER = "freebuff"
export const PROVIDER_NAME = "Freebuff"
export const BASE = "https://www.codebuff.com/api/v1"
export const WEB_ORIGIN = "https://freebuff.com"
export const SDK = "@ai-sdk/openai-compatible"
export const ICON = createRequire(import.meta.url)("../package.json").magpie.icon

const TEXT_ONLY = { text: true, image: false, audio: false, video: false, pdf: false }
const EFFORTS_BASIC = ["low", "efficient", "high", "max", "ultra"]
const EFFORTS_FLASH = ["minimal", "low", "high", "max"]
const EFFORTS_REASONING = ["low", "medium", "high", "xhigh", "max", "ultra"]

export const rateFor = (price) => {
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
    attachment: rest.attachment ?? (rest.multimodal === true),
    multimodal: rest.multimodal ?? false,
    tags: rest.tags ?? [],
    rateWas: rest.rateWas ?? null,
    catalogKey: rest.catalogKey ?? null,
  }
}

// 23 个主模型 + 6 个 fbc 条件免费路由 + 3 个实时目录新行 = 32 模型，全部公开列出，不做隐藏或过滤。
export const MODEL_DEFS = [
  defineModel({
    id: "stealth/ox-alpha", name: "Ox Alpha", price: null,
    context: 1_000_000, multimodal: true, attachment: true,
    tags: ["experimental", "server-side", "multimodal", "anonymous-retains-prompts"],
    warning: "Anonymous provider retains prompts",
  }),
  defineModel({
    id: "stealth/space-bunny-alpha", name: "Space Bunny Alpha", price: 0,
    context: 1_000_000, multimodal: true, attachment: true, catalogKey: "m-22ff70c712",
    tags: ["free", "multimodal", "experimental"],
  }),
  defineModel({
    id: "deepseek/deepseek-v4-pro", name: "DeepSeek V4 Pro", price: null,
    reasoning: true, efforts: EFFORTS_FLASH,
    tags: ["premium", "reasoning-high"],
  }),
  defineModel({
    id: "minimax/minimax-m3", name: "MiniMax M3", price: null,
    multimodal: true, attachment: true,
    tags: ["premium", "fastest", "multimodal"],
  }),
  defineModel({
    id: "openai/gpt-5.6-luna", name: "GPT-5.6 Luna", price: 20,
    multimodal: true, attachment: true, reasoning: true, efforts: EFFORTS_REASONING,
    catalogKey: "m-0a6f9dd646", tags: ["frontier", "multimodal"],
  }),
  defineModel({
    id: "openai/gpt-6-luna", name: "GPT-6 Luna", price: 20,
    multimodal: true, attachment: true, reasoning: true, efforts: EFFORTS_REASONING,
    catalogKey: "m-5a5d0e255e", tags: ["frontier", "multimodal"],
  }),
  defineModel({
    id: "openai/gpt-6.1-sol", name: "GPT-6.1 Sol", price: 250,
    multimodal: true, attachment: true, reasoning: true, efforts: EFFORTS_REASONING,
    catalogKey: "m-6adcd6d671", tags: ["frontier", "multimodal", "one-session-per-day"], sessionLimit: "1 session/day",
  }),
  defineModel({
    id: "openai/gpt-6.1-terra", name: "GPT-6.1 Terra", price: 150,
    multimodal: true, attachment: true, reasoning: true, efforts: EFFORTS_REASONING,
    catalogKey: "m-7d6e1b3ae0", tags: ["frontier", "multimodal", "two-sessions-per-day"], sessionLimit: "2 sessions/day",
  }),
  defineModel({
    id: "google/gemini-4-argon", name: "Gemini 4 Argon", price: 100,
    multimodal: true, attachment: true, reasoning: true, efforts: EFFORTS_REASONING,
    catalogKey: "m-5dafce7f08", tags: ["frontier", "multimodal", "leaving-soon"], leavingSoon: true,
  }),
  defineModel({
    id: "upstage/solar-pro4", name: "Solar Pro 4", price: 10,
    context: 500_000, reasoning: true, efforts: EFFORTS_REASONING,
    catalogKey: "m-9a7e098cc1", tags: ["reasoning", "promotional"],
  }),
  defineModel({
    id: "upstage/solar-mini4", name: "Solar Mini 4.5", price: 0,
    context: 500_000, catalogKey: "m-69307952f8", tags: ["free", "promotional"],
  }),
  defineModel({
    id: "google/gemini-3.8-flash", name: "Gemini 3.8 Flash", price: 80,
    context: 1_000_000, multimodal: true, attachment: true, efforts: EFFORTS_REASONING,
    tags: ["frontier", "multimodal", "long-context", "leaving-soon"], leavingSoon: true,
  }),
  defineModel({
    id: "meta/muse-spark-1.3-contributor", name: "Muse Spark 1.3", price: 15,
    catalogKey: "m-ffcbc2bcf3", tags: ["new-account-limited"], newAccountPrice: 20,
  }),
  defineModel({
    id: "meta/muse-spark-1.2-contributor", name: "Muse Spark 1.2", price: 15,
    catalogKey: "m-f8d6ac83f8", tags: ["superseded"], superseded: true,
  }),
  defineModel({
    id: "deepseek/deepseek-v4-flash", name: "DeepSeek V4.1 Flash", price: 15,
    context: 1_048_576, multimodal: true, attachment: true, reasoning: true, efforts: EFFORTS_FLASH,
    catalogKey: "m-8db1ccbba6", tags: ["flash", "multimodal", "reasoning"],
  }),
  defineModel({
    id: "deepseek/deepseek-v4-flash-fast", name: "DeepSeek V4.1 Flash Fast", price: 25,
    context: 1_048_576, multimodal: true, attachment: true, reasoning: true, efforts: EFFORTS_FLASH,
    catalogKey: "m-096e75164d", tags: ["flash", "multimodal", "offpeak-peak"], peakPrice: 50,
  }),
  defineModel({
    id: "mimo/mimo-v2.5", name: "MiMo v2.6 Flash Fast", price: 10,
    multimodal: true, attachment: true, catalogKey: "m-00032eaeec", tags: ["fast", "multimodal"],
  }),
  defineModel({
    id: "mimo/mimo-v2.6-pro", name: "MiMo 2.6 Pro", price: 25,
    multimodal: true, attachment: true, reasoning: true, efforts: EFFORTS_REASONING,
    catalogKey: "m-cb71f819fe", tags: ["pro", "multimodal", "reasoning"],
  }),
  defineModel({
    id: "anthropic/claude-fable-5.1", name: "Claude Fable 5.1", price: null,
    multimodal: true, attachment: true, reasoning: true, efforts: EFFORTS_REASONING,
    tags: ["premium", "multimodal", "reasoning"],
  }),
  defineModel({
    id: "z-ai/glm-5.3-flash", name: "GLM 5.3 Flash", price: 20,
    multimodal: true, attachment: true, reasoning: true, catalogKey: "m-7e20df6765",
    tags: ["flash", "multimodal", "reasoning"],
  }),
  defineModel({
    id: "z-ai/glm-5.2", name: "GLM 5.2", price: null,
    tags: ["referral-unlock"], referralUnlock: true,
  }),
  defineModel({
    id: "crof/kimi-k3-eco", name: "Kimi K3", price: 5,
    reasoning: true, efforts: EFFORTS_REASONING, catalogKey: "m-3b095d8b43",
    tags: ["hidden", "experimental", "via-crofai"], via: "CrofAI",
  }),
  defineModel({
    id: "openai/gpt-5.6-luna-es", name: "Codex (test)", price: 20,
    efforts: EFFORTS_REASONING, catalogKey: "m-79033aedfe",
    tags: ["hidden", "evaluation-only", "novita-route"], evaluationOnly: true, via: "Novita",
  }),

  // 6 个 fbc 条件免费低档路由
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
    catalogKey: "m-7e3441b13b",
    tags: ["free-conditional", "low-endless-usage", "fbc-route"],
    freeCondition: "conditional routing; low endless usage",
  }),
  defineModel({
    id: "fbc/beam-free", name: "Beam 1.0 (Free Route)", price: 0,
    context: 256_000, catalogKey: "m-9877f4d3ee",
    tags: ["free-conditional", "low-endless-usage", "fbc-route"],
    freeCondition: "conditional routing; low endless usage",
  }),
  defineModel({
    id: "fbc/nemotron-3.5-lightning", name: "Nemotron 3.5 Lightning (Free Route)", price: 0,
    context: 256_000, catalogKey: "m-ddc687c50f",
    tags: ["free-conditional", "low-endless-usage", "fbc-route"],
    freeCondition: "conditional routing; low endless usage",
  }),
  defineModel({
    id: "fbc/glyph-cluster", name: "Glyph Cluster (Free Route)", price: 0,
    context: 256_000, catalogKey: "m-02244092cb",
    tags: ["free-conditional", "low-endless-usage", "fbc-route"],
    freeCondition: "conditional routing; low endless usage",
  }),

  // 3 个 2026-12 实时目录新增活跃行（全列不隐藏）
  defineModel({
    id: "fbc/deepseek-v4-flash-efficient", name: "DeepSeek V4.1 Flash Efficient", price: 5,
    context: 1_048_576, multimodal: true, attachment: true, reasoning: true, efforts: EFFORTS_FLASH,
    catalogKey: "m-61c26317cc", tags: ["catalog", "recommended", "multimodal", "promotional"],
  }),
  defineModel({
    id: "fbc/flint-1.1", name: "Flint 1.1", price: 0,
    context: 256_000, catalogKey: "m-52d8f320d5",
    tags: ["catalog", "free", "fbc-route"],
  }),
  defineModel({
    id: "fbc/claude-haiku-5.5-100k", name: "Claude Haiku 5.5 (100k)", price: 30,
    context: 100_000, multimodal: true, attachment: true, reasoning: true, efforts: EFFORTS_REASONING,
    catalogKey: "m-5b6a604eb6", tags: ["catalog", "premium", "multimodal", "reasoning"],
  }),
]

export const STATIC_BY_ID = new Map(MODEL_DEFS.map((d) => [d.id, d]))
export const STATIC_BY_KEY = new Map(MODEL_DEFS.filter((d) => d.catalogKey).map((d) => [d.catalogKey, d]))

// 按 live catalog 行构造/合并模型定义：保留静态元数据，实时覆盖价格、上下文、模态、effort 与 badge。
export function mergeCatalogRow(row, livePrices = null, priceNotices = null) {
  const key = typeof row?.key === "string" ? row.key : null
  const base = (key && STATIC_BY_KEY.get(key)) || STATIC_BY_ID.get(row?.id) || null
  const id = base?.id ?? row?.id ?? key
  if (!id) return null
  const livePrice = key && livePrices && typeof livePrices[key] === "number" ? livePrices[key] : undefined
  const price = livePrice !== undefined ? livePrice : (base ? base.price : null)
  const badges = Array.isArray(row?.badges) ? row.badges.map((b) => String(b?.label ?? b?.kind ?? "")).filter(Boolean) : []
  const notice = key && priceNotices && typeof priceNotices[key] === "string" ? priceNotices[key] : null
  const tags = Array.from(new Set([
    ...(base?.tags ?? []),
    ...(row?.access ? [`access:${row.access}`] : []),
    ...(row?.placement?.section ? [`section:${row.placement.section}`] : []),
    ...badges.map((b) => b.toLowerCase().replace(/\s+/g, "-")),
    ...(notice ? [notice.toLowerCase().replace(/\s+/g, "-")] : []),
  ]))
  return defineModel({
    ...(base ?? {}),
    id,
    name: row?.displayName ?? row?.name ?? base?.name ?? id,
    price,
    priceLabel: price === null ? "unknown" : `${price} Freebucks/hour`,
    context: typeof row?.contextWindow === "number" && row.contextWindow > 0 ? row.contextWindow : (base?.context ?? 1_000_000),
    output: typeof row?.output === "number" && row.output > 0 ? row.output : (base?.output ?? 32_000),
    multimodal: typeof row?.multimodal === "boolean" ? row.multimodal : (base?.multimodal ?? false),
    attachment: typeof row?.multimodal === "boolean" ? row.multimodal : (base?.attachment ?? false),
    reasoning: Boolean(row?.reasoningEffort) || (Array.isArray(row?.efforts) && row.efforts.length > 0) || (base?.reasoning ?? false),
    efforts: Array.isArray(row?.efforts) && row.efforts.length > 0 ? row.efforts : (base?.efforts ?? EFFORTS_BASIC),
    warning: row?.warning ?? base?.warning,
    catalogKey: key ?? base?.catalogKey ?? null,
    tags,
  })
}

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
  const price = typeof def.price === "number" ? def.price : null
  const rate = def.rate !== undefined ? def.rate : rateFor(price)
  const free = def.free === true || price === 0
  const entry = {
    id: def.id,
    name: def.name ?? def.id,
    api: { id: def.id, url: BASE, npm: SDK },
    status: "active",
    limit: { context, output },
    [topToolKey]: true,
    attachment: def.attachment === true || multimodal,
    reasoning: def.reasoning === true,
    free,
    rate,
    rateWas: def.rateWas ?? null,
    price,
    priceLabel: def.priceLabel ?? (price === null ? "unknown" : `${price} Freebucks/hour`),
    tag: [...tags],
    variants: Object.fromEntries(efforts.map((effort) => [effort, {}])),
    efforts: [...efforts],
    cost: free ? { input: 0, output: 0 } : undefined,
    capabilities: {
      reasoning: def.reasoning === true,
      attachment: def.attachment === true || multimodal,
      toolcall: true,
      input: inputCaps,
      output: outputCaps,
    },
    modalities: {
      input: multimodal ? ["text", "image"] : ["text"],
      output: ["text"],
    },
  }
  if (def.catalogKey) entry.catalogKey = def.catalogKey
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
