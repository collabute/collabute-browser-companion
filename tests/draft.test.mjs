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
  to: ["Alice Example <alice@example.com>", "bob@example.org"],
  cc: ["Carol <carol@example.net>"],
  bcc: [],
  subject: "Q3 numbers",
  body: "Hi Alice,\n\nThe numbers are here.\nThanks,\nMe",
}
const sha256 = (d) => createHash("sha256").update(JSON.stringify([d.to, d.cc, d.bcc, d.subject, d.body])).digest("hex")

const page = { url: GMAIL, element: SEND, draft: DRAFT, ops: [] }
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
      switch (op) {
        case "describe":
          return [{ frameId: 0, result: [page.element] }]
        case "gmailDraft":
          assert.equal(arg.ref, page.element.ref)
          return [{ frameId: 0, result: typeof page.draft === "function" ? page.draft() : page.draft }]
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
const { draftHash, isGmailUrl } = await bundle("draft.ts")
const executor = new ChromeExecutor()

async function click(args, setup = {}) {
  Object.assign(page, { url: GMAIL, element: SEND, draft: DRAFT, ops: [] }, setup)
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

test("draftHash is the lowercase hex SHA-256 of [to, cc, bcc, subject, body]", async () => {
  const hash = await draftHash(DRAFT)
  assert.match(hash, /^[0-9a-f]{64}$/)
  assert.equal(hash, sha256(DRAFT))
})

test("only mail.google.com counts as Gmail", () => {
  assert.equal(isGmailUrl(GMAIL), true)
  for (const url of ["https://mail.google.com.evil.co/", "http://mail.google.com/", "https://inbox.google.com/", "https://outlook.live.com/mail/", "nonsense"]) {
    assert.equal(isGmailUrl(url), false, url)
  }
})

test("a paused Gmail Send carries the draft around it", async () => {
  const result = await click({})
  assert.deepEqual(result, {
    needsApproval: true,
    tabId: "t7",
    ref: "e41",
    label: "Send",
    url: GMAIL,
    draft: { ...DRAFT, hash: sha256(DRAFT) },
  })
  assert.deepEqual(page.ops, ["describe", "gmailDraft"])
})

test("an unreadable draft pauses exactly as before", async () => {
  const result = await click({}, { draft: null })
  assert.deepEqual(result, { needsApproval: true, tabId: "t7", ref: "e41", label: "Send", url: GMAIL })
})

test("other sites never read a draft", async () => {
  const url = "https://outlook.live.com/mail/0/"
  const result = await click({}, { url })
  assert.deepEqual(result, { needsApproval: true, tabId: "t7", ref: "e41", label: "Send", url })
  assert.equal(page.ops.includes("gmailDraft"), false)
})

test("clicks that aren't submit-like read no draft", async () => {
  const result = await click({}, { element: ARCHIVE })
  assert.equal(result.needsApproval, undefined)
  assert.equal(page.ops.includes("gmailDraft"), false)
  assert.equal(page.ops.includes("domClick"), true)
})

test("an approval without approvedDraftHash presses as before", async () => {
  const result = await click({ approvedLabel: "Send" })
  assert.equal(result.needsApproval, undefined)
  assert.deepEqual(page.ops, ["describe", "domClick"])
})

test("an approval for the same draft re-reads it, then presses", async () => {
  const result = await click({ approvedLabel: "Send", approvedDraftHash: sha256(DRAFT) })
  assert.equal(result.needsApproval, undefined)
  assert.deepEqual(page.ops, ["describe", "gmailDraft", "domClick"])
})

test("a changed draft isn't sent: it pauses again with what's there now", async () => {
  const edited = { ...DRAFT, body: `${DRAFT.body}\nP.S. one more thing` }
  const result = await click({ approvedLabel: "Send", approvedDraftHash: sha256(DRAFT) }, { draft: edited })
  assert.deepEqual(result, {
    needsApproval: true,
    tabId: "t7",
    ref: "e41",
    label: "Send",
    url: GMAIL,
    draft: { ...edited, hash: sha256(edited) },
  })
  assert.equal(page.ops.includes("domClick"), false)
})

test("a draft that can't be re-read isn't sent", async () => {
  for (const setup of [
    { draft: null },
    { draft: () => { throw new Error("frame gone") } },
    { draft: { ...DRAFT, to: "alice@example.com" } },
    { url: "https://outlook.live.com/mail/0/" },
  ]) {
    const result = await click({ approvedLabel: "Send", approvedDraftHash: sha256(DRAFT) }, setup)
    assert.equal(result.needsApproval, true, JSON.stringify(setup))
    assert.equal(result.draft, undefined)
    assert.equal(page.ops.includes("domClick"), false)
  }
})
