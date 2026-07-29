import { canonicalMeetUrl, isJoinedGoogleMeet } from "./shared"
import { collectMeetSpeakerSnapshot } from "./speaker-detection"

let reportedUrl: string | null = null
let wasJoined = false
let sequence = 0
let observationSessionId: string | null = null
let lastActiveSpeaker: string | null = null
let lastParticipantsSignature = ""
let debounceTimer: number | null = null
let clearSpeakerTimer: number | null = null

type Observation =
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

type ObservationInput = Observation extends infer Event
  ? Event extends Observation
    ? Omit<Event, "eventId" | "sequence" | "observedAt">
    : never
  : never

function resetMeetingState() {
  if (clearSpeakerTimer !== null) {
    window.clearTimeout(clearSpeakerTimer)
    clearSpeakerTimer = null
  }
  wasJoined = false
  reportedUrl = null
  observationSessionId = null
  lastActiveSpeaker = null
  lastParticipantsSignature = ""
}

function sendObservation(
  meetingUrl: string,
  currentObservationSessionId: string,
  event: ObservationInput,
) {
  const observation = {
    ...event,
    eventId: crypto.randomUUID(),
    sequence: ++sequence,
    observedAt: Date.now(),
  } as Observation
  chrome.runtime.sendMessage(
    {
      type: "SPEAKER_OBSERVATION",
      meetingUrl,
      observationSessionId: currentObservationSessionId,
      observation,
    },
    () => {
      void chrome.runtime.lastError
    },
  )
}

function meetingDocuments(): Document[] {
  const documents = [document]
  const pip = (
    globalThis as typeof globalThis & {
      documentPictureInPicture?: { window?: { document?: Document } }
    }
  ).documentPictureInPicture?.window?.document
  if (pip) documents.push(pip)
  return documents
}

function reportSpeakerState(meetingUrl: string, currentObservationSessionId: string) {
  const snapshot = collectMeetSpeakerSnapshot(meetingDocuments())
  const participantsSignature = JSON.stringify(snapshot.participantNames)
  if (participantsSignature !== lastParticipantsSignature) {
    lastParticipantsSignature = participantsSignature
    sendObservation(meetingUrl, currentObservationSessionId, {
      type: "PARTICIPANTS_SEEN",
      participantNames: snapshot.participantNames,
      participantCount: snapshot.participantCount,
    })
  }

  if (snapshot.activeSpeakerName) {
    if (clearSpeakerTimer !== null) {
      window.clearTimeout(clearSpeakerTimer)
      clearSpeakerTimer = null
    }
    if (snapshot.activeSpeakerName !== lastActiveSpeaker) {
      lastActiveSpeaker = snapshot.activeSpeakerName
      sendObservation(meetingUrl, currentObservationSessionId, {
        type: "ACTIVE_SPEAKER_CHANGED",
        displayName: snapshot.activeSpeakerName,
      })
    }
    return
  }

  if (lastActiveSpeaker && clearSpeakerTimer === null) {
    clearSpeakerTimer = window.setTimeout(() => {
      clearSpeakerTimer = null
      if (!lastActiveSpeaker) return
      lastActiveSpeaker = null
      sendObservation(meetingUrl, currentObservationSessionId, {
        type: "ACTIVE_SPEAKER_CHANGED",
        displayName: null,
      })
    }, 500)
  }
}

function evaluate() {
  const meetingUrl = canonicalMeetUrl(window.location.href)
  const joined = Boolean(meetingUrl && isJoinedGoogleMeet(document))

  if (joined && meetingUrl) {
    if (reportedUrl !== meetingUrl) {
      reportedUrl = meetingUrl
      observationSessionId = crypto.randomUUID()
      sequence = 0
      lastActiveSpeaker = null
      lastParticipantsSignature = ""
      chrome.runtime.sendMessage(
        {
          type: "MEETING_JOINED",
          meetingUrl,
          observationSessionId,
        },
        () => {
          void chrome.runtime.lastError
        },
      )
    }
    wasJoined = true
    if (observationSessionId) reportSpeakerState(meetingUrl, observationSessionId)
    return
  }

  if (wasJoined && reportedUrl && observationSessionId) {
    sendObservation(reportedUrl, observationSessionId, { type: "MEETING_ENDED" })
  }
  resetMeetingState()
}

function scheduleEvaluate() {
  if (debounceTimer !== null) window.clearTimeout(debounceTimer)
  debounceTimer = window.setTimeout(() => {
    debounceTimer = null
    evaluate()
  }, 100)
}

const observer = new MutationObserver(scheduleEvaluate)
observer.observe(document.documentElement, {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: [
    "class",
    "style",
    "aria-label",
    "data-tooltip",
    "title",
    "data-is-speaking",
    "data-speaking",
    "data-active-speaker",
    "data-speaking-state",
  ],
})
window.addEventListener("popstate", scheduleEvaluate)
window.addEventListener("pagehide", () => {
  if (wasJoined && reportedUrl && observationSessionId) {
    sendObservation(reportedUrl, observationSessionId, { type: "MEETING_ENDED" })
  }
  resetMeetingState()
})
window.setInterval(evaluate, 3_000)
evaluate()
