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

test("gatewayEnvironmentLabel makes local and production pairing visible", async () => {
  const { gatewayEnvironmentLabel } = await sharedModule()

  assert.equal(gatewayEnvironmentLabel("http://localhost:8080"), "LOCAL")
  assert.equal(gatewayEnvironmentLabel("http://127.0.0.1:8080"), "LOCAL")
  assert.equal(gatewayEnvironmentLabel("https://api.collabute.ai"), "PRODUCTION")
})
