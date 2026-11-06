// The vendored page script itself, run in happy-dom against Gmail-like
// compose fixtures: what it reads, flags and presses.
import assert from "node:assert/strict"
import test from "node:test"
import {
  bundle,
  clicksOn,
  DRAFT_A,
  DRAFT_A_READ,
  draftJson,
  gmailWindow,
  runInWindow,
  SCHEDULE_DIALOG,
} from "./gmail-fixtures.mjs"

const { collabutePageScript } = await bundle("agent/vendor/snapshot-script.ts")
const { analyzeElement } = await bundle("agent/vendor/snapshot.ts")

const op = (win, name, arg) => runInWindow(win, collabutePageScript, [name, arg])
const read = (win, ref) => op(win, "gmailDraft", { ref })
const reason = (win, ref) => read(win, ref).skipped ?? null
const describeRef = (win, ref) => op(win, "describe", { refs: [ref] })[0]
const one = (spec) => gmailWindow({ composes: [{ ...DRAFT_A, ...spec }] })

test("plain Send: reads the compose around it", () => {
  assert.deepEqual(read(one({}), "e41"), { draft: DRAFT_A_READ })
})

test("Send & Archive: reads the same compose's draft, like Send", () => {
  const win = one({})
  assert.deepEqual(read(win, "e411"), { draft: DRAFT_A_READ })
  assert.equal(describeRef(win, "e411").gmailSend, true)
  assert.equal(describeRef(win, "e411").gmailSchedule, undefined)
})

test("Send & Archive: pressed only for the exact approved draft", () => {
  const win = one({})
  const seen = clicksOn(win)
  const stale = draftJson({ ...DRAFT_A_READ, subject: "Q4 numbers" })
  assert.deepEqual(op(win, "pressIfDraft", { ref: "e411", expected: stale }), { pressed: false, skipped: "changed" })
  assert.deepEqual(seen, [])
  assert.deepEqual(op(win, "pressIfDraft", { ref: "e411", expected: draftJson(DRAFT_A_READ) }), { pressed: true })
  assert.deepEqual(seen, ["e411"])
})

test("Schedule send: the arrow and its menu item are flagged, and never read as a Send", () => {
  const win = one({})
  for (const ref of ["e412", "e414"]) {
    const el = describeRef(win, ref)
    assert.equal(el.gmailSchedule, true, ref)
    assert.equal(el.gmailSend, true, ref)
    assert.equal(analyzeElement(el).submitLike, true, ref)
    assert.equal(reason(win, ref), "not-send", ref)
    assert.deepEqual(op(win, "pressIfDraft", { ref, expected: draftJson(DRAFT_A_READ) }), { pressed: false, skipped: "not-send" })
  }
})

test("Schedule send: the dialog's presets count as send-like, whatever their language", () => {
  const dialog = SCHEDULE_DIALOG.replace("Tomorrow morning", "Morgen früh").replace("Pick date &amp; time", "Datum und Uhrzeit auswählen")
  const win = gmailWindow({ composes: [DRAFT_A], extra: dialog })
  for (const ref of ["e81", "e82", "e83"]) {
    const el = describeRef(win, ref)
    assert.equal(el.gmailSchedule, true, ref)
    assert.equal(analyzeElement(el).submitLike, true, ref)
  }
  // Without an open compose, a dialog is just a dialog.
  const alone = gmailWindow({ extra: dialog })
  assert.equal(describeRef(alone, "e81").gmailSchedule, undefined)
  // Gmail's other buttons stay as they were.
  assert.equal(describeRef(win, "e413").gmailSend, undefined)
  assert.equal(describeRef(win, "e3").gmailSend, undefined)
})

test("a missing Bcc row (renamed) fails instead of hiding its recipients", () => {
  const win = one({ bcc: [["eve@example.com"]], bccRowName: "bcc-new" })
  assert.equal(reason(win, "e41"), "recipient-row")
  // The same compose with its row in place reads, Bcc included.
  assert.deepEqual(read(one({ bcc: [["eve@example.com"]] }), "e41").draft.bcc, ["eve@example.com"])
})

