import { useEffect, useState } from 'react'
import { getClient } from '../lib/matrix'
import { resolveMediaUrl } from '../lib/mediaUrl'
import type { ConstructArtifact } from '../types'
import { FRAME_TEXT_ZOOM_SCRIPT, needsFrameTextZoom } from '../lib/frameTextZoom'
import { FRAME_LINK_SCRIPT, injectsFrameLinks, useFramesParked } from '../lib/frameHandoff'

// claude.ai serves a published page inside this skeleton, so a page written
// for it has no doctype or head of its own; without one it renders in quirks
// mode. Links open outside the frame, as they do on claude.ai.
const SKELETON_HEAD =
  '<!doctype html><html><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">' +
  '<base target="_blank">' +
  '<style>body{margin:0;font:14px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif}' +
  'img{max-width:100%}[hidden]{display:none!important}</style></head><body>'

function wrapArtifactPage(html: string): string {
  // On native, links go through the app's handoff (frameHandoff.ts) instead of
  // a popup from inside the frame.
  const extra = (injectsFrameLinks() ? FRAME_LINK_SCRIPT : '') + (needsFrameTextZoom() ? FRAME_TEXT_ZOOM_SCRIPT : '')
  if (/^\s*(<!doctype|<html)/i.test(html)) {
    // A full document: only make its links leave the frame.
    return /<head[^>]*>/i.test(html)
      ? html.replace(/<head[^>]*>/i, (m) => `${m}<base target="_blank">${extra}`)
      : html.replace(/^(\s*<!doctype[^>]*>)?/i, (m) => `${m}${extra}`)
  }
  return `${SKELETON_HEAD}${extra}${html}</body></html>`
}

/**
 * The in-app copy of a page an agent published to claude.ai. Sandboxed with
 * scripts but no same-origin: the page runs, and can't reach the app, its
 * session or its storage. Features that need claude.ai itself (shared data,
 * comments, live sources) only work there.
 */
export default function ArtifactPreview({ snapshot, title }: {
  snapshot: NonNullable<ConstructArtifact['snapshot']>
  title: string
}) {
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const parked = useFramesParked()

  // One page per mount: the sidebar keys this by the copy's mxc, so a new
  // version starts fresh rather than resetting state here.
  //
  // The page goes in as a blob: URL, not srcDoc. A copy can be most of a
  // megabyte of inline data: URI images; as srcDoc that whole string is an
  // attribute on the app's DOM, held by React and by WebKit's DOM, and copied
  // again on every navigation of the frame. On the Mac app those frames
  // piled up across rooms and the web view hung (Dec 3). A blob is held once,
  // outside the DOM, and is freed when the preview goes away.
  useEffect(() => {
    let live = true
    let blobUrl: string | null = null
    const encrypted = snapshot.file ? { file: snapshot.file, mimetype: 'text/html' } : undefined
    resolveMediaUrl(getClient(), snapshot.mxc, undefined, undefined, undefined, encrypted)
      .then((url) => (url ? fetch(url).then((r) => r.text()) : null))
      .then((text) => {
        if (!live) return
        if (!text) { setFailed(true); return }
        blobUrl = URL.createObjectURL(new Blob([wrapArtifactPage(text)], { type: 'text/html;charset=utf-8' }))
        setSrc(blobUrl)
      })
      .catch(() => { if (live) setFailed(true) })
    return () => {
      live = false
      if (blobUrl) URL.revokeObjectURL(blobUrl)
    }
  }, [snapshot.mxc, snapshot.file])

  if (failed) return <p className="artifact-preview-note">Couldn't load the in-app copy. Open it on claude.ai instead.</p>
  if (!src) return <div className="artifact-preview-loading" aria-label="Loading" />
  if (parked) return <div className="artifact-frame-parked" />
  return (
    <iframe
      className="artifact-frame"
      title={title}
      // No allow-same-origin: the blob is the app's origin, the frame isn't.
      sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"
      src={src}
    />
  )
}
