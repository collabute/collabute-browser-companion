import { startPairing, type PairView } from "./pair-flow"
import { hasSiteAccess, requestSiteAccess } from "./permissions"
import { DEFAULT_GATEWAY_ORIGIN, desktopPairLink } from "./shared"

const params = new URLSearchParams(location.search)
const app = document.querySelector<HTMLElement>("#app")!
const CLAIM_EVERY_MS = 1_500
const CLAIM_FOR_MS = 5 * 60_000

/** Set when the user answered the site-access prompt from the Connect click. */
let askedForSites = false

function render(html: string) {
  app.innerHTML = html
}

function askForSites() {
  render(
    `<h1>Flow is connected</h1><p>One last thing: let Flow open and read pages for you. It works in background tabs and hands you anything only you should do, like signing in or pressing Send.</p><button id="allow">Let Flow work on websites</button>`,
  )
  const button = document.querySelector<HTMLButtonElement>("#allow")!
  button.onclick = () => {
    button.disabled = true
    // Synchronously, inside the click: Chrome's prompt needs it.
    let asking: Promise<boolean>
    try {
      asking = requestSiteAccess()
    } catch {
      asking = Promise.resolve(false)
    }
    void asking.catch(() => false).then((granted) => (granted ? done() : doneWithoutSites()))
  }
}

function doneWithoutSites() {
  render(`<h1>Flow is connected</h1><p>Flow can't work on websites until you allow it. Do that any time from the Flow button in the toolbar.</p>`)
}

function done() {
  render(`<h1>Flow is connected</h1><p>You can close this tab. Ask Flow in Collabute to do something on a site you use, and it takes it from here.</p>`)
}

function pair(code: string) {
  render(`<h1>Connecting Flow…</h1>`)
  chrome.runtime.sendMessage({ type: "PAIR", code }, async (response: { ok: boolean; error?: string }) => {
    if (!response?.ok) {
      render(`<h1>Couldn't connect</h1><p class="error"></p>`)
      // The message comes from the gateway or an exception: text, never HTML.
      app.querySelector(".error")!.textContent = response?.error || "The code expired. Try Connect again."
      return
    }
    if (await hasSiteAccess().catch(() => false)) done()
    else if (askedForSites) doneWithoutSites()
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

const VIEWS: Record<PairView, string> = {
  connect: `<h1>Connect Flow to Collabute</h1><p>Flow works in this browser, where you're already signed in. Chrome will ask to let Flow work on websites, then to open Collabute. Allow both, and this finishes by itself.</p><button id="action">Connect Flow</button>`,
  opening: `<h1>Finishing in Collabute…</h1><p>Press <b>Open</b> if your browser asks to open Collabute. If nothing opens, press the button below. This page finishes by itself.</p><button id="action">Open Collabute</button>`,
  start: `<h1>Connect Flow</h1><p>Press Connect in the Flow toolbar button to start.</p>`,
}

const nonce = params.get("nonce")
void startPairing(
  { code: params.get("code"), nonce },
  {
    hasSiteAccess,
    requestSiteAccess,
    show: (view, action) => {
      render(VIEWS[view])
      const button = document.querySelector<HTMLButtonElement>("#action")
      if (!button || !action) return
      button.onclick = () => {
        if (view === "connect") {
          button.disabled = true
          button.textContent = "Connecting…"
        }
        // Synchronously, inside the click: Chrome's site-access prompt needs it.
        action()
      }
    },
    askedForSites: () => {
      askedForSites = true
    },
    // Opening an app link doesn't leave this page; the browser asks first.
    openApp: () => {
      if (nonce) location.href = desktopPairLink(nonce)
    },
    claim: () => {
      if (nonce) void claim(nonce)
    },
    pair,
  },
)
