/**
 * Alert cards (com.construct.alerts): a pipeline's alerts or digest as
 * structured rows instead of a markdown wall. Colonist's alerts
 * (~/projects/colonist-copilot/src/alerts.mjs) send it next to a plain-text
 * body, which stays the fallback for other clients and for reading alerts back.
 *
 *   { title?: "Colonist digest",
 *     items: [{ level: "urgent" | "warning" | "info" | "resolved",
 *               source: "Sentry", context?: "react-native-general",
 *               title: "REACT-NATIVE-GENERAL-247 ANR for at least 5000 ms",
 *               text?: "…", meta?: "1 event · 1 user", url?: "https://…" }] }
 */
export type AlertLevel = 'urgent' | 'warning' | 'info' | 'resolved'

export interface AlertItem {
  level: AlertLevel
  source: string
  context?: string
  title: string
  text?: string
  meta?: string
  url?: string
}

/** What sort of thing a row is, which picks its icon; the level only colours it. */
export const ALERT_KINDS = ['review', 'incident', 'error', 'message', 'issue', 'other'] as const
export type AlertKind = typeof ALERT_KINDS[number]

const KIND_BY_SOURCE: Record<string, AlertKind> = {
  github: 'review',
  'new relic': 'incident',
  sentry: 'error',
  discord: 'message',
  linear: 'issue',
}

/** Read from the source, so rows already in the room get their icon too. */
export const alertKind = (item: Pick<AlertItem, 'source'>): AlertKind =>
  KIND_BY_SOURCE[item.source.toLowerCase()] ?? 'other'

export interface ConstructAlerts {
  title?: string
  items: AlertItem[]
}

const LEVELS: AlertLevel[] = ['urgent', 'warning', 'info', 'resolved']
const MAX_ITEMS = 50

const str = (v: unknown, max: number): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined

export function webUrl(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  try {
    const u = new URL(v)
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : undefined
  } catch { return undefined }
}

/** com.construct.alerts from message content; undefined unless it has at least one valid item. */
export function parseAlerts(value: unknown): ConstructAlerts | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  if (!Array.isArray(raw.items)) return undefined
  const items: AlertItem[] = []
  for (const it of raw.items.slice(0, MAX_ITEMS)) {
    if (!it || typeof it !== 'object') continue
    const r = it as Record<string, unknown>
    const title = str(r.title, 300)
    const source = str(r.source, 40)
    if (!title || !source) continue
    items.push({
      level: LEVELS.includes(r.level as AlertLevel) ? r.level as AlertLevel : 'info',
      source,
      context: str(r.context, 160),
      title,
      text: str(r.text, 1000),
      meta: str(r.meta, 120),
      url: webUrl(r.url),
    })
  }
  if (!items.length) return undefined
  return { title: str(raw.title, 80), items }
}
