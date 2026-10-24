import { hideHandoffBar, showHandoffBar, type HandoffBarAction } from "./handoff-bar"
import { pageState, runPageOp, signInProbe, snapshotPage, waitForLoad, waitForSettle, type PageState } from "./page"
import { bringToFront, isFlowTab, listFlowTabs, openFlowTab, showInFlowWindow, userActiveTab } from "./tabs"
import { ClientToolError, toClientToolError } from "./vendor/errors"
import { isPrivateNetworkUrl, normalizeAddress } from "./vendor/navigation-policy"
import { looksLikeSignIn } from "./vendor/sign-in"
import { analyzeElement, formatSnapshot, type RawElement } from "./vendor/snapshot"
import type {
  BrowserWaitForUserResult,
  ClientToolCall,
  ClientToolResult,
  UserStepReason,
} from "./vendor/types"

interface DescribedElement extends RawElement {
  visible: boolean
  readOnly: boolean
}

const TIMEOUT_SAFETY_MS = 2_000
const DEFAULT_TIMEOUT_MS = 60_000
const DEFAULT_READ_CHARS = 20_000
const SIGN_IN_SETTLE_MS = 1_500
const RESUME_COUNTDOWN_SECONDS = 3
const USER_STEP_MESSAGE_MAX = 160
const USER_STEP_REASONS: readonly UserStepReason[] = ["sign_in", "captcha", "verification", "other"]
const LAST_TAB_KEY = "flowLastTabId"
/** Below this much text a page hasn't really rendered yet. */
const RENDERED_TEXT = 200
/** How long to wait for an app to fetch and draw its content. */
const RENDER_WAIT_MS = 3_000
const RENDER_WAIT_SHOWN_MS = 4_500

interface UserStep {
  tabId: number
  stepId: string
  message: string
  reason: UserStepReason
  startKey: string
  keepControl: boolean
  finish: (status: BrowserWaitForUserResult["status"]) => void
}

