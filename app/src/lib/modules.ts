import {
  Activity,
  Archive,
  Boxes,
  CalendarCheck,
  Cloud,
  Cpu,
  Database,
  FolderOpen,
  HardDrive,
  Network,
  PackageCheck,
  Plug,
  Server,
  Waypoints,
  type LucideIcon,
} from 'lucide-react'
import type { ModuleId, Modules, Page } from '@/types'
import { moduleIds } from '@/types'
import type { SettingsSection } from './settings-catalog'

export type ContentPage = Exclude<Page, 'settings'>

export interface ModuleInfo {
  id: ModuleId
  label: string
  description: string
  icon: LucideIcon
  page: ContentPage
  // Collector modules need the collector installed; the others are read by
  // the API when a page asks for them.
  source: 'collector' | 'api'
  // Where the module is configured, when it has anything to configure.
  settings?: SettingsSection
}

// The order here is the order of every list of modules in the interface.
export const modules: ModuleInfo[] = [
  {
    id: 'resources',
    label: 'Resources',
    description: 'CPU, memory and disk usage with a 24-hour history.',
    icon: Activity,
    page: 'overview',
    source: 'collector',
    settings: 'collection',
  },
  {
    id: 'services',
    label: 'Services',
    description: 'State, uptime and restarts of systemd units.',
    icon: Boxes,
    page: 'services',
    source: 'collector',
    settings: 'services',
  },
  {
    id: 'ports',
    label: 'Port checks',
    description: 'Whether chosen TCP ports accept connections.',
    icon: Plug,
    page: 'services',
    source: 'api',
    settings: 'services',
  },
  {
    id: 'processes',
    label: 'Processes',
    description: 'What is using CPU and memory, grouped by service.',
    icon: Cpu,
    page: 'processes',
    source: 'collector',
  },
  {
    id: 'filesystems',
    label: 'Filesystems',
    description: 'Capacity and usage of mounted filesystems.',
    icon: HardDrive,
    page: 'storage',
    source: 'api',
  },
  {
    id: 'directories',
    label: 'Directories',
    description: 'Size and growth of chosen directories.',
    icon: FolderOpen,
    page: 'storage',
    source: 'collector',
    settings: 'storage',
  },
  {
    id: 'databases',
    label: 'Databases',
    description: 'Size, connections and encryption of databases.',
    icon: Database,
    page: 'storage',
    source: 'collector',
    settings: 'storage',
  },
  {
    id: 'backup_stores',
    label: 'Backup storage',
    description: 'Capacity and retained copies reported by a backup checker.',
    icon: Archive,
    page: 'storage',
    source: 'collector',
    settings: 'storage',
  },
  {
    id: 'network',
    label: 'Network interfaces',
    description: 'Addresses and traffic counters of each interface.',
    icon: Network,
    page: 'network',
    source: 'api',
  },
  {
    id: 'tailscale',
    label: 'Tailscale',
    description: 'Node state, key expiry and shared routes.',
    icon: Waypoints,
    page: 'network',
    source: 'collector',
  },
  {
    id: 'tunnels',
    label: 'Cloudflare Tunnels',
    description: 'Connector readiness and edge connections.',
    icon: Cloud,
    page: 'network',
    source: 'collector',
    settings: 'network',
  },
  {
    id: 'system',
    label: 'System',
    description: 'Operating system, memory breakdown, load and allocation.',
    icon: Server,
    page: 'system',
    source: 'api',
  },
  {
    id: 'tasks',
    label: 'Tasks & backups',
    description: 'Results and schedules of systemd tasks and GitHub workflows.',
    icon: CalendarCheck,
    page: 'tasks',
    source: 'collector',
    settings: 'tasks',
  },
  {
    id: 'software',
    label: 'Software updates',
    description: 'Installed tools and packages compared with their releases.',
    icon: PackageCheck,
    page: 'software',
    source: 'collector',
    settings: 'software',
  },
]

export const moduleInfo = Object.fromEntries(modules.map((item) => [item.id, item])) as Record<
  ModuleId,
  ModuleInfo
>

export interface ModuleState {
  // Turned on in the server's settings.
  on: boolean
  // Hidden on this device only.
  hidden: boolean
  // The server has a source for it: collector modules need the collector.
  available: boolean
  // Shown here: on, available and not hidden.
  visible: boolean
}

export type ModuleStates = Record<ModuleId, ModuleState>

export function moduleStates(
  server: Modules | undefined,
  hidden: readonly ModuleId[],
  collector: boolean,
): ModuleStates {
  return Object.fromEntries(
    moduleIds.map((id) => {
      const on = server?.[id] ?? false
      // Without the collector the resource tiles still show memory and disk
      // from the API, so that module stays available; its history does not.
      const available = collector || moduleInfo[id].source === 'api' || id === 'resources'
      const isHidden = hidden.includes(id)
      return [id, { on, hidden: isHidden, available, visible: on && available && !isHidden }]
    }),
  ) as ModuleStates
}

export const visible = (states: ModuleStates, ...ids: ModuleId[]): boolean =>
  ids.some((id) => states[id].visible)
