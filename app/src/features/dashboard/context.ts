import { createContext, useContext } from 'react'
import type { ModuleStates } from '@/lib/modules'
import type { Route } from '@/lib/navigation'
import type { SettingsState } from '@/types'

export interface DashboardContextValue {
  // What this server measures and this device shows.
  modules: ModuleStates
  settings: SettingsState
  go: (route: Route) => void
}

export const DashboardContext = createContext<DashboardContextValue | null>(null)

export function useDashboard(): DashboardContextValue {
  const value = useContext(DashboardContext)
  if (!value) throw new Error('useDashboard must be used inside the dashboard')
  return value
}
