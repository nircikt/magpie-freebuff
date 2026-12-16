import { test } from "node:test"
import assert from "node:assert/strict"
import { createPublicKey, verify } from "node:crypto"
import {
  createDeviceSigner, createMemoryKeyStore, deviceSignaturePayload,
  DEVICE_KEY_HEADER, DEVICE_TS_HEADER, DEVICE_SIG_HEADER,
} from "../src/device.mjs"

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const fromB64u = (s) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64")

test("deviceSigner 生成并持久化 Ed25519 密钥，注册一次复用，并产出可验证签名", async () => {
  const store = createMemoryKeyStore()
  let regCalls = 0
  let registeredPub = null
  const signer = createDeviceSigner({
    base: "https://www.codebuff.com/api/v1",
    store,
    now: () => 1700000000000,
    fetchImpl: async (url, init) => {
      regCalls++
      assert.equal(String(url), "https://www.codebuff.com/api/v1/freebuff/device-keys")
      const body = JSON.parse(init.body)
      registeredPub = body.publicKey
      assert.equal(body.client, "cli")
      return json({ keyId: "dk-live-1" })
    },
  })

  const h1 = await signer.headers("tok-1", {
    method: "POST",
    url: "https://www.codebuff.com/api/v1/chat/completions",
    body: '{"model":"x"}',
    fetchId: "fbf1.abc",
  })
  const h2 = await signer.headers("tok-1", {
    method: "GET",
    url: "https://www.codebuff.com/api/v1/freebuff/models",
  })
  await signer.settled()

  assert.equal(regCalls, 1, "同一账号不应重复注册设备公钥")
  assert.equal(h1[DEVICE_KEY_HEADER], "dk-live-1")
  assert.equal(h1[DEVICE_TS_HEADER], "1700000000000")
  assert.ok(h1[DEVICE_SIG_HEADER])
  assert.equal(h2[DEVICE_KEY_HEADER], "dk-live-1")

  // 用 Node crypto 独立验签：确认与官方 freebuff-device-v1 规范 100% 一致
  const rawPub = fromB64u(registeredPub)
  const spkiPrefix = Buffer.from("302a300506032b6570032100", "hex")
  const pubKey = createPublicKey({ key: Buffer.concat([spkiPrefix, rawPub]), format: "der", type: "spki" })
  const { createHash } = await import("node:crypto")
  const sha = createHash("sha256").update('{"model":"x"}').digest("hex")
  const expectedPayload = deviceSignaturePayload({
    method: "POST",
    path: "/api/v1/chat/completions",
    timestampMs: 1700000000000,
    bodySha256: sha,
    fetchId: "fbf1.abc",
  })
  const ok = verify(null, Buffer.from(expectedPayload, "utf8"), pubKey, fromB64u(h1[DEVICE_SIG_HEADER]))
  assert.equal(ok, true, "Ed25519 签名必须可被服务端公钥验签通过")
})

test("deviceSigner forget 后可重新注册，且网络失败不抛异常", async () => {
  let regCalls = 0
  let shouldFail = true
  const signer = createDeviceSigner({
    base: "https://www.codebuff.com/api/v1",
    store: createMemoryKeyStore(),
    fetchImpl: async () => {
      regCalls++
      if (shouldFail) throw new Error("network down")
      return json({ keyId: `dk-${regCalls}` })
    },
  })
  assert.deepEqual(await signer.headers("tok-2", { method: "GET", url: "https://www.codebuff.com/api/v1/freebuff/models" }), {})
  shouldFail = false
  signer.forget("tok-2")
  const h = await signer.headers("tok-2", { method: "GET", url: "https://www.codebuff.com/api/v1/freebuff/models" })
  assert.equal(h[DEVICE_KEY_HEADER], "dk-2")
})
