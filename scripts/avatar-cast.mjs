// Which icon of a cast a room should wear. Kept apart from the bot so it can
// be tested without a homeserver (scripts/test-avatar-cast.mjs).

function hash(text) {
  // FNV-1a, then MurmurHash3's finaliser, so the low bits are mixed too.
  let h = 2166136261
  for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return h >>> 0
}

/**
 * The icon in `cast` that the fewest open rooms wear, `seed` choosing between
 * equals. `worn` is one entry per open room; entries outside the cast (an
 * avatar the user chose, another provider's) are ignored.
 */
export function leastWorn(cast, worn, seed) {
  if (!cast.length) return undefined
  const count = new Map(cast.map((icon) => [icon, 0]))
  for (const icon of worn) if (count.has(icon)) count.set(icon, count.get(icon) + 1)
  const fewest = Math.min(...count.values())
  const free = cast.filter((icon) => count.get(icon) === fewest)
  return free[hash(seed) % free.length]
}

/**
 * The avatar changes that bring existing rooms onto their cast, as
 * [{ id, icon }]. A room already wearing an icon of its cast keeps it, so
 * rooms do not change face on every restart. An avatar the user chose (not in
 * `known`) is never replaced. Open rooms choose before archived ones, and
 * archived rooms do not use up an icon.
 *
 * rooms: [{ id, cast, current, archived }]
 */
export function planAvatars(rooms, known) {
  const ours = new Set(known)
  const worn = rooms.filter((r) => !r.archived && r.current).map((r) => r.current)
  const changes = []
  for (const room of [...rooms].sort((a, b) => Number(!!a.archived) - Number(!!b.archived))) {
    if (!room.cast.length || room.cast.includes(room.current)) continue
    if (room.current && !ours.has(room.current)) continue
    const icon = leastWorn(room.cast, worn, room.id)
    if (!room.archived) worn.push(icon)
    changes.push({ id: room.id, icon })
  }
  return changes
}
