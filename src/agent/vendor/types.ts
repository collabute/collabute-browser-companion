// Copied from collabute-desktop src/shared/types/browser.ts (the browser-agent
// contract). Keep in sync: the server and the desktop use the same shapes.

export type BrowserToolName =
  | "browserListTabs"
  | "browserOpen"
  | "browserSnapshot"
  | "browserRead"
  | "browserFill"
  | "browserClick"
  | "browserScroll"
  | "browserWaitFor"
  | "browserWaitForUser"

export interface ClientToolCall {
  callId: string
  toolCallId: string
  name: BrowserToolName
  arguments: Record<string, unknown>
  timeoutMs: number
}

export type ClientToolErrorCode =
  | "NO_TAB"
  | "NAVIGATION_FAILED"
  | "REF_NOT_FOUND"
  | "SUBMIT_REQUIRES_USER"
  | "SENSITIVE_FIELD"
  | "ORIGIN_NOT_ALLOWED"
  | "STOPPED_BY_USER"
  | "USER_TOOK_OVER"
  | "TIMEOUT"
  | "BROWSER_DISABLED"
  | "INTERNAL"

export type ClientToolResult =
  | { callId: string; ok: true; result: unknown }
  | { callId: string; ok: false; error: { code: ClientToolErrorCode; message: string } }

export type UserStepReason = "sign_in" | "captcha" | "verification" | "other"

export interface BrowserWaitForUserResult {
  tabId: string
  status: "done" | "cancelled" | "timeout"
  url: string
  title: string
}

// The email a paused Send would send, read from the compose around that
// exact button (Flow in Chrome, mail.google.com only). It rides on
// browserClick's needsApproval result as `draft`. An approved click on a Send
// with a readable draft must carry approvedDraftHash: without it the click
// pauses again, and with it Send is pressed only if the compose still holds
// exactly this email (compared and pressed in one page step). Recipients and
// from are "Name <addr@x.co>" or "addr@x.co"; a name that could mislead (<, >,
// @, control or direction characters) is left out.
export interface BrowserDraft {
  site: "gmail"
  // The sending alias, "" when the compose has no from field.
  from: string
  to: string[]
  cc: string[]
  bcc: string[]
  subject: string
  // Plain text, the whole body, never truncated.
  body: string
  // Lowercase hex SHA-256 of JSON.stringify([from, to, cc, bcc, subject, body]).
  hash: string
}

// Why a Gmail Send has no draft to show, so a first real run shows which
// check failed. It names a check, never an address or any text. Flow in
// Chrome then hands the press to the user (SUBMIT_REQUIRES_USER, the code in
// its message) instead of asking a plain "Send?". The extension adds
// page-error and bad-shape when the page op itself fails or returns
// something unexpected, and too-large when the draft is over the server's
// limits (subject 1,000, body 100,000, 1,000 per address, 100 per list).
export type BrowserDraftSkipReason =
  | "not-gmail"
  | "no-element"
  | "not-send"
  | "send-ambiguous"
  | "no-compose"
  | "compose-ambiguous"
  | "typed-text"
  | "recipient-row"
  | "chip-without-address"
  | "address-invisible"
  | "recipient-count"
  | "no-recipient"
  | "from-unreadable"
  | "attachment"
  | "hidden-content"
  | "changed"
  | "page-error"
  | "bad-shape"
  | "too-large"

export type FillFieldKind = "text" | "textarea" | "select" | "radio" | "checkbox" | "other"
