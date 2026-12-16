const MODELS = [
  ["Ox Alpha", "stealth/ox-alpha", null, "1M · 多模态 · 实验"],
  ["Space Bunny Alpha", "stealth/space-bunny-alpha", 0, "1M · 多模态 · 免费"],
  ["DeepSeek V4 Pro", "deepseek/deepseek-v4-pro", null, "强推理"],
  ["MiniMax M3", "minimax/minimax-m3", null, "快速"],
  ["GPT-5.6 Luna", "openai/gpt-5.6-luna", 20, "多模态 · 推理"],
  ["GPT-6 Luna", "openai/gpt-6-luna", 20, "多模态 · 实验"],
  ["GPT-6.1 Sol", "openai/gpt-6.1-sol", 250, "旗舰 · 1 次/天"],
  ["GPT-6.1 Terra", "openai/gpt-6.1-terra", 150, "2 次/天"],
  ["Gemini 4 Argon", "google/gemini-4-argon", 100, "旗舰 · 1 次/天"],
  ["Solar Pro 4", "upstage/solar-pro4", 10, "文本"],
  ["Solar Mini 4.5", "upstage/solar-mini4", 0, "文本 · 免费"],
  ["Gemini 3.8 Flash", "google/gemini-3.8-flash", 80, "1M · 多模态"],
  ["Muse Spark 1.3", "meta/muse-spark-1.3-contributor", 15, "文本 · 推理"],
  ["Muse Spark 1.2", "meta/muse-spark-1.2-contributor", 15, "文本 · 已替代"],
  ["DeepSeek V4.1 Flash", "deepseek/deepseek-v4-flash", 15, "多模态 · 推理"],
  ["DeepSeek V4.1 Flash Fast", "deepseek/deepseek-v4-flash-fast", 25, "多模态 · 分时 25/50"],
  ["MiMo v2.6 Flash Fast", "mimo/mimo-v2.5", 10, "多模态"],
  ["MiMo 2.6 Pro", "mimo/mimo-v2.6-pro", 25, "多模态 · 强推理"],
  ["Claude Fable 5.1", "anthropic/claude-fable-5.1", null, "多模态"],
  ["GLM 5.3 Flash", "z-ai/glm-5.3-flash", 20, "多模态 · 推理"],
  ["GLM 5.2", "z-ai/glm-5.2", null, "文本 · 邀请解锁"],
  ["Kimi K3", "crof/kimi-k3-eco", 5, "实验 · 隐藏目录"],
  ["Codex (test)", "openai/gpt-5.6-luna-es", 20, "评估 · 隐藏目录"],
  ["Low DeepSeek", "fbc/deepseek-flash-slow", 0, "无限量低档"],
  ["Low MiMo", "fbc/mimo-slow", 0, "无限量低档"],
  ["Low Muse Ember", "fbc/muse-ember-1.1-free", 0, "无限量低档"],
  ["Low Beam", "fbc/beam-free", 0, "无限量低档"],
  ["Low Nemotron", "fbc/nemotron-3.5-lightning", 0, "无限量低档"],
  ["Low Glyph Cluster", "fbc/glyph-cluster", 0, "无限量低档"]
];

const el = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function renderModels(filter = "") {
  const q = filter.trim().toLowerCase();
  const rows = MODELS.filter(([name, id]) => !q || name.toLowerCase().includes(q) || id.toLowerCase().includes(q));
  el("models").innerHTML = rows.map(([name, id, price, caps]) => {
    const free = price === 0;
    const priceText = price == null ? "服务端" : free ? "0" : String(price);
    const mult = price == null ? "—" : free ? '<span class="free">free</span>' : `${(price / 5).toFixed(1)}x`;
    return `<tr><td>${esc(name)}</td><td><code>${esc(id)}</code></td><td>${priceText}</td><td>${mult}</td><td>${esc(caps)}</td></tr>`;
  }).join("");
}

function renderUsage(summary) {
  const s = summary && typeof summary === "object" ? summary : {};
  const rows = [
    ["调用数", s.calls ?? "—"],
    ["错误数", s.errors ?? "—"],
    ["输入 token", s.inputTokens ?? s.promptTokens ?? "—"],
    ["输出 token", s.outputTokens ?? s.completionTokens ?? "—"],
    ["费用", s.cost ?? "—"]
  ];
  el("usage").innerHTML = rows.map(([k, v]) => `<span class="muted">${esc(k)}</span><b>${esc(v)}</b>`).join("");
}

async function boot() {
  await magpie.ready;
  renderModels();
  el("filter").addEventListener("input", (e) => renderModels(e.target.value));
  magpie.onTheme?.((theme) => {
    document.documentElement.dataset.theme = theme.dark ? "dark" : "light";
  });
  try {
    const providers = await magpie.read("providers:list");
    const list = Array.isArray(providers?.providers) ? providers.providers : Array.isArray(providers) ? providers : [];
    const fb = list.find((p) => p?.id === "freebuff" || /freebuff/i.test(p?.name ?? ""));
    el("providerState").textContent = fb ? "Freebuff 已注册" : "未检测到 Freebuff";
  } catch {
    el("providerState").textContent = "Provider 状态不可用";
  }
  try {
    renderUsage(await magpie.read("usage:summary", { period: "today" }));
  } catch {
    renderUsage(null);
  }
}

boot().catch((error) => {
  el("providerState").textContent = "页面加载失败";
  el("usage").innerHTML = `<span class="muted">${esc(error?.message ?? error)}</span>`;
});
