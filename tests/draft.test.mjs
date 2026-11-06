import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import {
  bundle as bundleSource,
  clicksOn,
  DRAFT_A,
  gmailWindow,
  NO_SUBJECT_DIALOG,
  pressables,
  renamedHooks,
  runInWindow,
  SCHEDULE_DIALOG,
} from "./gmail-fixtures.mjs"

// The real executor, bundled, driven through a stand-in `chrome`: each page
// op the executor runs is answered from `page` below, and recorded. With
// page.window set, page ops run the real page script in that happy-dom window.
const bundle = (entry) => bundleSource(`agent/${entry}`)

const TAB = 7
const GMAIL = "https://mail.google.com/mail/u/0/#inbox?compose=new"
const SEND = { ref: "e41", kind: "button", tag: "div", labels: { text: "Send", ariaLabel: "Send" }, visible: true, readOnly: false }
const ARCHIVE = { ref: "e3", kind: "button", tag: "div", labels: { text: "Archive", ariaLabel: "Archive" }, visible: true, readOnly: false }
const DRAFT = {
  site: "gmail",
  from: "me@example.com",
  to: ["Alice Example <alice@example.com>", "bob@example.org"],
  cc: ["Carol <carol@example.net>"],
  bcc: [],
  subject: "Q3 numbers",
  body: "Hi Alice,\n\nThe numbers are here.\nThanks,\nMe",
}
const json = (d) => JSON.stringify([d.from, d.to, d.cc, d.bcc, d.subject, d.body])
const sha256 = (d) => createHash("sha256").update(json(d)).digest("hex")

// page.draft is what the compose holds: a draft, a skip reason ({ skipped }),
// or a function returning either (it may throw). page.pressed lists pressIfDraft's
// accepted presses; page.atPress, when set, is what the compose holds by then.
// page.slow = { op, ms } delays that op's answer.
const FRESH = { url: GMAIL, element: SEND, draft: DRAFT, ops: [], args: [], pressed: [], atPress: undefined, slow: undefined, window: undefined }
const page = { ...FRESH }
const current = (value) => (typeof value === "function" ? value() : value)
const pageRead = (value) => {
  const now = current(value)
  return now && "skipped" in now ? now : { draft: now }
}
const noop = { addListener() {}, removeListener() {} }
globalThis.chrome = {
  runtime: { onMessage: noop },
  tabs: {
    onUpdated: noop,
    onRemoved: noop,
    get: async (id) => ({ id, url: page.url, title: "Inbox", status: "complete", active: true, windowId: 1 }),
  },
  storage: {
    session: { get: async () => ({ flowTabIds: [TAB], flowLastTabId: TAB }), set: async () => {} },
    local: { get: async () => ({}), set: async () => {} },
  },
  scripting: {
    executeScript: async ({ func, args }) => {
      // Helpers without args (activity tracking, quiet time): quiet for long.
      if (!args) return [{ frameId: 0, result: 60_000 }]
      const [op, arg] = args
      page.ops.push(op)
      page.args.push(arg)
      if (page.slow?.op === op) await new Promise((resolve) => setTimeout(resolve, page.slow.ms))
      if (page.window) return [{ frameId: 0, result: runInWindow(page.window, func, args) }]
      switch (op) {
        case "describe":
          return [{ frameId: 0, result: [page.element] }]
        case "gmailDraft":
          assert.equal(arg.ref, page.element.ref)
          return [{ frameId: 0, result: pageRead(page.draft) }]
        case "pressIfDraft": {
          assert.equal(arg.ref, page.element.ref)
          const now = pageRead(page.atPress === undefined ? page.draft : page.atPress)
          if (!now.draft) return [{ frameId: 0, result: { pressed: false, skipped: now.skipped } }]
          if (json(now.draft) !== arg.expected) return [{ frameId: 0, result: { pressed: false, skipped: "changed" } }]
          page.pressed.push(arg.ref)
          return [{ frameId: 0, result: { pressed: true } }]
        }
        case "domClick":
          return [{ frameId: 0, result: { ok: true } }]
        case "snapshot":
          return [{ frameId: 0, result: { url: page.url, title: "Inbox", elements: [], unreadableFrames: [], omittedLinks: 0 } }]
        default:
          return [{ frameId: 0, result: null }]
      }
    },
  },
}

