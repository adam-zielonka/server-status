import {
  Boxes,
  CalendarCheck,
  Cpu,
  HardDrive,
  LayoutDashboard,
  Network,
  PackageCheck,
  Server,
  Settings,
  type LucideIcon,
} from 'lucide-react'
import type { MouseEvent } from 'react'
import type { ModuleId, Page } from '@/types'
import { visible, type ModuleStates } from './modules'
import { settingsSections, type SettingsSection } from './settings-catalog'

export interface PageInfo {
  id: Page
  label: string
  icon: LucideIcon
  description: string
  // A page is listed while at least one of its modules is shown. Overview and
  // Settings do not depend on modules.
  modules: ModuleId[]
}

export const pages: PageInfo[] = [
  {
    id: 'overview',
    label: 'Overview',
    icon: LayoutDashboard,
    description: 'The state of this server at a glance.',
    modules: [],
  },
  {
    id: 'services',
    label: 'Services',
    icon: Boxes,
    description: 'Service health, uptime and listening ports.',
    modules: ['services', 'ports'],
  },
  {
    id: 'processes',
    label: 'Processes',
    icon: Cpu,
    description: 'What is using CPU and memory.',
    modules: ['processes'],
  },
  {
    id: 'storage',
    label: 'Storage',
    icon: HardDrive,
    description: 'Disks, directories, databases and backup storage.',
    modules: ['filesystems', 'directories', 'databases', 'backup_stores'],
  },
  {
    id: 'network',
    label: 'Network',
    icon: Network,
    description: 'Interfaces, Tailscale and Cloudflare Tunnels.',
    modules: ['network', 'tailscale', 'tunnels'],
  },
  {
    id: 'system',
    label: 'System',
    icon: Server,
    description: 'Operating system, memory, load and allocation.',
    modules: ['system'],
  },
  {
    id: 'software',
    label: 'Software',
    icon: PackageCheck,
    description: 'Installed tools and available updates.',
    modules: ['software'],
  },
  {
    id: 'tasks',
    label: 'Tasks & backups',
    icon: CalendarCheck,
    description: 'Scheduled maintenance and backups.',
    modules: ['tasks'],
  },
  {
    id: 'settings',
    label: 'Settings',
    icon: Settings,
    description: 'Choose what this dashboard shows and monitors.',
    modules: [],
  },
]

export const pageInfo = Object.fromEntries(pages.map((page) => [page.id, page])) as Record<
  Page,
  PageInfo
>

// The pages offered in the navigation, in order. Settings is reached from its
// own link, so it is not part of this list.
export function visiblePages(states: ModuleStates): PageInfo[] {
  return pages.filter(
    (page) =>
      page.id !== 'settings' && (page.modules.length === 0 || visible(states, ...page.modules)),
  )
}

export interface Route {
  page: Page
  // Only for the settings page.
  section?: SettingsSection
}

export const defaultSettingsSection: SettingsSection = 'modules'

export function routeFromHash(hash = window.location.hash): Route | undefined {
  const [name, section] = hash.replace(/^#/, '').split('/')
  const page = pages.find((item) => item.id === name)?.id
  if (!page) return undefined
  if (page !== 'settings') return section === undefined ? { page } : undefined
  const known = settingsSections.find((item) => item.id === section)?.id
  if (section !== undefined && !known) return undefined
  return { page, section: known ?? defaultSettingsSection }
}

export function hashFor(route: Route): string {
  return route.page === 'settings' && route.section && route.section !== defaultSettingsSection
    ? `#settings/${route.section}`
    : `#${route.page}`
}

export const sameRoute = (a: Route, b: Route): boolean =>
  a.page === b.page &&
  (a.section ?? defaultSettingsSection) === (b.section ?? defaultSettingsSection)

// Keep native open-in-new-tab and modified clicks working.
export function navigateLink(event: MouseEvent<HTMLAnchorElement>, go: () => void) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  go()
}
