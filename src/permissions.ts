/** Sites Flow may work on. Asked once, from a click (Chrome requires a gesture). */
// <all_urls>: screenshots (captureVisibleTab) need it, not just http(s).
export const SITE_ORIGINS = ["<all_urls>"]

export function hasSiteAccess(): Promise<boolean> {
  return chrome.permissions.contains({ origins: SITE_ORIGINS })
}

export function requestSiteAccess(): Promise<boolean> {
  return chrome.permissions.request({ origins: SITE_ORIGINS })
}
