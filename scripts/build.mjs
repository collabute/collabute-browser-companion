import { build } from "esbuild"
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises"

const outdir = "dist"
const gatewayOrigin = process.env.COLLABUTE_GATEWAY_ORIGIN || "https://api.collabute.ai"
// The desktop app's URL scheme for this environment (collabute-dev on DEV).
const protocol = process.env.COLLABUTE_PROTOCOL || (gatewayOrigin === "https://api.collabute.ai" ? "collabute" : "collabute-dev")
await rm(outdir, { recursive: true, force: true })
await mkdir(outdir, { recursive: true })
await cp("static", outdir, { recursive: true })
await Promise.all(["background", "popup", "pair"].map((entry) => build({ entryPoints: [`src/${entry}.ts`], bundle: true, format: "esm", target: "chrome120", outfile: `${outdir}/${entry}.js`, define: { __COLLABUTE_GATEWAY_ORIGIN__: JSON.stringify(gatewayOrigin), __COLLABUTE_PROTOCOL__: JSON.stringify(protocol) } })))
const [manifestSource, packageSource] = await Promise.all([
  readFile(`${outdir}/manifest.json`, "utf8"),
  readFile("package.json", "utf8"),
])
const manifest = JSON.parse(manifestSource)
manifest.version = JSON.parse(packageSource).version
const appOrigins = ["https://collabute.ai/*", "https://www.collabute.ai/*"]
if (gatewayOrigin !== "https://api.collabute.ai") {
  appOrigins.push("https://dev.collabute.ai/*")
}
manifest.externally_connectable.matches = appOrigins
manifest.web_accessible_resources[0].matches = appOrigins
const gatewayHostPermission = `${new URL(gatewayOrigin).origin}/*`
if (!manifest.host_permissions.includes(gatewayHostPermission)) {
  manifest.host_permissions.push(gatewayHostPermission)
}
await writeFile(`${outdir}/manifest.json`, `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`Built browser companion for ${gatewayOrigin}`)