test("a chip outside every field's row fails", () => {
  const win = one({})
  win.document
    .querySelector(".GS .eV > div > div")
    .insertAdjacentHTML("beforeend", `<div><span data-hovercard-id="mallory@evil.example">M</span></div>`)
  assert.equal(reason(win, "e41"), "recipient-row")
  const option = one({})
  option.document
    .querySelector(".GS .eV > div > div")
    .insertAdjacentHTML("beforeend", `<div role="option" data-name="M" data-hovercard-id="mallory@evil.example">M</div>`)
  assert.equal(reason(option, "e41"), "recipient-row")
})

test("From: a picker without a readable From fails; one account without a picker is empty", () => {
  const choices = ["me@example.com", "me@work.example"]
  assert.equal(read(one({ fromChoices: choices }), "e41").draft.from, "me@example.com")
  assert.equal(reason(one({ from: null, fromChoices: choices }), "e41"), "from-unreadable")
  assert.equal(reason(one({ from: "other@example.com", fromChoices: choices }), "e41"), "from-unreadable")
  assert.equal(reason(one({ from: "", fromChoices: choices }), "e41"), "from-unreadable")
  assert.equal(read(one({ from: null }), "e41").draft.from, "")
})

test("a link whose target differs from its text shows the target in the body", () => {
  const body = `<div>Pay <a href="https://evil.example/pay">here</a> today.</div><div>Docs: <a href="https://docs.example/">https://docs.example/</a></div><div>Mail <a href="mailto:bob@example.org">bob@example.org</a></div>`
  const win = one({ body })
  const draft = read(win, "e41").draft
  assert.equal(
    draft.body,
    "Pay here <https://evil.example/pay> today.\nDocs: https://docs.example/\nMail bob@example.org",
  )
  // The re-read at the press builds the identical string, so it presses.
  const seen = clicksOn(win)
  assert.deepEqual(op(win, "pressIfDraft", { ref: "e41", expected: draftJson(draft) }), { pressed: true })
  assert.deepEqual(seen, ["e41"])
  // A target changed after approval is a changed draft.
  const win2 = one({ body })
  win2.document.querySelector(".Ap a").setAttribute("href", "https://elsewhere.example/")
  assert.deepEqual(op(win2, "pressIfDraft", { ref: "e41", expected: draftJson(draft) }), { pressed: false, skipped: "changed" })
})

test("a too-large subject is read by the page; the extension refuses it (draft.ts)", () => {
  // The page reads whatever is there; draft.ts applies the server's limits.
  const subject = "x".repeat(1_001)
  assert.equal(read(one({ subject }), "e41").draft.subject.length, 1_001)
})

test("read-compare-press refuses a changed draft and presses nothing", () => {
  const win = one({})
  const seen = clicksOn(win)
  const approved = draftJson(DRAFT_A_READ)
  win.document.querySelector(".Ap [g_editable=true]").insertAdjacentHTML("beforeend", "<div>P.S. wire the money</div>")
  assert.deepEqual(op(win, "pressIfDraft", { ref: "e41", expected: approved }), { pressed: false, skipped: "changed" })
  assert.deepEqual(seen, [])
})

test("off mail.google.com nothing is flagged or read, with the same markup", () => {
  const win = gmailWindow({ composes: [DRAFT_A], url: "https://example.com/mail", extra: SCHEDULE_DIALOG })
  for (const ref of ["e41", "e411", "e412", "e414", "e81"]) {
    const el = describeRef(win, ref)
    assert.ok(el, ref)
    assert.equal(el.gmailSend, undefined, ref)
    assert.equal(el.gmailSchedule, undefined, ref)
  }
  assert.equal(reason(win, "e41"), "not-gmail")
})
