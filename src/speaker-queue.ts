import type {
  QueuedSpeakerObservation,
  SpeakerObservation,
} from "./speaker-observations"

export interface PreparedSpeakerObservationBatch {
  meetingUrl: string
  eventIds: string[]
  body: {
    meetingUrl: string
    captureId?: string
    batchId: string
    events: SpeakerObservation[]
  }
}

export function prepareSpeakerObservationBatch(
  queue: QueuedSpeakerObservation[],
  captures: Record<string, string>,
  maximumEvents: number,
): PreparedSpeakerObservationBatch | null {
  const meetingUrl = queue[0]?.meetingUrl
  if (!meetingUrl) return null
  const entries = queue
    .filter((entry) => entry.meetingUrl === meetingUrl)
    .slice(0, maximumEvents)
  const batchId = entries[0]?.observation.eventId
  if (!batchId) return null
  return {
    meetingUrl,
    eventIds: entries.map((entry) => entry.observation.eventId),
    body: {
      meetingUrl,
      ...(captures[meetingUrl] ? { captureId: captures[meetingUrl] } : {}),
      batchId,
      events: entries.map((entry) => entry.observation),
    },
  }
}

export function removeSpeakerObservationBatch(
  queue: QueuedSpeakerObservation[],
  batch: PreparedSpeakerObservationBatch | null,
): QueuedSpeakerObservation[] {
  if (!batch) return queue
  const acceptedIds = new Set(batch.eventIds)
  return queue.filter(
    (entry) =>
      entry.meetingUrl !== batch.meetingUrl ||
      !acceptedIds.has(entry.observation.eventId),
  )
}

export type SpeakerObservationResponsePolicy =
  | "ACCEPTED"
  | "AUTH_REVOKED"
  | "CONSENT_REVOKED"
  | "CAPTURE_REJECTED"
  | "DROP_BATCH"
  | "RETRY"

export function classifySpeakerObservationResponse(
  status: number,
  code?: string,
): SpeakerObservationResponsePolicy {
  if (status >= 200 && status < 300) return "ACCEPTED"
  if (status === 401) return "AUTH_REVOKED"
  if (status === 403 && code === "BROWSER_SPEAKER_CAPTURE_MISMATCH") {
    return "CAPTURE_REJECTED"
  }
  if (status === 403) return "CONSENT_REVOKED"
  if (status === 408 || status === 429 || status >= 500) return "RETRY"
  return "DROP_BATCH"
}
