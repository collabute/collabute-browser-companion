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

export type FillFieldKind = "text" | "textarea" | "select" | "radio" | "checkbox" | "other"
