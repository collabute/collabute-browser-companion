import { requestSiteAccess } from "./permissions"
import { gatewayEnvironmentLabel, pairPageUrl } from "./shared"

const app = document.querySelector<HTMLElement>("#app")!

type Status = { connected?: boolean; online?: boolean; gatewayOrigin?: string; canWorkOnSites?: boolean }

function badge(gatewayOrigin: string) {
  const environment = gatewayEnvironmentLabel(gatewayOrigin)
  return environment === "LOCAL" ? `<span class="environment local">LOCAL</span>` : ""
}

function render(status: Status) {
  const origin = status.gatewayOrigin || "https://api.collabute.ai"
  if (!status.connected) {
    app.innerHTML = `<header><h1>Flow in Chrome</h1>${badge(origin)}</header><p>Let Flow work in this browser, where you're already signed in.</p><button id="connect">Connect to Collabute</button><p class="hint">Opens the Collabute app to finish.</p>`
    document.querySelector<HTMLButtonElement>("#connect")!.onclick = () => {
      void chrome.tabs.create({ url: pairPageUrl() })
      window.close()
    }
    return
  }
  const line = status.online ? "Connected. Flow can work in this browser." : "Connecting to Flow…"
  app.innerHTML = `<header><h1>Flow in Chrome</h1>${badge(origin)}</header><div class="status"><span class="dot${status.online ? "" : " pending"}"></span><span>${line}</span></div>${
    status.canWorkOnSites
      ? `<p class="hint">Flow works in background tabs grouped under "Flow". It never presses Send, Buy or Submit for you.</p>`
      : `<p class="hint">Flow can't open sites yet.</p><button id="allow">Let Flow work on websites</button>`
  }<button id="disconnect" class="secondary">Disconnect</button>`
  document.querySelector<HTMLButtonElement>("#allow")?.addEventListener("click", async () => {
    await requestSiteAccess()
    load()
  })
  document.querySelector<HTMLButtonElement>("#disconnect")!.onclick = () =>
    chrome.runtime.sendMessage({ type: "UNPAIR" }, () => load())
}

function load() {
  chrome.runtime.sendMessage({ type: "STATUS" }, (response: { ok: boolean; data?: Status }) => render(response?.data ?? {}))
}

load()
