import { DEFAULT_GATEWAY_ORIGIN, type CompanionConfig } from "./shared"
import {
  parseSpeakerObservationMessage,
  type QueuedSpeakerObservation,
  type SpeakerObservationEnvelope,
} from "./speaker-observations"
import {
  classifySpeakerObservationResponse,
  prepareSpeakerObservationBatch,
  removeSpeakerObservationBatch,
  shouldFlushSpeakerObservationsImmediately,
} from "./speaker-queue"

type Message =
  | { type: "PAIR"; code: string }
  | { type: "STATUS" }
  | {
      type: "MEETING_JOINED"
      meetingUrl: string
      observationSessionId: string
    }
  | {
      type: "SPEAKER_OBSERVATION"
      meetingUrl: string
      observationSessionId: string
      observation: unknown
    }

const QUEUE_KEY = "speakerObservationQueue"
const CAPTURES_KEY = "speakerCaptureByMeetingUrl"
const RETRY_ALARM = "speaker-observation-retry"
const UNSENT_TTL_MS = 8 * 60 * 60 * 1000
const MAX_QUEUED_EVENTS = 200
const MAX_BATCH_EVENTS = 20
let flushTimer: ReturnType<typeof setTimeout> | null = null
let flushPromise: Promise<void> | null = null
let queueMutationTail: Promise<void> = Promise.resolve()

async function config(): Promise<CompanionConfig> {
  return (await chrome.storage.local.get(["credential", "installationId", "gatewayOrigin"])) as CompanionConfig
}

function origin(value?: string) {
  return (value || DEFAULT_GATEWAY_ORIGIN).replace(/\/$/, "")
}

async function pair(code: string) {
  const current = await config()
  const response = await fetch(`${origin(current.gatewayOrigin)}/api/browser-companion/pairings/exchange`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, extensionVersion: chrome.runtime.getManifest().version }),
  })
  const data = await response.json().catch(() => ({})) as { credential?: string; installationId?: string; message?: string }
  if (!response.ok || !data.credential || !data.installationId) throw new Error(data.message || "Pairing failed. Check the code and try again.")
  await chrome.storage.local.set({ credential: data.credential, installationId: data.installationId })
  return { connected: true }
}