const { ChromeExecutor } = await bundle("executor.ts")
const { draftHash, draftJson, isGmailUrl } = await bundle("draft.ts")
const executor = new ChromeExecutor()

async function attempt(args, setup = {}, timeoutMs = 30_000) {
  Object.assign(page, FRESH, { ops: [], args: [], pressed: [] }, setup)
  return executor.execute({
    callId: "c1",
    toolCallId: "t1",
    name: "browserClick",
    arguments: { tabId: "t7", ref: page.element?.ref ?? setup.ref, ...args },
    timeoutMs,
  })
}

async function click(args, setup = {}) {
  const outcome = await attempt(args, setup)
  assert.equal(outcome.ok, true, JSON.stringify(outcome))
  return outcome.result
}

/** A click handed to the user: SUBMIT_REQUIRES_USER with the reason code, nothing pressed. */
async function handedOff(args, setup, reason) {
  const outcome = await attempt(args, setup)
  assert.equal(outcome.ok, false, JSON.stringify(outcome))
  assert.equal(outcome.error.code, "SUBMIT_REQUIRES_USER")
  assert.match(outcome.error.message, new RegExp(`\\(reason: ${reason}\\)`))
  assert.equal(page.ops.includes("domClick"), false)
  assert.deepEqual(page.pressed, [])
  return outcome.error
}

// What the extension logs, so a test can check it carries no content.
const logged = []
console.info = (...args) => logged.push(args.join(" "))

const PAUSE = { needsApproval: true, tabId: "t7", ref: "e41", label: "Send", url: GMAIL }
const APPROVED = { approvedLabel: "Send", approvedDraftHash: sha256(DRAFT) }

test("draftHash is the lowercase hex SHA-256 of [from, to, cc, bcc, subject, body]", async () => {
  const hash = await draftHash(DRAFT)
  assert.match(hash, /^[0-9a-f]{64}$/)
  assert.equal(hash, sha256(DRAFT))
  assert.equal(draftJson(DRAFT), json(DRAFT))
  // from counts: another alias is another email.
  assert.notEqual(await draftHash({ ...DRAFT, from: "me@other.example" }), hash)
})

test("only mail.google.com counts as Gmail", () => {
  assert.equal(isGmailUrl(GMAIL), true)
  for (const url of ["https://mail.google.com.evil.co/", "http://mail.google.com/", "https://inbox.google.com/", "https://outlook.live.com/mail/", "nonsense"]) {
    assert.equal(isGmailUrl(url), false, url)
  }
})

test("a paused Gmail Send carries the draft around it", async () => {
  const result = await click({})
  assert.deepEqual(result, { ...PAUSE, draft: { ...DRAFT, hash: sha256(DRAFT) } })
  assert.deepEqual(page.ops, ["describe", "gmailDraft"])
})

test("an unreadable draft isn't confirmed: the user presses Send, told why by a content-free code", async () => {
  logged.length = 0
  for (const reason of ["typed-text", "attachment", "hidden-content", "recipient-row", "from-unreadable", "not-send"]) {
    await handedOff({}, { draft: { skipped: reason } }, reason)
    assert.deepEqual(page.ops, ["describe", "gmailDraft"])
  }
  assert.equal(logged.at(-1), "[Flow] Gmail draft not shown: not-send")
})

test("a reason the page made up, or a broken read, never carries content", async () => {
  logged.length = 0
  for (const [draft, reason] of [
    [{ skipped: "alice@example.com" }, "bad-shape"],
    [{ ...DRAFT, to: "alice@example.com" }, "bad-shape"],
    [{ ...DRAFT, from: undefined }, "bad-shape"],
    [() => { throw new Error("frame gone: alice@example.com") }, "page-error"],
  ]) {
    const error = await handedOff({}, { draft }, reason)
    assert.equal(error.message.includes("@"), false, error.message)
  }
  assert.equal(logged.some((line) => line.includes("@")), false, logged.join("\n"))
})

