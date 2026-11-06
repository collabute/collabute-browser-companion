import { hideHandoffBar, showHandoffBar, type HandoffBarAction } from "./handoff-bar"
import {
  pageState,
  parseFrameRef,
  runPageOp,
  signInProbe,
  snapshotPage,
  trackActivity,
  waitForLoad,
  waitForSettle,
  type PageState,
} from "./page"
import { parseCheckboxValue } from "./vendor/checkbox-value"
import {
  bringToFront,
  flowTabShowing,
  isFlowTab,
  listFlowTabs,
  needsShowing,
  openFlowTab,
  rememberNeedsShowing,
  showInFlowWindow,
  userActiveTab,
} from "./tabs"
import { deepText, screenshot, SCREENSHOT_BELOW_TEXT } from "./deep-read"
import { isGmailUrl, pressIfDraft, readDraft, type DraftOutcome } from "./draft"
import { ClientToolError, toClientToolError } from "./vendor/errors"
import { isPrivateNetworkUrl, normalizeAddress } from "./vendor/navigation-policy"
import { looksLikeSignIn } from "./vendor/sign-in"
import { analyzeElement, formatSnapshot, isFillable, type RawElement } from "./vendor/snapshot"
import type {
  BrowserDraftSkipReason,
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
const RENDER_POLL_MS = 150
/** No press starts this close to the deadline: a press after a TIMEOUT reply would be a send nobody saw. */
const PRESS_MARGIN_MS = 500
/** English "Send", so Gmail's Send still counts as one if its hooks change. */
const SEND_WORD = /\bsend\b/i

/**
 * Why Flow hands a Gmail control to the user: a draft check, Schedule send,
 * a button in a dialog opened while composing, or a compose button it
 * doesn't know (a renamed Send, in any language).
 */
type HandOffReason = BrowserDraftSkipReason | "schedule-send" | "gmail-dialog" | "gmail-unknown-control"

const HAND_OFF_WHAT: Partial<Record<HandOffReason, string>> = {
  "schedule-send": "Flow never presses Gmail's Schedule send",
  "gmail-dialog":
    "Flow doesn't press buttons in a Gmail dialog opened while an email is being written (such as \"Send without a subject?\", Schedule send's times or Insert link): one of them could send it",
  "gmail-unknown-control":
    "Flow doesn't press a button in a Gmail compose that it doesn't recognize: it could be Send under another name or in another language",
}

/**
 * The user presses it, not Flow: SUBMIT_REQUIRES_USER, whose hint tells the
 * model to hand it over (browserWaitForUser shows them the tab). The server
 * keeps only an error's code and message, so the content-free reason code
 * rides in the message as "(reason: <code>)".
 */
function userPresses(reason: HandOffReason): ClientToolError {
  const what =
    HAND_OFF_WHAT[reason] ??
    "Flow doesn't press this Gmail send button: the email couldn't be read to show the user first"
  return new ClientToolError(
    "SUBMIT_REQUIRES_USER",
    `${what} (reason: ${reason}). Ask the user to press it themselves in Gmail; browserWaitForUser shows them the tab.`,
  )
}

/**
 * Gmail controls the page flagged as never Flow's to press, whatever the
 * user approved: Schedule send, a compose dialog's buttons, and compose
 * buttons that are neither a known send control nor a known safe one.
 * Send and Send & Archive (gmailSend alone) go through the draft check.
 */
function gmailHandOff(element: DescribedElement): HandOffReason | null {
  if (element.gmailSchedule === true) return "schedule-send"
  if (element.gmailDialog === true) return "gmail-dialog"
  if (element.gmailUnknownControl === true) return "gmail-unknown-control"
  return null
}

const outOfTime = () => new ClientToolError("TIMEOUT", "Out of time before the click; nothing was pressed.")

/**
 * The last moment a press may start. The service worker checks it before
 * asking the page (beforePress), and the page checks it again right before
 * the click, since a busy page can run the step after the call answered.
 */
const pressBy = (deadline: number) => deadline - PRESS_MARGIN_MS

/** Throws instead of pressing once the call is (nearly) out of time. */
function beforePress(deadline: number): void {
  if (Date.now() >= pressBy(deadline)) throw outOfTime()
}

interface UserStep {
  tabId: number
  stepId: string
  message: string
  reason: UserStepReason
  startKey: string
  keepControl: boolean
  finish: (status: BrowserWaitForUserResult["status"]) => void
}

/** The page's elements as browserSnapshot reports them. */
async function pageSnapshot(tabId: number) {
  const raw = await snapshotPage(tabId)
  const formatted = formatSnapshot(raw)
  return {
    url: raw.url,
    title: raw.title,
    snapshot: formatted.text,
    elementCount: formatted.elementCount,
    truncated: formatted.truncated,
  }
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
        const [snapshot, signIn] = await Promise.all([pageSnapshot(tabId), signInRequired(tabId)])
        return { tabId: tabKey(tabId), ...snapshot, signInRequired: signIn, page }
      }
      case "browserRead": {
        const tabId = await this.resolveTab(args)
        const page = await this.ensureRendered(tabId)
        const maxChars = typeof args.maxChars === "number" && args.maxChars > 0 ? args.maxChars : DEFAULT_READ_CHARS
        const read = await runPageOp<{ markdown: string; truncated: boolean }>(tabId, "read", { maxChars })
        let { markdown, truncated } = read
        // The structured reader only sees ordinary page text. Apps like X
        // put their content in frames, shadow DOM or controls; read those
        // too. Still nothing (a canvas app): look at it.
        let readMode: "structured" | "deep_text" | "screenshot" = "structured"
        let screenshotUrl: string | null = null
        if (markdown.trim().length < RENDERED_TEXT) {
          const deep = await deepText(tabId, maxChars).catch(() => null)
          if (deep && deep.text.length > markdown.trim().length) {
            markdown = deep.text
            truncated = deep.truncated
            readMode = "deep_text"
          }
        }
        let tab = await chrome.tabs.get(tabId)
        if (markdown.trim().length < SCREENSHOT_BELOW_TEXT) {
          // A screenshot needs the tab drawn and in front in its window.
          if (!tab.active && (await isFlowTab(tabId))) {
            await showInFlowWindow(tabId)
            await new Promise((resolve) => setTimeout(resolve, 800))
            tab = await chrome.tabs.get(tabId)
          }
          if (tab.active && tab.windowId !== undefined) {
            screenshotUrl = await screenshot(tab.windowId)
            if (screenshotUrl) readMode = "screenshot"
          }
        }
        return {
          tabId: tabKey(tabId),
          url: tab.url ?? "",
          title: tab.title ?? "",
          markdown,
          truncated,
          ...(screenshotUrl ? { screenshot: screenshotUrl } : {}),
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
        return this.fill(args, deadline)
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
        await new Promise((resolve) => setTimeout(resolve, RENDER_POLL_MS))
        state = await pageState(tabId)
      }
      return state
    }
    const first = await waitForText(RENDER_WAIT_MS)
    if (first.textLength >= RENDERED_TEXT || first.visibility !== "hidden" || !(await isFlowTab(tabId))) {
      return first
    }
    await showInFlowWindow(tabId)
    const shown = await waitForText(RENDER_WAIT_SHOWN_MS)
    // It drew once shown: next time it opens straight in Flow's window.
    if (shown.textLength >= RENDERED_TEXT) {
      const tab = await chrome.tabs.get(tabId).catch(() => null)
      await rememberNeedsShowing(tab?.url)
    }
    return { ...shown, shownInWindow: true }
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
    // Already open in a Flow tab: use it as is. Reloading Telegram costs seconds.
    const showing = args.newTab !== true && !this.step ? await flowTabShowing(url) : null
    const reuse = args.newTab !== true && current && (await isFlowTab(current)) && !this.step
    let tabId: number
    if (showing?.id !== undefined) {
      tabId = showing.id
      if (new URL(url).hash && showing.url !== url) await chrome.tabs.update(tabId, { url })
    } else if (reuse) {
      tabId = current
      await chrome.tabs.update(tabId, { url })
    } else {
      const tab = await openFlowTab(url)
      tabId = tab.id!
    }
    await setLastTabId(tabId)
    await waitForLoad(tabId, Math.max(0, deadline - Date.now() - 1_000))
    // Apps that draw nothing in a hidden tab go straight to Flow's window.
    if (await needsShowing(url)) {
      const tab = await chrome.tabs.get(tabId)
      if (!tab.active) await showInFlowWindow(tabId)
    }
    // The page comes with the result, so Flow needn't ask for it next. A
    // sign-in wall goes to the user instead; its little text isn't waited on.
    const signIn = await signInRequired(tabId)
    const page = signIn ? null : await this.ensureRendered(tabId)
    const snapshot = page ? await pageSnapshot(tabId).catch(() => null) : null
    const tab = await chrome.tabs.get(tabId)
    return {
      tabId: tabKey(tabId),
      url: tab.url ?? url,
      title: tab.title ?? "",
      signInRequired: signIn,
      ...(snapshot ? { ...snapshot, page } : {}),
    }
  }

  /**
   * Clicks an element in a Flow tab. A click that sends, submits or buys
   * isn't refused: it comes back as needsApproval, the server asks the user
   * (notch, voice or chat), and only their OK sends it back with
   * approvedLabel, which must still match the element.
   *
   * Gmail's send controls (Send, Send & Archive) are stricter. The pause
   * carries the email itself (draft), read from that control's compose. An
   * OK must carry approvedDraftHash for that email, and the control is
   * pressed only if the compose still holds exactly it (pressIfDraft). If
   * the email can't be read, for any reason, there's no pause: the user
   * presses Send themselves (SUBMIT_REQUIRES_USER with the reason code).
   * Schedule send, a dialog's buttons while composing, and any compose
   * button that's neither a known send nor a known safe control are always
   * the user's. No press starts after the call's deadline: the page checks
   * it again right before the click.
   */
  private async click(args: Record<string, unknown>, deadline: number) {
    const agentRef = stringArg(args, "ref")
    if (!agentRef) throw new ClientToolError("REF_NOT_FOUND", "browserClick needs a ref.")
    const { frameId, ref } = parseFrameRef(agentRef)
    const tabId = await this.resolveTab(args)
    if (!(await isFlowTab(tabId))) {
      throw new ClientToolError(
        "ORIGIN_NOT_ALLOWED",
        "That's the user's own tab; Flow only reads it. browserOpen the page to act on it in a Flow tab, or ask the user to click.",
      )
    }
    const before = (await chrome.tabs.get(tabId)).url ?? ""
    const [element] = await runPageOp<(DescribedElement | null)[]>(tabId, "describe", { refs: [ref] }, frameId)
    if (!element?.visible) {
      throw new ClientToolError("REF_NOT_FOUND", `Element ${agentRef} is not on the page. Take a new snapshot.`)
    }
    const analyzed = analyzeElement(element)
    const label = analyzed.label || agentRef
    // Schedule send (the arrow beside Send, its menu item), a dialog opened
    // while composing, and compose buttons that aren't a known send or safe
    // control, found by Gmail's hooks in any language: never Flow's.
    const handOff = gmailHandOff(element)
    if (handOff) throw userPresses(handOff)
    // Gmail's Send and Send & Archive, found by Gmail's hooks (gmailSend)
    // whatever language their label is in, or, on Gmail, anything submit-like
    // labelled "Send" in case those hooks change.
    const labels = [label, element.labels.text, element.labels.ariaLabel]
    const gmailSend =
      element.gmailSend === true ||
      (isGmailUrl(before) && analyzed.submitLike && labels.some((text) => Boolean(text) && SEND_WORD.test(text!)))
    const submitLike = analyzed.submitLike || gmailSend
    const approvedLabel = stringArg(args, "approvedLabel")
    const approvedDraftHash = stringArg(args, "approvedDraftHash")
    const pause = (read: DraftOutcome | null) => ({
      needsApproval: true,
      tabId: tabKey(tabId),
      ref: agentRef,
      label,
      url: before,
      ...(read && "draft" in read ? { draft: read.draft } : {}),
      ...(read && "skipped" in read ? { draftSkipped: read.skipped } : {}),
    })

    if (gmailSend) {
      // Only an email the user saw is sent: approvedDraftHash must match a
      // fresh read, and the page then compares that read and presses in one
      // step. A missing or stale hash pauses again with what's there now.
      // No readable email, now or at the press: the user presses it.
      const read = await readDraft(tabId, ref, frameId, before)
      if (!read || "skipped" in read) throw userPresses(read ? read.skipped : "not-gmail")
      if (approvedLabel !== label || read.draft.hash !== approvedDraftHash) return pause(read)
      await trackActivity(tabId, frameId)
      beforePress(deadline)
      const press = await pressIfDraft(tabId, ref, frameId, read.draft, pressBy(deadline))
      if ("timedOut" in press) throw outOfTime()
      if (!press.pressed) {
        const now = await readDraft(tabId, ref, frameId, before)
        if (now && "draft" in now) return pause(now)
        throw userPresses(now ? now.skipped : "not-gmail")
      }
    } else {
      if (submitLike && approvedLabel !== label) return pause(await readDraft(tabId, ref, frameId, before))
      // A draft hash only ever approves a Gmail send control.
      if (approvedDraftHash) return pause(await readDraft(tabId, ref, frameId, before))
      if (element.kind === "link" && element.href) {
        const target = new URL(element.href, before).toString()
        if (isPrivateNetworkUrl(target)) {
          throw new ClientToolError("NAVIGATION_FAILED", `That link goes to a local or private address (${target}).`)
        }
      }
      await trackActivity(tabId, frameId)
      beforePress(deadline)
      const { ok, timedOut } = await runPageOp<{ ok: boolean; timedOut?: boolean }>(
        tabId,
        "domClick",
        { ref, deadline: pressBy(deadline) },
        frameId,
      )
      if (timedOut) throw outOfTime()
      if (!ok) throw new ClientToolError("REF_NOT_FOUND", `Element ${agentRef} is not on the page. Take a new snapshot.`)
    }
    await waitForSettle(tabId, Math.max(0, Math.min(15_000, deadline - Date.now() - 1_000)), frameId)
    const tab = await chrome.tabs.get(tabId)
    // The page as it is now comes with the result, so Flow needn't ask for it.
    // A click the user approved (Send) ends the task: nothing more to read.
    const snapshot = approvedLabel ? null : await pageSnapshot(tabId).catch(() => null)
    return {
      tabId: tabKey(tabId),
      url: tab.url ?? "",
      title: tab.title ?? "",
      navigated: (tab.url ?? "") !== before,
      ...(snapshot ?? {}),
    }
  }

  /**
   * Types into fields of a Flow tab: text boxes (rich editors too), selects,
   * radios, checkboxes. No review step here: typing commits nothing, and the
   * click that sends it waits for the user's OK. Passwords, payment and ID
   * fields are refused, and so are radios and checkboxes browserClick would
   * pause on or hand to the user (fillClickRefusal).
   */
  private async fill(args: Record<string, unknown>, deadline: number) {
    const tabId = await this.resolveTab(args)
    if (!(await isFlowTab(tabId))) {
      throw new ClientToolError(
        "ORIGIN_NOT_ALLOWED",
        "That's the user's own tab; Flow only reads it. browserOpen the page to type in it in a Flow tab.",
      )
    }
    const result = {
      tabId: tabKey(tabId),
      status: "filled" as const,
      filled: [] as { ref: string; label: string; value: string }[],
      edited: [] as unknown[],
      skipped: [] as { ref: string; label: string }[],
      askUser: [] as unknown[],
      refused: [] as { ref: string; label: string; reason: string }[],
    }
    for (const field of parseFillFields(args.fields)) {
      const { frameId, ref } = parseFrameRef(field.ref)
      const [element] = await runPageOp<(DescribedElement | null)[]>(tabId, "describe", { refs: [ref] }, frameId)
      const label = element ? analyzeElement(element).label || field.ref : field.ref
      const refusal = refusalFor(element)
      const guard = refusal ?? fillClickRefusal(element as DescribedElement)
      if (guard) {
        result.refused.push({ ref: field.ref, label, reason: guard })
        continue
      }
      try {
        const value = await writeField(tabId, frameId, ref, element as DescribedElement, field.value, deadline)
        result.filled.push({ ref: field.ref, label, value })
      } catch (error) {
        if (error instanceof ClientToolError && error.code === "TIMEOUT") throw error
        result.refused.push({
          ref: field.ref,
          label,
          reason: `Could not type here: ${error instanceof Error ? error.message : String(error)}`,
        })
      }
    }
    return result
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

function refusalFor(element: DescribedElement | null | undefined): string | null {
  if (!element) return "Field not found on the page."
  const analyzed = analyzeElement(element)
  if (analyzed.sensitive) return "Sensitive field: the user types this."
  if (element.kind === "file") return "File uploads are done by the user."
  if (!isFillable(element)) return "Not a fillable field."
  if (!element.visible) return "Field is hidden or disabled."
  if (element.readOnly) return "Field is read-only."
  return null
}

/**
 * browserFill clicks radios and checkboxes (domClick): the same Gmail guard
 * as browserClick first, and nothing submit-like, since a fill never pauses
 * for the user's OK. Null when the click may go ahead.
 */
function fillClickRefusal(element: DescribedElement): string | null {
  if (element.kind !== "radio" && element.kind !== "checkbox") return null
  const handOff = gmailHandOff(element)
  if (handOff) return userPresses(handOff).message
  if (element.gmailSend === true || analyzeElement(element).submitLike) {
    return "This option could send or submit: use browserClick, which asks the user first."
  }
  return null
}

function parseFillFields(value: unknown): { ref: string; value: string }[] {
  if (!Array.isArray(value)) return []
  const byRef = new Map<string, { ref: string; value: string }>()
  for (const item of value) {
    if (!item || typeof item !== "object") continue
    const entry = item as Record<string, unknown>
    if (typeof entry.ref !== "string" || !entry.ref.trim()) continue
    const ref = entry.ref.trim()
    byRef.set(ref, { ref, value: entry.value === undefined || entry.value === null ? "" : String(entry.value) })
  }
  return [...byRef.values()]
}

/** Writes one field; resolves the value the page now shows. */
async function writeField(
  tabId: number,
  frameId: number,
  ref: string,
  element: DescribedElement,
  value: string,
  deadline: number,
): Promise<string> {
  const click = async (option?: string) => {
    const arg = { ref, deadline: pressBy(deadline), ...(option === undefined ? {} : { option }) }
    const result = await runPageOp<{ ok: boolean; timedOut?: boolean }>(tabId, "domClick", arg, frameId)
    if (result?.timedOut) throw outOfTime()
    return Boolean(result?.ok)
  }
  if (element.kind === "select") {
    const set = await runPageOp<{ optionFound?: boolean; value?: string; options?: string[] }>(
      tabId,
      "setSelect",
      { ref, label: value },
      frameId,
    )
    if (set.optionFound === false) throw new Error(`no option "${value}" (options: ${(set.options ?? []).join(", ")})`)
    return set.value ?? value
  }
  if (element.kind === "radio") {
    if (!(await click(value))) throw new Error(`no option "${value}"`)
    return value
  }
  if (element.kind === "checkbox") {
    const want = parseCheckboxValue(value)
    if (want === null) throw new Error(`expected "true" or "false", got "${value}"`)
    if (Boolean(element.checked) !== want) await click()
    return want ? "true" : "false"
  }
  // Text: focus and select what's there, then type it the way a person's
  // paste would (editors like X's composer listen for real input events).
  const focus = await runPageOp<{ found: boolean; focused?: boolean }>(tabId, "focus", { ref, selectAll: true }, frameId)
  if (!focus.found) throw new Error("the field is gone")
  const [typed] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    world: "ISOLATED",
    // Type where the focus is: inside a same-origin frame, that frame's document.
    func: (text: string) => {
      let doc: Document = document
      let active: Element | null = document.activeElement
      for (let i = 0; i < 10 && active && (active.tagName === "IFRAME" || active.tagName === "FRAME"); i += 1) {
        try {
          const inner = (active as HTMLIFrameElement).contentDocument
          if (!inner) break
          doc = inner
          active = inner.activeElement
        } catch {
          break
        }
      }
      return doc.execCommand("insertText", false, text)
    },
    args: [value],
  })
  if (!typed?.result) await runPageOp(tabId, "setValue", { ref, value }, frameId)
  const read = await runPageOp<{ found: boolean; value?: string }>(tabId, "readValue", { ref }, frameId)
  return read.value ?? value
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