const stringArg = (args: Record<string, unknown>, key: string): string | undefined => {
  const value = args[key]
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

/**
 * Runs the server's browser tool calls in the user's own Chrome. Same
 * contract and policy as the desktop's built-in browser: submit-like clicks
 * and sensitive fields are refused in code, and Flow only acts in its own
 * tabs; the user's tabs are read-only.
 */
export class ChromeExecutor {
  private step: UserStep | null = null

  constructor() {
    chrome.runtime.onMessage.addListener((message, sender) => {
      if (message?.type !== "FLOW_STEP" || !this.step) return
      if (sender.tab?.id !== this.step.tabId || message.stepId !== this.step.stepId) return
      this.onStepAction(message.action as HandoffBarAction)
    })
    chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
      if (info.status === "complete" && tabId === this.step?.tabId) void this.onStepPageLoaded(tab)
    })
    chrome.tabs.onRemoved.addListener((tabId) => {
      if (tabId === this.step?.tabId) this.step.finish("cancelled")
    })
  }

  async execute(call: ClientToolCall): Promise<ClientToolResult> {
    const budget = Math.max(1_000, (call.timeoutMs || DEFAULT_TIMEOUT_MS) - TIMEOUT_SAFETY_MS)
    const deadline = Date.now() + budget
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new ClientToolError("TIMEOUT", `${call.name} took longer than ${Math.round(budget / 1000)}s.`)),
        budget,
      )
    })
    try {
      // A wait on the user answers "timeout" itself, a moment before the deadline.
      const work = this.run(call, deadline)
      const result = call.name === "browserWaitForUser" ? await work : await Promise.race([work, timeout])
      return { callId: call.callId, ok: true, result }
    } catch (error) {
      const reason = toClientToolError(error)
      return { callId: call.callId, ok: false, error: { code: reason.code, message: reason.message } }
    } finally {
      clearTimeout(timer)
    }
  }

  private async run(call: ClientToolCall, deadline: number): Promise<unknown> {
    const args = (call.arguments ?? {}) as Record<string, unknown>
    switch (call.name) {
      case "browserListTabs":
        return this.listTabs()
      case "browserOpen":
        return this.open(args, deadline)
      case "browserSnapshot": {
        const tabId = await this.resolveTab(args)
        const page = await this.ensureRendered(tabId)
        const raw = await snapshotPage(tabId)
        const formatted = formatSnapshot(raw)
        return {
          tabId: tabKey(tabId),
          url: raw.url,
          title: raw.title,
          snapshot: formatted.text,
          elementCount: formatted.elementCount,
          truncated: formatted.truncated,
          signInRequired: await signInRequired(tabId),
          page,
        }
      }
      case "browserRead": {
        const tabId = await this.resolveTab(args)
        const page = await this.ensureRendered(tabId)
        const maxChars = typeof args.maxChars === "number" && args.maxChars > 0 ? args.maxChars : DEFAULT_READ_CHARS
        const read = await runPageOp<{ markdown: string; truncated: boolean }>(tabId, "read", { maxChars })
        let { markdown, truncated } = read
        // The structured reader leaves out text inside buttons and similar
        // controls; apps like X put whole conversations in them. When it
        // finds next to nothing on a page that clearly has text, use the
        // page's visible text as is.
        let readMode: "structured" | "plain_text" = "structured"
        if (markdown.trim().length < RENDERED_TEXT && page.textLength >= RENDERED_TEXT) {
          const plain = await plainText(tabId, maxChars)
          if (plain.text.length > markdown.length) {
            markdown = plain.text
            truncated = plain.truncated
            readMode = "plain_text"
          }
        }
        const tab = await chrome.tabs.get(tabId)
        return {
          tabId: tabKey(tabId),
          url: tab.url ?? "",
          title: tab.title ?? "",
          markdown,
          truncated,
          page: { ...page, readLength: markdown.length, readMode },
        }
      }
      case "browserClick":
        return this.click(args, deadline)
      case "browserScroll": {
        const tabId = await this.resolveTab(args)
        const direction = args.direction === "up" ? "up" : "down"
        const pages = typeof args.pages === "number" && args.pages > 0 ? args.pages : 1
        const outcome = await runPageOp<{ atTop: boolean; atBottom: boolean }>(tabId, "scroll", { direction, pages })
        return { tabId: tabKey(tabId), ...outcome }
      }
      case "browserWaitFor": {
        const text = stringArg(args, "text")
        if (!text) throw new ClientToolError("INTERNAL", "browserWaitFor needs text.")
        const tabId = await this.resolveTab(args)
        const requested = typeof args.timeoutMs === "number" && args.timeoutMs > 0 ? args.timeoutMs : 10_000
        const until = Date.now() + Math.max(0, Math.min(requested, deadline - Date.now() - 500))
        for (;;) {
          const { found } = await runPageOp<{ found: boolean }>(tabId, "findText", { text })
          if (found || Date.now() >= until) return { tabId: tabKey(tabId), found }
          await new Promise((resolve) => setTimeout(resolve, 400))
        }
      }
      case "browserWaitForUser":
        return this.waitForUser(args, deadline)
      case "browserFill":
        throw new ClientToolError(
          "BROWSER_DISABLED",
          "Filling forms in the user's Chrome isn't available yet. Tell the user which fields to fill (and with what), and call browserWaitForUser while they do it.",
        )
      default:
        throw new ClientToolError("INTERNAL", `Unknown browser tool: ${String(call.name)}`)
    }
  }

  /**
   * Waits for a page to show its content: apps fetch it after "loaded".
   * Still nothing and the tab is hidden: show it in Flow's window (some apps
   * draw nothing in a hidden tab) and wait again. The result says what
   * happened, so an empty read can be explained.
   */
  private async ensureRendered(tabId: number): Promise<PageState & { shownInWindow?: boolean }> {
    const waitForText = async (ms: number): Promise<PageState> => {
      const until = Date.now() + ms
      let state = await pageState(tabId)
      while (state.textLength < RENDERED_TEXT && Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, 400))
        state = await pageState(tabId)
      }
      return state
    }
    const first = await waitForText(RENDER_WAIT_MS)
    if (first.textLength >= RENDERED_TEXT || first.visibility !== "hidden" || !(await isFlowTab(tabId))) {
      return first
    }
    await showInFlowWindow(tabId)
    return { ...(await waitForText(RENDER_WAIT_SHOWN_MS)), shownInWindow: true }
  }

  private async listTabs() {
    const tabs = await listFlowTabs()
    const active = await userActiveTab()
    const entries = tabs.map((tab) => ({
      tabId: tabKey(tab.id!),
      url: tab.url ?? "",
      title: tab.title ?? "",
      active: false,
      flow: true,
    }))
    if (active?.id !== undefined && !tabs.some((tab) => tab.id === active.id)) {
      // The user's own tab: Flow may read it, not act on it.
      entries.push({ tabId: tabKey(active.id), url: active.url ?? "", title: active.title ?? "", active: true, flow: false })
    }
    return { tabs: entries }
  }

  /** The tab a call names, or the last tab Flow used. */
  private async resolveTab(args: Record<string, unknown>): Promise<number> {
    const requested = stringArg(args, "tabId")
    const id = requested ? parseTabKey(requested) : await lastTabId()
    if (!id || !Number.isInteger(id)) {
      throw new ClientToolError("NO_TAB", "No tab is open yet. Use browserOpen with a URL.")
    }
    const tab = await chrome.tabs.get(id).catch(() => null)
    if (!tab) throw new ClientToolError("NO_TAB", requested ? `No tab with id ${requested}.` : "The tab was closed.")
    await setLastTabId(id)
    return id
  }

  private async open(args: Record<string, unknown>, deadline: number) {
    const input = stringArg(args, "url")
    const url = input ? normalizeAddress(input) : null
    if (!url || url === "about:blank") {
      throw new ClientToolError("NAVIGATION_FAILED", "browserOpen needs an http(s) URL.")
    }
    if (isPrivateNetworkUrl(url)) {
      throw new ClientToolError(
        "NAVIGATION_FAILED",
        `Flow can't open local or private network addresses (${url}). The user can open it themselves.`,
      )
    }
    const current = await lastTabId()
    const reuse = args.newTab !== true && current && (await isFlowTab(current)) && !this.step
    let tabId: number
    if (reuse) {
      tabId = current
      await chrome.tabs.update(tabId, { url })
    } else {
      const tab = await openFlowTab(url)
      tabId = tab.id!
    }
    await setLastTabId(tabId)
    await waitForLoad(tabId, Math.max(0, deadline - Date.now() - 1_000))
    const tab = await chrome.tabs.get(tabId)
    return {
      tabId: tabKey(tabId),
      url: tab.url ?? url,
      title: tab.title ?? "",
      signInRequired: await signInRequired(tabId),
    }
  }

  private async click(args: Record<string, unknown>, deadline: number) {
    const ref = stringArg(args, "ref")
    if (!ref) throw new ClientToolError("REF_NOT_FOUND", "browserClick needs a ref.")
    const tabId = await this.resolveTab(args)
    if (!(await isFlowTab(tabId))) {
      throw new ClientToolError(
        "ORIGIN_NOT_ALLOWED",
        "That's the user's own tab; Flow only reads it. browserOpen the page to act on it in a Flow tab, or ask the user to click.",
      )
    }
    const before = (await chrome.tabs.get(tabId)).url ?? ""
    const [element] = await runPageOp<(DescribedElement | null)[]>(tabId, "describe", { refs: [ref] })
    if (!element?.visible) {
      throw new ClientToolError("REF_NOT_FOUND", `Element ${ref} is not on the page. Take a new snapshot.`)
    }
    const analyzed = analyzeElement(element)
    const label = analyzed.label || ref
    if (analyzed.submitLike) {
      throw new ClientToolError("SUBMIT_REQUIRES_USER", `"${label}" submits or commits something. Ask the user to click it.`)
    }
    if (element.kind === "link" && element.href) {
      const target = new URL(element.href, before).toString()
      if (isPrivateNetworkUrl(target)) {
        throw new ClientToolError("NAVIGATION_FAILED", `That link goes to a local or private address (${target}).`)
      }
    }
    const { ok } = await runPageOp<{ ok: boolean }>(tabId, "domClick", { ref })
    if (!ok) throw new ClientToolError("REF_NOT_FOUND", `Element ${ref} is not on the page. Take a new snapshot.`)
    await waitForSettle(tabId, 1_200, Math.max(0, Math.min(15_000, deadline - Date.now() - 1_000)))
    const tab = await chrome.tabs.get(tabId)
    return { tabId: tabKey(tabId), url: tab.url ?? "", title: tab.title ?? "", navigated: (tab.url ?? "") !== before }
  }

  // ── handing a step to the user ─────────────────────────────────────────

  /**
   * Brings Chrome to the front on the tab and shows what Flow needs. Ends on
   * I'm done / Stop, once a sign-in is left behind, after the user moves on
   * and stops typing (the bar counts down), or a moment before the deadline.
   */
  private async waitForUser(args: Record<string, unknown>, deadline: number): Promise<BrowserWaitForUserResult> {
    const tabId = await this.resolveTab(args)
    const reason = USER_STEP_REASONS.find((r) => r === args.reason) ?? "other"
    const message = (stringArg(args, "message") ?? "Finish this step on the page, then press I'm done.")
      .replace(/\s+/g, " ")
      .slice(0, USER_STEP_MESSAGE_MAX)
    this.step?.finish("cancelled")
    const startUrl = (await chrome.tabs.get(tabId)).url ?? ""

    const status = await new Promise<BrowserWaitForUserResult["status"]>((resolve) => {
      const timer = setTimeout(() => step.finish("timeout"), Math.max(0, deadline - Date.now() - 1_000))
      const step: UserStep = {
        tabId,
        stepId: crypto.randomUUID(),
        message,
        reason,
        startKey: stepKey(startUrl),
        keepControl: false,
        finish: (next) => {
          if (this.step !== step) return
          this.step = null
          clearTimeout(timer)
          void chrome.scripting.executeScript({ target: { tabId }, func: hideHandoffBar }).catch(() => undefined)
          resolve(next)
        },
      }
      this.step = step
      void bringToFront(tabId)
        .then(() => this.showBar(step, 0))
        .catch(() => undefined)
    })
    const tab = await chrome.tabs.get(tabId).catch(() => null)
    return { tabId: tabKey(tabId), status, url: tab?.url ?? "", title: tab?.title ?? "" }
  }

  private onStepAction(action: HandoffBarAction): void {
    const step = this.step
    if (!step) return
    if (action === "done") step.finish("done")
    else if (action === "stop") step.finish("cancelled")
    else if (action === "keep") step.keepControl = true
  }

  /** A new page loaded in the tab the user has: keep the bar, maybe continue. */
  private async onStepPageLoaded(tab: chrome.tabs.Tab): Promise<void> {
    const step = this.step
    if (!step || tab.id !== step.tabId) return
    const moved = stepKey(tab.url ?? "") !== step.startKey
    if (step.reason === "sign_in") {
      await this.showBar(step, 0)
      if (!moved) return
      // A sign-in can span several pages: done once it no longer looks like one.
      setTimeout(() => {
        if (this.step !== step) return
        void signInProbe(step.tabId)
          .then((probe) => {
            if (!looksLikeSignIn(probe)) step.finish("done")
          })
          .catch(() => undefined)
      }, SIGN_IN_SETTLE_MS)
      return
    }
    await this.showBar(step, moved ? RESUME_COUNTDOWN_SECONDS : 0)
  }

  private async showBar(step: UserStep, countdown: number): Promise<void> {
    await chrome.scripting
      .executeScript({
        target: { tabId: step.tabId },
        func: showHandoffBar,
        args: [{ stepId: step.stepId, message: step.message, countdown, keepControl: step.keepControl }],
      })
      .catch(() => {
        // Pages Chrome protects can't show the bar; the notch still asks.
      })
  }
}

