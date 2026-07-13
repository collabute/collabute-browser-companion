import { DEFAULT_GATEWAY_ORIGIN, type CompanionConfig } from "./shared"

type Message =
  | { type: "PAIR"; code: string }
  | { type: "STATUS" }
  | { type: "MEETING_JOINED"; meetingUrl: string }

async function config(): Promise<CompanionConfig> {
  return (await chrome.storage.local.get(["credential", "installationId", "gatewayOrigin"])) as CompanionConfig
}

function origin(value?: string) {
  return (value || DEFAULT_GATEWAY_ORIGIN).replace(/\/$/, "")
}

async function pair(code: string) {
  const current = await config()
  const response = await fetch(`${origin(current.gatewayOrigin)}/api/browser-companion/pairings/exchange`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, extensionVersion: chrome.runtime.getManifest().version }),
  })
  const data = await response.json().catch(() => ({})) as { credential?: string; installationId?: string; message?: string }
  if (!response.ok || !data.credential || !data.installationId) throw new Error(data.message || "Pairing failed. Check the code and try again.")
  await chrome.storage.local.set({ credential: data.credential, installationId: data.installationId })
  return { connected: true }
}

async function reportJoined(meetingUrl: string) {
  const current = await config()
  if (!current.credential) return { ignored: true, reason: "not_paired" }
  const eventId = crypto.randomUUID()
  const response = await fetch(`${origin(current.gatewayOrigin)}/api/browser-companion/capture`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${current.credential}` },
    body: JSON.stringify({ meetingUrl, eventId }),
  })
  if (response.status === 401) await chrome.storage.local.remove(["credential", "installationId"])
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error((data as { message?: string }).message || "Collabute could not start the notetaker.")
  return data
}

chrome.runtime.onMessage.addListener((message: Message, _sender, sendResponse) => {
  const task = message.type === "PAIR" ? pair(message.code) : message.type === "STATUS" ? config().then((value) => ({ connected: Boolean(value.credential), gatewayOrigin: origin(value.gatewayOrigin) })) : reportJoined(message.meetingUrl)
  void task.then((data) => sendResponse({ ok: true, data })).catch((error: unknown) => sendResponse({ ok: false, error: error instanceof Error ? error.message : "Unexpected error" }))
  return true
})