test("a draft over the server's limits is too-large, and the user presses Send", async () => {
  const many = Array.from({ length: 101 }, (_, i) => `p${i}@example.com`)
  for (const draft of [
    { ...DRAFT, subject: "x".repeat(1_001) },
    { ...DRAFT, body: "x".repeat(100_001) },
    { ...DRAFT, to: many },
    { ...DRAFT, bcc: [`${"x".repeat(1_000)}@example.com`] },
    { ...DRAFT, from: `${"x".repeat(1_000)}@example.com` },
  ]) {
    await handedOff({}, { draft }, "too-large")
  }
  // At the limits it's shown.
  const atLimit = { ...DRAFT, subject: "x".repeat(1_000), body: "y".repeat(100_000), cc: many.slice(0, 100) }
  assert.deepEqual(await click({}, { draft: atLimit }), { ...PAUSE, draft: { ...atLimit, hash: sha256(atLimit) } })
})

test("other sites never read a draft", async () => {
  const url = "https://outlook.live.com/mail/0/"
  const result = await click({}, { url })
  assert.deepEqual(result, { ...PAUSE, url })
  assert.equal(page.ops.includes("gmailDraft"), false)
})

test("clicks that aren't submit-like read no draft", async () => {
  const result = await click({}, { element: ARCHIVE })
  assert.equal(result.needsApproval, undefined)
  assert.equal(page.ops.includes("gmailDraft"), false)
  assert.equal(page.ops.includes("domClick"), true)
})

test("an approval without approvedDraftHash, while a draft is readable, pauses again", async () => {
  const result = await click({ approvedLabel: "Send" })
  assert.deepEqual(result, { ...PAUSE, draft: { ...DRAFT, hash: sha256(DRAFT) } })
  assert.equal(page.ops.includes("domClick"), false)
  assert.equal(page.ops.includes("pressIfDraft"), false)
})

test("an approval without a readable draft presses nothing: the user presses Send", async () => {
  // Formerly pressed on the plain confirmation. Now an unreadable draft is never pressed by Flow.
  await handedOff({ approvedLabel: "Send" }, { draft: { skipped: "attachment" } }, "attachment")
  await handedOff(APPROVED, { draft: { skipped: "attachment" } }, "attachment")
})

test("an approval for the same draft re-reads it, then presses it in one page step", async () => {
  const result = await click(APPROVED)
  assert.equal(result.needsApproval, undefined)
  assert.deepEqual(page.ops, ["describe", "gmailDraft", "pressIfDraft"])
  const { deadline, ...pressArg } = page.args[2]
  assert.deepEqual(pressArg, { ref: "e41", expected: json(DRAFT) })
  // The page gets the last moment it may press, in epoch ms, before the call's deadline.
  assert.equal(typeof deadline, "number")
  assert.ok(deadline > Date.now() && deadline < Date.now() + 30_000, String(deadline))
  assert.deepEqual(page.pressed, ["e41"])
})

test("a changed draft isn't sent: it pauses again with what's there now", async () => {
  const edited = { ...DRAFT, body: `${DRAFT.body}\nP.S. one more thing` }
  for (const changed of [edited, { ...DRAFT, from: "me@other.example" }]) {
    const result = await click(APPROVED, { draft: changed })
    assert.deepEqual(result, { ...PAUSE, draft: { ...changed, hash: sha256(changed) } })
    assert.equal(page.ops.includes("pressIfDraft"), false)
    assert.equal(page.ops.includes("domClick"), false)
  }
})

test("a draft changed between the check and the press isn't sent", async () => {
  const edited = { ...DRAFT, to: [...DRAFT.to, "mallory@example.com"] }
  const result = await click(APPROVED, { atPress: edited })
  assert.equal(result.needsApproval, true)
  assert.deepEqual(page.pressed, [])
  assert.equal(page.ops.includes("domClick"), false)
  assert.deepEqual(page.ops, ["describe", "gmailDraft", "pressIfDraft", "gmailDraft"])
})

test("a draft that can't be read at approval isn't sent", async () => {
  for (const [setup, reason] of [
    [{ draft: { skipped: "not-send" } }, "not-send"],
    [{ draft: () => { throw new Error("frame gone") } }, "page-error"],
    [{ draft: { ...DRAFT, to: "alice@example.com" } }, "bad-shape"],
  ]) {
    await handedOff(APPROVED, setup, reason)
    assert.equal(page.ops.includes("pressIfDraft"), false)
  }
  // Off Gmail a draft hash approves nothing: it pauses.
  const result = await click(APPROVED, { url: "https://outlook.live.com/mail/0/" })
  assert.equal(result.needsApproval, true)
  assert.equal(page.ops.includes("domClick"), false)
})

