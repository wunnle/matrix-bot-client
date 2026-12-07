export type AgentProvider = 'claude' | 'codex'

const CODEX_DEFAULT_MODEL = 'gpt-6.1-sol'

/**
 * Where a Claude room works. Personal is the bot's default repo with all of
 * ~/.claude; any other scope is an isolated repo on the Pi (a `.construct-scope`
 * file in it makes the bot leave out the personal setup, BEN-389).
 */
export type SpawnScope = { id: string, label: string, path: string | null }
export const SPAWN_SCOPES: SpawnScope[] = [
  { id: 'personal', label: 'Personal', path: null },
  { id: 'colonist', label: 'Colonist', path: '~/scopes/colonist' },
]

/** A scope's tab label; one this build doesn't list is shown capitalised. */
export function scopeLabel(id: string): string {
  return SPAWN_SCOPES.find((s) => s.id === id)?.label ?? id.charAt(0).toUpperCase() + id.slice(1)
}

export function spawnCommand(provider: AgentProvider, scope: string = 'personal'): string {
  if (provider === 'claude') {
    const where = SPAWN_SCOPES.find((s) => s.id === scope)?.path
    return where ? `!spawn ${where}` : '!spawn'
  }
  if (provider === 'codex') return `!spawn ${CODEX_DEFAULT_MODEL}`
  throw new Error(`Unknown agent provider: ${provider}`)
}

export function createSpawnGate() {
  let active = false
  return {
    begin() {
      if (active) return false
      active = true
      return true
    },
    end() { active = false },
  }
}
