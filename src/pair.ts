import { hasSiteAccess, requestSiteAccess } from "./permissions"
import { DEFAULT_GATEWAY_ORIGIN, desktopPairLink } from "./shared"

const params = new URLSearchParams(location.search)
const app = document.querySelector<HTMLElement>("#app")!
const CLAIM_EVERY_MS = 1_500
const CLAIM_FOR_MS = 5 * 60_000

function render(html: string) {
  app.innerHTML = html
}

function askForSites() {
  render(
    `<h1>One more step</h1><p>Let Flow open and read pages for you. It works in background tabs and hands you anything only you should do, like signing in or pressing Send.</p><button id="allow">Let Flow work on websites</button>`,
  )
  document.querySelector<HTMLButtonElement>("#allow")!.onclick = async () => {
    const granted = await requestSiteAccess()
    if (granted) done()
    else render(`<h1>Flow can't work on websites yet</h1><p>You can allow it any time from the Flow button in the toolbar.</p>`)
  }
}

function done() {
  render(`<h1>Flow is in your browser</h1><p>You can close this tab. Ask Flow to do something on a site you use, and it will take it from here.</p>`)
}

function pair(code: string) {
  render(`<h1>Connecting Flow…</h1>`)
  chrome.runtime.sendMessage({ type: "PAIR", code }, async (response: { ok: boolean; error?: string }) => {
    if (!response?.ok) {
      render(`<h1>Couldn't connect</h1><p class="error">${response?.error || "The code expired. Try Connect again."}</p>`)
      return
    }
    if (await hasSiteAccess()) done()
    else askForSites()
  })
}

/** The desktop app makes a code for our nonce; collect it. */
async function claim(nonce: string) {
  const origin = ((await chrome.storage.local.get("gatewayOrigin")).gatewayOrigin || DEFAULT_GATEWAY_ORIGIN).replace(/\/$/, "")
  const until = Date.now() + CLAIM_FOR_MS
  while (Date.now() < until) {
    const response = await fetch(`${origin}/api/browser-companion/agent/pairings/claim`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ nonce }),
    }).catch(() => null)
    if (response?.ok) {
      const body = (await response.json().catch(() => ({}))) as { code?: unknown }
      if (typeof body.code === "string") return pair(body.code)
    }
    await new Promise((resolve) => setTimeout(resolve, CLAIM_EVERY_MS))
  }
  render(`<h1>Collabute didn't answer</h1><p>Make sure the Collabute app is open and signed in, then press Connect in the Flow toolbar button.</p>`)
}

const code = params.get("code")
const nonce = params.get("nonce")
if (code) {
  pair(code)
} else if (nonce) {
  const link = desktopPairLink(nonce)
  render(
    `<h1>Connect Flow</h1><p>Your browser will ask to open Collabute. Press <b>Open</b>, and this page finishes by itself.</p><button id="open">Open Collabute</button>`,
  )
  document.querySelector<HTMLButtonElement>("#open")!.onclick = () => {
    location.href = link
  }
  // Opening an app link doesn't leave this page; the browser asks first.
  location.href = link
  void claim(nonce)
} else {
  render(`<h1>Connect Flow</h1><p>Press Connect in the Flow toolbar button to start.</p>`)
}
