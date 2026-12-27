import type { SettingsPatch, SettingsState } from '@/types'
import { formatBytes, formatDuration, isNumber } from './format'

// The settings form is described by data: every list in the monitoring
// settings renders through the same editor and reports errors the same way.
export type Row = Record<string, unknown>

export interface Field {
  key: string
  label: string
  type: 'text' | 'number' | 'select' | 'list'
  options?: { value: string; label: string }[]
  placeholder?: string
  // A constant note, or a readable form of the entered value.
  hint?: string | ((value: unknown) => string | undefined)
  show?: (row: Row) => boolean
  step?: string
}

export interface ListSection {
  // Path below `monitoring`, matching the server's error paths.
  id: string
  title: string
  description: string
  item: string
  fields: Field[]
  create: () => Row
  // One line that tells entries of the list apart.
  summary: (row: Row) => string
}

const duration = (value: unknown) =>
  isNumber(value) && value > 0 ? formatDuration(value) : 'Seconds'
const bytes = (value: unknown) => (isNumber(value) && value > 0 ? formatBytes(value) : 'Bytes')
const kind =
  (...kinds: string[]) =>
  (row: Row) =>
    kinds.includes(String(row.kind))
const user: Field = {
  key: 'user',
  label: 'User manager',
  type: 'text',
  placeholder: 'System',
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const parts = (...values: unknown[]): string =>
  values.filter((value) => typeof value === 'string' && value).join(' · ')

export function listSections(commands: string[]): ListSection[] {
  return [
    {
      id: 'ports.services',
      title: 'Ports',
      description: 'TCP ports checked on every listed host.',
      item: 'port',
      fields: [
        { key: 'name', label: 'Name', type: 'text', placeholder: 'SSH' },
        { key: 'port', label: 'Port', type: 'number', placeholder: '22' },
      ],
      create: () => ({ name: '', port: null }),
      summary: (row) => (isNumber(row.port) ? `TCP ${row.port}` : ''),
    },
    {
      id: 'services',
      title: 'Services',
      description:
        'systemd units whose state, uptime and restarts are tracked. Name a user manager only for units of a user service manager.',
      item: 'service',
      fields: [
        { key: 'name', label: 'Name', type: 'text', placeholder: 'SSH' },
        { key: 'unit', label: 'Unit', type: 'text', placeholder: 'ssh.service' },
        user,
      ],
      create: () => ({ name: '', unit: '' }),
      summary: (row) => parts(row.unit, text(row.user) && `user ${text(row.user)}`),
    },
    {
      id: 'directories',
      title: 'Directories',
      description: 'Directory sizes and growth, measured without reading file contents.',
      item: 'directory',
      fields: [
        { key: 'name', label: 'Name', type: 'text', placeholder: 'System logs' },
        { key: 'path', label: 'Path', type: 'text', placeholder: '/var/log' },
      ],
      create: () => ({ name: '', path: '' }),
      summary: (row) => text(row.path),
    },
    {
      id: 'tasks',
      title: 'Tasks & backups',
      description:
        'Scheduled systemd tasks and GitHub Actions workflows. A task is overdue when its last success is older than the chosen age.',
      item: 'task',
      fields: [
        { key: 'name', label: 'Name', type: 'text', placeholder: 'Nightly backup' },
        {
          key: 'kind',
          label: 'Source',
          type: 'select',
          options: [
            { value: 'systemd', label: 'systemd' },
            { value: 'github', label: 'GitHub Actions' },
          ],
        },
        {
          key: 'category',
          label: 'Category',
          type: 'text',
          placeholder: 'maintenance',
          hint: 'For example maintenance or backup',
        },
        {
          key: 'unit',
          label: 'Unit',
          type: 'text',
          placeholder: 'backup.service',
          show: kind('systemd'),
        },
        {
          key: 'timer',
          label: 'Timer',
          type: 'text',
          placeholder: 'backup.timer',
          hint: 'Optional; adds the next run',
          show: kind('systemd'),
        },
        { ...user, show: kind('systemd') },
        {
          key: 'repository',
          label: 'Repository',
          type: 'text',
          placeholder: 'owner/repository',
          show: kind('github'),
        },
        {
          key: 'workflow',
          label: 'Workflow file',
          type: 'text',
          placeholder: 'backup.yml',
          show: kind('github'),
        },
        { key: 'max_age_seconds', label: 'Overdue after', type: 'number', hint: duration },
      ],
      create: () => ({
        name: '',
        kind: 'systemd',
        category: 'maintenance',
        unit: '',
        max_age_seconds: 86400,
      }),
      summary: (row) =>
        parts(
          row.kind === 'github' ? 'GitHub Actions' : 'systemd',
          row.kind === 'github' ? parts(row.repository, row.workflow) : row.unit,
          isNumber(row.max_age_seconds) && `overdue after ${formatDuration(row.max_age_seconds)}`,
        ),
    },
    {
      id: 'databases',
      title: 'Databases',
      description:
        'Size against a capacity you choose. Credentials stay in the referenced private files.',
      item: 'database',
      fields: [
        { key: 'name', label: 'Name', type: 'text', placeholder: 'Application database' },
        {
          key: 'kind',
          label: 'Engine',
          type: 'select',
          options: [
            { value: 'postgres', label: 'PostgreSQL' },
            { value: 'mysql', label: 'MySQL' },
            { value: 'mariadb', label: 'MariaDB' },
          ],
        },
        { key: 'limit_bytes', label: 'Capacity', type: 'number', hint: bytes },
        {
          key: 'service',
          label: 'Connection service',
          type: 'text',
          placeholder: 'example',
          hint: 'Section name in the service file',
          show: kind('postgres'),
        },
        {
          key: 'service_file',
          label: 'Service file',
          type: 'text',
          placeholder: '/etc/server-status/pg_service.conf',
          show: kind('postgres'),
        },
        {
          key: 'config_file',
          label: 'Connection file',
          type: 'text',
          placeholder: '/etc/server-status/mysql.json',
          show: kind('mysql', 'mariadb'),
        },
      ],
      create: () => ({ name: '', kind: 'postgres', limit_bytes: null }),
      summary: (row) =>
        parts(
          { postgres: 'PostgreSQL', mysql: 'MySQL', mariadb: 'MariaDB' }[text(row.kind)],
          isNumber(row.limit_bytes) && `capacity ${formatBytes(row.limit_bytes)}`,
        ),
    },
    {
      id: 'tunnels',
      title: 'Cloudflare Tunnels',
      description: 'Local cloudflared connectors, read from their loopback metrics port.',
      item: 'tunnel',
      fields: [
        { key: 'name', label: 'Name', type: 'text', placeholder: 'Application tunnel' },
        {
          key: 'hostnames',
          label: 'Hostnames',
          type: 'list',
          placeholder: 'app.example.com',
          hint: 'Leave empty to read them from the connector',
        },
        { key: 'metrics_port', label: 'Metrics port', type: 'number', placeholder: '20241' },
        { key: 'expected_connections', label: 'Expected connections', type: 'number' },
      ],
      create: () => ({ name: '', hostnames: [], metrics_port: null, expected_connections: 4 }),
      summary: (row) =>
        parts(
          isNumber(row.metrics_port) && `metrics port ${row.metrics_port}`,
          Array.isArray(row.hostnames) && row.hostnames.join(', '),
        ),
    },
    {
      id: 'backup_stores',
      title: 'Backup storage',
      description: 'Capacity measurements written by a separate backup checker.',
      item: 'backup store',
      fields: [
        { key: 'name', label: 'Name', type: 'text', placeholder: 'Configuration backups' },
        {
          key: 'status_file',
          label: 'Status file',
          type: 'text',
          placeholder: '/var/lib/example-backup/status.json',
        },
        { key: 'max_age_seconds', label: 'Stale after', type: 'number', hint: duration },
      ],
      create: () => ({ name: '', status_file: '', max_age_seconds: 1800 }),
      summary: (row) => text(row.status_file),
    },
    {
      id: 'software.tools',
      title: 'Tools',
      description:
        'Installed tools compared with their release source. A tool runs only through a command registered in the configuration file.',
      item: 'tool',
      fields: [
        { key: 'name', label: 'Name', type: 'text', placeholder: 'Node.js' },
        {
          key: 'kind',
          label: 'Release source',
          type: 'select',
          options: [
            { value: 'npm', label: 'npm registry' },
            { value: 'github', label: 'GitHub releases' },
            { value: 'node', label: 'Node.js' },
            { value: 'go', label: 'Go' },
            { value: 'apt', label: 'APT package' },
            { value: 'manual', label: 'Installed version only' },
          ],
        },
        {
          key: 'command',
          label: 'Command',
          type: 'select',
          options: [
            { value: '', label: 'Choose a command…' },
            ...commands.map((name) => ({ value: name, label: name })),
          ],
          show: (row) => row.kind !== 'apt',
        },
        {
          key: 'package',
          label: 'Package',
          type: 'text',
          placeholder: 'pnpm',
          show: kind('npm', 'apt'),
        },
        {
          key: 'repository',
          label: 'Repository',
          type: 'text',
          placeholder: 'owner/repository',
          show: kind('github'),
        },
        {
          key: 'channel',
          label: 'Channel',
          type: 'text',
          placeholder: 'latest',
          hint: 'npm dist-tag',
          show: kind('npm'),
        },
        {
          key: 'version_command',
          label: 'Version argument',
          type: 'select',
          options: [
            { value: '', label: '--version' },
            { value: 'version', label: 'version' },
          ],
          show: (row) => row.kind !== 'apt',
        },
      ],
      create: () => ({ name: '', kind: 'npm', command: '', package: '' }),
      summary: (row) =>
        parts(
          {
            npm: 'npm registry',
            github: 'GitHub releases',
            node: 'Node.js',
            go: 'Go',
            apt: 'APT package',
            manual: 'Installed version only',
          }[text(row.kind)],
          row.package,
          row.repository,
        ),
    },
  ]
}

export function getPath(source: unknown, path: string): unknown {
  let value = source
  for (const key of path.split('.')) value = (value as Row | undefined)?.[key]
  return value
}

// Returns a copy with one nested value replaced; siblings keep their identity.
export function setPath<T>(source: T, path: string, value: unknown): T {
  const [key, ...rest] = path.split('.')
  const current = source as Row
  return {
    ...current,
    [key]: rest.length ? setPath(current[key] ?? {}, rest.join('.'), value) : value,
  } as T
}

// Changing a row's kind hides some fields; their values must not be submitted.
export function updateRow(fields: Field[], row: Row, key: string, value: unknown): Row {
  const next: Row = { ...row, [key]: value }
  for (const field of fields) if (field.show && !field.show(next)) delete next[field.key]
  return next
}

// Compare settings by meaning: key order and empty optional values are noise.
export function canonical(value: unknown): string {
  const normalize = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(normalize)
    if (!item || typeof item !== 'object') return item
    const row = item as Row
    return Object.fromEntries(
      Object.keys(row)
        .sort()
        .filter((key) => row[key] !== '' && row[key] != null)
        .map((key) => [key, normalize(row[key])]),
    )
  }
  return JSON.stringify(normalize(value))
}

