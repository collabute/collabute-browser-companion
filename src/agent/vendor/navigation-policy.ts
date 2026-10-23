// Copied from collabute-desktop (scripts/sync-desktop-agent.mjs). Edit there, then sync.
// Navigation rules for the built-in browser's tabs. The main window keeps its
// own lockdown in main/index.ts; nothing here applies to it.

export type NavigationDecision = "allow" | "external" | "block";

/** http/https (and about:blank) load in the tab; mailto opens the mail app; everything else is blocked. */
export function classifyNavigation(url: string): NavigationDecision {
  if (url === "about:blank") return "allow";
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "block";
  }
  if (parsed.protocol === "http:" || parsed.protocol === "https:") return "allow";
  if (parsed.protocol === "mailto:") return "external";
  return "block";
}

// Sign-in popups that need window.opener; they open as child windows in the
// same session instead of as tabs.
const OAUTH_POPUP_HOSTS = [
  "accounts.google.com",
  "appleid.apple.com",
  "login.microsoftonline.com",
  "login.live.com",
  "github.com",
  "www.linkedin.com",
  "auth0.com",
  "okta.com",
];

export function isOAuthPopupUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  if (host === "github.com") return parsed.pathname.startsWith("/login");
  if (host === "www.linkedin.com") return parsed.pathname.startsWith("/oauth");
  return OAUTH_POPUP_HOSTS.some(
    (allowed) => host === allowed || host.endsWith(`.${allowed}`)
  );
}

/**
 * Address-bar input to a URL: bare domains get https://, other text becomes a
 * search. Returns null for schemes the browser won't open.
 */
export function normalizeAddress(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  if (text === "about:blank") return text;
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^\s:/]+:\d+(\/|$)/.test(text)) {
    return classifyNavigation(text) === "allow" ? new URL(text).toString() : null;
  }
  const looksLikeHost =
    !/\s/.test(text) &&
    (/^localhost(:\d+)?(\/|$)/i.test(text) ||
      /^[^\s/]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(text) ||
      /^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/.*)?$/.test(text));
  if (looksLikeHost) {
    const scheme = /^(localhost|127\.)/i.test(text) ? "http" : "https";
    try {
      return new URL(`${scheme}://${text}`).toString();
    } catch {
      return null;
    }
  }
  return `https://www.google.com/search?q=${encodeURIComponent(text)}`;
}

/** Reduced Chrome UA (what Chrome itself sends) without Electron or app tokens. */
export function chromeUserAgent(chromeVersion: string, platform: string): string {
  const major = chromeVersion.split(".")[0] || "140";
  const os =
    platform === "darwin"
      ? "Macintosh; Intel Mac OS X 10_15_7"
      : platform === "win32"
        ? "Windows NT 10.0; Win64; x64"
        : "X11; Linux x86_64";
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

export function originOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Hosts the agent may not navigate to (the user's address bar is not
 * restricted): loopback, private and link-local ranges, and *.local / *.localhost.
 * Hostnames that resolve to private IPs (DNS rebinding) aren't caught here.
 */
export function isPrivateNetworkUrl(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  host = host.replace(/\.$/, "");
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    return true;
  }
  if (host.includes(":")) {
    // IPv6: loopback, unspecified, unique-local fc00::/7, link-local fe80::/10,
    // and IPv4-mapped private addresses.
    if (host === "::1" || host === "::") return true;
    if (/^f[cd][0-9a-f]{0,2}:/.test(host) || /^fe[89ab][0-9a-f]?:/.test(host)) return true;
    const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(host);
    if (dotted) return isPrivateIPv4(dotted[1]);
    // URL() rewrites ::ffff:127.0.0.1 as ::ffff:7f00:1.
    const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
    if (!hex) return false;
    const high = parseInt(hex[1], 16);
    const low = parseInt(hex[2], 16);
    return isPrivateIPv4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  return isPrivateIPv4(host);
}

function isPrivateIPv4(host: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return false;
  const [a, b] = [Number(match[1]), Number(match[2])];
  return (
    a === 127 ||
    a === 10 ||
    a === 0 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}
