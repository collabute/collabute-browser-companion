import { build } from "esbuild"
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { generateIcons } from "./generate-icons.mjs"

const outdir = "dist"
const gatewayOrigin = process.env.COLLABUTE_GATEWAY_ORIGIN || "https://api.collabute.ai"
await rm(outdir, { recursive: true, force: true })
await mkdir(outdir, { recursive: true })
await cp("static", outdir, { recursive: true })
await generateIcons(`${outdir}/icons`)
await Promise.all(["background", "content", "popup", "pair"].map((entry) => build({ entryPoints: [`src/${entry}.ts`], bundle: true, format: "esm", target: "chrome120", outfile: `${outdir}/${entry}.js`, define: { __COLLABUTE_GATEWAY_ORIGIN__: JSON.stringify(gatewayOrigin) } })))
const [manifestSource, packageSource] = await Promise.all([
  readFile(`${outdir}/manifest.json`, "utf8"),
  readFile("package.json", "utf8"),
])
const manifest = JSON.parse(manifestSource)
manifest.version = JSON.parse(packageSource).version
const gatewayHostPermission = `${new URL(gatewayOrigin).origin}/*`
if (!manifest.host_permissions.includes(gatewayHostPermission)) {
  manifest.host_permissions.push(gatewayHostPermission)
}
await writeFile(`${outdir}/manifest.json`, `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`Built browser companion for ${gatewayOrigin}`)
