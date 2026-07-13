export {}

const params = new URLSearchParams(location.search)
const code = params.get("code")
const app = document.querySelector<HTMLElement>("#app")!
app.innerHTML = `<h1>Pair Collabute Companion</h1><p>${code ? "Connecting this browser…" : "This pairing link is missing its code. Return to Collabute and start again."}</p>`
if (code) chrome.runtime.sendMessage({ type: "PAIR", code }, (response: { ok: boolean; error?: string }) => { app.innerHTML = response?.ok ? `<h1>Browser connected</h1><p>You can close this tab. Collabute will now detect Google Meet calls you join.</p>` : `<h1>Could not connect</h1><p class="error">${response?.error || "The pairing code expired."}</p>` })
