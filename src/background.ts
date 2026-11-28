import { AgentConnection } from "./agent/connection"
import { hasSiteAccess } from "./permissions"
import { ChromeExecutor } from "./agent/executor"
import { DEFAULT_GATEWAY_ORIGIN, pairPageUrl, type CompanionConfig } from "./shared"

type Message = { type: "PAIR"; code: string } | { type: "STATUS" } | { type: "UNPAIR" }

const KEEPALIVE_ALARM = "flow-keepalive"

async function config(): Promise<CompanionConfig> {
  return (await chrome.storage.local.get(["credential", "installationId", "gatewayOrigin"])) as CompanionConfig
}

async function gatewayOrigin(): Promise<string> {
  return ((await config()).gatewayOrigin || DEFAULT_GATEWAY_ORIGIN).replace(/\/$/, "")
}

async function forget(): Promise<void> {
  await chrome.storage.local.remove(["credential", "installationId"])
}

/** A rejected credential: forget it unless a new pairing already replaced it. */
async function forgetIfStill(credential: string): Promise<void> {
  if ((await config()).credential === credential) await forget()
}

const executor = new ChromeExecutor()
// Non-production (local) builds only: lets a test harness run browser calls directly.
if (DEFAULT_GATEWAY_ORIGIN !== "https://api.collabute.ai") {
  ;(globalThis as { __flowExecute?: unknown }).__flowExecute = (call: Parameters<ChromeExecutor["execute"]>[0]) =>
    executor.execute(call)
}
const connection = new AgentConnection(executor, {
  gatewayOrigin,
  credential: async () => (await config()).credential,
  onUnpaired: forgetIfStill,
  onState: (state) => {
    void chrome.action.setBadgeText({ text: state === "online" ? "" : state === "unpaired" ? "!" : "…" })
    void chrome.action.setBadgeBackgroundColor({ color: "#7b8cff" })
  },
})

async function pair(code: string) {
  const response = await fetch(`${await gatewayOrigin()}/api/browser-companion/pairings/exchange`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, extensionVersion: chrome.runtime.getManifest().version }),
  })
  const data = (await response.json().catch(() => ({}))) as {
    credential?: string
    installationId?: string
    message?: string
  }
  if (!response.ok || !data.credential || !data.installationId) {
    throw new Error(data.message || "Pairing failed. Check the code and try again.")
  }
  await chrome.storage.local.set({ credential: data.credential, installationId: data.installationId })
  connection.disconnect()
  await connection.ensure()
  return { connected: true }
}

async function status() {
  const current = await config()
  return {
    connected: Boolean(current.credential),
    online: connection.current === "online",
    gatewayOrigin: await gatewayOrigin(),
    canWorkOnSites: await hasSiteAccess(),
  }
}

chrome.runtime.onMessage.addListener((message: Message, _sender, sendResponse) => {
  let task: Promise<unknown> | null = null
  if (message?.type === "PAIR" && typeof message.code === "string") task = pair(message.code)
  else if (message?.type === "STATUS") task = status()
  else if (message?.type === "UNPAIR") {
    task = forget().then(() => {
      connection.disconnect()
      return { connected: false }
    })
  }
  if (!task) return false
  task.then(
    (data) => sendResponse({ ok: true, data }),
    (error: unknown) => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }),
  )
  return true
})

/** Every 30s, kept across worker restarts (recreating it would push it back). */
async function ensureKeepalive(): Promise<void> {
  if (!(await chrome.alarms.get(KEEPALIVE_ALARM))) {
    await chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 })
  }
}

// Wake-ups: the socket comes back whenever Chrome restarts the worker, and a
// socket that went quiet (sleep, Wi-Fi change) is replaced.
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE_ALARM) void connection.ensure()
})
chrome.runtime.onStartup.addListener(() => void connection.ensure())
// Network back: don't wait out the backoff.
self.addEventListener("online", () => void connection.reconnectNow())
chrome.runtime.onInstalled.addListener(async (details) => {
  void ensureKeepalive()
  void connection.ensure()
  // Just installed: pair with the desktop app. The pair page opens the app
  // (the browser asks "Open Collabute?" once) and collects the code.
  if (details.reason === "install" && !(await config()).credential) {
    await chrome.tabs.create({ url: pairPageUrl() })
  }
})
void ensureKeepalive()
void connection.ensure()
