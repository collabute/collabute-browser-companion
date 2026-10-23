import { hasSiteAccess, requestSiteAccess } from "./permissions"

const params = new URLSearchParams(location.search)
const code = params.get("code")
const app = document.querySelector<HTMLElement>("#app")!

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
  render(`<h1>Flow is in your Chrome</h1><p>You can close this tab. Ask Flow to do something on a site you use, and it will take it from here.</p>`)
}

if (!code) {
  render(`<h1>Connect Flow</h1><p>This link is missing its code. Go back to Collabute and press Connect Chrome again.</p>`)
} else {
  render(`<h1>Connecting Flow…</h1>`)
  chrome.runtime.sendMessage({ type: "PAIR", code }, async (response: { ok: boolean; error?: string }) => {
    if (!response?.ok) {
      render(`<h1>Couldn't connect</h1><p class="error">${response?.error || "The code expired. Press Connect Chrome in Collabute again."}</p>`)
      return
    }
    if (await hasSiteAccess()) done()
    else askForSites()
  })
}