// The server prefixes each rejected setting with its path, for example
// "monitoring.services[1].unit: must be a systemd unit name".
export function errorsByPath(messages: string[]): Record<string, string> {
  const result: Record<string, string> = {}
  for (const message of messages) {
    const match = /^(monitoring[\w.[\]]*):\s*(.+)$/.exec(message)
    if (match && !(match[1] in result)) result[match[1]] = match[2]
  }
  return result
}

export function parseList(text: string): string[] {
  return text.split(/[\s,]+/).filter(Boolean)
}

// What the settings look like once a request is accepted. The interface shows
// this at once and the server's answer replaces it.
export function applyPatch(state: SettingsState, patch: SettingsPatch): SettingsState {
  let values = state.values
  const overrides = new Set(state.overrides)
  for (const path of patch.reset || []) {
    values = setPath(values, path, getPath(state.defaults, path))
    overrides.delete(path)
  }
  for (const [path, value] of Object.entries(patch.set || {})) {
    values = setPath(values, path, value)
    if (canonical(value) === canonical(getPath(state.defaults, path))) overrides.delete(path)
    else overrides.add(path)
  }
  return { ...state, values, overrides: [...overrides].sort() }
}

// Puts back what a rejected request changed and leaves later changes alone.
export function revertPatch(
  state: SettingsState,
  before: SettingsState,
  patch: SettingsPatch,
): SettingsState {
  let values = state.values
  const overrides = new Set(state.overrides)
  for (const path of [...(patch.reset || []), ...Object.keys(patch.set || {})]) {
    values = setPath(values, path, getPath(before.values, path))
    if (before.overrides.includes(path)) overrides.add(path)
    else overrides.delete(path)
  }
  return { ...state, values, overrides: [...overrides].sort() }
}

export const patchPaths = (patch: SettingsPatch): string[] => [
  ...(patch.reset || []),
  ...Object.keys(patch.set || {}),
]

// The server's messages about one setting, without its path prefix.
export function errorsFor(path: string, messages: string[]): string[] {
  const prefix = `monitoring.${path}`
  return messages
    .filter((message) => message.startsWith(prefix) && /^[.:[]/.test(message.slice(prefix.length)))
    .map((message) => message.slice(prefix.length).replace(/^[^:]*:\s*/, '') || message)
}
