import type { Message } from '../../types'
import { imageBox } from '../../lib/imageBox'

/** A picture in the chat, or an empty box of its size until it has loaded, so
 *  the messages around it don't move. */
export default function MessageImage({ msg, imageUrl, onOpenLightbox }: {
  msg: Message
  imageUrl?: string
  onOpenLightbox: (url: string, alt: string) => void
}) {
  const alt = msg.body || 'image'
  if (!imageUrl) return <div className="msg-image msg-image-loading" style={imageBox(msg)} role="img" aria-label={alt} />
  return <img src={imageUrl} alt={alt} className="msg-image" style={imageBox(msg)} onClick={e => { e.stopPropagation(); onOpenLightbox(imageUrl, alt) }} />
}
