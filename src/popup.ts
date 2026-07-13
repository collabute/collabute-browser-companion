export {}

const app = document.querySelector<HTMLElement>("#app")!

function renderConnected() {
  app.innerHTML = `<h1>Collabute Companion</h1><div class="status"><span class="dot"></span><span>Connected and ready for Google Meet</span></div><p class="hint">When you join a Google Meet in this browser, Collabute securely requests the visible notetaker.</p>`
}

function renderPair(error = "") {
  app.innerHTML = `<h1>Connect Collabute Companion</h1><p>Paste the one-time pairing code from Meeting Notetaker setup.</p><label for="code">Pairing code</label><input id="code" autocomplete="off" spellcheck="false" placeholder="Paste code"><button id="pair">Connect</button>${error ? `<p class="error">${error}</p>` : ""}`
  const code = document.querySelector<HTMLInputElement>("#code")!
  document.querySelector<HTMLButtonElement>("#pair")!.onclick = () => {
    const button = document.querySelector<HTMLButtonElement>("#pair")!
    button.disabled = true
    chrome.runtime.sendMessage({ type: "PAIR", code: code.value.trim() }, (response: { ok: boolean; error?: string }) => response?.ok ? renderConnected() : renderPair(response?.error || "Pairing failed."))
  }
}

chrome.runtime.sendMessage({ type: "STATUS" }, (response: { ok: boolean; data?: { connected?: boolean } }) => response?.data?.connected ? renderConnected() : renderPair())
