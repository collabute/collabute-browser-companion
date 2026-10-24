/**
 * Flow's tabs in the user's Chrome. Flow works in background tabs, grouped
 * and collapsed under "Flow" so they stay out of the way. It never focuses a
 * window or tab, except to hand a step to the user (bringToFront).
 */

const GROUP_TITLE = "Flow"
const FLOW_TABS_KEY = "flowTabIds"

/** Tabs Flow opened (survives a service-worker restart). */
async function flowTabIds(): Promise<Set<number>> {
  const stored = (await chrome.storage.session.get(FLOW_TABS_KEY))[FLOW_TABS_KEY]
  return new Set(Array.isArray(stored) ? stored.filter((id): id is number => typeof id === "number") : [])
}

async function saveFlowTabIds(ids: Set<number>): Promise<void> {
  await chrome.storage.session.set({ [FLOW_TABS_KEY]: [...ids] })
}

export async function isFlowTab(tabId: number): Promise<boolean> {
  return (await flowTabIds()).has(tabId)
}

/** Opens a background tab in Flow's group, in the window the user last used. */
export async function openFlowTab(url: string): Promise<chrome.tabs.Tab> {
  const window = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => null)
  const tab = await chrome.tabs.create({ url, active: false, ...(window?.id ? { windowId: window.id } : {}) })
  if (tab.id === undefined) throw new Error("Chrome didn't open the tab.")
  const ids = await flowTabIds()
  ids.add(tab.id)
  await saveFlowTabIds(ids)
  await addToGroup(tab).catch(() => {
    // Grouping is cosmetic; the tab still works.
  })
  return tab
}

async function addToGroup(tab: chrome.tabs.Tab): Promise<void> {
  if (tab.id === undefined) return
  const existing = await chrome.tabGroups.query({ title: GROUP_TITLE, windowId: tab.windowId })
  if (existing[0]) {
    await chrome.tabs.group({ groupId: existing[0].id, tabIds: [tab.id] })
    return
  }
  const groupId = await chrome.tabs.group({ tabIds: [tab.id], createProperties: { windowId: tab.windowId } })
  await chrome.tabGroups.update(groupId, { title: GROUP_TITLE, color: "purple", collapsed: true })
}

/** Flow's open tabs, newest first. Closed ones are forgotten. */
export async function listFlowTabs(): Promise<chrome.tabs.Tab[]> {
  const ids = await flowTabIds()
  const tabs: chrome.tabs.Tab[] = []
  for (const id of ids) {
    const tab = await chrome.tabs.get(id).catch(() => null)
    if (tab) tabs.push(tab)
    else ids.delete(id)
  }
  await saveFlowTabIds(ids)
  return tabs.reverse()
}

/** The tab the user is looking at right now (read-only for Flow). */
export async function userActiveTab(): Promise<chrome.tabs.Tab | null> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
  return tab ?? null
}

const FLOW_WINDOW_KEY = "flowWindowId"
const FLOW_WINDOW_WIDTH = 520
const FLOW_WINDOW_HEIGHT = 760

/**
 * Some apps (X, canvases, long virtual lists) build nothing in a hidden tab:
 * the browser doesn't draw it, so they never learn what's on screen. Flow
 * then shows its tab in a small window of its own at the edge of the screen,
 * without focusing it: the user's keyboard and mouse stay where they are.
 */
export async function showInFlowWindow(tabId: number): Promise<void> {
  const stored = (await chrome.storage.session.get(FLOW_WINDOW_KEY))[FLOW_WINDOW_KEY]
  const existing = typeof stored === "number" ? await chrome.windows.get(stored).catch(() => null) : null
  if (existing?.id !== undefined) {
    const tab = await chrome.tabs.get(tabId)
    if (tab.windowId !== existing.id) await chrome.tabs.move(tabId, { windowId: existing.id, index: -1 })
    await chrome.tabs.update(tabId, { active: true })
    return
  }
  const anchor = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => null)
  const right = (anchor?.left ?? 0) + (anchor?.width ?? 1440)
  const base = { tabId, focused: false, type: "normal" as const }
  // The edge of the user's window; if the browser rejects that spot (another
  // screen layout), let it place the window itself.
  const created =
    (await chrome.windows
      .create({
        ...base,
        width: FLOW_WINDOW_WIDTH,
        height: FLOW_WINDOW_HEIGHT,
        left: Math.max(0, right - FLOW_WINDOW_WIDTH - 16),
        top: (anchor?.top ?? 0) + 60,
      })
      .catch(() => null)) ??
    (await chrome.windows
      .create({ ...base, width: FLOW_WINDOW_WIDTH, height: FLOW_WINDOW_HEIGHT })
      .catch(() => null)) ??
    (await chrome.windows.create(base))
  if (created?.id !== undefined) await chrome.storage.session.set({ [FLOW_WINDOW_KEY]: created.id })
}

/** Hands a tab to the user: Chrome comes to the front on it. */
export async function bringToFront(tabId: number): Promise<void> {
  const tab = await chrome.tabs.get(tabId)
  if (tab.groupId !== undefined && tab.groupId >= 0) {
    await chrome.tabGroups.update(tab.groupId, { collapsed: false }).catch(() => undefined)
  }
  await chrome.tabs.update(tabId, { active: true })
  if (tab.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true })
}

chrome.tabs.onRemoved.addListener((tabId) => {
  void flowTabIds().then(async (ids) => {
    if (ids.delete(tabId)) await saveFlowTabIds(ids)
  })
})
