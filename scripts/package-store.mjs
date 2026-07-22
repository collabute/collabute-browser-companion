import { execFile } from "node:child_process"
import { mkdir, readFile, rm } from "node:fs/promises"
import { promisify } from "node:util"

const run = promisify(execFile)
const packageJson = JSON.parse(await readFile("package.json", "utf8"))
const artifact = `../release/collabute-browser-companion-${packageJson.version}.zip`

await run(process.execPath, ["scripts/build.mjs"])
await mkdir("release", { recursive: true })
await rm(artifact, { force: true })
await run("zip", ["-qr", artifact, "."], { cwd: "dist" })

console.log(`Created Chrome Web Store package: release/collabute-browser-companion-${packageJson.version}.zip`)
