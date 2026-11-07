/**
 * The pair page's steps, apart from the DOM so they can be tested.
 *
 * Chrome only shows the "work on websites" prompt from a click on the page.
 * Started from the extension (a nonce: the app must be opened), the page asks
 * for it on its one Connect click, then goes to the Collabute app and
 * finishes by itself; nothing is left to press when the user comes back.
 * Started from the app (it put a code in the link), it pairs at once, with no
 * click, and only asks for site access afterwards.
 */

export type PairView =
  /** One button: asks for site access, then connects. */
  | "connect"
  /** Waiting for the Collabute app; the button opens it again. */
  | "opening"
  /** Opened without a code or nonce. */
  | "start"

export interface PairFlowDeps {
  hasSiteAccess: () => Promise<boolean>
  requestSiteAccess: () => Promise<boolean>
  /** Shows a view; `action` runs when its button is pressed. */
  show: (view: PairView, action?: () => void) => void
  /** Sends the browser to the Collabute app's pairing link. */
  openApp: () => void
  /** Collects the code the app makes for our nonce, then pairs. */
  claim: () => void
  /** Pairs with a code the app put in the page's link. */
  pair: (code: string) => void
  /** The user has answered the site-access prompt (don't ask again). */
  askedForSites?: () => void
}

export async function startPairing(
  params: { code: string | null; nonce: string | null },
  deps: PairFlowDeps,
): Promise<void> {
  const { code, nonce } = params
  if (!code && !nonce) {
    deps.show("start")
    return
  }
  if (code) {
    deps.pair(code)
    return
  }
  const connect = () => {
    deps.show("opening", deps.openApp)
    deps.openApp()
    deps.claim()
  }
  if (await deps.hasSiteAccess().catch(() => false)) {
    connect()
    return
  }
  let started = false
  deps.show("connect", () => {
    if (started) return
    started = true
    // Ask from the click itself; a no still connects (the toolbar button
    // can allow sites later).
    let asking: Promise<boolean>
    try {
      asking = deps.requestSiteAccess()
    } catch {
      asking = Promise.resolve(false)
    }
    void asking
      .catch(() => false)
      .then(() => {
        deps.askedForSites?.()
        connect()
      })
  })
}
