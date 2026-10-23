// Copies the browser agent's pure modules from collabute-desktop, so the
// built-in browser and Flow in Chrome read pages and apply policy the same way.
// Usage: node scripts/sync-desktop-agent.mjs [path-to-collabute-desktop]
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

const desktop = process.argv[2] ?? "../collabute-desktop"
const header = "// Copied from collabute-desktop (scripts/sync-desktop-agent.mjs). Edit there, then sync.\n"
const files = {
  "src/main/services/browser/snapshot-script.ts": "snapshot-script.ts",
  "src/main/services/browser/snapshot.ts": "snapshot.ts",
  "src/main/services/browser/navigation-policy.ts": "navigation-policy.ts",
  "src/main/services/browser/sign-in.ts": "sign-in.ts",
  "src/main/services/browser/errors.ts": "errors.ts",
  "src/shared/lib/checkbox-value.ts": "checkbox-value.ts",
}
for (const [from, to] of Object.entries(files)) {
  const source = (await readFile(join(desktop, from), "utf8")).replaceAll(
    '"../../../shared/types/browser"',
    '"./types"',
  )
  await writeFile(join("src/agent/vendor", to), header + source)
}
console.log(`Synced ${Object.keys(files).length} files from ${desktop}`)
