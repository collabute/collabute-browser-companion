import { runPageOp } from "./page"
import type { BrowserDraft } from "./vendor/types"

/** The draft as the page reads it, before it's hashed. */
export type DraftRead = Omit<BrowserDraft, "hash">

/** Only Gmail's compose is read: no other site gets a draft. */
export function isGmailUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === "https:" && parsed.hostname === "mail.google.com"
  } catch {
    return false
  }
}

/** Lowercase hex SHA-256 of JSON.stringify([to, cc, bcc, subject, body]). */
export async function draftHash(draft: DraftRead): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([draft.to, draft.cc, draft.bcc, draft.subject, draft.body]))
  const digest = await crypto.subtle.digest("SHA-256", bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")
}

const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string")

/**
 * The Gmail draft whose compose holds this element (its Send), hashed. Null
 * off Gmail, or when the page can't say for sure what would be sent; the user
 * then gets the plain confirmation.
 */
export async function readDraft(tabId: number, ref: string, frameId: number, url: string): Promise<BrowserDraft | null> {
  if (!isGmailUrl(url)) return null
  const read = await runPageOp<DraftRead | null>(tabId, "gmailDraft", { ref }, frameId).catch(() => null)
  if (
    !read ||
    read.site !== "gmail" ||
    !strings(read.to) ||
    !strings(read.cc) ||
    !strings(read.bcc) ||
    typeof read.subject !== "string" ||
    typeof read.body !== "string"
  ) {
    return null
  }
  const draft: DraftRead = { site: "gmail", to: read.to, cc: read.cc, bcc: read.bcc, subject: read.subject, body: read.body }
  return { ...draft, hash: await draftHash(draft) }
}
