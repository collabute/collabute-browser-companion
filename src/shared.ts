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
