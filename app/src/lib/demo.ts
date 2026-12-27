import {
  moduleIds,
  type Endpoint,
  type EndpointMap,
  type HistoryPoint,
  type Modules,
  type Monitoring,
  type ProcessInfo,
  type SettingsPatch,
  type SettingsState,
  type TelemetrySnapshot,
} from '@/types'
import { canonical, getPath, setPath } from './settings'

const allModules = (): Modules => Object.fromEntries(moduleIds.map((id) => [id, true])) as Modules

// Every value in this module is synthetic. Never import production snapshots.
// A section is null while its module is off, exactly as the collector writes it.
export function demoTelemetry(now = Date.now(), modules = allModules()): TelemetrySnapshot {
  const snapshot = fullTelemetry(now)
  snapshot.modules = { ...modules }
  if (!modules.resources) snapshot.resources = null
  if (!modules.resources && !modules.directories) snapshot.history = []
  if (!modules.services) snapshot.services = null
  if (!modules.processes) snapshot.processes = null
  if (!modules.tailscale) snapshot.tailscale = null
  if (!modules.directories) snapshot.directories = null
  if (!modules.tasks) snapshot.jobs = null
  if (!modules.databases) snapshot.databases = null
  if (!modules.tunnels) snapshot.tunnels = null
  if (!modules.software) snapshot.software = null
  if (!modules.backup_stores) snapshot.backup_stores = null
  return snapshot
}

