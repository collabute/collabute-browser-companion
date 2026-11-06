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
  NO_SUBJECT_DIALOG,
  pressables,
  renamedHooks,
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

test("a dialog opened while composing (the schedule dialog's presets) counts as send-like, whatever its language", () => {
  const dialog = SCHEDULE_DIALOG.replace("Tomorrow morning", "Morgen früh").replace("Pick date &amp; time", "Datum und Uhrzeit auswählen")
  const win = gmailWindow({ composes: [DRAFT_A], extra: dialog })
  for (const ref of ["e81", "e82", "e83"]) {
    const el = describeRef(win, ref)
    // Which dialog it is can't be told: a dialog, not Schedule send.
    assert.equal(el.gmailDialog, true, ref)
    assert.equal(el.gmailSend, true, ref)
    assert.equal(el.gmailSchedule, undefined, ref)
    assert.equal(analyzeElement(el).submitLike, true, ref)
  }
  // Without an open compose, a dialog is just a dialog.
  const alone = gmailWindow({ extra: dialog })
  assert.equal(describeRef(alone, "e81").gmailDialog, undefined)
  assert.equal(describeRef(alone, "e81").gmailSend, undefined)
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

test("\"Send without a subject?\" is a compose dialog, not Schedule send; its checkbox too", () => {
  const win = gmailWindow({ composes: [DRAFT_A], extra: NO_SUBJECT_DIALOG })
  for (const ref of ["e84", "e85", "e86"]) {
    const el = describeRef(win, ref)
    assert.equal(el.gmailDialog, true, ref)
    assert.equal(el.gmailSchedule, undefined, ref)
  }
})

test("a collapsed recipient summary inside .GS isn't an unread chip; it must still agree with the chips", () => {
  const cover = (names) =>
    `<div class="aoD hl">To: ${names.map(([a, n]) => `<span email="${a}" name="${n}" data-hovercard-id="${a}">${n}</span>`).join(", ")}</div>`
  const withCover = (names) => {
    const win = one({})
    win.document.querySelector(".GS .eV > div > div").insertAdjacentHTML("afterbegin", cover(names))
    return win
  }
  const all = [["alice@example.com", "Alice"], ["bob@example.org", "Bob"], ["carol@example.net", "Carol"]]
  assert.deepEqual(read(withCover(all), "e41"), { draft: DRAFT_A_READ })
  // A summary that names someone the chips don't hold still fails.
  assert.equal(reason(withCover([...all.slice(0, 2), ["mallory@evil.example", "M"]]), "e41"), "recipient-count")
})

test("pressIfDraft and domClick never click once the deadline has passed", () => {
  const win = one({})
  const seen = clicksOn(win)
  const expected = draftJson(DRAFT_A_READ)
  const past = Date.now() - 1
  assert.deepEqual(op(win, "pressIfDraft", { ref: "e41", expected, deadline: past }), { pressed: false, timedOut: true })
  assert.deepEqual(op(win, "domClick", { ref: "e3", deadline: past }), { ok: false, timedOut: true })
  assert.deepEqual(seen, [])
  const future = Date.now() + 60_000
  assert.deepEqual(op(win, "domClick", { ref: "e3", deadline: future }), { ok: true })
  assert.deepEqual(op(win, "pressIfDraft", { ref: "e41", expected, deadline: future }), { pressed: true })
  assert.deepEqual(seen, ["e3", "e41"])
})

test("pressIfDraft refuses a schedule control even when the send selector matches it", () => {
  // The arrow without aria-haspopup matches the send selector, and with Send
  // gone it's the compose's only "send": its draft reads. Still never pressed.
  const win = one({})
  win.document.querySelector('[data-collabute-ref="e41"]').remove()
  win.document.querySelector('[data-collabute-ref="e412"]').removeAttribute("aria-haspopup")
  const seen = clicksOn(win)
  assert.deepEqual(op(win, "pressIfDraft", { ref: "e412", expected: draftJson(DRAFT_A_READ) }), { pressed: false, skipped: "not-send" })
  assert.equal(describeRef(win, "e412").gmailSchedule, true)
  assert.deepEqual(seen, [])
})

test("with Gmail's hooks renamed, a German \"Senden\" in a compose is an unknown control; safe controls aren't", () => {
  const win = renamedHooks()
  for (const ref of ["e41", "e411", "e412"]) {
    const el = describeRef(win, ref)
    assert.equal(el.gmailUnknownControl, true, ref)
    assert.equal(el.gmailSend, undefined, ref)
  }
  // Discard, formatting, attach, chips and their remove buttons: safe.
  for (const ref of ["e413", "e60", "e61"]) assert.equal(describeRef(win, ref).gmailUnknownControl, undefined, ref)
  const remove = win.document.querySelector(".GS [aria-label=Remove]")
  remove.setAttribute("data-collabute-ref", "e62")
  assert.equal(describeRef(win, "e62").gmailUnknownControl, undefined)
  // Outside a compose, and off Gmail, nothing is flagged.
  assert.equal(describeRef(win, "e3").gmailUnknownControl, undefined)
  assert.equal(describeRef(renamedHooks("https://example.com/mail"), "e41").gmailUnknownControl, undefined)
  // Known Send keeps its own flag, not this one.
  assert.equal(describeRef(one({}), "e41").gmailUnknownControl, undefined)
})

// [review round 3] Without the send hooks, a compose is still a compose.
test("with Gmail's send hooks renamed, every control of a dialog opened while composing is flagged", () => {
  for (const [name, dialog] of [["no subject", NO_SUBJECT_DIALOG], ["schedule", SCHEDULE_DIALOG]]) {
    for (const spec of [{}, { subject: null }, { kind: "popup" }]) {
      const win = renamedHooks(undefined, dialog, spec)
      assert.equal(win.document.querySelector(".IZ .Up"), null)
      const refs = pressables(win, ".Kj-JD")
      assert.ok(refs.length >= 3, name)
      for (const ref of refs) {
        const el = describeRef(win, ref)
        assert.equal(el.gmailDialog, true, `${name} ${JSON.stringify(spec)} ${ref}`)
        assert.equal(el.gmailSend, true, `${name} ${ref}`)
        assert.equal(analyzeElement(el).submitLike, true, `${name} ${ref}`)
        assert.deepEqual(op(win, "pressIfDraft", { ref, expected: draftJson(DRAFT_A_READ) }), { pressed: false, skipped: "not-send" })
      }
    }
  }
  // No compose open (no form with a subject or editor): a dialog is just a dialog.
  const alone = gmailWindow({ extra: NO_SUBJECT_DIALOG })
  alone.document.body.insertAdjacentHTML("beforeend", `<div role="region"><form><input name="q"></form></div>`)
  assert.equal(describeRef(alone, "e84").gmailDialog, undefined)
})

test("a safe hook on an ancestor of the compose doesn't make a renamed \"Senden\" safe", () => {
  const hooks = [
    ["command", (n) => n.setAttribute("command", "x")],
    ...[".GS", ".Ap", ".Hm", ".J-Z-I", ".J-Z-M-I", ".aaA", ".wG", ".og"].map((c) => [c, (n) => n.classList.add(c.slice(1))]),
  ]
  for (const [hook, apply] of hooks) {
    for (const ancestor of ["body", ".nH", "[role=main]"]) {
      const win = renamedHooks()
      apply(win.document.querySelector(ancestor))
      for (const ref of ["e41", "e411", "e412"]) {
        const el = describeRef(win, ref)
        assert.equal(el.gmailUnknownControl, true, `${hook} on ${ancestor}: ${ref}`)
        assert.equal(el.gmailSend, undefined, `${hook} on ${ancestor}: ${ref}`)
      }
      // The real safe controls stay safe.
      for (const ref of ["e413", "e64", "e65"]) assert.equal(describeRef(win, ref).gmailUnknownControl, undefined, `${hook} on ${ancestor}: ${ref}`)
    }
  }
})

test("a safe hook on the compose root, or around the send buttons, doesn't make \"Senden\" safe", () => {
  const send = (win) => win.document.querySelector('[data-collabute-ref="e41"]')
  const around = {
    root: (win) => send(win).closest("[role=region]"),
    toolbar: (win) => send(win).closest(".IZ"),
    row: (win) => send(win).closest("tr"),
    cell: (win) => send(win).closest("td"),
    group: (win) => send(win).parentElement,
  }
  for (const [where, find] of Object.entries(around)) {
    for (const hook of ["command", "og", "wG", "J-Z-I", "Hm", "Ap", "GS"]) {
      const win = renamedHooks()
      const node = find(win)
      if (hook === "command") node.setAttribute("command", "x")
      else node.classList.add(hook)
      assert.equal(describeRef(win, "e41").gmailUnknownControl, true, `${hook} on ${where}`)
    }
  }
  // With the send cluster's hook in place, nothing in it is safe either.
  const win = one({})
  win.document.querySelector(".IZ .Up").insertAdjacentHTML("beforeend", `<div class="og" role="button" data-collabute-ref="e69">x</div>`)
  assert.equal(describeRef(win, "e69").gmailUnknownControl, true)
})

test("hand-written Gmail controls (formatting, paperclip, title bar, Discard) are safe with the send hooks renamed", () => {
  const win = renamedHooks()
  for (const ref of ["e60", "e61", "e64", "e65", "e66", "e67", "e413"]) {
    assert.equal(describeRef(win, ref).gmailUnknownControl, undefined, ref)
  }
})

test("links, checkboxes and radios in a compose are checked like buttons", () => {
  const win = renamedHooks()
  win.document.querySelector(".IZ .btC").insertAdjacentHTML(
    "beforeend",
    `<td><a href="#send" data-collabute-ref="e70">Senden</a>
      <div role="checkbox" aria-checked="false" tabindex="0" data-collabute-ref="e71">Senden</div>
      <input type="radio" name="when" value="now" data-collabute-ref="e72"></td>`,
  )
  for (const ref of ["e70", "e71", "e72"]) assert.equal(describeRef(win, ref).gmailUnknownControl, true, ref)
  // A link in the body is the user's text, not a control: safe.
  win.document.querySelector(".Ap [g_editable=true]").insertAdjacentHTML("beforeend", `<div><a href="https://docs.example/" data-collabute-ref="e73">docs</a></div>`)
  assert.equal(describeRef(win, "e73").gmailUnknownControl, undefined)
  // The page's own links outside a compose aren't flagged.
  assert.equal(describeRef(win, "e50").gmailUnknownControl, undefined)
})

test("a collapsed summary counts only inside its recipient area and without rows: else its tokens are unread chips", () => {
  // A "summary" class around the whole recipient area.
  const wrapped = one({})
  wrapped.document.querySelector(".GS").parentElement.className = "aoD hl"
  wrapped.document.querySelector(".GS .eV > div > div").insertAdjacentHTML("beforeend", `<div><span data-hovercard-id="mallory@evil.example">M</span></div>`)
  assert.equal(reason(wrapped, "e41"), "recipient-row")
  // A summary in the area that holds a listbox of its own.
  const listbox = one({})
  listbox.document
    .querySelector(".GS .eV > div > div")
    .insertAdjacentHTML("afterbegin", `<div class="aoD hl"><div role="listbox"><div role="option" data-name="M" data-hovercard-id="mallory@evil.example">M</div></div></div>`)
  assert.equal(reason(listbox, "e41"), "recipient-row")
  // A summary that wraps a field's row.
  const row = one({})
  const to = row.document.querySelector('.GS .anm[name="to"]')
  to.outerHTML = `<div class="aoD hl">${to.outerHTML}<span data-hovercard-id="mallory@evil.example">M</span></div>`
  assert.equal(reason(row, "e41"), "recipient-row")
})
