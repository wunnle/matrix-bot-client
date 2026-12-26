/**
 * "Needs you": the open items waiting on you, as part of a pinned document
 * (com.construct.pinned_doc). colonist-copilot (src/needs-you.mjs) sends it
 * beside `markdown`, which holds the same list as text for older clients:
 *
 *   needs: { sections: [{ kind: "review", label: "Reviews", failed?: "Sat 10:00",
 *              items: [{ title, key?, meta?, at?: epoch ms, url?,
 *                         act?: { kind: "discord" | "linear", ids } }] }],
 *            note?: "29 older urgent errors …",
 *            rest?: "markdown shown below the list" }
 */
import { ALERT_KINDS, type AlertKind, webUrl } from './alerts'

/** What ticking the row off marks as dealt with (lib/needsAct.ts). */
export interface NeedsAct {
  kind: 'discord' | 'linear'
  ids: string[]
}

export interface NeedsItem {
  title: string
  /** An issue key or PR ref, shown before the title. */
  key?: string
  meta?: string
  at?: number
  url?: string
  act?: NeedsAct
}

export interface NeedsSection {
  kind: AlertKind
  label: string
  /** Since when its source couldn't be read; the items are then the last known. */
  failed?: string
  items: NeedsItem[]
}

export interface NeedsYou {
  sections: NeedsSection[]
  note?: string
  rest?: string
}

const str = (v: unknown, max: number): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined
const obj = (v: unknown) => (v && typeof v === 'object' ? v as Record<string, unknown> : {})

function parseAct(value: unknown): NeedsAct | undefined {
  const { kind, ids } = obj(value)
  if ((kind !== 'discord' && kind !== 'linear') || !Array.isArray(ids)) return undefined
  // All or nothing: some of them would leave the item open.
  return ids.length > 0 && ids.length <= 100 && ids.every((i) => typeof i === 'string' && i.length <= 40) ? { kind, ids } : undefined
}

/** undefined when there is no list; a list with nothing in it is "caught up". */
export function parseNeedsYou(value: unknown): NeedsYou | undefined {
  const raw = obj(value)
  if (!Array.isArray(raw.sections)) return undefined
  const sections: NeedsSection[] = []
  for (const s of raw.sections.slice(0, 12).map(obj)) {
    const label = str(s.label, 40)
    if (!label) continue
    const items: NeedsItem[] = []
    for (const i of (Array.isArray(s.items) ? s.items : []).slice(0, 100).map(obj)) {
      const title = str(i.title, 300)
      if (!title) continue
      items.push({ title, key: str(i.key, 40), meta: str(i.meta, 200), at: typeof i.at === 'number' ? i.at : undefined, url: webUrl(i.url), act: parseAct(i.act) })
    }
    const failed = str(s.failed, 40)
    if (items.length || failed) sections.push({ kind: ALERT_KINDS.includes(s.kind as AlertKind) ? s.kind as AlertKind : 'other', label, failed, items })
  }
  return { sections, note: str(raw.note, 400), rest: str(raw.rest, 60_000) }
}
