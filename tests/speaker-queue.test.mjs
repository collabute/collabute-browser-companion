import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { transform } from "esbuild"

async function queueModule() {
  const source = await readFile(new URL("../src/speaker-queue.ts", import.meta.url), "utf8")
  const { code } = await transform(source, {
    loader: "ts",
    format: "esm",
    target: "node20",
  })
  return import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`)
}

const OBSERVATION_SESSION_ID = "748c9a9e-b6c7-4e0c-b50d-a1565420f601"

const event = (eventId, meetingUrl) => ({
  meetingUrl,
  observationSessionId: OBSERVATION_SESSION_ID,
  observation: {
    eventId,
    sequence: 1,
    type: "MEETING_ENDED",
    observedAt: 1_750_000_000_000,
  },
  queuedAt: 1_750_000_000_000,
})

test("speaker batches preserve other meetings and remove only accepted events", async () => {
  const { prepareSpeakerObservationBatch, removeSpeakerObservationBatch } = await queueModule()
  const first = "https://meet.google.com/abc-defg-hij"
  const second = "https://meet.google.com/xyz-abcd-efg"
  const queue = [
    event("58f381b4-f0f3-4e14-aa1b-d00a7e2bba89", first),
    event("7d02e9a9-3ab0-4c62-b00b-d11884caf850", second),
  ]
  const batch = prepareSpeakerObservationBatch(
    queue,
    { [OBSERVATION_SESSION_ID]: "capture-1" },
    20,
  )

  assert.equal(batch?.endsMeeting, true)
  assert.deepEqual(batch?.body, {
    meetingUrl: first,
    observationSessionId: OBSERVATION_SESSION_ID,
    detectorVersion: "meet-v2",
    captureId: "capture-1",
    batchId: "58f381b4-f0f3-4e14-aa1b-d00a7e2bba89",
    events: [queue[0].observation],
  })
  assert.deepEqual(removeSpeakerObservationBatch(queue, batch), [queue[1]])
})

test("the first observation flushes immediately so desktop can claim the session", async () => {
  const { shouldFlushSpeakerObservationsImmediately } = await queueModule()
  const participantEvent = {
    type: "PARTICIPANTS_SEEN",
    sequence: 1,
  }

  assert.equal(
    shouldFlushSpeakerObservationsImmediately({
      queueLength: 1,
      maximumEvents: 20,
      observation: participantEvent,
    }),
    true,
  )
  assert.equal(
    shouldFlushSpeakerObservationsImmediately({
      queueLength: 2,
      maximumEvents: 20,
      observation: { ...participantEvent, sequence: 2 },
    }),
    false,
  )
  assert.equal(
    shouldFlushSpeakerObservationsImmediately({
      queueLength: 2,
      maximumEvents: 20,
      observation: { type: "MEETING_ENDED", sequence: 3 },
    }),
    true,
  )
})

test("speaker response policy distinguishes auth, consent, bad batches, and retries", async () => {
  const { classifySpeakerObservationResponse } = await queueModule()

  assert.equal(classifySpeakerObservationResponse(401), "AUTH_REVOKED")
  assert.equal(classifySpeakerObservationResponse(403), "CONSENT_REVOKED")
  assert.equal(
    classifySpeakerObservationResponse(403, "BROWSER_SPEAKER_CAPTURE_MISMATCH"),
    "CAPTURE_REJECTED",
  )
  assert.equal(classifySpeakerObservationResponse(400), "DROP_BATCH")
  assert.equal(classifySpeakerObservationResponse(429), "RETRY")
  assert.equal(classifySpeakerObservationResponse(503), "RETRY")
  assert.equal(classifySpeakerObservationResponse(202), "ACCEPTED")
})
