import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { transform } from "esbuild"

async function pairFlow() {
  const source = await readFile(new URL("../src/pair-flow.ts", import.meta.url), "utf8")
  const { code } = await transform(source, { loader: "ts", format: "esm", target: "node20" })
  return import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`)
}

function harness({ access = false, grant = true } = {}) {
  const log = []
  let action = null
  const deps = {
    hasSiteAccess: async () => access,
    requestSiteAccess: () => {
      log.push("request")
      return Promise.resolve(grant)
    },
    show: (view, onAction) => {
      log.push(`show:${view}`)
      action = onAction ?? null
    },
    openApp: () => log.push("openApp"),
    claim: () => log.push("claim"),
    pair: (code) => log.push(`pair:${code}`),
    askedForSites: () => log.push("asked"),
  }
  return { deps, log, press: () => action?.() }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

test("without site access, one Connect click asks for it and then goes to the app", async () => {
  const { startPairing } = await pairFlow()
  const { deps, log, press } = harness()
  await startPairing({ code: null, nonce: "n".repeat(43) }, deps)
  assert.deepEqual(log, ["show:connect"])

  press()
  // The permission prompt is asked synchronously from the click (Chrome needs the gesture).
  assert.deepEqual(log, ["show:connect", "request"])
  await tick()
  assert.deepEqual(log, ["show:connect", "request", "asked", "show:opening", "openApp", "claim"])
})

test("with site access already, it goes straight to the app with nothing to press", async () => {
  const { startPairing } = await pairFlow()
  const { deps, log } = harness({ access: true })
  await startPairing({ code: null, nonce: "n".repeat(43) }, deps)
  assert.deepEqual(log, ["show:opening", "openApp", "claim"])
})

test("a code from the app pairs at once, with no click, with or without access", async () => {
  const { startPairing } = await pairFlow()
  for (const access of [false, true]) {
    const { deps, log } = harness({ access })
    await startPairing({ code: "CODE", nonce: null }, deps)
    assert.deepEqual(log, ["pair:CODE"])
  }
})

test("saying no to site access still connects", async () => {
  const { startPairing } = await pairFlow()
  const { deps, log, press } = harness({ grant: false })
  await startPairing({ code: null, nonce: "n".repeat(43) }, deps)
  press()
  await tick()
  assert.deepEqual(log.slice(-3), ["show:opening", "openApp", "claim"])
})

test("a second click doesn't start a second connect", async () => {
  const { startPairing } = await pairFlow()
  const { deps, log, press } = harness()
  await startPairing({ code: null, nonce: "n".repeat(43) }, deps)
  press()
  press()
  await tick()
  assert.equal(log.filter((entry) => entry === "request").length, 1)
  assert.equal(log.filter((entry) => entry === "claim").length, 1)
})

test("the Open button on the waiting view opens the app again", async () => {
  const { startPairing } = await pairFlow()
  const { deps, log, press } = harness({ access: true })
  await startPairing({ code: null, nonce: "n".repeat(43) }, deps)
  press()
  assert.deepEqual(log, ["show:opening", "openApp", "claim", "openApp"])
})

test("opened with nothing to do, it says how to start", async () => {
  const { startPairing } = await pairFlow()
  const { deps, log } = harness()
  await startPairing({ code: null, nonce: null }, deps)
  assert.deepEqual(log, ["show:start"])
})

test("a site-access prompt that throws or rejects still connects", async () => {
  const { startPairing } = await pairFlow()
  for (const failing of [
    () => {
      throw new Error("no gesture")
    },
    () => Promise.reject(new Error("dismissed")),
  ]) {
    const { deps, log, press } = harness()
    deps.requestSiteAccess = failing
    await startPairing({ code: null, nonce: "n".repeat(43) }, deps)
    press()
    await tick()
    assert.deepEqual(log.slice(-4), ["asked", "show:opening", "openApp", "claim"])
  }
})

test("a failing access check is treated as no access", async () => {
  const { startPairing } = await pairFlow()
  const { deps, log } = harness()
  deps.hasSiteAccess = () => Promise.reject(new Error("boom"))
  await startPairing({ code: null, nonce: "n".repeat(43) }, deps)
  assert.deepEqual(log, ["show:connect"])
})
