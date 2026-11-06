import { runPageOp } from "./page"
import type { BrowserDraft, BrowserDraftSkipReason } from "./vendor/types"

/** The draft as the page reads it, before it's hashed. */
export type DraftRead = Omit<BrowserDraft, "hash">

/** A Gmail read: the draft, or a content-free reason there's none. */
export type DraftOutcome = { draft: BrowserDraft } | { skipped: BrowserDraftSkipReason }

/** Only Gmail's compose is read: no other site gets a draft. */
export function isGmailUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === "https:" && parsed.hostname === "mail.google.com"
  } catch {
    return false
  }
}

/** The exact string the hash is taken of, and pressIfDraft compares in the page. */
export function draftJson(draft: DraftRead): string {
  return JSON.stringify([draft.from, draft.to, draft.cc, draft.bcc, draft.subject, draft.body])
}

/** Lowercase hex SHA-256 of JSON.stringify([from, to, cc, bcc, subject, body]). */
export async function draftHash(draft: DraftRead): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(draftJson(draft)))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")
}

// Every reason, so one the page made up (or anything carrying text) can't
// reach the log or the server: it becomes bad-shape.
const REASONS: Record<BrowserDraftSkipReason, true> = {
  "not-gmail": true,
  "no-element": true,
  "not-send": true,
  "send-ambiguous": true,
  "no-compose": true,
  "compose-ambiguous": true,
  "typed-text": true,
  "recipient-row": true,
  "chip-without-address": true,
  "address-invisible": true,
  "recipient-count": true,
  "no-recipient": true,
  "from-unreadable": true,
  attachment: true,
  "hidden-content": true,
  changed: true,
  "page-error": true,
  "bad-shape": true,
  "too-large": true,
}
const reasonOf = (value: unknown): BrowserDraftSkipReason =>
  typeof value === "string" && Object.hasOwn(REASONS, value) ? (value as BrowserDraftSkipReason) : "bad-shape"

/** Logged so a first real run shows which check failed. Never any content. */
function skipped(reason: BrowserDraftSkipReason): { skipped: BrowserDraftSkipReason } {
  console.info(`[Flow] Gmail draft not shown: ${reason}`)
  return { skipped: reason }
}

const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string")

// The server's limits on a draft it shows (meeting-service browser-tools'
// chromeClickDraft schema). A draft over them can't be shown, so it can't
// be approved: too-large, and the user presses Send.
export const DRAFT_LIMITS = { subject: 1_000, body: 100_000, address: 1_000, addresses: 100 } as const

function draftShape(value: unknown): DraftRead | "bad-shape" | "too-large" {
  const read = value as Partial<DraftRead> | null
  if (
    !read ||
    read.site !== "gmail" ||
    typeof read.from !== "string" ||
    !strings(read.to) ||
    !strings(read.cc) ||
    !strings(read.bcc) ||
    typeof read.subject !== "string" ||
    typeof read.body !== "string"
  ) {
    return "bad-shape"
  }
  const lists = [read.to, read.cc, read.bcc]
  if (
    read.subject.length > DRAFT_LIMITS.subject ||
    read.body.length > DRAFT_LIMITS.body ||
    read.from.length > DRAFT_LIMITS.address ||
    lists.some((list) => list.length > DRAFT_LIMITS.addresses || list.some((a) => a.length > DRAFT_LIMITS.address))
  ) {
    return "too-large"
  }
  return { site: "gmail", from: read.from, to: read.to, cc: read.cc, bcc: read.bcc, subject: read.subject, body: read.body }
}

/**
 * The Gmail draft whose compose this element is the Send (or Send &
 * Archive) of, hashed, or why there's none. Null off Gmail (judged by the tab
 * here and by the frame's own URL in the page). Without a draft the user
 * presses Send themselves: there's nothing to approve.
 */
export async function readDraft(tabId: number, ref: string, frameId: number, url: string): Promise<DraftOutcome | null> {
  if (!isGmailUrl(url)) return null
  let result: { draft?: unknown; skipped?: unknown } | null
  try {
    result = await runPageOp<{ draft?: unknown; skipped?: unknown } | null>(tabId, "gmailDraft", { ref }, frameId)
  } catch {
    return skipped("page-error")
  }
  if (result && "skipped" in result) return skipped(reasonOf(result.skipped))
  const draft = draftShape(result?.draft)
  if (typeof draft === "string") return skipped(draft)
  return { draft: { ...draft, hash: await draftHash(draft) } }
}

export type PressOutcome =
  | { pressed: true }
  | { pressed: false; skipped: BrowserDraftSkipReason }
  | { pressed: false; timedOut: true }

/**
 * Presses Send only if the compose still holds exactly `draft`: the page
 * re-reads it, compares and clicks in one synchronous step, so nothing can
 * change it in between. Nor is it pressed once `pressBy` (epoch ms) has
 * passed, checked in the page right before the click: a busy page may run
 * the step after the call has already answered TIMEOUT.
 */
export async function pressIfDraft(
  tabId: number,
  ref: string,
  frameId: number,
  draft: DraftRead,
  pressBy: number,
): Promise<PressOutcome> {
  let result: { pressed?: unknown; skipped?: unknown; timedOut?: unknown } | null
  try {
    result = await runPageOp<{ pressed?: unknown; skipped?: unknown; timedOut?: unknown } | null>(
      tabId,
      "pressIfDraft",
      { ref, expected: draftJson(draft), deadline: pressBy },
      frameId,
    )
  } catch {
    return { pressed: false, ...skipped("page-error") }
  }
  if (result?.pressed === true) return { pressed: true }
  if (result?.timedOut === true) return { pressed: false, timedOut: true }
  return { pressed: false, ...skipped(reasonOf(result?.skipped)) }
}
