import { moduleIds, type ModuleId, type Page } from '@/types'

// Preferences belong to this browser: how the dashboard looks and what it
// shows here. They never reach the server and do not change what is monitored.
export const themes = ['system', 'light', 'dark'] as const
export const accents = ['blue', 'violet', 'teal', 'green', 'amber', 'rose', 'graphite'] as const
export const timeFormats = ['system', '12h', '24h'] as const
export const refreshIntervals = [0, 15, 30, 60, 300] as const
export const startPages = [
  'overview',
  'services',
  'processes',
  'storage',
  'network',
  'system',
  'software',
  'tasks',
] as const satisfies readonly Page[]
export const widgetIds = [
  'issues',
  'tiles',
  'history',
  'services',
  'system',
  'tasks',
  'storage',
  'connectivity',
  'processes',
  'software',
] as const

export type Theme = (typeof themes)[number]
export type Accent = (typeof accents)[number]
export type TimeFormat = (typeof timeFormats)[number]
export type RefreshInterval = (typeof refreshIntervals)[number]
export type StartPage = (typeof startPages)[number]
export type WidgetId = (typeof widgetIds)[number]

export interface Preferences {
  theme: Theme
  accent: Accent
  timeFormat: TimeFormat
  startPage: StartPage
  // Seconds between automatic refreshes; 0 refreshes only on request.
  refreshSeconds: RefreshInterval
  // Modules hidden on this device while the server keeps monitoring them.
  hiddenModules: ModuleId[]
  // Overview sections turned off on this device.
  hiddenWidgets: WidgetId[]
}

export const defaultPreferences: Preferences = {
  theme: 'system',
  accent: 'blue',
  timeFormat: 'system',
  startPage: 'overview',
  refreshSeconds: 30,
  hiddenModules: [],
  hiddenWidgets: [],
}

export type PreferenceKey = keyof Preferences

const KEY = 'server-status.preferences'
const LEGACY_THEME_KEY = 'server-status.theme'

const oneOf =
  <T>(allowed: readonly T[]) =>
  (value: unknown): value is T =>
    allowed.includes(value as T)
const subset =
  <T>(allowed: readonly T[]) =>
  (value: unknown): value is T[] =>
    Array.isArray(value) && value.every((item) => allowed.includes(item as T))

const valid: { [K in PreferenceKey]: (value: unknown) => value is Preferences[K] } = {
  theme: oneOf(themes),
  accent: oneOf(accents),
  timeFormat: oneOf(timeFormats),
  startPage: oneOf(startPages),
  refreshSeconds: oneOf(refreshIntervals),
  hiddenModules: subset(moduleIds),
  hiddenWidgets: subset(widgetIds),
}

const same = (a: unknown, b: unknown): boolean =>
  Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n')
    : a === b

// Only what differs from the defaults is kept, so a later change of a default
// reaches everyone who never chose otherwise.
function readStored(): Partial<Preferences> {
  const stored: Partial<Preferences> = {}
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) || 'null')
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      for (const key of Object.keys(valid) as PreferenceKey[]) {
        const value = (parsed as Record<string, unknown>)[key]
        if (valid[key](value) && !same(value, defaultPreferences[key]))
          Object.assign(stored, { [key]: value })
      }
    // Before 7.0 only the theme was remembered, under its own key.
    const legacy = localStorage.getItem(LEGACY_THEME_KEY)
    if (!stored.theme && (legacy === 'dark' || legacy === 'light')) stored.theme = legacy
  } catch {
    /* Preferences still work for this visit without storage. */
  }
  return stored
}

let overrides: Partial<Preferences> | undefined
let snapshot: Preferences | undefined
const listeners = new Set<() => void>()

function current(): Partial<Preferences> {
  overrides ??= readStored()
  return overrides
}

function commit(next: Partial<Preferences>) {
  overrides = next
  snapshot = undefined
  try {
    if (Object.keys(next).length) localStorage.setItem(KEY, JSON.stringify(next))
    else localStorage.removeItem(KEY)
    localStorage.removeItem(LEGACY_THEME_KEY)
  } catch {
    /* Kept in memory when storage is blocked. */
  }
  for (const listener of listeners) listener()
}

export function getPreferences(): Preferences {
  snapshot ??= { ...defaultPreferences, ...current() }
  return snapshot
}

// The keys this device changed, in declaration order.
export function changedPreferences(): PreferenceKey[] {
  const stored = current()
  return (Object.keys(defaultPreferences) as PreferenceKey[]).filter((key) => key in stored)
}

export function setPreference<K extends PreferenceKey>(key: K, value: Preferences[K]) {
  const next = { ...current() }
  if (same(value, defaultPreferences[key])) delete next[key]
  else next[key] = value
  commit(next)
}

export function resetPreferences(keys?: PreferenceKey[]) {
  if (!keys) return commit({})
  const next = { ...current() }
  for (const key of keys) delete next[key]
  commit(next)
}

export function subscribePreferences(listener: () => void): () => void {
  listeners.add(listener)
  // Another tab of the same browser changed them.
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== KEY) return
    overrides = undefined
    snapshot = undefined
    listener()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

// Tests start each case from untouched storage.
export function forgetPreferencesCache() {
  overrides = undefined
  snapshot = undefined
}

export function resolvedTheme(theme: Theme): 'light' | 'dark' {
  if (theme !== 'system') return theme
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function hour12(format: TimeFormat): boolean | undefined {
  return format === 'system' ? undefined : format === '12h'
}

// The theme and accent live on the document, so the sign-in page and dialogs
// rendered outside the dashboard follow them too.
export function applyAppearance(theme: 'light' | 'dark', accent: Accent) {
  const root = document.documentElement
  root.classList.toggle('dark', theme === 'dark')
  if (accent === defaultPreferences.accent) delete root.dataset.accent
  else root.dataset.accent = accent
}
