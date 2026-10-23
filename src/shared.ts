declare const __COLLABUTE_GATEWAY_ORIGIN__: string
declare const __COLLABUTE_PROTOCOL__: string

export const DEFAULT_GATEWAY_ORIGIN = __COLLABUTE_GATEWAY_ORIGIN__

/**
 * Asks the Collabute desktop app to pair this browser: it answers by opening
 * the pair page with a one-time code.
 */
export function desktopPairLink(): string {
  return `${__COLLABUTE_PROTOCOL__}://flow-chrome/installed?ext=${chrome.runtime.id}`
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
