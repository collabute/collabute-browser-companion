import { canonicalMeetUrl, isJoinedGoogleMeet } from "./shared"

let reportedUrl: string | null = null

function evaluate() {
  const meetingUrl = canonicalMeetUrl(window.location.href)
  if (!meetingUrl || meetingUrl === reportedUrl || !isJoinedGoogleMeet(document)) return
  reportedUrl = meetingUrl
  chrome.runtime.sendMessage({ type: "MEETING_JOINED", meetingUrl }, () => {
    // The background worker owns retries/credentials. Content scripts must not
    // retain a device token or inspect any meeting content.
    void chrome.runtime.lastError
  })
}

const observer = new MutationObserver(evaluate)
observer.observe(document.documentElement, { childList: true, subtree: true })
window.addEventListener("popstate", () => { reportedUrl = null; evaluate() })
evaluate()
