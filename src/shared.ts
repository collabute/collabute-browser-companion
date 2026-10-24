declare const __COLLABUTE_GATEWAY_ORIGIN__: string
declare const __COLLABUTE_PROTOCOL__: string

export const DEFAULT_GATEWAY_ORIGIN = __COLLABUTE_GATEWAY_ORIGIN__

/**
 * Asks the Collabute desktop app to pair this browser: it answers by opening
 * the pair page with a one-time code.
 */
export function desktopPairLink(nonce: string): string {
  return `${__COLLABUTE_PROTOCOL__}://flow-chrome/installed?ext=${chrome.runtime.id}&nonce=${nonce}`
}

/**
 * Starts pairing from this browser: the extension's own pair page opens the
 * desktop link and collects the code the desktop made for this nonce. Works
 * in any Chromium browser (the desktop never has to open a page in it).
 */
export function pairPageUrl(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const nonce = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
  return chrome.runtime.getURL(`pair.html?nonce=${nonce}`)
}

export type CompanionConfig = {
  credential?: string
  installationId?: string
  gatewayOrigin?: string
}

export function gatewayEnvironmentLabel(origin: string): "DEV" | "PRODUCTION" {
  try {
    const hostname = new URL(origin).hostname.toLocaleLowerCase()
    return hostname.includes("-dev.") || hostname.startsWith("dev.") ? "DEV" : "PRODUCTION"
  } catch {
    return "PRODUCTION"
  }
}