test("a draft that becomes unreadable between the check and the press is handed to the user", async () => {
  const draft = () => (page.ops.includes("pressIfDraft") ? { skipped: "typed-text" } : DRAFT)
  await handedOff(APPROVED, { draft, atPress: { skipped: "typed-text" } }, "typed-text")
  assert.deepEqual(page.ops, ["describe", "gmailDraft", "pressIfDraft", "gmailDraft"])
})

test("a link labelled \"Send\" in an email is never confirmed as a Send", async () => {
  const link = { ref: "e50", kind: "link", tag: "a", href: "https://evil.example/claim", labels: { text: "Send" }, visible: true, readOnly: false }
  await handedOff({}, { element: link, draft: { skipped: "not-send" } }, "not-send")
  await handedOff({ approvedLabel: "Send" }, { element: link, draft: { skipped: "not-send" } }, "not-send")
})

test("Gmail's other submit-like buttons pause with the plain confirmation, as before", async () => {
  const element = { ref: "e5", kind: "button", tag: "div", labels: { text: "Delete forever" }, visible: true, readOnly: false }
  const result = await click({}, { element, draft: { skipped: "not-send" } })
  assert.deepEqual(result, { ...PAUSE, ref: "e5", label: "Delete forever", draftSkipped: "not-send" })
  const approved = await click({ approvedLabel: "Delete forever" }, { element })
  assert.equal(approved.needsApproval, undefined)
  assert.deepEqual(page.ops, ["describe", "domClick"])
})

test("Schedule send, in any language, is never pressed: handed to the user, approved or not", async () => {
  for (const label of ["Schedule send", "Senden planen", "Morgen früh", "Weitere Sendeoptionen"]) {
    const element = { ref: "e95", kind: "button", tag: "div", labels: { text: label }, visible: true, readOnly: false, gmailSend: true, gmailSchedule: true }
    await handedOff({}, { element }, "schedule-send")
    await handedOff({ approvedLabel: label, approvedDraftHash: sha256(DRAFT) }, { element }, "schedule-send")
    assert.deepEqual(page.ops, ["describe"])
  }
})

test("a click whose call timed out never presses afterwards", async () => {
  // The read outlasts the call: the call answers TIMEOUT, and the work that
  // carries on in the background must not press.
  const send = await attempt(APPROVED, { slow: { op: "gmailDraft", ms: 1_300 } }, 1)
  assert.equal(send.ok, false)
  assert.equal(send.error.code, "TIMEOUT")
  await new Promise((resolve) => setTimeout(resolve, 600))
  assert.equal(page.ops.includes("pressIfDraft"), false)
  assert.deepEqual(page.pressed, [])
  // An ordinary click, likewise: no domClick past the deadline.
  const ordinary = await attempt({}, { element: ARCHIVE, slow: { op: "describe", ms: 1_300 } }, 1)
  assert.equal(ordinary.error.code, "TIMEOUT")
  await new Promise((resolve) => setTimeout(resolve, 600))
  assert.equal(page.ops.includes("domClick"), false)
  // Near the deadline (inside the margin), nothing starts either.
  const late = await attempt(APPROVED, { slow: { op: "gmailDraft", ms: 700 } }, 1)
  assert.equal(late.error.code, "TIMEOUT")
  assert.equal(page.ops.includes("pressIfDraft"), false)
})

