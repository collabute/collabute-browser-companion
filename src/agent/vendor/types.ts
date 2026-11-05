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
// button (Flow in Chrome, mail.google.com only). It rides on browserClick's
// needsApproval result as `draft`; an approved click may carry
// approvedDraftHash, and the click is refused unless the draft still hashes
// the same. Recipients are "Name <addr@x.co>" or "addr@x.co".
export interface BrowserDraft {
  site: "gmail"
  to: string[]
  cc: string[]
  bcc: string[]
  subject: string
  // Plain text, the whole body, never truncated.
  body: string
  // Lowercase hex SHA-256 of JSON.stringify([to, cc, bcc, subject, body]).
  hash: string
}

export type FillFieldKind = "text" | "textarea" | "select" | "radio" | "checkbox" | "other"
