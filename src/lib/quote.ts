import type { Message } from '../types'
import { parseActions } from './actions'
import { shortUserId } from './chatFormat'

/** How a quoted message reads in a reply's quote and the composer preview. */
export const quoteAuthor = (m: Message) => (m.isOwnMessage ? 'You' : m.authorName || shortUserId(m.sender))
export const quoteText = (m: Message) => (m.imageMxc ? (m.caption || 'Photo')
  : m.fileMxc ? (m.fileName || 'File')
  : m.location ? 'Location'
  : (m.isOwnMessage ? m.body : parseActions(m.body).text).trim() || m.cards?.[0]?.title || 'Message')
