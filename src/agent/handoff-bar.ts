/**
 * The bar Flow shows on the page when it hands a step to the user ("Sign in
 * to Notion. I'll carry on once you're in."). Runs in the page's isolated
 * world via chrome.scripting, so it must be self-contained.
 *
 * In countdown mode (the user moved to another page), it counts down and
 * reports `done`, unless the user is still typing or clicking: then it waits
 * for them to stop first. "Keep control" turns the countdown off.
 */

export interface HandoffBarOptions {
  stepId: string
  message: string
  /** Seconds to count down before continuing; 0 for no countdown. */
  countdown: number
  /** The user pressed Keep control earlier in this step. */
  keepControl: boolean
}

export type HandoffBarAction = "done" | "stop" | "keep"

export function showHandoffBar(options: HandoffBarOptions): void {
  const HOST_ID = "collabute-flow-handoff"
  const IDLE_MS = 1_500
  document.getElementById(HOST_ID)?.remove()

  const send = (action: "done" | "stop" | "keep") => {
    void chrome.runtime.sendMessage({ type: "FLOW_STEP", stepId: options.stepId, action })
  }

  const host = document.createElement("div")
  host.id = HOST_ID
  host.style.cssText = "all:initial;position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;"
  const root = host.attachShadow({ mode: "closed" })
  root.innerHTML = `
<style>
  .bar { display:flex; align-items:center; gap:12px; padding:10px 10px 10px 14px; border-radius:16px;
    background:rgba(16,16,20,.94); color:#f2f2f5; font:500 13px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
    box-shadow:0 12px 32px rgba(0,0,0,.35), inset 0 0 0 1px rgba(255,255,255,.08); backdrop-filter:blur(12px);
    max-width:min(620px, calc(100vw - 32px)); opacity:0; transform:translateY(-8px) scale(.98);
    transition:opacity .28s cubic-bezier(.22,1,.36,1), transform .32s cubic-bezier(.22,1,.36,1); }
  .bar.in { opacity:1; transform:none; }
  .orb { width:18px; height:18px; flex:none; border-radius:50%;
    background:radial-gradient(circle at 35% 30%, #fff 0, #9bdcff 18%, #7b8cff 55%, #b28dff 100%);
    box-shadow:0 0 12px rgba(123,140,255,.65); animation:breathe 2.4s ease-in-out infinite; }
  @keyframes breathe { 50% { transform:scale(1.12); box-shadow:0 0 18px rgba(123,140,255,.8); } }
  .text { flex:1; min-width:0; }
  .label { font-size:11px; color:rgba(242,242,245,.55); margin-bottom:1px; }
  .note { font-size:11px; color:#9bdcff; margin-top:2px; }
  button { all:unset; cursor:pointer; padding:7px 12px; border-radius:10px; font-weight:600; font-size:12px; }
  [hidden] { display:none !important; }
  .primary { background:#f2f2f5; color:#101014; }
  .ghost { color:rgba(242,242,245,.75); }
  .ghost:hover { color:#fff; background:rgba(255,255,255,.08); }
  @media (prefers-reduced-motion: reduce) { .bar { transition:none; } .orb { animation:none; } }
</style>
<div class="bar" role="status" aria-live="polite">
  <div class="orb" aria-hidden="true"></div>
  <div class="text"><div class="label">Flow is waiting for you</div><div class="message"></div><div class="note" hidden></div></div>
  <button class="ghost keep" hidden>Keep control</button>
  <button class="ghost stop">Stop</button>
  <button class="primary done">I'm done</button>
</div>`
  const bar = root.querySelector<HTMLElement>(".bar")!
  root.querySelector<HTMLElement>(".message")!.textContent = options.message
  const note = root.querySelector<HTMLElement>(".note")!
  const keep = root.querySelector<HTMLElement>(".keep")!
  root.querySelector<HTMLElement>(".done")!.addEventListener("click", () => {
    stopCountdown()
    send("done")
    leave()
  })
  root.querySelector<HTMLElement>(".stop")!.addEventListener("click", () => {
    stopCountdown()
    send("stop")
    leave()
  })
  keep.addEventListener("click", () => {
    stopCountdown()
    keep.hidden = true
    note.hidden = false
    note.textContent = "Press I'm done when you're finished."
    send("keep")
  })
  ;(document.body ?? document.documentElement).appendChild(host)
  requestAnimationFrame(() => requestAnimationFrame(() => bar.classList.add("in")))

  function leave() {
    bar.classList.remove("in")
    setTimeout(() => host.remove(), 320)
  }

  // ── countdown: only once the user has stopped typing and clicking ────────
  let ticker: number | undefined
  let idleTimer: number | undefined
  let lastInputAt = 0
  const onInput = (event: Event) => {
    if (event.composedPath().includes(host)) return
    lastInputAt = Date.now()
    if (ticker === undefined && idleTimer === undefined) return
    clearInterval(ticker)
    ticker = undefined
    note.textContent = "Continuing once you stop…"
    clearTimeout(idleTimer)
    idleTimer = window.setTimeout(startCountdown, IDLE_MS)
  }
  function stopCountdown() {
    clearInterval(ticker)
    clearTimeout(idleTimer)
    ticker = undefined
    idleTimer = undefined
    for (const type of ["keydown", "pointerdown", "input"]) {
      document.removeEventListener(type, onInput, true)
    }
  }
  function startCountdown() {
    idleTimer = undefined
    if (Date.now() - lastInputAt < IDLE_MS) {
      idleTimer = window.setTimeout(startCountdown, IDLE_MS)
      return
    }
    let left = options.countdown
    note.hidden = false
    keep.hidden = false
    note.textContent = `Continuing in ${left}…`
    ticker = window.setInterval(() => {
      left -= 1
      if (left > 0) {
        note.textContent = `Continuing in ${left}…`
        return
      }
      stopCountdown()
      send("done")
      leave()
    }, 1_000)
  }
  if (options.countdown > 0 && !options.keepControl) {
    for (const type of ["keydown", "pointerdown", "input"]) {
      document.addEventListener(type, onInput, true)
    }
    idleTimer = window.setTimeout(startCountdown, IDLE_MS)
  } else if (options.keepControl) {
    note.hidden = false
    note.textContent = "Press I'm done when you're finished."
  }
}

/** Removes the bar (the step ended some other way). */
export function hideHandoffBar(): void {
  document.getElementById("collabute-flow-handoff")?.remove()
}