async function reportJoined(meetingUrl: string, observationSessionId: string) {
  const current = await config()
  if (!current.credential) return { ignored: true, reason: "not_paired" }
  const eventId = crypto.randomUUID()
  const response = await fetch(`${origin(current.gatewayOrigin)}/api/browser-companion/capture`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${current.credential}` },
    body: JSON.stringify({ meetingUrl, eventId }),
  })
  if (response.status === 401) await chrome.storage.local.remove(["credential", "installationId"])
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error((data as { message?: string }).message || "Collabute could not start the notetaker.")
  const captureId = (data as { captureId?: unknown }).captureId
  if (typeof captureId === "string" && captureId.length > 0 && captureId.length <= 200) {
    const captures = await loadCaptureMap()
    captures[observationSessionId] = captureId
    await chrome.storage.session.set({ [CAPTURES_KEY]: captures })
  }
  return data
}

async function loadQueue(): Promise<QueuedSpeakerObservation[]> {
  const stored = await chrome.storage.session.get(QUEUE_KEY)
  const value = stored[QUEUE_KEY]
  if (!Array.isArray(value)) return []
  const cutoff = Date.now() - UNSENT_TTL_MS
  return value.filter(
    (entry): entry is QueuedSpeakerObservation =>
      Boolean(entry) &&
      typeof entry === "object" &&
      typeof (entry as QueuedSpeakerObservation).queuedAt === "number" &&
      (entry as QueuedSpeakerObservation).queuedAt >= cutoff,
  )
}

async function loadCaptureMap(): Promise<Record<string, string>> {
  const stored = await chrome.storage.session.get(CAPTURES_KEY)
  const value = stored[CAPTURES_KEY]
  if (!value || typeof value !== "object" || Array.isArray(value)) return {}
  const captures: Record<string, string> = {}
  for (const [observationSessionId, captureId] of Object.entries(value)) {
    if (
      typeof captureId === "string" &&
      captureId.length > 0 &&
      captureId.length <= 200 &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
        observationSessionId,
      )
    ) {
      captures[observationSessionId] = captureId
    }
  }
  return captures
}

async function withQueueMutation<T>(operation: () => Promise<T>): Promise<T> {
  const previous = queueMutationTail
  let release = () => {}
  queueMutationTail = new Promise<void>((resolve) => {
    release = resolve
  })
  await previous
  try {
    return await operation()
  } finally {
    release()
  }
}

function scheduleFlush(delayMs = 2_000) {
  if (flushTimer !== null) clearTimeout(flushTimer)
  flushTimer = setTimeout(() => {
    flushTimer = null
    void flushSpeakerObservations()
  }, delayMs)
  void chrome.alarms.create(RETRY_ALARM, { when: Date.now() + Math.max(delayMs, 30_000) })
}

async function enqueueSpeakerObservation(envelope: SpeakerObservationEnvelope) {
  return withQueueMutation(async () => {
    const current = await config()
    if (!current.credential) return { ignored: true, reason: "not_paired" }

    const queue = await loadQueue()
    if (
      queue.some(
        (entry) =>
          entry.meetingUrl === envelope.meetingUrl &&
          entry.observation.eventId === envelope.observation.eventId,
      )
    ) {
      return { accepted: true, replayed: true }
    }
    queue.push({ ...envelope, queuedAt: Date.now() })
    const boundedQueue = queue.slice(-MAX_QUEUED_EVENTS)
    await chrome.storage.session.set({ [QUEUE_KEY]: boundedQueue })
    const flushImmediately = shouldFlushSpeakerObservationsImmediately({
      queueLength: boundedQueue.length,
      maximumEvents: MAX_BATCH_EVENTS,
      observation: envelope.observation,
    })
    scheduleFlush(flushImmediately ? 0 : 2_000)
    return { accepted: true, replayed: false }
  })
}

async function performFlush(): Promise<void> {
  const current = await config()
  if (!current.credential) {
    await chrome.storage.session.remove([QUEUE_KEY, CAPTURES_KEY])
    return
  }

  const queue = await loadQueue()
  if (queue.length === 0) {
    await chrome.storage.session.remove(QUEUE_KEY)
    return
  }
  const meetingUrl = queue[0]?.meetingUrl
  if (!meetingUrl) return
  const captures = await loadCaptureMap()
  const batch = prepareSpeakerObservationBatch(queue, captures, MAX_BATCH_EVENTS)
  if (!batch) return
  const response = await fetch(
    `${origin(current.gatewayOrigin)}/api/browser-companion/speaker-observations`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${current.credential}`,
      },
      body: JSON.stringify(batch.body),
    },
  )
  const responseBody = (await response.json().catch(() => ({}))) as {
    code?: string
  }
  const policy = classifySpeakerObservationResponse(response.status, responseBody.code)

  if (policy === "AUTH_REVOKED") {
    await chrome.storage.local.remove(["credential", "installationId"])
    await withQueueMutation(() => chrome.storage.session.remove([QUEUE_KEY, CAPTURES_KEY]))
    return
  }
  if (policy === "CONSENT_REVOKED") {
    // A current privacy disclosure or capture permission is missing. Do not
    // retain or retry participant names until the user reconnects in Collabute.
    await withQueueMutation(() => chrome.storage.session.remove(QUEUE_KEY))
    return
  }
  if (policy === "RETRY") {
    throw new Error("Speaker observations were not accepted.")
  }

  await withQueueMutation(async () => {
    const remaining = removeSpeakerObservationBatch(await loadQueue(), batch)
    if (policy === "CAPTURE_REJECTED" || batch.endsMeeting) {
      const currentCaptures = await loadCaptureMap()
      delete currentCaptures[batch.observationSessionId]
      await chrome.storage.session.set({ [CAPTURES_KEY]: currentCaptures })
    }
    if (remaining.length > 0) {
      await chrome.storage.session.set({ [QUEUE_KEY]: remaining })
      scheduleFlush(0)
    } else {
      await chrome.storage.session.remove(QUEUE_KEY)
    }
  })
}

async function flushSpeakerObservations(): Promise<void> {
  if (flushPromise) return flushPromise
  flushPromise = performFlush()
    .catch(() => scheduleFlush(30_000))
    .finally(() => {
      flushPromise = null
    })
  return flushPromise
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === RETRY_ALARM) void flushSpeakerObservations()
})

chrome.runtime.onStartup.addListener(() => {
  void flushSpeakerObservations()
})

chrome.runtime.onMessage.addListener((message: Message, _sender, sendResponse) => {
  let task: Promise<unknown>
  if (message?.type === "PAIR" && typeof message.code === "string") {
    task = pair(message.code)
  } else if (message?.type === "STATUS") {
    task = config().then((value) => ({
      connected: Boolean(value.credential),
      gatewayOrigin: origin(value.gatewayOrigin),
    }))
  } else if (
    message?.type === "MEETING_JOINED" &&
    typeof message.meetingUrl === "string" &&
    typeof message.observationSessionId === "string"
  ) {
    task = reportJoined(message.meetingUrl, message.observationSessionId)
  } else {
    const parsed = parseSpeakerObservationMessage(message)
    task = parsed
      ? enqueueSpeakerObservation(parsed)
      : Promise.reject(new Error("Invalid browser companion message."))
  }
  void task.then((data) => sendResponse({ ok: true, data })).catch((error: unknown) => sendResponse({ ok: false, error: error instanceof Error ? error.message : "Unexpected error" }))
  return true
})
