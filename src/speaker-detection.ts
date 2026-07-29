export interface MeetTileEvidence {
  name: string | null
  activeScore: number
  visible: boolean
  isSelf: boolean
}

export interface SpeakerSnapshot {
  activeSpeakerName: string | null
  participantNames: string[]
  participantCount: number
}

const PLACEHOLDER_NAMES = new Set([
  "you",
  "presentation",
  "presenting",
  "unknown",
  "participant",
  "someone",
  "device",
  "devices",
])
const EMAIL_MARKER = /@/u
const NON_HUMAN_PARTICIPANT =
  /\b(?:notetaker|note\s+taker|meeting\s+bot|transcription\s+bot)\b/iu
const SEMANTIC_SPEAKING_SELECTORS = [
  '[data-is-speaking="true" i]',
  '[data-speaking="true" i]',
  '[data-active-speaker="true" i]',
  '[data-speaking-state="speaking" i]',
]
const SPEAKING_TEXT = /\b(?:is\s+)?speaking\b/iu

export function sanitizeParticipantName(value: string | null | undefined): string | null {
  if (!value) return null
  if (/\p{Cc}/u.test(value)) return null

  const normalized = value
    .replace(/\s*\((?:you|me)\)\s*/giu, " ")
    .replace(/\s+/gu, " ")
    .trim()

  if (!normalized || normalized.length > 80) return null
  if (PLACEHOLDER_NAMES.has(normalized.toLocaleLowerCase())) return null
  if (NON_HUMAN_PARTICIPANT.test(normalized)) return null
  if (/(?:https?:\/\/|www\.|meet\.google\.com)/iu.test(normalized)) return null
  if (EMAIL_MARKER.test(normalized)) return null
  return normalized
}

export function selectSpeakerSnapshot(evidence: MeetTileEvidence[]): SpeakerSnapshot {
  const remote = evidence
    .filter((candidate) => candidate.visible && !candidate.isSelf)
    .map((candidate) => ({ ...candidate, name: sanitizeParticipantName(candidate.name) }))
    .filter((candidate): candidate is MeetTileEvidence & { name: string } => Boolean(candidate.name))

  const participantNames = [...new Set(remote.map((candidate) => candidate.name))].sort((a, b) =>
    a.localeCompare(b),
  )
  const bestScore = remote.reduce((maximum, candidate) => Math.max(maximum, candidate.activeScore), 0)
  const bestNames = new Set(
    remote
      .filter((candidate) => bestScore > 0 && candidate.activeScore === bestScore)
      .map((candidate) => candidate.name),
  )

  return {
    activeSpeakerName: bestNames.size === 1 ? [...bestNames][0] ?? null : null,
    participantNames,
    participantCount: participantNames.length,
  }
}

function isVisible(tile: Element): boolean {
  const rect = tile.getBoundingClientRect()
  if (rect.width < 50 || rect.height < 50) return false
  const style = getComputedStyle(tile)
  return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0
}

function isChromaticColor(value: string): boolean {
  const numbers = value.match(/\d+(?:\.\d+)?/g)?.map(Number) ?? []
  if (numbers.length < 3 || (numbers.length > 3 && numbers[3] === 0)) return false
  const [red = 0, green = 0, blue = 0] = numbers
  return Math.max(red, green, blue) - Math.min(red, green, blue) >= 35
}

function activeIndicatorScore(tile: Element): number {
  const tileStyle = getComputedStyle(tile)
  let score = 0
  if (
    SEMANTIC_SPEAKING_SELECTORS.some(
      (selector) => tile.matches(selector) || Boolean(tile.querySelector(selector)),
    )
  ) {
    score += 12
  }
  if (
    [tile, ...Array.from(tile.querySelectorAll("[aria-label],[data-tooltip],[title]"))]
      .slice(0, 40)
      .some((element) =>
        ["aria-label", "data-tooltip", "title"].some((attribute) =>
          SPEAKING_TEXT.test(element.getAttribute(attribute) ?? ""),
        ),
      )
  ) {
    score += 10
  }
  if (
    parseFloat(tileStyle.outlineWidth || "0") >= 2 &&
    isChromaticColor(tileStyle.outlineColor)
  ) {
    score += 4
  }
  if (
    tileStyle.boxShadow &&
    tileStyle.boxShadow !== "none" &&
    isChromaticColor(tileStyle.boxShadow)
  ) {
    score += 4
  }
  if (
    ["Top", "Right", "Bottom", "Left"].some((side) => {
      const style = tileStyle as unknown as Record<string, string>
      return (
        parseFloat(style[`border${side}Width`] || "0") >= 2 &&
        isChromaticColor(style[`border${side}Color`] || "")
      )
    })
  ) {
    score += 4
  }

  const tileRect = tile.getBoundingClientRect()
  for (const child of Array.from(tile.querySelectorAll("*")).slice(0, 80)) {
    const rect = child.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) continue
    const narrowVertical = rect.width <= 12 && rect.height >= Math.min(30, tileRect.height / 3)
    const narrowHorizontal = rect.height <= 12 && rect.width >= Math.min(30, tileRect.width / 3)
    if (!narrowVertical && !narrowHorizontal) continue
    const style = getComputedStyle(child)
    if (isChromaticColor(style.backgroundColor) || isChromaticColor(style.borderColor)) {
      score += 2
      break
    }
  }
  return score
}

function rawTileName(tile: Element): string | null {
  const candidates = [
    tile.getAttribute("data-self-name"),
    ...Array.from(tile.querySelectorAll("span.notranslate")).map((element) => element.textContent),
    tile.getAttribute("aria-label"),
    ...Array.from(tile.querySelectorAll("[aria-label]"))
      .filter((element) => !element.matches("button,[role=button],[role=menuitem]"))
      .slice(0, 20)
      .map((element) => element.getAttribute("aria-label")),
  ]

  for (const candidate of candidates) {
    if (!candidate) continue
    const simplified = candidate
      .split(/\n|,/u)[0]
      ?.replace(/\b(?:microphone|camera)\s+(?:is\s+)?(?:on|off|muted)\b.*$/iu, "")
      .replace(/\bis presenting\b.*$/iu, "")
      .trim()
    if (sanitizeParticipantName(simplified)) return simplified
  }
  return null
}

function isSelfTile(tile: Element, rawName: string | null): boolean {
  if (/\((?:you|me)\)/iu.test(rawName ?? "") || /^(?:you|me)$/iu.test(rawName?.trim() ?? "")) {
    return true
  }
  if (tile.hasAttribute("data-self-name")) return true
  if (
    tile.querySelector(
      '[aria-label*="visual effects" i],[data-tooltip*="visual effects" i],[aria-label*="your video" i]',
    )
  ) {
    return true
  }
  return Array.from(tile.querySelectorAll("video")).some((video) => {
    const transform = getComputedStyle(video).transform
    return transform.includes("matrix(-1") || transform.includes("scaleX(-1")
  })
}

export function collectMeetTileEvidence(root: Document): MeetTileEvidence[] {
  return Array.from(root.querySelectorAll("[data-participant-id]")).map((tile) => {
    const name = rawTileName(tile)
    return {
      name,
      activeScore: activeIndicatorScore(tile),
      visible: isVisible(tile),
      isSelf: isSelfTile(tile, name),
    }
  })
}

export function collectMeetSpeakerSnapshot(documents: Document[]): SpeakerSnapshot {
  return selectSpeakerSnapshot(documents.flatMap((root) => collectMeetTileEvidence(root)))
}
