/**
 * The pair page's steps, apart from the DOM so they can be tested.
 *
 * Chrome only shows the "work on websites" prompt from a click on the page,
 * so the page asks for it on its one Connect click, before anything else.
 * Then the browser can go to the Collabute app and the page finishes by
 * itself; nothing is left to press when the user comes back.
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
  const connect = () => {
    if (code) {
      deps.pair(code)
      return
    }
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
    void deps
      .requestSiteAccess()
      .catch(() => false)
      .then(connect)
  })
}
