export type ThemeMode = 'light' | 'dark' | 'system'
export type AccentName = 'violet' | 'blue' | 'indigo' | 'emerald' | 'rose' | 'orange' | 'teal' | 'custom'

export type AppearancePreferences = {
  theme: ThemeMode
  accent: AccentName
  customAccent: string
  density: 'comfortable' | 'compact'
  fontSize: 'small' | 'medium' | 'large'
  corners: 'rounded' | 'sharp'
  sidebar: 'expanded' | 'collapsed'
}

export const DEFAULT_APPEARANCE: AppearancePreferences = {
  theme: 'light', accent: 'violet', customAccent: '#7655d9',
  density: 'comfortable', fontSize: 'medium', corners: 'rounded', sidebar: 'expanded',
}

export const APPEARANCE_KEY = 'docvault:appearance:v2'

export function readAppearance(): AppearancePreferences {
  try {
    const saved = JSON.parse(localStorage.getItem(APPEARANCE_KEY) || '{}')
    return { ...DEFAULT_APPEARANCE, ...saved }
  } catch {
    return { ...DEFAULT_APPEARANCE }
  }
}

export function applyAppearance(preferences: AppearancePreferences) {
  const root = document.documentElement
  const effectiveTheme = preferences.theme === 'system'
    ? (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : preferences.theme
  const accents: Record<Exclude<AccentName, 'custom'>, string> = {
    violet: '#7655d9', blue: '#2878d0', indigo: '#4f46e5', emerald: '#15966b',
    rose: '#df5278', orange: '#d97706', teal: '#0d9488',
  }
  root.dataset.dvTheme = effectiveTheme
  root.dataset.dvThemeMode = preferences.theme
  root.dataset.dvAccent = preferences.accent
  root.dataset.dvDensity = preferences.density
  root.dataset.dvFontSize = preferences.fontSize
  root.dataset.dvCorners = preferences.corners
  root.dataset.dvSidebar = preferences.sidebar
  root.style.setProperty('--dv-accent', preferences.accent === 'custom' ? preferences.customAccent : accents[preferences.accent])
  root.style.setProperty('--dv-accent-soft', `${preferences.accent === 'custom' ? preferences.customAccent : accents[preferences.accent]}1a`)
}

export function saveAppearance(preferences: AppearancePreferences) {
  localStorage.setItem(APPEARANCE_KEY, JSON.stringify(preferences))
  applyAppearance(preferences)
  window.dispatchEvent(new CustomEvent('docvault:appearance-updated', { detail: preferences }))
}

export function initializeAppearance() {
  applyAppearance(readAppearance())
  const media = window.matchMedia?.('(prefers-color-scheme: dark)')
  media?.addEventListener?.('change', () => {
    const preferences = readAppearance()
    if (preferences.theme === 'system') applyAppearance(preferences)
  })
}