function fullTelemetry(now: number): TelemetrySnapshot {
  const at = (secondsAgo: number) => new Date(now - secondsAgo * 1000).toISOString()
  const directoryBytes = (i: number) => ({
    'Application data': 2 * 1024 ** 3 + i * 32000,
    'System logs': 120 * 1024 ** 2 + i * 1200,
  })
  const history: HistoryPoint[] = Array.from({ length: 1440 }, (_, i) => {
    const wave = (Math.sin(i / 35) + 1) / 2
    return {
      at: at((1439 - i) * 60),
      cpu_percent: 8 + wave * 35,
      cpu_capacity_cores: 2,
      memory_percent: 32 + wave * 12,
      disk_percent: 24 + i / 1440,
      memory_bytes: ((32 + wave * 12) / 100) * 8 * 1024 ** 3,
      disk_used_bytes: ((24 + i / 1440) / 100) * 80 * 1024 ** 3,
      // Directories are rescanned every 15 minutes, not with every sample.
      ...(i % 15 === 14 ? { directory_bytes: directoryBytes(i) } : {}),
    }
  })
  const processes: ProcessInfo[] = [
    {
      pid: 100,
      name: 'node',
      instance_pid: 100,
      service: 'example-browser.service',
      cpu_percent: 0,
      rss_bytes: 20 * 1024 ** 2,
    },
    {
      pid: 200,
      name: 'chrome',
      instance_pid: 100,
      service: 'example-browser.service',
      browser_instance_pid: 200,
      cpu_percent: 1,
      rss_bytes: 40 * 1024 ** 2,
    },
    {
      pid: 300,
      name: 'chrome',
      instance_pid: 100,
      service: 'example-browser.service',
      browser_instance_pid: 300,
      cpu_percent: 1,
      rss_bytes: 40 * 1024 ** 2,
    },
    { pid: 120, name: 'example-worker', cpu_percent: 18.4, rss_bytes: 900 * 1024 ** 2 },
    { pid: 121, name: 'example-web', cpu_percent: 2.1, rss_bytes: 150 * 1024 ** 2 },
    { pid: 122, name: 'example-db', cpu_percent: 1.2, rss_bytes: 210 * 1024 ** 2 },
    { pid: 123, name: 'example-cache', cpu_percent: 0.3, rss_bytes: 85 * 1024 ** 2 },
    {
      pid: 201,
      name: 'chrome-renderer',
      cpu_percent: 4,
      rss_bytes: 100 * 1024 ** 2,
      instance_pid: 100,
      instance_name: 'example-browser.service',
      group_kind: 'service',
      browser_instance_pid: 200,
      ppid: 200,
      parent_name: 'chrome',
      service: 'example-browser.service',
    },
    {
      pid: 301,
      name: 'chrome-renderer',
      cpu_percent: 1,
      rss_bytes: 80 * 1024 ** 2,
      instance_pid: 100,
      instance_name: 'example-browser.service',
      group_kind: 'service',
      browser_instance_pid: 300,
      ppid: 300,
      parent_name: 'chrome',
      service: 'example-browser.service',
    },
  ]
  const groups: ProcessInfo[] = [
    ...processes
      .filter((p) => !p.instance_pid)
      .map((p) => ({
        ...p,
        process_count: 1,
        member_pids: [p.pid],
        service: `${p.name}.service`,
        group_kind: 'service' as const,
      })),
    {
      pid: 100,
      name: 'example-browser.service',
      group_kind: 'service',
      cpu_percent: 7,
      rss_bytes: 280 * 1024 ** 2,
      process_count: 5,
      member_pids: [100, 200, 201, 300, 301],
      browser_instance_count: 2,
      service: 'example-browser.service',
      ppid: 1,
      parent_name: 'systemd',
    },
  ]
  return {
    schema_version: 3,
    enabled: true,
    collected_at: at(0),
    sample_interval_seconds: 60,
    modules: allModules(),
    databases: [
      {
        name: 'Application database',
        status: 'healthy',
        checked_at: at(180),
        limit_bytes: 500_000_000,
        bytes: 118_400_000,
        available_bytes: 381_600_000,
        used_percent: 23.7,
        connections: 6,
        tls: true,
        latency_ms: 4,
      },
    ],
    resources: history.at(-1)!,
    history,
    services: [
      'SSH',
      'Application',
      'Tailscale',
      'Background worker',
      'Database',
      'Server Status',
    ].map((name, i) => ({
      id: `system:example-${i}.service`,
      name,
      unit: `example-${i}.service`,
      scope: 'system',
      state: 'active',
      substate: 'running',
      uptime_seconds: 10800 + i * 70,
      restarts: 0,
    })),
    processes: {
      cpu_basis: '100% equals one logical CPU',
      sample_seconds: 60,
      items: processes,
      groups,
    },
    container: {
      virtualization: 'lxc',
      cpu_count: 2,
      cpuset: '0-1',
      cpu_quota_cores: 2,
      memory_limit_bytes: 8 * 1024 ** 3,
      visible_memory_bytes: 8 * 1024 ** 3,
      memory_current_bytes: 5 * 1024 ** 3,
      memory_working_set_bytes: 3 * 1024 ** 3,
      container_uptime_seconds: 10800,
      host_uptime_seconds: 300000,
      limit_scope: 'Visible cgroup subtree; limits imposed by ancestors may be hidden',
    },
    tailscale: {
      state: 'Running',
      online: true,
      hostname: 'example-node',
      dns_name: 'example-node.example.ts.net',
      addresses: ['100.64.0.10'],
      expires_at: at(-90 * 86400),
      key_days_remaining: 90,
      services: [
        { address: 'example-node.example.ts.net:8443', paths: ['/', '/api'], funnel: false },
      ],
    },
    backup_stores: [
      {
        name: 'Configuration backups',
        status: 'healthy',
        checked_at: at(120),
        max_age_seconds: 1800,
        bytes: 4200000,
        limit_bytes: 200000000,
        available_bytes: 195800000,
        used_percent: 2.1,
        backup_count: 7,
        last_success_at: at(7200),
        latest_backup_bytes: 600000,
      },
    ],
    software: {
      checked_at: new Date(now).toISOString(),
      interval_seconds: 21600,
      apt: {
        status: 'update_available',
        checked_at: new Date(now).toISOString(),
        security_index_at: new Date(now - 3600000).toISOString(),
        updates: [
          { name: 'example-utils', installed_version: '1.2.0-1', available_version: '1.2.1-1' },
        ],
      },
      tools: [
        {
          name: 'Node.js',
          source: 'node',
          source_url: 'https://nodejs.org/en/download',
          channel: '24.x',
          installed_version: '24.4.0',
          available_version: '24.5.0',
          status: 'update_available',
          checked_at: new Date(now).toISOString(),
        },
        {
          name: 'pnpm',
          source: 'npm',
          source_url: 'https://www.npmjs.com/package/pnpm',
          channel: 'latest',
          installed_version: '12.0.0',
          available_version: '12.0.0',
          status: 'current',
          checked_at: new Date(now).toISOString(),
        },
        {
          name: 'Example CLI',
          source: 'github',
          installed_version: '2.1.0',
          status: 'unknown',
          error: 'Release source unavailable or unsupported',
          checked_at: new Date(now).toISOString(),
        },
      ],
    },
    tunnels: [
      {
        name: 'Example application tunnel',
        hostnames: ['app.example.com'],
        status: 'healthy',
        checked_at: at(0),
        expected_connections: 4,
        connections: 4,
        locations: ['ams01', 'fra01'],
        requests: 1234,
        request_errors: 0,
      },
    ],
    directories: [
      {
        name: 'Application data',
        bytes: directoryBytes(1439)['Application data'],
        collected_at: at(120),
      },
      {
        name: 'System logs',
        bytes: directoryBytes(1439)['System logs'],
        collected_at: at(120),
      },
    ],
    jobs: [
      {
        name: 'Scheduled maintenance',
        kind: 'systemd',
        category: 'maintenance',
        status: 'success',
        last_run_at: at(1810),
        last_success_at: at(1800),
        next_run_at: at(-1800),
        timer_state: 'active',
        max_age_seconds: 7200,
      },
      {
        name: 'Application backup',
        kind: 'github',
        category: 'backup',
        status: 'success',
        last_run_at: at(10860),
        last_success_at: at(10800),
        max_age_seconds: 172800,
        checked_at: at(60),
      },
    ],
  }
}

