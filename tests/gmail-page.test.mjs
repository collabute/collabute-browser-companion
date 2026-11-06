// The vendored page script itself, run in happy-dom against Gmail-like
// compose fixtures: what it reads, flags and presses.
import assert from "node:assert/strict"
import test from "node:test"
import {
  bundle,
  FULL_PAGE_URL,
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

// [review round 4] 8 hooks x 5 positions = 40 combinations, with the bottom
// bar's own hook (.IZ) in place and renamed too.
const SAFE_HOOKS = ["Hm", "Ap", "GS", "og", "wG", "J-Z-I", "J-Z-M-I", "aaA"]
const AROUND_SEND = {
  root: (send) => send.ownerDocument.querySelector("form").closest("table").parentElement,
  toolbar: (send) => send.closest("table"),
  row: (send) => send.closest("tr"),
  cell: (send) => send.closest("td"),
  group: (send) => send.parentElement,
}
const sendOf = (win) => win.document.querySelector('[data-collabute-ref="e41"]')

test("a safe hook on the compose root, or around the send buttons, doesn't make \"Senden\" safe (.IZ kept or renamed)", () => {
  let combinations = 0
  for (const toolbar of [false, true]) {
    for (const [where, find] of Object.entries(AROUND_SEND)) {
      for (const hook of [...SAFE_HOOKS, "command"]) {
        const win = renamedHooks(undefined, "", {}, { toolbar })
        assert.equal(win.document.querySelector(".IZ"), toolbar ? null : win.document.querySelector(".IZ"))
        const node = find(sendOf(win))
        if (hook === "command") node.setAttribute("command", "x")
        else node.classList.add(hook)
        for (const ref of ["e41", "e411", "e412"]) {
          const el = describeRef(win, ref)
          assert.equal(el.gmailUnknownControl, true, `${hook} on ${where}, .IZ ${toolbar ? "renamed" : "kept"}: ${ref}`)
          assert.equal(el.gmailSend, undefined, `${hook} on ${where}: ${ref}`)
        }
        if (toolbar && hook !== "command") combinations++
      }
    }
  }
  assert.equal(combinations, 40)
  // With the send cluster's hook in place, nothing in it is safe either.
  const win = one({})
  win.document.querySelector(".IZ .Up").insertAdjacentHTML("beforeend", `<div class="og" role="button" data-collabute-ref="e69">x</div>`)
  assert.equal(describeRef(win, "e69").gmailUnknownControl, true)
})

test("a safe control hook on Send itself, or on a wrapper of Send only, isn't safe", () => {
  for (const toolbar of [false, true]) {
    for (const hook of ["og", "wG", "J-Z-I", "J-Z-M-I", "aaA"]) {
      // On the button itself: it reads as "send".
      const itself = renamedHooks(undefined, "", {}, { toolbar })
      sendOf(itself).classList.add(hook)
      assert.equal(describeRef(itself, "e41").gmailUnknownControl, true, `${hook} on Senden`)
      // Japanese and Arabic, by text alone.
      for (const label of ["送信", "إرسال", "Envoyer", "Wyślij"]) {
        const win = renamedHooks(undefined, "", {}, { toolbar })
        sendOf(win).classList.add(hook)
        sendOf(win).textContent = label
        sendOf(win).setAttribute("aria-label", label)
        assert.equal(describeRef(win, "e41").gmailUnknownControl, true, `${hook} on ${label}`)
      }
      // A wrapper whose only button is Send: the wrapper isn't what's pressed.
      const wrapped = renamedHooks(undefined, "", {}, { toolbar })
      const send = sendOf(wrapped)
      send.outerHTML = `<div class="${hook}" data-collabute-ref="e68">${send.outerHTML}</div>`
      assert.equal(describeRef(wrapped, "e41").gmailUnknownControl, true, `${hook} around Senden`)
    }
  }
})

test("an area hook counts only with what that area holds in Gmail, and never around the bottom bar", () => {
  for (const toolbar of [false, true]) {
    // Right content, but the area holds the bottom bar's buttons.
    const bottom = renamedHooks(undefined, "", {}, { toolbar })
    const row = sendOf(bottom).closest("tr")
    row.classList.add("Hm")
    row.insertAdjacentHTML("beforeend", `<td><img class="Hl" role="button" alt="Minimieren"></td>`)
    assert.equal(describeRef(bottom, "e41").gmailUnknownControl, true)
    // A real recipient area holding several buttons, one of which reads as
    // "send" in any language: the area isn't safe for any of them.
    for (const label of ["Senden", "送信", "ارسال", "Отправить"]) {
      const win = renamedHooks(undefined, "", {}, { toolbar })
      win.document
        .querySelector(".GS .eV")
        .insertAdjacentHTML("beforeend", `<div role="button" data-collabute-ref="e97">${label}</div>`)
      assert.equal(describeRef(win, "e97").gmailUnknownControl, true, label)
    }
    // An area without its content: a .GS holding no recipient field.
    const empty = renamedHooks(undefined, "", {}, { toolbar })
    empty.document.querySelector(".GS").insertAdjacentHTML("afterend", `<div class="GS"><div role="button" data-collabute-ref="e98">Weiter</div></div>`)
    assert.equal(describeRef(empty, "e98").gmailUnknownControl, true)
  }
})

test("with .IZ renamed too, Gmail's real safe controls and recipient controls stay safe", () => {
  const win = renamedHooks(undefined, "", {}, { toolbar: true })
  win.document.querySelector(".GS [aria-label=Remove]").setAttribute("data-collabute-ref", "e62")
  win.document.querySelector(".Ap [g_editable=true]").insertAdjacentHTML("beforeend", `<div><a href="https://docs.example/" data-collabute-ref="e73">docs</a></div>`)
  for (const ref of ["e60", "e61", "e64", "e65", "e66", "e67", "e413", "e62", "e415", "e416", "e73"]) {
    assert.equal(describeRef(win, ref).gmailUnknownControl, undefined, ref)
  }
})

test("recipient controls work with current hooks: Cc/Bcc toggles, a chip's remove, a suggestion", () => {
  for (const kind of ["inline", "popup"]) {
    const win = one({ kind })
    win.document.querySelector(".GS [aria-label=Remove]").setAttribute("data-collabute-ref", "e62")
    for (const ref of ["e415", "e416", "e62"]) {
      const el = describeRef(win, ref)
      assert.equal(el.gmailUnknownControl, undefined, `${kind} ${ref}`)
      assert.equal(el.gmailSend, undefined, `${kind} ${ref}`)
    }
    // A suggestion list in the To row.
    const input = win.document.querySelector('.anm[name="to"] input')
    input.setAttribute("aria-controls", "sugg-in")
    input.insertAdjacentHTML(
      "afterend",
      `<div role="listbox" id="sugg-in"><div role="option" data-collabute-ref="e90" data-hovercard-id="dana@example.com">Dana Example</div></div>`,
    )
    assert.equal(describeRef(win, "e90").gmailUnknownControl, undefined, `${kind} suggestion in the row`)
    // A suggestion list elsewhere in the compose, controlled by the To input.
    const region = win.document.querySelector("form").closest("table").parentElement
    region.insertAdjacentHTML(
      "beforeend",
      `<div role="listbox" id="sugg-out"><div role="option" data-collabute-ref="e91">Erin Example</div></div>
       <div role="listbox" id="other"><div role="option" data-collabute-ref="e92">Erin Example</div></div>`,
    )
    input.setAttribute("aria-controls", "sugg-out")
    assert.equal(describeRef(win, "e91").gmailUnknownControl, undefined, `${kind} suggestion outside the row`)
    // A list no recipient input controls is unknown.
    assert.equal(describeRef(win, "e92").gmailUnknownControl, true, `${kind} unlinked list`)
  }
})

test("a dialog nested inside the compose (form, body, toolbar) is never safe", () => {
  const nested = (ref) => `<div role="dialog" class="xQ"><div class="og" role="button" data-collabute-ref="${ref}">OK</div>
    <img class="Ha" role="button" alt="Close" data-collabute-ref="${ref}1"></div>`
  for (const toolbar of [false, true]) {
    for (const [where, find] of [
      ["recipients", (w) => w.document.querySelector(".GS .eV")],
      ["form", (w) => w.document.querySelector("form")],
      ["title bar", (w) => w.document.querySelector(".Hm")],
      ["toolbar", (w) => sendOf(w).closest("tr")],
    ]) {
      const win = renamedHooks(undefined, "", {}, { toolbar })
      find(win).insertAdjacentHTML("beforeend", nested("e99"))
      for (const ref of ["e99", "e991"]) {
        const el = describeRef(win, ref)
        assert.ok(el.gmailUnknownControl === true || el.gmailDialog === true, `${where} ${ref}`)
      }
    }
  }
  // Inside the form a nested dialog isn't a compose dialog: it's an unknown control.
  const win = one({})
  win.document.querySelector(".GS .eV").insertAdjacentHTML("beforeend", nested("e99"))
  assert.equal(describeRef(win, "e99").gmailUnknownControl, true)
  assert.equal(describeRef(win, "e991").gmailUnknownControl, true)
})

// [review round 4] Composes without a [role=dialog]/div[role=region] wrapper.
test("a full-page (?view=cm) compose and a popped-out one without the role wrapper are composes", () => {
  for (const kind of ["page", "bare"]) {
    const win = one({ kind })
    assert.equal(win.document.querySelector("[role=dialog], [role=region]"), null)
    if (kind === "page") assert.equal(win.location.href, FULL_PAGE_URL)
    // Current hooks: Send is read and flagged as Send.
    assert.deepEqual(read(win, "e41"), { draft: DRAFT_A_READ }, kind)
    assert.equal(describeRef(win, "e41").gmailSend, true, kind)
    win.document.querySelector(".GS [aria-label=Remove]").setAttribute("data-collabute-ref", "e62")
    for (const ref of ["e413", "e415", "e416", "e62"]) assert.equal(describeRef(win, ref).gmailUnknownControl, undefined, `${kind} ${ref}`)
    // A dialog opened while it's open is a compose dialog.
    const dialog = one({ kind })
    dialog.document.body.insertAdjacentHTML("beforeend", NO_SUBJECT_DIALOG)
    assert.equal(describeRef(dialog, "e84").gmailDialog, true, kind)
    // Renamed hooks (and .IZ too): "Senden" is unknown, safe controls aren't.
    for (const toolbar of [false, true]) {
      const renamed = renamedHooks(undefined, "", { kind }, { toolbar })
      for (const ref of ["e41", "e411", "e412"]) assert.equal(describeRef(renamed, ref).gmailUnknownControl, true, `${kind} ${ref}`)
      for (const ref of ["e60", "e61", "e64", "e65", "e66", "e67", "e413", "e415", "e416"]) {
        assert.equal(describeRef(renamed, ref).gmailUnknownControl, undefined, `${kind} ${ref}`)
      }
      for (const [where, find] of Object.entries(AROUND_SEND)) {
        for (const hook of SAFE_HOOKS) {
          const w = renamedHooks(undefined, "", { kind }, { toolbar })
          find(sendOf(w)).classList.add(hook)
          assert.equal(describeRef(w, "e41").gmailUnknownControl, true, `${kind} ${hook} on ${where}`)
        }
      }
    }
  }
  // The fallback is cautious: around a popped-out compose without the
  // wrapper, the page's own buttons are handed off too.
  assert.equal(describeRef(one({ kind: "bare" }), "e3").gmailUnknownControl, true)
  // With a role-wrapped compose open, the fallback isn't used: the inbox stays free.
  const both = gmailWindow({ composes: [{ ...DRAFT_A, kind: "inline" }] })
  assert.equal(describeRef(both, "e3").gmailUnknownControl, undefined)
  // Off Gmail, nothing.
  const off = gmailWindow({ composes: [{ ...DRAFT_A, kind: "page" }], url: "https://example.com/?view=cm" })
  assert.equal(describeRef(off, "e41").gmailSend, undefined)
  assert.equal(describeRef(off, "e41").gmailUnknownControl, undefined)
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

// [final review] Names, addresses and file names aren't control labels.
const NAMED_TO = [
  ["saada@example.com", "Saada Ahmed"],
  ["jeon@example.kr", "전송희"],
  ["kim@example.kr", "김전송"],
  ["somchai@example.co.th", "ส่งเสริม"],
  ["jan@example.cz", "Jan Tuma"],
  ["senda@example.es", "Senda Ruiz"],
  ["send@acme.com"],
  ["nguoi@example.vn", "Người gửi"],
]
const ATTACHMENT = `<div class="dL" tabindex="-1" id=":att"><input type="hidden" name="attach" value="0_0.1" checked>
  <a class="dO" href="https://mail.google.com/mail/u/0/?view=att&amp;th=1" target="_blank" data-collabute-ref="e880"
    ><div class="vI">send-list.pdf</div><div class="vJ">(12K)</div></a>
  <div class="vq" role="button" tabindex="-1" aria-label="Remove attachment" data-collabute-ref="e881"></div></div>`
// Chips (and their remove buttons), a suggestion list in the To row and an
// attachment chip in the body area, refs on each.
const withNames = (win) => {
  const doc = win.document
  const refs = ["e415", "e416"]
  doc.querySelectorAll(".GS [role=option]").forEach((chip, i) => {
    chip.setAttribute("data-collabute-ref", `e20${i}`)
    chip.querySelector("[aria-label=Remove]").setAttribute("data-collabute-ref", `e30${i}`)
    refs.push(`e20${i}`, `e30${i}`)
  })
  const input = doc.querySelector('.anm[name="to"] input')
  input.setAttribute("aria-controls", "sugg")
  input.insertAdjacentHTML(
    "afterend",
    `<div role="listbox" id="sugg">
      <div role="option" data-collabute-ref="e501" data-hovercard-id="saada@example.fi">Saada <span>saada@example.fi</span></div>
      <div role="option" data-collabute-ref="e502" data-hovercard-id="dana@example.com">Dana <span>dana@example.com</span></div></div>`,
  )
  doc.querySelector(".Ap").insertAdjacentHTML("beforeend", ATTACHMENT)
  return [...refs, "e501", "e502", "e880", "e881"]
}

test("recipient names, suggestions and attachment names don't hand off the compose's controls", () => {
  for (const kind of ["inline", "popup", "page", "bare"]) {
    const win = one({ kind, to: NAMED_TO, cc: [["send@acme.com", "Senda"]] })
    const refs = withNames(win)
    assert.ok(refs.length > 20, kind)
    for (const ref of [...refs, "e413"]) {
      const el = describeRef(win, ref)
      assert.equal(el.gmailUnknownControl, undefined, `${kind} ${ref}`)
      assert.equal(el.gmailSend, undefined, `${kind} ${ref}`)
    }
    assert.equal(describeRef(win, "e41").gmailSend, true, kind)
    // A suggestion list outside the row, controlled by the To input: same.
    const out = one({ kind, to: NAMED_TO })
    out.document.querySelector('.anm[name="to"] input').setAttribute("aria-controls", "sugg-out")
    out.document
      .querySelector("form")
      .closest("table")
      .parentElement.insertAdjacentHTML(
        "beforeend",
        `<div role="listbox" id="sugg-out"><div role="option" data-collabute-ref="e503">Saada Ahmed</div>
          <div role="option" data-collabute-ref="e504">전송희 &lt;jeon@example.kr&gt;</div></div>`,
      )
    for (const ref of ["e503", "e504"]) assert.equal(describeRef(out, ref).gmailUnknownControl, undefined, `${kind} ${ref}`)
  }
})

test("with renamed hooks, names stay safe and a renamed \"Senden\" is still handed off", () => {
  for (const toolbar of [false, true]) {
    const win = renamedHooks(undefined, "", { to: NAMED_TO }, { toolbar })
    for (const ref of [...withNames(win), "e60", "e61", "e64", "e65", "e66", "e67", "e413"]) {
      assert.equal(describeRef(win, ref).gmailUnknownControl, undefined, `${toolbar} ${ref}`)
    }
    for (const ref of ["e41", "e411", "e412"]) assert.equal(describeRef(win, ref).gmailUnknownControl, true, `${toolbar} ${ref}`)
    // A second button labelled as Send in a recipient area still makes it unsafe.
    win.document.querySelector(".GS .eV").insertAdjacentHTML("beforeend", `<div role="button" aria-label="Senden" data-collabute-ref="e97"></div>`)
    assert.equal(describeRef(win, "e97").gmailUnknownControl, true, `${toolbar} labelled Senden`)
  }
})

test("a compose inside an outer role wrapper isn't a dialog nested in itself", () => {
  for (const wrap of [["region"], ["dialog"], ["dialog", "region"], ["region", "dialog"]]) {
    const win = one({ kind: "popup" })
    const popup = win.document.querySelector(".nH.nn")
    popup.innerHTML = wrap.reduceRight((inner, role) => `<div role="${role}">${inner}</div>`, popup.innerHTML)
    win.document.querySelector(".GS [aria-label=Remove]").setAttribute("data-collabute-ref", "e62")
    const label = wrap.join(">")
    for (const ref of ["e415", "e416", "e62", "e413"]) {
      const el = describeRef(win, ref)
      assert.equal(el.gmailUnknownControl, undefined, `${label} ${ref}`)
      assert.equal(el.gmailDialog, undefined, `${label} ${ref}`)
    }
    assert.equal(describeRef(win, "e41").gmailSend, true, label)
    assert.deepEqual(read(win, "e41"), { draft: DRAFT_A_READ }, label)
    // A dialog really nested in it is still never safe.
    win.document
      .querySelector(".GS .eV")
      .insertAdjacentHTML("beforeend", `<div role="dialog"><div class="og" role="button" data-collabute-ref="e99">OK</div></div>`)
    assert.equal(describeRef(win, "e99").gmailUnknownControl, true, label)
  }
})

test("a stray form and an unrelated editor on the inbox aren't a compose", () => {
  const deep = (html) => `<div><div><div><div><div><div><div>${html}</div></div></div></div></div></div></div>`
  const win = gmailWindow({ extra: NO_SUBJECT_DIALOG })
  win.document.body.insertAdjacentHTML("afterbegin", deep(`<form><input name="to"><input name="subjectbox"></form>`))
  win.document.body.insertAdjacentHTML("beforeend", `<aside><div contenteditable="true">notes</div></aside>`)
  assert.equal(describeRef(win, "e3").gmailUnknownControl, undefined)
  assert.equal(describeRef(win, "e50").gmailUnknownControl, undefined)
  assert.equal(describeRef(win, "e84").gmailDialog, undefined)
  // The same form beside an editor is a compose (the fallback), and the dialog a compose dialog.
  const near = gmailWindow({ extra: NO_SUBJECT_DIALOG })
  near.document.body.insertAdjacentHTML("afterbegin", `<div><form><input name="to"></form><div contenteditable="true"></div></div>`)
  assert.equal(describeRef(near, "e84").gmailDialog, true)
})
