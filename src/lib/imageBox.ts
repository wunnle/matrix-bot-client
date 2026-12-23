import type { Message } from '../types'

const IMAGE_WIDTH = 260 // .msg-image's max-width

/** The size a picture will take, when its message says. Smaller pictures keep
 *  their own size, so there is nothing to hold for them. */
export function imageBox(msg: Message) {
  if (!msg.imageMxc || !msg.imageHeight || (msg.imageWidth ?? 0) < IMAGE_WIDTH) return undefined
  return { width: IMAGE_WIDTH, aspectRatio: `${msg.imageWidth} / ${msg.imageHeight}` }
}
