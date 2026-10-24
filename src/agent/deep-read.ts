/**
 * Reading pages the structured reader can't: apps that put their content in
 * frames, in shadow DOM (open or closed), or that only label it for screen
 * readers. Last resort: a screenshot the model reads with vision.
 */

export interface DeepText {
  text: string
  truncated: boolean
  frames: number
}

/**
 * Visible text from every frame of the tab, inside shadow roots too (closed
 * ones through chrome.dom), plus accessibility labels of elements that show
 * no text of their own.
 */
export async function deepText(tabId: number, maxChars: number): Promise<DeepText> {
  const results = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    world: "ISOLATED",
    func: collectDeepText,
    args: [maxChars],
  })
  // Main frame first, then frames in document order.
  const ordered = [...results].sort((a, b) => (a.frameId === 0 ? -1 : b.frameId === 0 ? 1 : 0))
  const parts = ordered.map((r) => (typeof r.result === "string" ? r.result.trim() : "")).filter(Boolean)
  const text = parts.join("\n\n")
  return { text: text.slice(0, maxChars), truncated: text.length > maxChars, frames: results.length }
}

/** Runs in each frame; self-contained. */
function collectDeepText(limit: number): string {
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "HEAD", "META", "LINK"])
  const LABELLED = new Set(["button", "link", "listitem", "row", "gridcell", "option", "tab", "menuitem", "article", "img", "heading"])
  const lines: string[] = []
  let size = 0
  const visible = (el: Element) => {
    const style = getComputedStyle(el)
    if (style.display === "none" || style.visibility === "hidden") return false
    const rect = el.getBoundingClientRect()
    return rect.width > 0 || rect.height > 0
  }
  const shadowOf = (el: Element): ShadowRoot | null => {
    const open = (el as HTMLElement).shadowRoot
    if (open) return open
    try {
      return (chrome as unknown as { dom?: { openOrClosedShadowRoot?: (e: Element) => ShadowRoot | null } }).dom
        ?.openOrClosedShadowRoot?.(el) ?? null
    } catch {
      return null
    }
  }
  const walk = (node: Node, depth: number) => {
    if (size > limit || depth > 60) return
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent ?? "").replace(/\s+/g, " ").trim()
      if (text) {
        lines.push(text)
        size += text.length + 1
      }
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element
      if (SKIP.has(el.tagName) || !visible(el)) return
      const shadow = shadowOf(el)
      const before = size
      if (shadow) walk(shadow, depth + 1)
      for (const child of Array.from(el.childNodes)) walk(child, depth + 1)
      // Labelled for screen readers but no text of its own (icons, canvas apps).
      if (size === before) {
        const role = el.getAttribute("role") ?? ""
        const label = el.getAttribute("aria-label") ?? el.getAttribute("alt") ?? ""
        if (label.trim() && (LABELLED.has(role) || el.tagName === "IMG" || el.tagName === "BUTTON" || el.tagName === "A")) {
          lines.push(label.replace(/\s+/g, " ").trim())
          size += label.length + 1
        }
      }
      return
    }
    for (const child of Array.from(node.childNodes)) walk(child, depth + 1)
  }
  if (document.body) walk(document.body, 0)
  // Collapse runs of short fragments into readable lines.
  return lines.join("\n").slice(0, limit)
}

/** Above this many characters the model gets text, not a screenshot. */
export const SCREENSHOT_BELOW_TEXT = 200
const SHOT_MAX_WIDTH = 1280
const SHOT_QUALITY = 0.6
/** The socket takes messages up to 1MB; stay well under it. */
const SHOT_MAX_CHARS = 700_000

/**
 * The tab as an image (JPEG data URL), scaled down for the model. The tab
 * must be the visible one in its window (Flow's window, or the user's view).
 */
export async function screenshot(windowId: number): Promise<string | null> {
  try {
    const full = await chrome.tabs.captureVisibleTab(windowId, { format: "jpeg", quality: 80 })
    const blob = await (await fetch(full)).blob()
    const bitmap = await createImageBitmap(blob)
    // Smaller and softer until it fits the socket.
    for (const [width, quality] of [[SHOT_MAX_WIDTH, SHOT_QUALITY], [1024, 0.45], [800, 0.35]] as const) {
      const scale = Math.min(1, width / bitmap.width)
      const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale))
      canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const out = await canvas.convertToBlob({ type: "image/jpeg", quality })
      const bytes = new Uint8Array(await out.arrayBuffer())
      let binary = ""
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
      const url = `data:image/jpeg;base64,${btoa(binary)}`
      if (url.length <= SHOT_MAX_CHARS) return url
    }
    return null
  } catch (error) {
    console.warn("[Flow] screenshot failed", error)
    return null
  }
}
