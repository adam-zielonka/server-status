import { modules } from './modules'
import { widgets } from './overview'
import type { PreferenceKey } from './preferences'

// Who a setting applies to: this browser only, or everyone using the server.
export type SettingScope = 'device' | 'server'

export const settingsSections = [
  {
    id: 'modules',
    group: 'Dashboard',
    label: 'Modules',
    description:
      'Turn off the parts of the dashboard you do not need. A module that is off for everyone is no longer measured at all.',
  },
  {
    id: 'overview',
    group: 'Dashboard',
    label: 'Overview',
    description: 'Choose the sections of the Overview page on this device.',
  },
  {
    id: 'alerts',
    group: 'Dashboard',
    label: 'Alerts',
    description: 'When a reading is reported as an issue.',
  },
  {
    id: 'general',
    group: 'This device',
    label: 'General',
    description: 'How the dashboard behaves in this browser.',
  },
  {
    id: 'appearance',
    group: 'This device',
    label: 'Appearance',
    description: 'How the dashboard looks in this browser.',
  },
  {
    id: 'services',
    group: 'Monitoring',
    label: 'Services & ports',
    description: 'The systemd units and TCP ports that are watched.',
  },
  {
    id: 'storage',
    group: 'Monitoring',
    label: 'Storage',
    description: 'Directories, databases and backup storage.',
  },
  {
    id: 'network',
    group: 'Monitoring',
    label: 'Network',
    description: 'Cloudflare Tunnel connectors.',
  },
  {
    id: 'tasks',
    group: 'Monitoring',
    label: 'Tasks & backups',
    description: 'Scheduled systemd tasks and GitHub Actions workflows.',
  },
  {
    id: 'software',
    group: 'Monitoring',
    label: 'Software',
    description: 'Tools and packages compared with their releases.',
  },
  {
    id: 'collection',
    group: 'Monitoring',
    label: 'Collection',
    description: 'How often slower sources are refreshed and what 100% CPU means.',
  },
  {
    id: 'server',
    group: 'Server',
    label: 'Configuration file',
    description: 'Managed as root in the configuration file and shown here for reference.',
  },
  {
    id: 'about',
    group: 'Server',
    label: 'About',
    description: 'Version, documentation and restoring defaults.',
  },
] as const

export type SettingsSection = (typeof settingsSections)[number]['id']
export const sectionInfo = Object.fromEntries(
  settingsSections.map((section) => [section.id, section]),
) as Record<SettingsSection, (typeof settingsSections)[number]>

export interface SettingInfo {
  // Stable identifier, also the element id a search result scrolls to.
  id: string
  section: SettingsSection
  title: string
  description: string
  // Extra words a search should match.
  keywords?: string
  // What the setting is stored as: a path below the server's monitoring
  // settings, a preference of this device, or both for a module.
  path?: string
  preference?: PreferenceKey
}

const device = (
  section: SettingsSection,
  preference: PreferenceKey,
  title: string,
  description: string,
  keywords?: string,
): SettingInfo => ({
  id: `device-${preference}`,
  section,
  title,
  description,
  keywords,
  preference,
})

const server = (
  section: SettingsSection,
  path: string,
  title: string,
  description: string,
  keywords?: string,
): SettingInfo => ({
  id: `server-${path.replace(/[._]/g, '-')}`,
  section,
  title,
  description,
  keywords,
  path,
})

