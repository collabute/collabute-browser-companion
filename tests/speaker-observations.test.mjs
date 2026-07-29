import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { transform } from "esbuild"

async function observationsModule() {
  const [source, detector, shared] = await Promise.all([
    readFile(new URL("../src/speaker-observations.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/speaker-detection.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/shared.ts", import.meta.url), "utf8"),
  ])
  const bundledSource = source
    .replace(
      'import { canonicalMeetUrl } from "./shared"',
      shared
        .replace("declare const __COLLABUTE_GATEWAY_ORIGIN__: string", "")
        .replace(
          "export const DEFAULT_GATEWAY_ORIGIN = __COLLABUTE_GATEWAY_ORIGIN__",
          'const DEFAULT_GATEWAY_ORIGIN = "https://api.collabute.ai"',
        )
        .replaceAll("export ", ""),
    )
    .replace(
      'import { sanitizeParticipantName } from "./speaker-detection"',
      detector.replaceAll("export ", ""),
    )
  const { code } = await transform(bundledSource, {
    loader: "ts",
    format: "esm",
    target: "node20",
  })
  return import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`)
}

test("parseSpeakerObservationMessage accepts bounded name-only observations", async () => {
  const { parseSpeakerObservationMessage } = await observationsModule()
  const parsed = parseSpeakerObservationMessage({
    type: "SPEAKER_OBSERVATION",
    meetingUrl: "https://meet.google.com/abc-defg-hij?authuser=0",
    observationSessionId: "748c9a9e-b6c7-4e0c-b50d-a1565420f601",
    observation: {
      eventId: "58f381b4-f0f3-4e14-aa1b-d00a7e2bba89",
      sequence: 2,
      type: "PARTICIPANTS_SEEN",
      observedAt: 1_750_000_000_000,
      participantNames: [" Alice ", "Alice", "Bob"],
      participantCount: 3,
    },
  })

  assert.deepEqual(parsed, {
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    observationSessionId: "748c9a9e-b6c7-4e0c-b50d-a1565420f601",
    observation: {
      eventId: "58f381b4-f0f3-4e14-aa1b-d00a7e2bba89",
      sequence: 2,
      type: "PARTICIPANTS_SEEN",
      observedAt: 1_750_000_000_000,
      participantNames: ["Alice", "Bob"],
      participantCount: 3,
    },
  })
})

test("parseSpeakerObservationMessage rejects identifiers and unsafe names", async () => {
  const { parseSpeakerObservationMessage } = await observationsModule()

  assert.equal(
    parseSpeakerObservationMessage({
      type: "SPEAKER_OBSERVATION",
      meetingUrl: "https://meet.google.com/abc-defg-hij",
      observationSessionId: "748c9a9e-b6c7-4e0c-b50d-a1565420f601",
      observation: {
        eventId: "58f381b4-f0f3-4e14-aa1b-d00a7e2bba89",
        sequence: 1,
        type: "ACTIVE_SPEAKER_CHANGED",
        observedAt: Date.now(),
        displayName: "alice@example.com",
        participantId: "meet-internal-id",
      },
    }),
    null,
  )
})
