import type { EncryptedFile } from '../lib/attachmentCrypto.js'
import type { ConstructBrowserPage } from '../lib/browser'
import type { ConstructAlerts } from '../lib/alerts'
import type { ConstructQuestion } from '../lib/question'
import type { ConstructTriage } from '../lib/triage'

export interface RoomConfig {
  label?: string
  pills?: string[]
  suggestions?: string[]
}

export interface RoomsConfig {
  [roomId: string]: RoomConfig
}

export interface ConstructCard {
  title: string
  subtitle?: string
  description?: string
  image?: string
  fields?: { label: string; value: string }[]
  price?: string
  url?: string
  actions?: { label: string; url: string }[]
}

export interface ConstructThread {
  title: string
  summary?: string
  body: string
}

export interface ToolProgressLine {
  emoji: string
  tool: string
  content?: string
  repeat?: number
  raw?: string
}

// A subagent an agent handed work to (com.construct.subagent), kept current by
// edits as it runs. Lines are its tool calls, latest last, already redacted
// the way the bot redacts tool progress.
export interface SubagentCard {
  id: string
  description: string
  agentType?: string
  background?: boolean
  status: 'running' | 'completed' | 'failed' | 'stopped'
  lines: ToolProgressLine[]
  toolUses: number
  tokens?: number
  durationMs?: number
  startedAt?: number
  summary?: string
}

// A page an agent published to claude.ai with Claude's Artifact tool
// (com.construct.artifact); a republish edits the same message.
export interface ConstructArtifact {
  url: string
  title: string
  description?: string
  version?: number
  // A copy of the page uploaded beside the card, shown in-app (claude.ai can't
  // be framed): its mxc, and the key when the room is encrypted.
  snapshot?: { mxc: string; file?: EncryptedFile }
}

// An m.location message. Accuracy is the radius in metres, when the sender gave one.
export interface SharedLocation {
  lat: number
  lon: number
  accuracy?: number
  description?: string
}

// The untrimmed version of a change an approval card only shows part of.
export interface ConstructApproval {
  title: string
  lines: number
  body: string
}

// A pick-any question from an agent's ```form block.
export interface ConstructForm {
  question?: string
  options: { label: string; description?: string }[]
}

// Your answer to one: which form, and the labels you picked.
export interface ConstructFormResponse {
  eventId: string
  picked: string[]
}

export interface Message {
  eventId: string
  sender: string
  body: string
  formattedBody?: string
  imageUrl?: string
  imageMxc?: string
  imageWidth?: number
  imageHeight?: number
  fileMxc?: string
  // Set when the attachment is encrypted (content.file): imageMxc/fileMxc is
  // then its ciphertext, and this holds the key to decrypt it.
  mediaFile?: EncryptedFile
  fileName?: string
  fileMime?: string
  // Text sent with an image or file, in the same event.
  caption?: string
  location?: SharedLocation
  // Places an agent put in ```location blocks, shown as cards under its text.
  places?: SharedLocation[]
  form?: ConstructForm
  formResponse?: ConstructFormResponse
  // Your pick from a lettered list, and which one (com.construct.choice).
  choicePick?: { eventId: string, picked: string }
  // Your own message answering an approval card.
  answersApproval?: boolean
  // Why an agent wants this device's log (its ```log-request block).
  logRequest?: string
  // Your own message carrying one: shown folded.
  sharedLog?: boolean
  cards?: ConstructCard[]
  threads?: ConstructThread[]
  approval?: ConstructApproval
  toolProgress?: ToolProgressLine[]
  subagent?: SubagentCard
  artifact?: ConstructArtifact
  // A page an agent opened in the sidebar's Browser tab (com.construct.browser).
  browser?: ConstructBrowserPage
  // A pipeline's alerts or digest as rows (com.construct.alerts, lib/alerts.ts).
  alerts?: ConstructAlerts
  // A question to Sinan, looked into first (com.construct.question, lib/question.ts).
  question?: ConstructQuestion
  // One Linear issue to decide on (com.construct.triage, lib/triage.ts).
  triage?: ConstructTriage
  timestamp: number
  // Set when this message is a reply (m.in_reply_to); body has the quote
  // fallback already stripped. See lib/reply.ts.
  replyTo?: { eventId: string, sender?: string, text?: string }
  isOwnMessage: boolean
  // A third sender class beside you and the room's bot: another member making
  // requests in a room you share. Rendered attributed so their messages don't
  // read as the bot talking. See senderName.
  isPeerMessage?: boolean
  senderName?: string
  // Display name of whoever sent it, always resolved — see senderName for the
  // narrower peer-attribution field.
  authorName?: string
  isDecryptionFailure?: boolean
  isRead?: boolean
  reactions?: Record<string, string[]> // emoji → list of senderIds
  source?: string // com.construct.source — e.g. "voice"
  machine?: MachineMarker // com.construct.machine — posted by a bot, not a human
  // com.construct.interim — an agent's narration mid-turn; its run goes on.
  interim?: boolean
}

// Marks a message as machine-generated: a notification or orchestration event
// nobody typed. Agents use it to know the run was not user-initiated (see the
// construct-matrix adapter); the UI uses it to render such messages quietly so
// they don't read as someone talking to you.
export interface MachineMarker {
  kind?: string // "notification" | "task" | "result" | …
  source?: string // which component emitted it, e.g. "note-watcher"
}

export interface AuthState {
  accessToken: string
  userId: string
  deviceId: string
  homeserver: string
}
