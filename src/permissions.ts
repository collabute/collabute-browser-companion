/** Sites Flow may work on. Asked once, from a click (Chrome requires a gesture). */
export const SITE_ORIGINS = ["https://*/*", "http://*/*"]

export function hasSiteAccess(): Promise<boolean> {
  return chrome.permissions.contains({ origins: SITE_ORIGINS })
}

export function requestSiteAccess(): Promise<boolean> {
  return chrome.permissions.request({ origins: SITE_ORIGINS })
}