// The settings the synthetic server starts with. They mirror the demo snapshot.
function demoMonitoring(): Monitoring {
  return {
    ports: {
      hosts: ['127.0.0.1', '100.64.0.10'],
      services: [
        { name: 'SSH', port: 22 },
        { name: 'Application', port: 4000 },
      ],
    },
    intervals: { directories_seconds: 900, remote_seconds: 300, software_seconds: 21600 },
    cpu_capacity_cores: null,
    modules: allModules(),
    alerts: {
      cpu_percent: 85,
      memory_percent: 90,
      disk_percent: 85,
      software_updates: true,
      tailscale_key_days: 14,
    },
    services: [
      'SSH',
      'Application',
      'Tailscale',
      'Background worker',
      'Database',
      'Server Status',
    ].map((name, i) => ({ name, unit: `example-${i}.service` })),
    directories: [
      { name: 'Application data', path: '/srv/example' },
      { name: 'System logs', path: '/var/log' },
    ],
    tasks: [
      {
        name: 'Scheduled maintenance',
        kind: 'systemd',
        category: 'maintenance',
        unit: 'example-maintenance.service',
        timer: 'example-maintenance.timer',
        max_age_seconds: 7200,
      },
      {
        name: 'Application backup',
        kind: 'github',
        category: 'backup',
        repository: 'example/project',
        workflow: 'backup.yml',
        max_age_seconds: 172800,
      },
    ],
    databases: [
      {
        name: 'Application database',
        kind: 'postgres',
        limit_bytes: 500_000_000,
        service: 'example',
        service_file: '/etc/server-status/pg_service.conf',
      },
    ],
    tunnels: [
      {
        name: 'Example application tunnel',
        hostnames: ['app.example.com'],
        metrics_port: 20241,
        expected_connections: 4,
      },
    ],
    discover_tunnels: false,
    backup_stores: [
      {
        name: 'Configuration backups',
        status_file: '/var/lib/example-backup/status.json',
        max_age_seconds: 1800,
      },
    ],
    software: {
      apt: true,
      tools: [
        { name: 'Node.js', kind: 'node', command: 'node' },
        { name: 'pnpm', kind: 'npm', command: 'pnpm', package: 'pnpm', channel: 'latest' },
        { name: 'Example CLI', kind: 'github', command: 'example', repository: 'example/project' },
      ],
    },
  }
}

