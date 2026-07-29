import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { transform } from "esbuild"

async function speakerDetectionModule() {
  const source = await readFile(new URL("../src/speaker-detection.ts", import.meta.url), "utf8")
  const { code } = await transform(source, {
    loader: "ts",
    format: "esm",
    target: "node20",
  })
  return import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`)
}

test("selectSpeakerSnapshot returns only privacy-safe remote participant names", async () => {
  const { selectSpeakerSnapshot } = await speakerDetectionModule()

  const snapshot = selectSpeakerSnapshot([
    { name: "Behrooz (You)", activeScore: 8, visible: true, isSelf: true },
    { name: " Alice  Chen ", activeScore: 5, visible: true, isSelf: false },
    { name: "Alice Chen", activeScore: 0, visible: true, isSelf: false },
    { name: "bob@example.com", activeScore: 7, visible: true, isSelf: false },
    { name: "Hidden Person", activeScore: 9, visible: false, isSelf: false },
  ])

  assert.deepEqual(snapshot, {
    activeSpeakerName: "Alice Chen",
    participantNames: ["Alice Chen"],
    participantCount: 1,
  })
  assert.equal(JSON.stringify(snapshot).includes("data-participant-id"), false)
})

test("selectSpeakerSnapshot reports no active speaker when evidence is tied", async () => {
  const { selectSpeakerSnapshot } = await speakerDetectionModule()

  const snapshot = selectSpeakerSnapshot([
    { name: "Alice", activeScore: 4, visible: true, isSelf: false },
    { name: "Bob", activeScore: 4, visible: true, isSelf: false },
  ])

  assert.equal(snapshot.activeSpeakerName, null)
  assert.deepEqual(snapshot.participantNames, ["Alice", "Bob"])
})

test("sanitizeParticipantName rejects URLs, emails, controls, and Meet placeholders", async () => {
  const { sanitizeParticipantName } = await speakerDetectionModule()

  assert.equal(sanitizeParticipantName("  Alice   Chen  "), "Alice Chen")
  assert.equal(sanitizeParticipantName("alice@example.com"), null)
  assert.equal(sanitizeParticipantName("Alice <alice@example.com>"), null)
  assert.equal(sanitizeParticipantName("Alice @ Example"), null)
  assert.equal(sanitizeParticipantName("https://example.com/alice"), null)
  assert.equal(sanitizeParticipantName("Presentation"), null)
  assert.equal(sanitizeParticipantName("Alice\u0000Chen"), null)
})

test("collectMeetSpeakerSnapshot extracts the visible active remote tile without its Meet id", async () => {
  const { collectMeetSpeakerSnapshot } = await speakerDetectionModule()
  const name = { textContent: "Alice Chen", getAttribute: () => null }
  const indicator = {
    getBoundingClientRect: () => ({ width: 6, height: 80 }),
    __style: { backgroundColor: "rgb(20, 120, 240)", borderColor: "rgba(0, 0, 0, 0)" },
  }
  const tile = {
    getAttribute: (key) => (key === "data-participant-id" ? "private-meet-id" : null),
    hasAttribute: () => false,
    matches: () => false,
    getBoundingClientRect: () => ({ width: 320, height: 180 }),
    querySelector: () => null,
    querySelectorAll: (selector) => {
      if (selector === "span.notranslate") return [name]
      if (selector === "*") return [indicator]
      return []
    },
    __style: {
      display: "block",
      visibility: "visible",
      opacity: "1",
      outlineWidth: "0",
      outlineColor: "rgba(0, 0, 0, 0)",
      borderTopWidth: "0",
      borderRightWidth: "0",
      borderBottomWidth: "0",
      borderLeftWidth: "0",
    },
  }
  const root = {
    querySelectorAll: (selector) => (selector === "[data-participant-id]" ? [tile] : []),
  }
  const previous = globalThis.getComputedStyle
  globalThis.getComputedStyle = (element) => element.__style ?? {}
  try {
    const snapshot = collectMeetSpeakerSnapshot([root])
    assert.deepEqual(snapshot, {
      activeSpeakerName: "Alice Chen",
      participantNames: ["Alice Chen"],
      participantCount: 1,
    })
    assert.equal(JSON.stringify(snapshot).includes("private-meet-id"), false)
  } finally {
    globalThis.getComputedStyle = previous
  }
})

test("collectMeetSpeakerSnapshot recognizes Meet semantic speaking state without a colored border", async () => {
  const { collectMeetSpeakerSnapshot } = await speakerDetectionModule()
  const name = { textContent: "Sadi Ghaffari", getAttribute: () => null }
  const speakingIndicator = {
    getAttribute: (key) => (key === "data-is-speaking" ? "true" : null),
    matches: (selector) => selector === '[data-is-speaking="true" i]',
    querySelector: () => null,
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ width: 12, height: 12 }),
    __style: {},
  }
  const tile = {
    getAttribute: (key) => (key === "data-participant-id" ? "private-meet-id" : null),
    hasAttribute: () => false,
    matches: () => false,
    getBoundingClientRect: () => ({ width: 320, height: 180 }),
    querySelector: (selector) =>
      selector === '[data-is-speaking="true" i]' ? speakingIndicator : null,
    querySelectorAll: (selector) => {
      if (selector === "span.notranslate") return [name]
      if (selector === "*") return [speakingIndicator]
      return []
    },
    __style: {
      display: "block",
      visibility: "visible",
      opacity: "1",
      outlineWidth: "0",
      outlineColor: "rgba(0, 0, 0, 0)",
      borderTopWidth: "0",
      borderRightWidth: "0",
      borderBottomWidth: "0",
      borderLeftWidth: "0",
      boxShadow: "none",
    },
  }
  const root = {
    querySelectorAll: (selector) => (selector === "[data-participant-id]" ? [tile] : []),
  }
  const previous = globalThis.getComputedStyle
  globalThis.getComputedStyle = (element) => element.__style ?? {}
  try {
    const snapshot = collectMeetSpeakerSnapshot([root])
    assert.equal(snapshot.activeSpeakerName, "Sadi Ghaffari")
  } finally {
    globalThis.getComputedStyle = previous
  }
})
