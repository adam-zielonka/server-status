import { useEffect, useSyncExternalStore } from 'react'
import {
  applyAppearance,
  getPreferences,
  subscribePreferences,
  type Preferences,
} from '@/lib/preferences'

// This device's preferences; every user of the hook re-renders when one changes.
export function usePreferences(): Preferences {
  return useSyncExternalStore(subscribePreferences, getPreferences, getPreferences)
}

const systemTheme = () => window.matchMedia('(prefers-color-scheme: dark)')
function subscribeSystemTheme(listener: () => void) {
  const media = systemTheme()
  media.addEventListener('change', listener)
  return () => media.removeEventListener('change', listener)
}

// The theme in use: the chosen one, or the system's while it is followed.
export function useResolvedTheme(): 'light' | 'dark' {
  const { theme } = usePreferences()
  const systemDark = useSyncExternalStore(
    subscribeSystemTheme,
    () => systemTheme().matches,
    () => false,
  )
  return theme === 'system' ? (systemDark ? 'dark' : 'light') : theme
}

export function useAppearance() {
  const theme = useResolvedTheme()
  const { accent } = usePreferences()
  useEffect(() => applyAppearance(theme, accent), [theme, accent])
}
