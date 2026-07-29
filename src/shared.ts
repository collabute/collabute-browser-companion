declare const __COLLABUTE_GATEWAY_ORIGIN__: string

export const DEFAULT_GATEWAY_ORIGIN = __COLLABUTE_GATEWAY_ORIGIN__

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

export function canonicalMeetUrl(value: string): string | null {
  try {
    const url = new URL(value)
    if (url.protocol !== "https:" || url.hostname !== "meet.google.com") return null
    const meetingCode = url.pathname.match(/^\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/i)?.[0]
    return meetingCode ? `https://meet.google.com${meetingCode.toLowerCase()}` : null
  } catch {
    return null
  }
}

export function isJoinedGoogleMeet(document: Document): boolean {
  const leaves = [
    '[aria-label*="Leave call" i]',
    '[data-tooltip*="Leave call" i]',
    '[aria-label*="End call" i]',
  ]
  const prejoin = [
    '[aria-label*="Join now" i]',
    '[aria-label*="Ask to join" i]',
    '[data-tooltip*="Join now" i]',
  ]
  return leaves.some((selector) => Boolean(document.querySelector(selector))) && !prejoin.some((selector) => Boolean(document.querySelector(selector)))
}
