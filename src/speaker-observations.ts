import { canonicalMeetUrl } from "./shared"
import { sanitizeParticipantName } from "./speaker-detection"

export type SpeakerObservation =
  | {
      eventId: string
      sequence: number
      type: "ACTIVE_SPEAKER_CHANGED"
      observedAt: number
      displayName: string | null
    }
  | {
      eventId: string
      sequence: number
      type: "PARTICIPANTS_SEEN"
      observedAt: number
      participantNames: string[]
      participantCount: number
    }
  | {
      eventId: string
      sequence: number
      type: "MEETING_ENDED"
      observedAt: number
    }

export interface SpeakerObservationEnvelope {
  meetingUrl: string
  observationSessionId: string
  observation: SpeakerObservation
}

export interface QueuedSpeakerObservation extends SpeakerObservationEnvelope {
  queuedAt: number
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu
const BASE_KEYS = new Set(["eventId", "sequence", "type", "observedAt"])

function hasOnlyKeys(value: Record<string, unknown>, allowed: Set<string>): boolean {
  return Object.keys(value).every((key) => allowed.has(key))
}

function baseObservation(value: Record<string, unknown>) {
  if (
    typeof value.eventId !== "string" ||
    !UUID.test(value.eventId) ||
    !Number.isSafeInteger(value.sequence) ||
    Number(value.sequence) < 1 ||
    Number(value.sequence) > 2_147_483_647 ||
    typeof value.observedAt !== "number" ||
    !Number.isFinite(value.observedAt) ||
    value.observedAt < 0
  ) {
    return null
  }
  return {
    eventId: value.eventId,
    sequence: Number(value.sequence),
    observedAt: value.observedAt,
  }
}

export function parseSpeakerObservationMessage(value: unknown): SpeakerObservationEnvelope | null {
  if (!value || typeof value !== "object") return null
  const message = value as Record<string, unknown>
  if (
    message.type !== "SPEAKER_OBSERVATION" ||
    typeof message.meetingUrl !== "string" ||
    typeof message.observationSessionId !== "string" ||
    !UUID.test(message.observationSessionId) ||
    !hasOnlyKeys(
      message,
      new Set(["type", "meetingUrl", "observationSessionId", "observation"]),
    )
  ) {
    return null
  }
  const meetingUrl = canonicalMeetUrl(message.meetingUrl)
  if (!meetingUrl || !message.observation || typeof message.observation !== "object") return null

  const candidate = message.observation as Record<string, unknown>
  const base = baseObservation(candidate)
  if (!base) return null

  if (candidate.type === "ACTIVE_SPEAKER_CHANGED") {
    if (!hasOnlyKeys(candidate, new Set([...BASE_KEYS, "displayName"]))) return null
    const displayName =
      candidate.displayName === null
        ? null
        : sanitizeParticipantName(
            typeof candidate.displayName === "string" ? candidate.displayName : null,
          )
    if (candidate.displayName !== null && !displayName) return null
    return {
      meetingUrl,
      observationSessionId: message.observationSessionId,
      observation: { ...base, type: candidate.type, displayName },
    }
  }

  if (candidate.type === "PARTICIPANTS_SEEN") {
    if (
      !hasOnlyKeys(candidate, new Set([...BASE_KEYS, "participantNames", "participantCount"])) ||
      !Array.isArray(candidate.participantNames) ||
      candidate.participantNames.length > 50 ||
      !Number.isSafeInteger(candidate.participantCount) ||
      Number(candidate.participantCount) < 0 ||
      Number(candidate.participantCount) > 500
    ) {
      return null
    }
    const participantNames = [
      ...new Set(
        candidate.participantNames.map((name) =>
          sanitizeParticipantName(typeof name === "string" ? name : null),
        ),
      ),
    ].filter((name): name is string => Boolean(name))
    if (participantNames.length !== new Set(candidate.participantNames).size) {
      const allInputsAreSanitizable = candidate.participantNames.every(
        (name) => typeof name === "string" && sanitizeParticipantName(name),
      )
      if (!allInputsAreSanitizable) return null
    }
    return {
      meetingUrl,
      observationSessionId: message.observationSessionId,
      observation: {
        ...base,
        type: candidate.type,
        participantNames,
        participantCount: Number(candidate.participantCount),
      },
    }
  }

  if (candidate.type === "MEETING_ENDED" && hasOnlyKeys(candidate, BASE_KEYS)) {
    return {
      meetingUrl,
      observationSessionId: message.observationSessionId,
      observation: { ...base, type: candidate.type },
    }
  }
  return null
}
