/**
 * True where a finger is the main pointer (iPad, iPhone), so focusing a field
 * raises the on-screen keyboard. The Mac app runs as an iPad app but is used
 * with a mouse and a real keyboard, so it doesn't count.
 */
export function isTouchFirst(): boolean {
  return window.matchMedia('(pointer: coarse)').matches
    && !document.documentElement.classList.contains('mac-app')
}
