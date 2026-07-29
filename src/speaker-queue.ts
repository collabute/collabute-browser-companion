import type {
  QueuedSpeakerObservation,
  SpeakerObservation,
} from "./speaker-observations"

export interface PreparedSpeakerObservationBatch {
  meetingUrl: string
  observationSessionId: string
  eventIds: string[]
  endsMeeting: boolean
  body: {
    meetingUrl: string
    observationSessionId: string
    detectorVersion: string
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
  const observationSessionId = queue[0]?.observationSessionId
  if (!meetingUrl || !observationSessionId) return null
  const entries = queue
    .filter(
      (entry) =>
        entry.meetingUrl === meetingUrl &&
        entry.observationSessionId === observationSessionId,
    )
    .slice(0, maximumEvents)
  const batchId = entries[0]?.observation.eventId
  if (!batchId) return null
  return {
    meetingUrl,
    observationSessionId,
    eventIds: entries.map((entry) => entry.observation.eventId),
    endsMeeting: entries.some((entry) => entry.observation.type === "MEETING_ENDED"),
    body: {
      meetingUrl,
      observationSessionId,
      detectorVersion: "meet-v2",
      ...(captures[observationSessionId]
        ? { captureId: captures[observationSessionId] }
        : {}),
      batchId,
      events: entries.map((entry) => entry.observation),
    },
  }
}

export function shouldFlushSpeakerObservationsImmediately(input: {
  queueLength: number
  maximumEvents: number
  observation: Pick<SpeakerObservation, "sequence" | "type">
}): boolean {
  return (
    input.queueLength >= input.maximumEvents ||
    input.observation.sequence === 1 ||
    input.observation.type === "MEETING_ENDED"
  )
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
      entry.observationSessionId !== batch.observationSessionId ||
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