// Every setting, in the order it appears. Rows take their text from here, so
// what a search finds is exactly what the page shows.
export const settings: SettingInfo[] = [
  ...modules.map((item): SettingInfo => ({
    id: `module-${item.id.replace(/_/g, '-')}`,
    section: 'modules',
    title: item.label,
    description: item.description,
    keywords: 'module hide show turn off disable enable',
    path: `modules.${item.id}`,
    preference: 'hiddenModules',
  })),
  ...widgets.map((item): SettingInfo => ({
    id: `widget-${item.id}`,
    section: 'overview',
    title: item.label,
    description: item.description,
    keywords: 'overview section widget card hide show',
    preference: 'hiddenWidgets',
  })),
  server(
    'alerts',
    'alerts.cpu_percent',
    'High CPU usage',
    'Report an issue when average CPU usage reaches this share of capacity.',
    'threshold warning percent',
  ),
  server(
    'alerts',
    'alerts.memory_percent',
    'High memory usage',
    'Report an issue when the memory working set reaches this share of the limit.',
    'threshold warning percent ram',
  ),
  server(
    'alerts',
    'alerts.disk_percent',
    'High disk usage',
    'Report an issue when the root filesystem is this full.',
    'threshold warning percent space',
  ),
  server(
    'alerts',
    'alerts.software_updates',
    'Available updates',
    'Count available software updates as an issue. Turn off to see them only on the Software page.',
    'upgrade apt notification',
  ),
  server(
    'alerts',
    'alerts.tailscale_key_days',
    'Tailscale key expiry',
    'Report an issue this many days before the node key expires. 0 reports only an expired key.',
    'warning days',
  ),
  device(
    'general',
    'startPage',
    'Start page',
    'The page opened when the dashboard loads without a link to a specific page.',
    'home default landing',
  ),
  device(
    'general',
    'refreshSeconds',
    'Automatic refresh',
    'How often readings are reloaded while the dashboard is open.',
    'interval reload polling live',
  ),
  device(
    'general',
    'timeFormat',
    'Time format',
    'How times of day are written.',
    'clock 12 24 hour am pm',
  ),
  device('appearance', 'theme', 'Theme', 'Light, dark, or the same as your system.', 'dark mode'),
  device(
    'appearance',
    'accent',
    'Accent color',
    'The color of selected items, buttons and links.',
    'colour highlight',
  ),
  server(
    'services',
    'services',
    'Services',
    'systemd units whose state, uptime and restarts are tracked.',
    'systemd unit daemon',
  ),
  server(
    'services',
    'ports.hosts',
    'Hosts',
    'Addresses or host names on which every port below is checked.',
    'port address ip',
  ),
  server(
    'services',
    'ports.services',
    'Ports',
    'TCP ports checked on every listed host.',
    'port tcp listening',
  ),
  server(
    'storage',
    'directories',
    'Directories',
    'Directory sizes and growth, measured without reading file contents.',
    'folder du size',
  ),
  server(
    'storage',
    'databases',
    'Databases',
    'Size against a capacity you choose. Credentials stay in the referenced private files.',
    'postgres mysql mariadb',
  ),
  server(
    'storage',
    'backup_stores',
    'Backup storage',
    'Capacity measurements written by a separate backup checker.',
    'backup copies remote',
  ),
  server(
    'network',
    'discover_tunnels',
    'Discover running connectors',
    'Adds cloudflared processes started with a loopback --metrics address. Listed tunnels take precedence for the same port.',
    'cloudflare cloudflared automatic',
  ),
  server(
    'network',
    'tunnels',
    'Cloudflare Tunnels',
    'Local cloudflared connectors, read from their loopback metrics port.',
    'cloudflare cloudflared',
  ),
  server(
    'tasks',
    'tasks',
    'Tasks',
    'A task is overdue when its last success is older than the chosen age.',
    'systemd timer github actions workflow backup cron',
  ),
  server(
    'software',
    'software.apt',
    'APT package updates',
    'List upgradable packages from the local package index.',
    'debian ubuntu upgrade',
  ),
  server(
    'software',
    'software.tools',
    'Tools',
    'Installed versions compared with a release source. A tool runs only through a command registered in the configuration file.',
    'npm github node go version',
  ),
  server(
    'collection',
    'cpu_capacity_cores',
    'CPU capacity',
    'The number of logical CPUs that counts as 100%. Automatic uses the limits visible to the container.',
    'cores calibration percent',
  ),
  server(
    'collection',
    'intervals.directories_seconds',
    'Directory scans',
    'How often directory sizes are measured.',
    'interval du',
  ),
  server(
    'collection',
    'intervals.remote_seconds',
    'GitHub workflows and databases',
    'How often sources that need a network request are checked.',
    'interval remote',
  ),
  server(
    'collection',
    'intervals.software_seconds',
    'Software updates',
    'How often installed and available versions are compared.',
    'interval version check',
  ),
]

const byId = new Map(settings.map((item) => [item.id, item]))

export function setting(id: string): SettingInfo {
  const info = byId.get(id)
  if (!info) throw new Error(`Unknown setting ${id}`)
  return info
}

export const serverSetting = (path: string): SettingInfo =>
  setting(`server-${path.replace(/[._]/g, '-')}`)
export const deviceSetting = (key: PreferenceKey): SettingInfo => setting(`device-${key}`)

// Every word of the query must appear somewhere in the setting's text.
export function searchSettings(query: string): SettingInfo[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  return settings.filter((item) => {
    const text =
      `${item.title} ${item.description} ${item.keywords || ''} ${sectionInfo[item.section].label}`.toLowerCase()
    return words.every((word) => text.includes(word))
  })
}