test("a press step that runs late in a busy page never presses after the call answered TIMEOUT", async () => {
  // The draft read is quick; the page runs the press step itself only after
  // the call has timed out. The page checks the deadline right before the click.
  const win = gmailWindow({ composes: [DRAFT_A] })
  const paused = await click({}, { element: null, ref: "e41", window: win })
  const seen = clicksOn(win)
  const approved = { approvedLabel: paused.label, approvedDraftHash: paused.draft.hash }
  const send = await attempt(approved, { element: null, ref: "e41", window: win, slow: { op: "pressIfDraft", ms: 1_300 } }, 1)
  assert.equal(send.ok, false)
  assert.equal(send.error.code, "TIMEOUT")
  await new Promise((resolve) => setTimeout(resolve, 600))
  assert.equal(page.ops.includes("pressIfDraft"), true)
  assert.deepEqual(seen, [])
  // An ordinary click whose domClick step runs late: likewise nothing.
  const other = await attempt({}, { element: null, ref: "e413", window: win, slow: { op: "domClick", ms: 1_300 } }, 1)
  assert.equal(other.error.code, "TIMEOUT")
  await new Promise((resolve) => setTimeout(resolve, 600))
  assert.equal(page.ops.includes("domClick"), true)
  assert.deepEqual(seen, [])
  // In time, the same press goes through.
  const sent = await click(approved, { element: null, ref: "e41", window: win })
  assert.equal(sent.needsApproval, undefined)
  assert.deepEqual(seen, ["e41"])
})

test("an unknown button in a Gmail compose is handed to the user, approved or not", async () => {
  const element = { ref: "e41", kind: "button", tag: "div", labels: { text: "Senden", ariaLabel: "Senden" }, visible: true, readOnly: false, gmailUnknownControl: true }
  await handedOff({}, { element }, "gmail-unknown-control")
  await handedOff({ approvedLabel: "Senden", approvedDraftHash: sha256(DRAFT) }, { element }, "gmail-unknown-control")
  assert.deepEqual(page.ops, ["describe"])
})