/**
 * Tab ids as the agent sees them: "t" plus base 36 ("t3f9k2"). Chrome's long
 * numeric ids read as phone numbers to the server's privacy filter, which
 * redacted them before the model could use them.
 */
export function tabKey(tabId: number): string {
  return `t${tabId.toString(36)}`
}

export function parseTabKey(value: string): number | null {
  const match = /^t([0-9a-z]+)$/i.exec(value.trim())
  const id = match ? parseInt(match[1], 36) : /^\d+$/.test(value.trim()) ? Number(value.trim()) : NaN
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

/** The page's visible text (main area when it has one), tidied and capped. */
async function plainText(tabId: number, maxChars: number): Promise<{ text: string; truncated: boolean }> {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "ISOLATED",
    func: (limit: number) => {
      const root = document.querySelector("main, [role=main]") ?? document.body
      const raw = ((root as HTMLElement | null)?.innerText ?? "")
        .split("\n")
        .map((line) => line.replace(/[ \t]+/g, " ").trim())
        .filter((line, index, lines) => line || lines[index - 1])
        .join("\n")
        .trim()
      return { text: raw.slice(0, limit), truncated: raw.length > limit }
    },
    args: [maxChars],
  })
  return (result?.result as { text: string; truncated: boolean }) ?? { text: "", truncated: false }
}

async function signInRequired(tabId: number): Promise<boolean> {
  try {
    return looksLikeSignIn(await signInProbe(tabId))
  } catch {
    return false
  }
}

async function lastTabId(): Promise<number | null> {
  const value = (await chrome.storage.session.get(LAST_TAB_KEY))[LAST_TAB_KEY]
  return typeof value === "number" ? value : null
}

async function setLastTabId(tabId: number): Promise<void> {
  await chrome.storage.session.set({ [LAST_TAB_KEY]: tabId })
}

/**
 * A page's identity for "the user moved on": origin, path and query, plus
 * hash routes (#/step-2) but not in-page anchors (#section).
 */
function stepKey(url: string): string {
  try {
    const parsed = new URL(url)
    const hashRoute = /^#[!/]/.test(parsed.hash) ? parsed.hash : ""
    return `${parsed.origin}${parsed.pathname}${parsed.search}${hashRoute}`
  } catch {
    return url
  }
}
