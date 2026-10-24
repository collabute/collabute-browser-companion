import { ClientToolError } from "./vendor/errors"
import { collabutePageScript, type PageOp } from "./vendor/snapshot-script"
import type { RawSnapshot } from "./vendor/snapshot"
import type { SignInSignals } from "./vendor/sign-in"

/**
 * Runs one page operation in a tab, in the extension's isolated world (the
 * page's own scripts can't see or patch it). The script is the desktop's: the
 * same snapshot, refs and policy facts as the built-in browser.
 */
export async function runPageOp<T>(tabId: number, op: PageOp, arg?: unknown, frameId = 0): Promise<T> {
  let results: chrome.scripting.InjectionResult<unknown>[]
  try {
    results = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      world: "ISOLATED",
      func: collabutePageScript,
      args: [op, arg ?? null],
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (/permission|Cannot access|cannot be scripted/i.test(message)) {
      throw new ClientToolError(
        "ORIGIN_NOT_ALLOWED",
        "Flow in Chrome can't work on this page (a browser page, the Web Store, or a site Chrome protects). Ask the user to do this step.",
      )
    }
    if (/No tab with id/i.test(message)) throw new ClientToolError("NO_TAB", "The tab was closed.")
    throw new ClientToolError("INTERNAL", message || "The page script failed.")
  }
  return results[0]?.result as T
}

/**
 * A ref as the agent sees it: "e12" in the main frame, "f7.e12" in frame 7.
 * Apps like X put their UI in other frames; each frame numbers its own.
 */
export function parseFrameRef(ref: string): { frameId: number; ref: string } {
  const match = /^f(\d+)\.(e\d+)$/.exec(ref.trim())
  return match ? { frameId: Number(match[1]), ref: match[2] } : { frameId: 0, ref: ref.trim() }
}

const frameRef = (frameId: number, ref: string) => (frameId === 0 ? ref : `f${frameId}.${ref}`)

/**
 * The page's elements from every frame (cross-origin ones too), refs
 * prefixed with their frame. Each frame's run skips frames its parent
 * already covers.
 */
export async function snapshotPage(tabId: number): Promise<RawSnapshot> {
  let results: chrome.scripting.InjectionResult<unknown>[]
  try {
    results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      world: "ISOLATED",
      func: collabutePageScript,
      args: ["snapshot", { skipIfParentReaches: true }],
    })
  } catch {
    return runPageOp<RawSnapshot>(tabId, "snapshot")
  }
  const main = results.find((r) => r.frameId === 0)?.result as RawSnapshot | null | undefined
  if (!main) return runPageOp<RawSnapshot>(tabId, "snapshot")
  const merged: RawSnapshot = { ...main, elements: [...main.elements] }
  let framesAdded = 0
  for (const result of results) {
    if (result.frameId === 0) continue
    const frame = result.result as RawSnapshot | null | undefined
    if (!frame?.elements?.length) continue
    framesAdded += 1
    for (const element of frame.elements) {
      merged.elements.push({ ...element, ref: frameRef(result.frameId, element.ref) })
    }
  }
  // Frames read here are no longer "unreadable".
  if (framesAdded) merged.unreadableFrames = []
  return merged
}

export interface PageState {
  visibility: DocumentVisibilityState
  textLength: number
  /** Why text may be missing: content in frames, shadow DOM or a canvas. */
  frames?: number
  shadowHosts?: number
  canvases?: number
}

/** Whether the page is drawn (visible) and how much text it shows. */
export async function pageState(tabId: number): Promise<PageState> {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "ISOLATED",
    func: () => {
      let shadowHosts = 0
      for (const el of Array.from(document.querySelectorAll("*"))) if ((el as HTMLElement).shadowRoot) shadowHosts += 1
      return {
        visibility: document.visibilityState,
        textLength: document.body?.innerText.length ?? 0,
        frames: document.querySelectorAll("iframe, frame").length,
        shadowHosts,
        canvases: document.querySelectorAll("canvas").length,
      }
    },
  })
  return (result?.result as PageState) ?? { visibility: "hidden", textLength: 0 }
}

export const signInProbe = (tabId: number) => runPageOp<SignInSignals>(tabId, "signInProbe")

/** Resolves once the tab has loaded (or the time runs out). */
export function waitForLoad(tabId: number, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (error?: ClientToolError) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      chrome.tabs.onUpdated.removeListener(onUpdated)
      chrome.tabs.onRemoved.removeListener(onRemoved)
      if (error) reject(error)
      else resolve()
    }
    const onUpdated = (id: number, info: chrome.tabs.TabChangeInfo) => {
      if (id === tabId && info.status === "complete") finish()
    }
    const onRemoved = (id: number) => {
      if (id === tabId) finish(new ClientToolError("NO_TAB", "The tab was closed."))
    }
    // A slow page still counts as opened; the agent reads whatever is there.
    const timer = setTimeout(() => finish(), Math.max(0, timeoutMs))
    chrome.tabs.onUpdated.addListener(onUpdated)
    chrome.tabs.onRemoved.addListener(onRemoved)
    void chrome.tabs.get(tabId).then(
      (tab) => {
        if (tab.status === "complete") finish()
      },
      () => finish(new ClientToolError("NO_TAB", "The tab was closed.")),
    )
  })
}

/** After a click: the page has settled (navigation done, or nothing changed). */
export async function waitForSettle(tabId: number, quietMs: number, maxMs: number): Promise<void> {
  const started = Date.now()
  await new Promise((resolve) => setTimeout(resolve, Math.min(quietMs, maxMs)))
  const tab = await chrome.tabs.get(tabId).catch(() => null)
  if (tab?.status === "loading") {
    await waitForLoad(tabId, Math.max(0, maxMs - (Date.now() - started)))
  }
}
