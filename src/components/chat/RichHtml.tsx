import { memo, useLayoutEffect, useRef } from 'react'

/**
 * Sanitized message HTML, patched in place rather than replaced.
 *
 * A streamed reply is edited a few times a second. dangerouslySetInnerHTML
 * threw the whole bubble away on each edit: every paragraph, list and code
 * block rebuilt, restyled and laid out again, images re-decoded, code blocks
 * scrolled back to the left. Morphing keeps every node that did not change,
 * which while a reply streams is everything but its tail.
 *
 * `html` must already be sanitized; this only moves nodes parsed from it.
 */
function RichHtmlInner({ html, className }: { html: string; className?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const shown = useRef<string | null>(null)
  // Layout effect: filled before paint, and before the parent's layout
  // effects measure the timeline (scroll restore on open).
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || shown.current === html) return
    if (shown.current === null) {
      el.innerHTML = html
    } else {
      const tpl = document.createElement('template')
      tpl.innerHTML = html
      morphChildren(el, tpl.content)
    }
    shown.current = html
  }, [html])
  return <div ref={ref} className={className} />
}

function morphChildren(from: Node, to: Node) {
  // Snapshot: appending a node moves it out of `to`.
  const want = Array.from(to.childNodes)
  for (let i = 0; i < want.length; i++) {
    const next = want[i]
    const have = from.childNodes[i]
    if (!have) { from.appendChild(next); continue }
    if (have.isEqualNode(next)) continue
    if (have.nodeType !== next.nodeType || have.nodeName !== next.nodeName) {
      from.replaceChild(next, have)
      continue
    }
    if (have.nodeType !== Node.ELEMENT_NODE) {
      if (have.nodeValue !== next.nodeValue) have.nodeValue = next.nodeValue
      continue
    }
    syncAttributes(have as Element, next as Element)
    morphChildren(have, next)
  }
  while (from.childNodes.length > want.length) from.removeChild(from.lastChild!)
}

function syncAttributes(a: Element, b: Element) {
  for (const { name } of Array.from(a.attributes)) if (!b.hasAttribute(name)) a.removeAttribute(name)
  for (const { name, value } of Array.from(b.attributes)) if (a.getAttribute(name) !== value) a.setAttribute(name, value)
}

export const RichHtml = memo(RichHtmlInner)
