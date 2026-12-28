/**
 * Short-lived xAI realtime client secrets for voice mode (BEN-390).
 * POST /api/xai-token → { value, expires_at }
 *
 * The browser opens wss://api.x.ai/v1/realtime with this secret as a
 * subprotocol, so the long-lived XAI_API_KEY never leaves Vercel. A secret
 * only has to be valid when the socket opens; the session outlives it.
 *
 * Gated by authorized() like every other intent endpoint: this deployment is
 * public, and an open mint would be free voice minutes for anyone.
 *
 * Env: XAI_API_KEY. Auth: x-intent-secret header. See _auth.js.
 */
import { authorized } from './_auth.js'
import { cors } from './_cors.js'

const TTL_S = 300

export default async function handler(req, res) {
  if (cors(req, res)) return
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' })
  if (!(await authorized(req))) return res.status(403).json({ error: 'forbidden' })
  res.setHeader('Cache-Control', 'no-store')

  const key = process.env.XAI_API_KEY
  if (!key) {
    return res.status(503).json({ error: 'Voice is not set up: add XAI_API_KEY in Vercel and redeploy.' })
  }

  let r
  try {
    r = await fetch('https://api.x.ai/v1/realtime/client_secrets', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ expires_after: { seconds: TTL_S } }),
    })
  } catch (err) {
    return res.status(502).json({ error: `Could not reach xAI: ${err?.message ?? err}` })
  }
  if (!r.ok) {
    const text = await r.text().catch(() => '')
    return res.status(502).json({ error: `xAI ${r.status}: ${text.slice(0, 300)}` })
  }
  const data = await r.json().catch(() => ({}))
  if (!data.value) return res.status(502).json({ error: 'xAI returned no client secret' })
  return res.status(200).json({ value: data.value, expires_at: data.expires_at })
}
