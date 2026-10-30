import assert from "node:assert/strict"
import test from "node:test"
import { readFile } from "node:fs/promises"

const iconSizes = [16, 32, 48, 128]

test("manifest asks only for what Flow in Chrome needs", async () => {
  const manifest = JSON.parse(await readFile(new URL("../static/manifest.json", import.meta.url), "utf8"))
  assert.deepEqual(manifest.permissions, ["storage", "alarms", "tabs", "tabGroups", "scripting"])
  // Sites are asked for once, from a click on the pairing page, not at install.
  assert.deepEqual(manifest.host_permissions, ["https://api.collabute.ai/*"])
  assert.deepEqual(manifest.optional_host_permissions, ["<all_urls>"])
  assert.equal(manifest.content_scripts, undefined)
  for (const permission of ["debugger", "webRequest", "cookies", "history", "audioCapture"]) {
    assert.equal(manifest.permissions.includes(permission), false)
  }
  assert.deepEqual(manifest.icons, {
    "16": "icons/icon-16.png",
    "32": "icons/icon-32.png",
    "48": "icons/icon-48.png",
    "128": "icons/icon-128.png",
  })
  assert.deepEqual(manifest.action.default_icon, manifest.icons)
  // The Chrome Web Store rejects a package whose description is longer.
  assert.ok(manifest.description.length <= 132)
})

test("pairing deep links expose only the pairing page to approved Collabute origins", async () => {
  const manifest = JSON.parse(await readFile(new URL("../static/manifest.json", import.meta.url), "utf8"))

  assert.deepEqual(manifest.web_accessible_resources, [
    {
      resources: ["pair.html"],
      matches: [
        "https://collabute.ai/*",
        "https://www.collabute.ai/*",
      ],
    },
  ])
})

test("packaged icons use the Collabute logo at every required size", async () => {
  await Promise.all(iconSizes.map(async (size) => {
    const icon = await readFile(new URL(`../static/icons/icon-${size}.png`, import.meta.url))
    assert.deepEqual(icon.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    assert.equal(icon.readUInt32BE(16), size)
    assert.equal(icon.readUInt32BE(20), size)
  }))
})