// Demo changes live in this tab's memory only; nothing is sent or stored.
let demoOverrides: Record<string, unknown> = {}
let demoUpdatedAt: string | null = null

function demoSettings(): SettingsState {
  const defaults = demoMonitoring()
  let values = demoMonitoring()
  for (const [path, value] of Object.entries(demoOverrides))
    values = setPath(values, path, structuredClone(value))
  return {
    editable: true,
    values,
    defaults,
    overrides: Object.keys(demoOverrides).sort(),
    updated_at: demoUpdatedAt,
    error: null,
    server: { listen: '127.0.0.1:4000', session_ttl_seconds: 43200, users: ['demo'] },
    collector: {
      enabled: true,
      data_dir: '/var/lib/server-status',
      sample_interval_seconds: 60,
      commands: {
        systemctl: '/usr/bin/systemctl',
        du: '/usr/bin/du',
        gh: '/usr/bin/gh',
        psql: '/usr/bin/psql',
        tailscale: '/usr/bin/tailscale',
        node: '/usr/bin/node',
        pnpm: '/usr/local/bin/pnpm',
        example: '/usr/local/bin/example',
      },
      github_config_dir: '',
    },
  }
}

// Like the server, only values that differ from the defaults are kept.
export function demoPatchSettings(patch: SettingsPatch): SettingsState {
  const defaults = demoMonitoring()
  const next = { ...demoOverrides }
  for (const path of patch.reset || []) delete next[path]
  for (const [path, value] of Object.entries(patch.set || {})) {
    if (canonical(value) === canonical(getPath(defaults, path))) delete next[path]
    else next[path] = structuredClone(value)
  }
  demoOverrides = next
  demoUpdatedAt = Object.keys(next).length ? new Date().toISOString() : null
  return demoSettings()
}

export function demoResetSettings(): SettingsState {
  demoOverrides = {}
  demoUpdatedAt = null
  return demoSettings()
}

export function demoEndpoint<K extends Endpoint>(endpoint: K): EndpointMap[K] {
  const settings = demoSettings()
  const telemetry = demoTelemetry(Date.now(), settings.values.modules)
  const data: EndpointMap = {
    ok: 'ok',
    system: {
      system: {
        distro: 'Ubuntu',
        release: '24.04',
        kernel: '6.8.0-generic',
        arch: 'x86_64',
        hostname: 'example-node',
      },
      cpu: { manufacturer: 'Example', brand: 'Virtual CPU', speed: 2.4, cores: 2 },
      time: { uptime: 10800 },
    },
    memory: {
      used: 3 * 1024 ** 3,
      cached: 2 * 1024 ** 3,
      free: 3 * 1024 ** 3,
      total: 8 * 1024 ** 3,
      swapused: 0,
      swapfree: 0,
      swaptotal: 0,
    },
    'load-average': [0.31, 0.24, 0.18],
    'file-system': [
      {
        fs: '/dev/example/root',
        mount: '/',
        type: 'ext4',
        size: 80 * 1024 ** 3,
        used: 20 * 1024 ** 3,
        use: 25,
      },
    ],
    net: [
      {
        iface: 'eth0',
        addresses: ['192.0.2.10/24'],
        rx_bytes: 8.2 * 1024 ** 3,
        tx_bytes: 1.4 * 1024 ** 3,
      },
      {
        iface: 'tailscale0',
        addresses: ['100.64.0.10/32'],
        rx_bytes: 120 * 1024 ** 2,
        tx_bytes: 25 * 1024 ** 2,
      },
    ],
    services: [
      { name: 'SSH', port: '22', hosts: [{ name: '127.0.0.1', port: '22', open: true }] },
      {
        name: 'Application',
        port: '4000',
        hosts: [
          { name: '127.0.0.1', port: '4000', open: true },
          { name: '100.64.0.10', port: '4000', open: false },
        ],
      },
    ],
    telemetry,
    history: telemetry.history,
    settings,
  }
  return data[endpoint]
}
