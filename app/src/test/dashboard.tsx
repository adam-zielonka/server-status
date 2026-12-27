import type { ReactNode } from 'react'
import { DashboardContext } from '@/features/dashboard/context'
import { demoEndpoint } from '@/lib/demo'
import { moduleStates } from '@/lib/modules'
import type { Route } from '@/lib/navigation'
import type { ModuleId, Modules, SettingsState } from '@/types'

// Gives a page what the dashboard would: the server's settings and which
// modules are shown. Everything is on unless a test says otherwise.
export function InDashboard({
  children,
  off = [],
  hidden = [],
  collector = true,
  settings = demoEndpoint('settings'),
  go = () => {},
}: {
  children: ReactNode
  // Modules turned off for everyone.
  off?: ModuleId[]
  // Modules hidden on this device.
  hidden?: ModuleId[]
  collector?: boolean
  settings?: SettingsState
  go?: (route: Route) => void
}) {
  const modules = { ...settings.values.modules } as Modules
  for (const id of off) modules[id] = false
  const state: SettingsState = {
    ...settings,
    values: { ...settings.values, modules },
    collector: { ...settings.collector, enabled: collector },
  }
  return (
    <DashboardContext.Provider
      value={{ modules: moduleStates(modules, hidden, collector), settings: state, go }}
    >
      {children}
    </DashboardContext.Provider>
  )
}
