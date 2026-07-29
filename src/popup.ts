import { gatewayEnvironmentLabel } from "./shared"

const app = document.querySelector<HTMLElement>("#app")!

function environmentBadge(gatewayOrigin: string) {
  const environment = gatewayEnvironmentLabel(gatewayOrigin)
  return `<span class="environment ${environment === "DEV" ? "dev" : ""}">${environment}</span>`
}

function renderConnected(gatewayOrigin: string) {
  app.innerHTML = `<header><h1>Collabute Companion</h1>${environmentBadge(gatewayOrigin)}</header><div class="status"><span class="dot"></span><span>Connected and ready for Google Meet</span></div><p class="hint">Participant names and active-speaker signals are sent only while you are in a Google Meet.</p>`
}

function renderPair(gatewayOrigin: string, error = "") {
  app.innerHTML = `<header><h1>Connect Collabute Companion</h1>${environmentBadge(gatewayOrigin)}</header><p>Paste the one-time pairing code from Meeting Notetaker setup.</p><label for="code">Pairing code</label><input id="code" autocomplete="off" spellcheck="false" placeholder="Paste code"><button id="pair">Connect</button>${error ? `<p class="error">${error}</p>` : ""}`
  const code = document.querySelector<HTMLInputElement>("#code")!
  document.querySelector<HTMLButtonElement>("#pair")!.onclick = () => {
    const button = document.querySelector<HTMLButtonElement>("#pair")!
    button.disabled = true
    chrome.runtime.sendMessage(
      { type: "PAIR", code: code.value.trim() },
      (response: { ok: boolean; error?: string }) =>
        response?.ok
          ? loadStatus()
          : renderPair(gatewayOrigin, response?.error || "Pairing failed."),
    )
  }
}

function loadStatus() {
  chrome.runtime.sendMessage(
    { type: "STATUS" },
    (response: {
      ok: boolean
      data?: { connected?: boolean; gatewayOrigin?: string }
    }) => {
      const gatewayOrigin = response?.data?.gatewayOrigin || "https://api.collabute.ai"
      response?.data?.connected
        ? renderConnected(gatewayOrigin)
        : renderPair(gatewayOrigin)
    },
  )
}

loadStatus()