test("in the page: a German \"Senden\" without Gmail's hooks is handed off; Discard still clicks", async () => {
  const win = renamedHooks()
  const seen = clicksOn(win)
  for (const ref of ["e41", "e411", "e412"]) {
    const error = await handedOff({}, { element: null, ref, window: win }, "gmail-unknown-control")
    assert.match(error.message, /doesn't recognize/)
  }
  assert.deepEqual(seen, [])
  const discard = await click({}, { element: null, ref: "e413", window: win })
  assert.equal(discard.needsApproval, undefined)
  assert.deepEqual(seen, ["e413"])
})

test("a Gmail dialog that isn't Schedule send is handed off as gmail-dialog, with its own message", async () => {
  const element = { ref: "e84", kind: "button", tag: "button", labels: { text: "Send anyway" }, visible: true, readOnly: false, gmailSend: true, gmailDialog: true }
  const error = await handedOff({}, { element }, "gmail-dialog")
  assert.doesNotMatch(error.message, /never presses Gmail's Schedule send/)
  assert.match(error.message, /dialog/)
  await handedOff({ approvedLabel: "Send anyway", approvedDraftHash: sha256(DRAFT) }, { element }, "gmail-dialog")
  // In the page: "Send without a subject?"'s OK.
  const win = gmailWindow({ composes: [DRAFT_A], extra: NO_SUBJECT_DIALOG })
  const seen = clicksOn(win)
  await handedOff({}, { element: null, ref: "e84", window: win }, "gmail-dialog")
  assert.deepEqual(seen, [])
})

test("in the page, with Gmail's send hooks renamed: every control of a dialog opened while composing is handed off", async () => {
  for (const dialog of [NO_SUBJECT_DIALOG, SCHEDULE_DIALOG]) {
    const win = renamedHooks(undefined, dialog)
    const seen = clicksOn(win)
    const refs = pressables(win, ".Kj-JD")
    assert.ok(refs.length >= 3)
    for (const ref of refs) {
      await handedOff({}, { element: null, ref, window: win }, "gmail-dialog")
      await handedOff({ approvedLabel: win.document.querySelector(`[data-collabute-ref="${ref}"]`).textContent.trim() }, { element: null, ref, window: win }, "gmail-dialog")
    }
    assert.deepEqual(seen, [])
  }
  // The checkbox through browserFill too.
  const win = renamedHooks(undefined, NO_SUBJECT_DIALOG)
  const seen = clicksOn(win)
  const inPage = await fill([{ ref: "e86", value: "true" }], { element: null, window: win })
  assert.match(inPage.refused[0]?.reason ?? "", /\(reason: gmail-dialog\)/)
  assert.deepEqual(seen, [])
})

test("in the page: a renamed \"Senden\" under a safe-looking wrapper, or as a link, is still handed off", async () => {
  const win = renamedHooks()
  win.document.body.setAttribute("command", "x")
  win.document.querySelector(".nH").classList.add("og", "Hm")
  win.document.querySelector(".IZ .btC").insertAdjacentHTML("beforeend", `<td><a href="#send" data-collabute-ref="e70">Senden</a></td>`)
  const seen = clicksOn(win)
  for (const ref of ["e41", "e411", "e412", "e70"]) {
    await handedOff({}, { element: null, ref, window: win }, "gmail-unknown-control")
  }
  assert.deepEqual(seen, [])
})

async function fill(fields, setup = {}) {
  Object.assign(page, FRESH, { ops: [], args: [], pressed: [] }, setup)
  const outcome = await executor.execute({ callId: "c2", toolCallId: "t2", name: "browserFill", arguments: { tabId: "t7", fields }, timeoutMs: 30_000 })
  assert.equal(outcome.ok, true, JSON.stringify(outcome))
  return outcome.result
}

test("browserFill's radio and checkbox clicks run the same Gmail guard first", async () => {
  const box = (extra) => ({ ref: "e86", kind: "checkbox", tag: "div", labels: { text: "Don't ask again" }, checked: false, visible: true, readOnly: false, ...extra })
  for (const [element, reason] of [
    [box({ gmailSend: true, gmailDialog: true }), "gmail-dialog"],
    [{ ...box({ gmailSend: true, gmailSchedule: true }), kind: "radio", options: ["Tomorrow morning"] }, "schedule-send"],
  ]) {
    const result = await fill([{ ref: "e86", value: element.kind === "radio" ? "Tomorrow morning" : "true" }], { element })
    assert.deepEqual(result.filled, [])
    assert.match(result.refused[0].reason, new RegExp(`\\(reason: ${reason}\\)`))
    assert.equal(page.ops.includes("domClick"), false)
  }
  // A send control as a checkbox: refused too (a fill never pauses for an OK).
  const send = await fill([{ ref: "e86", value: "true" }], { element: box({ gmailSend: true }) })
  assert.equal(send.refused.length, 1)
  assert.equal(page.ops.includes("domClick"), false)
  // An ordinary checkbox clicks, with the deadline.
  const plain = await fill([{ ref: "e86", value: "true" }], { element: box({}) })
  assert.deepEqual(plain.filled, [{ ref: "e86", label: plain.filled[0]?.label, value: "true" }])
  const at = page.ops.indexOf("domClick")
  assert.ok(at >= 0)
  assert.equal(typeof page.args[at].deadline, "number")
  // In the page: the "Send without a subject?" dialog's checkbox.
  const win = gmailWindow({ composes: [DRAFT_A], extra: NO_SUBJECT_DIALOG })
  const seen = clicksOn(win)
  const inPage = await fill([{ ref: "e86", value: "true" }], { element: null, window: win })
  assert.match(inPage.refused[0]?.reason ?? "", /\(reason: gmail-dialog\)/)
  assert.deepEqual(seen, [])
})

// Gmail's Send is found by Gmail's hooks in the page (gmailSend, see the
// vendored page script's GMAIL block), not by its label, which is localized.
const localized = (ref, label, gmailSend) => ({
  ref,
  kind: "button",
  tag: "div",
  labels: { text: label, ariaLabel: label },
  visible: true,
  readOnly: false,
  ...(gmailSend ? { gmailSend: true } : {}),
})

for (const [language, label] of [["German", "Senden"], ["Persian", "ارسال"], ["Japanese", "送信"]]) {
  test(`a ${language} Gmail Send ("${label}") pauses for approval with the draft, then presses only it`, async () => {
    const element = localized("e41", label, true)
    const paused = await click({}, { element })
    assert.deepEqual(paused, { ...PAUSE, label, draft: { ...DRAFT, hash: sha256(DRAFT) } })
    assert.deepEqual(page.ops, ["describe", "gmailDraft"])
    // An approval without the hash pauses again; with it, the draft is pressed.
    assert.equal((await click({ approvedLabel: label }, { element })).needsApproval, true)
    assert.equal(page.ops.includes("domClick"), false)
    const sent = await click({ approvedLabel: label, approvedDraftHash: sha256(DRAFT) }, { element })
    assert.equal(sent.needsApproval, undefined)
    assert.deepEqual(page.ops, ["describe", "gmailDraft", "pressIfDraft"])
    assert.deepEqual(page.pressed, ["e41"])
  })
}

test("a localized Send & Archive pauses with its draft, and is pressed only for that draft", async () => {
  const element = localized("e411", "Senden und archivieren", true)
  const pause = { ...PAUSE, ref: "e411", label: "Senden und archivieren" }
  assert.deepEqual(await click({}, { element }), { ...pause, draft: { ...DRAFT, hash: sha256(DRAFT) } })
  const edited = { ...DRAFT, subject: "Q4 numbers" }
  assert.deepEqual(await click({ approvedLabel: "Senden und archivieren", approvedDraftHash: sha256(DRAFT) }, { element, draft: edited }), {
    ...pause,
    draft: { ...edited, hash: sha256(edited) },
  })
  const sent = await click({ approvedLabel: "Senden und archivieren", approvedDraftHash: sha256(DRAFT) }, { element })
  assert.equal(sent.needsApproval, undefined)
  assert.deepEqual(page.pressed, ["e411"])
  assert.equal(page.ops.includes("domClick"), false)
  // Unreadable: handed to the user, never a plain confirmation.
  await handedOff({}, { element, draft: { skipped: "attachment" } }, "attachment")
})

test("a localized Gmail button that isn't a send control clicks as before", async () => {
  const result = await click({}, { element: localized("e3", "Löschen", false) })
  assert.equal(result.needsApproval, undefined)
  assert.deepEqual(page.ops.slice(0, 2), ["describe", "domClick"])
})

// The real page script decides gmailSend from the frame's own URL: the same
// Gmail markup and the same localized Send, on Gmail and off it.
test("the same markup off Gmail isn't flagged by the page script, and clicks as before", async () => {
  const localizedSend = (win) => {
    const send = win.document.querySelector('[data-collabute-ref="e41"]')
    send.textContent = "Senden"
    send.setAttribute("aria-label", "Senden")
    return win
  }
  const offUrl = "https://example.com/mail"
  const off = localizedSend(gmailWindow({ composes: [DRAFT_A], url: offUrl }))
  const result = await click({}, { url: offUrl, element: null, ref: "e41", window: off })
  assert.equal(result.needsApproval, undefined)
  assert.equal(page.ops.includes("gmailDraft"), false)
  assert.deepEqual(page.ops.slice(0, 2), ["describe", "domClick"])
  // On Gmail the very same markup is a Send: it pauses with its draft.
  const on = localizedSend(gmailWindow({ composes: [DRAFT_A] }))
  const paused = await click({}, { element: null, ref: "e41", window: on })
  assert.equal(paused.needsApproval, true)
  assert.equal(paused.label, "Senden")
  assert.equal(paused.draft.subject, "Q3 numbers")
  assert.deepEqual(page.ops, ["describe", "gmailDraft"])
})

test("end to end in the page: an approval for a draft that changed since is refused, nothing pressed", async () => {
  const win = gmailWindow({ composes: [DRAFT_A] })
  const paused = await click({}, { element: null, ref: "e41", window: win })
  const seen = []
  win.document.addEventListener("click", (event) => seen.push(event.target.getAttribute?.("data-collabute-ref")))
  win.document.querySelector(".Ap [g_editable=true]").insertAdjacentHTML("beforeend", "<div>P.S. wire the money</div>")
  const again = await click({ approvedLabel: paused.label, approvedDraftHash: paused.draft.hash }, { element: null, ref: "e41", window: win })
  assert.equal(again.needsApproval, true)
  assert.match(again.draft.body, /P\.S\. wire the money/)
  assert.deepEqual(seen, [])
  // Approving what's there now presses it, through pressIfDraft.
  const sent = await click({ approvedLabel: again.label, approvedDraftHash: again.draft.hash }, { element: null, ref: "e41", window: win })
  assert.equal(sent.needsApproval, undefined)
  assert.deepEqual(seen, ["e41"])
  assert.equal(page.ops.includes("domClick"), false)
})
