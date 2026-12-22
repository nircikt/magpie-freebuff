// 增量 SSE + JSON guard 扫描器：不发完整事件、不缓存正文，边收边查协议字段。
// 只认 guardCodeOf 会看的路径：顶层 error/code/status/error_code，以及 error 对象链。
import { isGuardCode } from "./guard.mjs"

const GUARD_FIELDS = new Set(["error", "code", "status", "error_code"])
const MAX_KEY = 64
const MAX_VALUE = 128

function isSpace(ch) {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r"
}

/**
 * 极简增量 JSON 扫描器：只跟踪对象 key 路径和短字符串值，不构建 DOM。
 * 命中 guard 码时立即返回小写码；未命中返回 null。
 */
export function createGuardJsonScanner() {
  let stack = []
  let state = "value"
  let isKey = false
  let buf = ""
  let truncated = false
  let escape = null
  let unicode = ""
  let hit = null

  const reset = () => {
    stack = []
    state = "value"
    isKey = false
    buf = ""
    truncated = false
    escape = null
    unicode = ""
    hit = null
  }

  const append = (ch) => {
    const limit = isKey ? MAX_KEY : MAX_VALUE
    if (buf.length < limit) buf += ch
    else truncated = true
  }

  const pop = () => {
    stack.pop()
    state = stack.length ? "after" : "done"
  }

  const startObject = () => {
    const parent = stack[stack.length - 1]
    let errorDepth = -1
    if (!parent) errorDepth = 0
    else if (parent.type === "object" && parent.errorDepth >= 0 && parent.key === "error") {
      errorDepth = parent.errorDepth + 1
    }
    stack.push({ type: "object", errorDepth, key: null })
    state = "key"
  }

  const startArray = () => {
    // guardCodeOf 不扫数组元素；数组内对象一律不在 error 链上。
    stack.push({ type: "array", errorDepth: -1, key: null })
    state = "value"
  }

  const endString = () => {
    const frame = stack[stack.length - 1]
    if (isKey) {
      if (frame?.type === "object") frame.key = truncated ? null : buf
      state = "colon"
      return
    }
    if (frame?.type === "object" && frame.errorDepth >= 0 && GUARD_FIELDS.has(frame.key) && !truncated) {
      const value = buf.toLowerCase()
      if (isGuardCode(value)) hit = value
    }
    state = stack.length ? "after" : "done"
  }

  function feed(chunk) {
    for (let i = 0; i < chunk.length && !hit; i++) {
      const ch = chunk[i]

      if (state === "string") {
        if (escape === "u") {
          unicode += ch
          if (unicode.length === 4) {
            const code = Number.parseInt(unicode, 16)
            if (Number.isFinite(code)) append(String.fromCharCode(code))
            else truncated = true
            unicode = ""
            escape = null
          }
          continue
        }
        if (escape) {
          const map = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" }
          if (ch === "u") {
            escape = "u"
            unicode = ""
          } else {
            append(map[ch] ?? ch)
            escape = null
          }
          continue
        }
        if (ch === "\\") {
          escape = "\\"
          continue
        }
        if (ch === '"') {
          endString()
          continue
        }
        append(ch)
        continue
      }

      if (state === "key") {
        if (ch === '"') {
          isKey = true
          buf = ""
          truncated = false
          state = "string"
        } else if (ch === "}") {
          pop()
        }
        continue
      }

      if (state === "colon") {
        if (ch === ":") state = "value"
        continue
      }

      if (state === "value") {
        if (isSpace(ch)) continue
        if (ch === '"') {
          isKey = false
          buf = ""
          truncated = false
          state = "string"
        } else if (ch === "{") {
          startObject()
        } else if (ch === "[") {
          startArray()
        } else if (ch === "]") {
          if (stack[stack.length - 1]?.type === "array") pop()
        } else if (ch === "t" || ch === "f" || ch === "n" || ch === "-" || (ch >= "0" && ch <= "9")) {
          state = "literal"
        }
        continue
      }

      if (state === "literal") {
        if (isSpace(ch) || ch === "," || ch === "}" || ch === "]") {
          state = stack.length ? "after" : "done"
          i--
        }
        continue
      }

      if (state === "after") {
        if (isSpace(ch)) continue
        if (ch === ",") {
          const frame = stack[stack.length - 1]
          if (frame?.type === "object") {
            frame.key = null
            state = "key"
          } else {
            state = "value"
          }
        } else if (ch === "}" || ch === "]") {
          pop()
        }
      }
    }
    return hit
  }

  return { feed, reset }
}

/**
 * 增量 SSE 扫描器：按行识别 data:，把 payload 逐字符喂给 JSON 扫描器。
 * 不缓存完整事件、不设 carry 上限；CRLF / CR-only / LF 跨 chunk 都支持。
 */
export function createSseGuardScanner() {
  const json = createGuardJsonScanner()
  let prefix = ""
  let mode = null
  let dataStarted = false
  let carryCR = false
  let hit = null

  const finishLine = () => {
    if (mode === "data") {
      const code = json.feed("\n")
      if (code) hit = code
    } else if (!prefix) {
      // 空行 = 事件边界；上一个事件结束，重置 JSON 状态。
      json.reset()
    }
    prefix = ""
    mode = null
    dataStarted = false
  }

  const processChar = (ch) => {
    if (mode === null) {
      prefix += ch
      if (prefix.length === 5) mode = prefix === "data:" ? "data" : "ignore"
      return
    }
    if (mode !== "data") return
    if (!dataStarted) {
      dataStarted = true
      if (ch === " ") return
    }
    const code = json.feed(ch)
    if (code) hit = code
  }

  function push(chunk) {
    for (let i = 0; i < chunk.length && !hit; i++) {
      const ch = chunk[i]
      if (carryCR) {
        carryCR = false
        if (ch === "\n") {
          finishLine()
          continue
        }
        finishLine()
      }
      if (ch === "\r") {
        carryCR = true
        continue
      }
      if (ch === "\n") {
        finishLine()
        continue
      }
      processChar(ch)
    }
    return hit
  }

  function end() {
    if (carryCR) {
      carryCR = false
      finishLine()
    }
    if (mode === "data" || prefix) finishLine()
    json.reset()
    return hit
  }

  return { push, end }
}
