/**
 * Browser pages without the device plumbing (src/lib/browser.ts), so the
 * scripts' tests can import them: the card content, and a room's home page.
 */
export interface ConstructBrowserPage {
  url: string
  title?: string
}

/**
 * A room's home page: room state `com.construct.browser`, state key "",
 * content `{ url, title? }` (the same shape as the card). A room with one opens
 * on its Browser tab showing it. Set with `construct-browse <url> --default`.
 */
export const BROWSER_HOME_EVENT = 'com.construct.browser'

/** com.construct.browser from message content or room state, or undefined when it isn't a valid one. */
export function parseBrowserPage(value: unknown): ConstructBrowserPage | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const url = typeof raw.url === 'string' ? webUrl(raw.url) : null
  if (!url) return undefined
  return { url, title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : undefined }
}

export function webUrl(s: string): string | null {
  try {
    const u = new URL(s)
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null
  } catch { return null }
}

export interface RoomEntry {
  /** The side panel's tab on entering, and when it is opened. */
  tab: 'room' | 'browser'
  /** The Browser tab's page. */
  page: string | null
  /** Open (true) or close (false) the panel; undefined leaves it as it was. */
  open?: boolean
}

/**
 * What a room shows on entry. With a home page: the Browser tab on it, even if
 * this device last had another page open there; the panel opened beside the
 * chat on a wide screen, and left closed on the phone, where it would cover the
 * chat. Without one: the Room tab, and the last page open on this device.
 */
export function roomEntry(home: ConstructBrowserPage | undefined, stored: string | null, wide: boolean): RoomEntry {
  if (!home) return { tab: 'room', page: stored }
  return wide ? { tab: 'browser', page: home.url, open: true } : { tab: 'browser', page: home.url }
}
