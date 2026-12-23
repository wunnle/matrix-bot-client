/** The app's look, kept per device: an OLED phone and an LCD iPad want
 *  different grounds. Colours live in styles/base.css. */
export type Theme = 'default' | 'black'

export const THEMES: { id: Theme; label: string }[] = [
  { id: 'default', label: 'Default' },
  { id: 'black', label: 'True black' },
]

const THEME_KEY = 'construct:theme'

export function getTheme(): Theme {
  try { return localStorage.getItem(THEME_KEY) === 'black' ? 'black' : 'default' } catch { return 'default' }
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme
}

export function setTheme(theme: Theme): void {
  applyTheme(theme)
  try { localStorage.setItem(THEME_KEY, theme) } catch { /* storage unavailable: lasts until reload */ }
}
