import type { ModuleId } from '@/types'
import type { WidgetId } from './preferences'

export interface WidgetInfo {
  id: WidgetId
  label: string
  description: string
  // A section needs at least one of these modules; none means it is always
  // available.
  modules: ModuleId[]
}

// The order here is the order on the Overview page.
export const widgets: WidgetInfo[] = [
  {
    id: 'issues',
    label: 'Issues',
    description: 'Everything that currently needs attention, most severe first.',
    modules: [],
  },
  {
    id: 'tiles',
    label: 'Resource tiles',
    description: 'Current CPU, memory and disk usage.',
    modules: ['resources'],
  },
  {
    id: 'history',
    label: 'Resource history',
    description: 'The 24-hour chart of CPU, memory and disk usage.',
    modules: ['resources'],
  },
  {
    id: 'services',
    label: 'Service health',
    description: 'Monitored services, those needing attention first.',
    modules: ['services'],
  },
  {
    id: 'system',
    label: 'System at a glance',
    description: 'Host name, operating system, uptime and allocation.',
    modules: ['system'],
  },
  {
    id: 'tasks',
    label: 'Recent tasks & backups',
    description: 'The latest results of scheduled jobs.',
    modules: ['tasks'],
  },
  {
    id: 'storage',
    label: 'Storage',
    description: 'Fullest filesystems, databases and backup storage.',
    modules: ['filesystems', 'databases', 'backup_stores'],
  },
  {
    id: 'connectivity',
    label: 'Connectivity',
    description: 'Tailscale, Cloudflare Tunnels and port checks in one place.',
    modules: ['tailscale', 'tunnels', 'ports'],
  },
  {
    id: 'processes',
    label: 'Top processes',
    description: 'The services and programs using the most memory.',
    modules: ['processes'],
  },
  {
    id: 'software',
    label: 'Software updates',
    description: 'How many updates are available, and for what.',
    modules: ['software'],
  },
]
