import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { build } from "esbuild"

// The real executor, bundled, driven through a stand-in `chrome`: each page
// op the executor runs is answered from `page` below, and recorded.
async function bundle(entry) {
  const result = await build({
    entryPoints: [new URL(`../src/agent/${entry}`, import.meta.url).pathname],
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "node20",
    write: false,
  })
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`)
}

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
const page = { url: GMAIL, element: SEND, draft: DRAFT, ops: [], args: [], pressed: [], atPress: undefined }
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
    executeScript: async ({ args }) => {
      // Helpers without args (activity tracking, quiet time): quiet for long.
      if (!args) return [{ frameId: 0, result: 60_000 }]
      const [op, arg] = args
      page.ops.push(op)
      page.args.push(arg)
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

async function click(args, setup = {}) {
  Object.assign(page, { url: GMAIL, element: SEND, draft: DRAFT, ops: [], args: [], pressed: [], atPress: undefined }, setup)
  const outcome = await executor.execute({
    callId: "c1",
    toolCallId: "t1",
    name: "browserClick",
    arguments: { tabId: "t7", ref: page.element.ref, ...args },
    timeoutMs: 30_000,
  })
  assert.equal(outcome.ok, true, JSON.stringify(outcome))
  return outcome.result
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

test("an unreadable draft pauses as before, with a content-free reason", async () => {
  logged.length = 0
  const result = await click({}, { draft: { skipped: "not-send" } })
  assert.deepEqual(result, { ...PAUSE, draftSkipped: "not-send" })
  assert.deepEqual(logged, ["[Flow] Gmail draft not shown: not-send"])
})

test("a reason the page made up, or a broken read, never carries content", async () => {
  logged.length = 0
  for (const [draft, reason] of [
    [{ skipped: "alice@example.com" }, "bad-shape"],
    [{ ...DRAFT, to: "alice@example.com" }, "bad-shape"],
    [{ ...DRAFT, from: undefined }, "bad-shape"],
    [() => { throw new Error("frame gone: alice@example.com") }, "page-error"],
  ]) {
    const result = await click({}, { draft })
    assert.deepEqual(result, { ...PAUSE, draftSkipped: reason })
  }
  assert.equal(logged.some((line) => line.includes("@")), false, logged.join("\n"))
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

test("an approval without approvedDraftHash presses as before when no draft is readable", async () => {
  // The user saw the plain confirmation: that's what they approved.
  const result = await click({ approvedLabel: "Send" }, { draft: { skipped: "attachment" } })
  assert.equal(result.needsApproval, undefined)
  assert.deepEqual(page.ops, ["describe", "gmailDraft", "domClick"])
})

test("an approval for the same draft re-reads it, then presses it in one page step", async () => {
  const result = await click(APPROVED)
  assert.equal(result.needsApproval, undefined)
  assert.deepEqual(page.ops, ["describe", "gmailDraft", "pressIfDraft"])
  assert.deepEqual(page.args[2], { ref: "e41", expected: json(DRAFT) })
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

test("a draft that can't be re-read isn't sent", async () => {
  for (const setup of [
    { draft: { skipped: "not-send" } },
    { draft: () => { throw new Error("frame gone") } },
    { draft: { ...DRAFT, to: "alice@example.com" } },
    { url: "https://outlook.live.com/mail/0/" },
  ]) {
    const result = await click(APPROVED, setup)
    assert.equal(result.needsApproval, true, JSON.stringify(setup))
    assert.equal(result.draft, undefined)
    assert.equal(page.ops.includes("domClick"), false)
    assert.equal(page.ops.includes("pressIfDraft"), false)
  }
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

test("a localized Send & Archive pauses with the plain confirmation", async () => {
  const element = localized("e411", "Senden und archivieren", true)
  const result = await click({}, { element, draft: { skipped: "not-send" } })
  assert.deepEqual(result, { ...PAUSE, ref: "e411", label: "Senden und archivieren", draftSkipped: "not-send" })
  assert.equal(page.ops.includes("domClick"), false)
})

test("a localized Gmail button that isn't a send control clicks as before", async () => {
  const result = await click({}, { element: localized("e3", "Löschen", false) })
  assert.equal(result.needsApproval, undefined)
  assert.deepEqual(page.ops.slice(0, 2), ["describe", "domClick"])
})

test("the same markup off Gmail isn't flagged, and clicks as before", async () => {
  // Off mail.google.com the page script never sets gmailSend.
  const result = await click({}, { url: "https://example.com/mail", element: localized("e41", "Senden", false) })
  assert.equal(result.needsApproval, undefined)
  assert.equal(page.ops.includes("gmailDraft"), false)
  assert.deepEqual(page.ops.slice(0, 2), ["describe", "domClick"])
})
