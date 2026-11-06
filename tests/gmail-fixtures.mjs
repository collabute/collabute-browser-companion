// Gmail-shaped compose fixtures for happy-dom, after InboxSDK's selectors
// (the GMAIL block in src/agent/vendor/snapshot-script.ts). Ported from
// collabute-desktop src/main/services/browser/gmail-draft.test.ts.
import { build } from "esbuild"
import { Window } from "happy-dom"

/** Bundles a source file and imports it. */
export async function bundle(path) {
  const result = await build({
    entryPoints: [new URL(`../src/${path}`, import.meta.url).pathname],
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "node20",
    write: false,
  })
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`)
}

/**
 * Runs a serialized page function against a happy-dom window, the way
 * chrome.scripting runs it: the function's own source, its DOM globals bound
 * to that window.
 */
export function runInWindow(win, func, args) {
  const globals = {
    window: win,
    document: win.document,
    location: win.location,
    Node: win.Node,
    Event: win.Event,
    MouseEvent: win.MouseEvent,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLTextAreaElement: win.HTMLTextAreaElement,
    HTMLSelectElement: win.HTMLSelectElement,
    getComputedStyle: win.getComputedStyle.bind(win),
  }
  const run = new Function(
    ...Object.keys(globals),
    `return (${func.toString()})(...${JSON.stringify(args)});`,
  )
  return run(...Object.values(globals))
}

// Current UI: .GS .anm[name=field] … [role=listbox] … [role=option][data-name],
// the address on data-hovercard-id. No hidden inputs.
const currentRow = (field, chips, typed, inline, rowName = field) => {
  const options = chips
    .map(
      ([address, name = ""]) => `
        <div class="afV" data-hovercard-id="${address}" data-name="${name || address}" role="option" aria-selected="false">
          <div class="akl">${name || address}</div>
          <div class="afX" role="button" aria-label="Remove"></div>
        </div>`,
    )
    .join("")
  const listbox = `<div><div><div><div><div role="listbox" aria-label="Search field list">
      <div><div>${options}</div></div>
      <input class="agP aFw" aria-label="${field} recipients" value="${typed}">
    </div></div></div></div></div>`
  return `<div class="anm" name="${rowName}">${inline ? `<div class="aUy">${listbox}</div>` : listbox}</div>`
}

const FROM_PICKER = (choices) => `
  <div class="J-M jQjAxd J-M-awS" role="menu"><div class="SK AX">
    ${choices.map((c) => `<div class="J-N" role="menuitem" value="${c}">${c}</div>`).join("")}
  </div></div>`

/**
 * A compose. spec: { id, sendRef, kind: "popup"|"inline"|"bare"|"page" (bare:
 * a popup without [role=dialog]/[role=region]; page: a full-page ?view=cm
 * compose, no role wrapper either), from (null: no
 * input), fromChoices, to/cc/bcc: [address, name?][], typedTo, subject (null:
 * none), body (HTML), header/footer (raw HTML in the form / by the editor),
 * bccRowName (rename the Bcc row) }.
 * Refs: Send = sendRef, Send & Archive = sendRef+"1", the arrow = sendRef+"2",
 * Schedule send (its menu, shown) = sendRef+"4", Discard = sendRef+"3".
 */
export const compose = (spec) => {
  const inline = spec.kind === "inline"
  const fields = ["to", "cc", "bcc"].map((field) => [field, spec[field] ?? []])
  // The Cc and Bcc toggles beside the To row (refs sendRef+"5", sendRef+"6").
  const recipients = `<tr class="bzf"><td class="eV"><div><div>
      ${fields
        .map(([field, chips]) =>
          currentRow(field, chips, field === "to" ? (spec.typedTo ?? "") : "", inline, field === "bcc" ? spec.bccRowName : field),
        )
        .join("")}
    </div></div></td><td class="aB_t">
      <span class="aB gQ pE" role="link" tabindex="1" aria-label="Add Cc recipients" data-collabute-ref="${spec.sendRef}5">Cc</span>
      <span class="aB gQ pB" role="link" tabindex="1" aria-label="Add Bcc recipients" data-collabute-ref="${spec.sendRef}6">Bcc</span>
    </td></tr>`
  const gs = `<table class="GS"><tbody>${recipients}</tbody></table>`
  const form = `
    <form class="bAs" method="POST" enctype="multipart/form-data">
      <input type="hidden" name="composeid" value="${spec.id}">
      ${spec.from === null ? "" : `<input type="hidden" name="from" value="${spec.from ?? "me@example.com"}">`}
      ${spec.fromChoices ? FROM_PICKER(spec.fromChoices) : ""}
      ${spec.header ?? ""}
      <div>${gs}</div>
      <div class="aoD az6">
        ${spec.subject === null ? "" : `<input name="subjectbox" class="aoT" aria-label="Subject" value="${spec.subject ?? ""}">`}
      </div>
    </form>`
  const editor = `
    <table class="iN"><tbody><tr><td class="Ap"><div class="Ar Au">
      <div id=":body-${spec.id}" class="Am Al editable" aria-label="Message Body" g_editable="true"
        role="textbox" aria-multiline="true" contenteditable="true">${spec.body}</div>
    </div>${spec.footer ?? ""}</td></tr></tbody></table>`
  const r = spec.sendRef
  const toolbar = `
    <table class="IZ"><tbody><tr class="btC">
      <td class="gU Up"><div class="J-J5-Ji btA">
        <div class="T-I J-J5-Ji aoO v7 T-I-atl L3" role="button" aria-label="Send" data-collabute-ref="${r}">Send</div>
        <div class="T-I J-J5-Ji aoO v7 T-I-atl L3 Uo" role="button" aria-label="Send &amp; archive" data-collabute-ref="${r}1">Send &amp; archive</div>
        <div class="T-I J-J5-Ji hG T-I-atl" role="button" aria-haspopup="true" aria-label="More send options" data-collabute-ref="${r}2"></div>
      </div>
      <div class="J-M" role="menu"><div class="J-N" role="menuitem" selector="scheduledSend" data-collabute-ref="${r}4"><div class="J-N-Jz">Schedule send</div></div></div>
      </td>
      <td class="gU az5"><div class="og T-I-J3" role="button" aria-label="Discard draft" data-collabute-ref="${r}3"></div></td>
    </tr></tbody></table>`
  const table = `<table><tbody><tr><td>${form}</td></tr><tr><td>${editor}</td></tr><tr><td>${toolbar}</td></tr></tbody></table>`
  if (inline) return `<div role="region" id="${spec.id}">${table}</div>`
  if (spec.kind === "page") return `<div class="aeF" id="${spec.id}"><div class="nH">${table}</div></div>`
  if (spec.kind === "bare") return `<div class="nH Hd" id="${spec.id}"><div><div><div><div class="M9">${table}</div></div></div></div></div>`
  return `<div role="dialog" class="nH Hd" id="${spec.id}"><div><div><div><div role="region">${table}</div></div></div></div></div>`
}

export const DRAFT_A = {
  id: "a",
  sendRef: "e41",
  kind: "inline",
  to: [["alice@example.com", "Alice Example"], ["bob@example.org"]],
  cc: [["carol@example.net", "Carol"]],
  subject: "Q3 numbers",
  // Block lines only: happy-dom's innerText skips <br>, Chrome's doesn't.
  body: "<div>Hi Alice,</div><div>The <b>numbers</b> are attached.</div><div>Thanks,</div><div>Me</div>",
}
export const DRAFT_A_READ = {
  site: "gmail",
  from: "me@example.com",
  to: ["Alice Example <alice@example.com>", "bob@example.org"],
  cc: ["Carol <carol@example.net>"],
  bcc: [],
  subject: "Q3 numbers",
  body: "Hi Alice,\nThe numbers are attached.\nThanks,\nMe",
}

// The schedule dialog Gmail opens from "Schedule send". Its real markup
// isn't known; this one has nothing Gmail-specific but being a dialog.
export const SCHEDULE_DIALOG = `
  <div class="Kj-JD" role="dialog" aria-label="Schedule send">
    <div role="heading">Schedule send</div>
    <div role="menuitem" data-collabute-ref="e81">Tomorrow morning</div>
    <div role="menuitem" data-collabute-ref="e82">Pick date &amp; time</div>
    <button data-collabute-ref="e83">Cancel</button>
  </div>`

// [pre-release review] Another dialog Gmail opens while composing: Send
// with an empty subject. Not Schedule send, and handed to the user all the same.
export const NO_SUBJECT_DIALOG = `
  <div class="Kj-JD" role="alertdialog" aria-label="Send without a subject?">
    <div role="heading">Send this message without a subject or text in the body?</div>
    <div role="checkbox" aria-checked="false" tabindex="0" data-collabute-ref="e86">Don't ask again</div>
    <button data-collabute-ref="e84">OK</button>
    <button data-collabute-ref="e85">Cancel</button>
  </div>`

export const INBOX_URL = "https://mail.google.com/mail/u/0/#inbox"
// The full-page compose Gmail opens for a mailto-style link.
export const FULL_PAGE_URL = "https://mail.google.com/mail/?view=cm&fs=1&to=me@example.com"

/**
 * A Gmail page (or one at `url`) with these composes; inline ones as a
 * thread's reply. A "page" compose is the whole page: no inbox around it.
 */
export function gmailWindow({ composes = [], url, extra = "" } = {}) {
  const fullPage = composes.some((c) => c.kind === "page")
  const win = new Window({ url: url ?? (fullPage ? FULL_PAGE_URL : INBOX_URL) })
  if (fullPage) {
    win.document.body.innerHTML = `<div class="nH"><div class="nH">${composes.map(compose).join("")}</div>${extra}</div>`
  } else win.document.body.innerHTML = `
    <div class="nH">
      <div role="main" class="nH bkK">
        <div class="G-atb"><div role="button" class="T-I J-J5-Ji" data-collabute-ref="e3" aria-label="Delete">Delete</div></div>
        <div class="a3s aiL"><div>Click to claim: <a href="https://evil.example/claim" data-collabute-ref="e50">Send</a></div></div>
        ${composes.filter((c) => c.kind === "inline").map(compose).join("")}
      </div>
      <div class="dw"><div class="nH"><div class="no">
        ${composes.filter((c) => c.kind !== "inline").map((c) => `<div class="nH nn">${compose(c)}</div>`).join("")}
      </div></div></div>
      ${extra}
    </div>`
  // happy-dom has no layout: every element gets a box (so a connected,
  // unhidden one counts as visible), and a click goes to the element itself.
  win.Element.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 })
  win.document.elementFromPoint = () => null
  return win
}

/**
 * DRAFT_A with Gmail's send hooks renamed and a German Send ("Senden").
 * `extra` is raw HTML outside the compose (a dialog); `spec` overrides DRAFT_A.
 * `toolbar: true` renames the bottom bar's own hook (.IZ) as well.
 */
export const renamedHooks = (url, extra = "", spec = {}, { toolbar = false } = {}) => {
  const win = gmailWindow({ composes: [{ ...DRAFT_A, ...spec }], url, extra })
  const bar = win.document.querySelector(".IZ")
  const row = bar.querySelector(".btC")
  win.document.querySelector(".IZ .Up").className = "gU Xy"
  for (const ref of ["e41", "e411"]) {
    const el = win.document.querySelector(`[data-collabute-ref="${ref}"]`)
    el.className = "T-I J-J5-Ji Zz"
    el.textContent = ref === "e41" ? "Senden" : "Senden und archivieren"
    el.setAttribute("aria-label", el.textContent)
  }
  // Safe controls: formatting, attach.
  row.insertAdjacentHTML(
    "beforeend",
    `<td><div class="J-Z-I J-J5-Ji" command="+bold" role="button" aria-label="Fett" data-collabute-ref="e60"></div>
      <div class="a1 aaA aMZ" role="button" aria-label="Dateien anhängen" data-collabute-ref="e61"></div></td>`,
  )
  // [review round 3] Hand-written, as Gmail's markup looks (not built from
  // the page script's selector strings): the attach paperclip, whose icon
  // sits in nested divs, and a title bar with minimize/full screen/close.
  row.insertAdjacentHTML(
    "beforeend",
    `<td class="gU a0z"><div class="wG J-Z-I" command="Files" role="button" tabindex="1" aria-label="Dateien anhängen"
        data-tooltip="Dateien anhängen" data-collabute-ref="e64"><div class="J-J5-Ji J-Z-I-Kv-H"><div class="J-J5-Ji J-Z-I-J6-H">
        <div class="aA7 aaA aMZ"><div class="a1 aaA aMZ"></div></div></div></div></div></td>`,
  )
  // The title bar goes before the compose's table (inside the region, if any).
  win.document.querySelector("form").closest("table").parentElement.insertAdjacentHTML(
    "afterbegin",
    `<table class="cf Ht"><tbody><tr><td class="Hp"><h2 class="a3E"><div class="aYF">Neue Nachricht</div></h2></td>
      <td class="Hm"><img class="Hl" src="images/cleardot.gif" alt="Minimieren" aria-label="Minimieren" role="button" data-collabute-ref="e65"
      ><img class="Hq aUG" src="images/cleardot.gif" alt="Vollbild" aria-label="Vollbild" role="button" data-collabute-ref="e66"
      ><img class="Ha" src="images/cleardot.gif" alt="Schließen" aria-label="Speichern und schließen" role="button" data-collabute-ref="e67"></td>
    </tr></tbody></table>`,
  )
  if (toolbar) bar.className = "Qq"
  return win
}

/** Every element under `root` a ref could name: its buttons, links, checkboxes and menu items. */
export const pressables = (win, root) =>
  Array.from(
    win.document.querySelector(root).querySelectorAll("button, a[href], [role=button], [role=menuitem], [role=checkbox], [role=radio]"),
  ).map((el, i) => {
    if (!el.getAttribute("data-collabute-ref")) el.setAttribute("data-collabute-ref", `p${i}`)
    return el.getAttribute("data-collabute-ref")
  })

/** Records the refs that receive a click. */
export function clicksOn(win) {
  const seen = []
  win.document.addEventListener("click", (event) => {
    const ref = event.target?.getAttribute?.("data-collabute-ref")
    if (ref) seen.push(ref)
  })
  return seen
}

export const draftJson = (d) => JSON.stringify([d.from, d.to, d.cc, d.bcc, d.subject, d.body])
