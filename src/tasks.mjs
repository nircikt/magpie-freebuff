// 只读签到 / 积分任务汇总。写操作（问卷 / earn chat）必须由用户显式触发，不在此自动执行。
// 端点与节流来自 docs/frebuff-protocol.md §5：streak 10min、earn summary 保守 60s。
const WEB = "https://freebuff.com"
const STREAK_TTL_MS = 10 * 60_000
const EARN_TTL_MS = 60_000
const TIMEOUT_MS = 10_000

const object = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {})

async function getJson(fetchImpl, url, headers, signal) {
  const ctrl = new AbortController()
  const merged = signal ? AbortSignal.any([signal, ctrl.signal]) : ctrl.signal
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => { ctrl.abort(new Error("task timeout")); reject(new Error("task timeout")) }, TIMEOUT_MS)
  })
  try {
    const res = await Promise.race([
      fetchImpl(url, { headers, signal: merged }),
      timeout,
    ])
    const body = await res.json().catch(() => ({}))
    return { ok: res.ok, status: res.status, body }
  } finally {
    clearTimeout(timer)
  }
}

export function createTasks({ fetchImpl, getHeaders = () => ({}), authHeadersOf }) {
  const cache = new Map() // key -> {at, value}
  const inflight = new Map()

  async function cached(key, ttl, work) {
    const now = Date.now()
    const hit = cache.get(key)
    if (hit && now - hit.at < ttl) return hit.value
    if (inflight.has(key)) return inflight.get(key)
    const p = (async () => {
      try {
        const value = await work()
        cache.set(key, { at: Date.now(), value })
        while (cache.size > 64) cache.delete(cache.keys().next().value)
        return value
      } finally {
        inflight.delete(key)
      }
    })()
    inflight.set(key, p)
    return p
  }

  function headersFor(auth) {
    return { ...getHeaders(), ...(authHeadersOf ? authHeadersOf(auth) : {}) }
  }

  return {
    async streak(auth, { signal } = {}) {
      const headers = headersFor(auth)
      if (!headers.cookie && !headers.authorization) return { available: false }
      return cached(`streak:${headers.cookie ?? headers.authorization}`, STREAK_TTL_MS, async () => {
        const { ok, status, body } = await getJson(fetchImpl, `${WEB}/api/web/streak`, headers, signal)
        if (status === 403 || status === 404) return { available: false }
        if (!ok) return { available: false, error: `streak ${status}` }
        return { available: true, ...object(body) }
      })
    },
    async earnSummary(auth, { signal } = {}) {
      const headers = headersFor(auth)
      if (!headers.cookie && !headers.authorization) return { available: false }
      return cached(`earn:${headers.cookie ?? headers.authorization}`, EARN_TTL_MS, async () => {
        const { ok, status, body } = await getJson(fetchImpl, `${WEB}/api/web/earn/summary`, headers, signal)
        if (status === 404) return { available: false }
        if (!ok) return { available: false, error: `earn ${status}` }
        return { available: true, open: Array.isArray(body.open) ? body.open : [], held: Number.isFinite(body.held) ? body.held : 0 }
      })
    },
    async summary(auth, { signal } = {}) {
      const [streak, earn] = await Promise.all([
        this.streak(auth, { signal }).catch(() => ({ available: false })),
        this.earnSummary(auth, { signal }).catch(() => ({ available: false })),
      ])
      return { streak, earn }
    },
  }
}
