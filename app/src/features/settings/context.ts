import { createContext, useContext } from 'react'
import type { SettingsChanges } from '@/hooks/use-settings'
import type { SettingsState } from '@/types'

export interface SettingsContextValue extends SettingsChanges {
  state: SettingsState
  // Server settings can be changed here: the data directory is writable.
  editable: boolean
}

export const SettingsContext = createContext<SettingsContextValue | null>(null)

export function useSettingsContext(): SettingsContextValue {
  const value = useContext(SettingsContext)
  if (!value) throw new Error('Settings controls must be used inside the settings page')
  return value
}
