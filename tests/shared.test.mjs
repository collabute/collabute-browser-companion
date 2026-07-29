import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { transform } from "esbuild"

async function sharedModule() {
  const source = await readFile(new URL("../src/shared.ts", import.meta.url), "utf8")
  const { code } = await transform(source, {
    loader: "ts",
    format: "esm",
    target: "node20",
    define: { __COLLABUTE_GATEWAY_ORIGIN__: '"https://api.collabute.ai"' },
  })
  return import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`)
}

test("canonicalMeetUrl preserves a valid Google Meet URL without query data", async () => {
  const { canonicalMeetUrl } = await sharedModule()

  assert.equal(
    canonicalMeetUrl("https://meet.google.com/abc-defg-hij?authuser=0#details"),
    "https://meet.google.com/abc-defg-hij",
  )
  assert.equal(canonicalMeetUrl("https://meet.google.com/lookup/example"), null)
  assert.equal(canonicalMeetUrl("https://example.com/abc-defg-hij"), null)
})

test("gatewayEnvironmentLabel makes DEV and production pairing visible", async () => {
  const { gatewayEnvironmentLabel } = await sharedModule()

  assert.equal(
    gatewayEnvironmentLabel("https://collabute-gateway-dev.up.railway.app"),
    "DEV",
  )
  assert.equal(gatewayEnvironmentLabel("https://api.collabute.ai"), "PRODUCTION")
})
