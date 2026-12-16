// 最小插件 fixture：只验证宿主 null 参数与未登录 401 契约，不是发布产物。
import { errorResponse } from "../../src/errors.mjs"

export const AcmePlugin = async () => ({
  config: async (cfg) => {
    if (cfg == null || typeof cfg !== "object") return
    cfg.provider ??= {}
  },
  auth: {
    async loader(getAuth) {
      if (typeof getAuth !== "function") {
        return { fetch: () => errorResponse(401, "sign_in_required", "请先登录", { "x-magpie-sign-in": "expired" }) }
      }
      const a = await getAuth()
      if (!a?.key) {
        return { fetch: () => errorResponse(401, "sign_in_required", "请先登录", { "x-magpie-sign-in": "expired" }) }
      }
      return { fetch: async () => new Response("{}", { status: 200 }) }
    },
  },
  provider: {
    async models(_provider, ctx = {}) {
      return {}
    },
  },
})
