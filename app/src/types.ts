export interface Session {
  user: string
  token: string
}
export interface SystemInfo {
  system: { distro: string; release: string; kernel: string; arch: string; hostname: string }
  cpu: { manufacturer: string; brand: string; speed: number; cores: number }
  time: { uptime: number }
}
export interface MemoryInfo {
  used: number
  cached: number
  free: number
  total: number
  swapfree: number
  swaptotal: number
  swapused: number
}
export interface FileSystem {
  fs: string
  type: string
  size: number
  used: number
  use: number
  available?: number | null
  mount: string
}
export interface NetworkInterface {
  iface: string
  addresses: string[]
  rx_bytes: number
  tx_bytes: number
}
export interface PortService {
  name: string
  port: string
  hosts: { name: string; port: string; open: boolean }[]
}
export interface ServiceHealth {
  id: string
  name: string
  unit: string
  scope: string
  state: string
  substate?: string | null
  restarts?: number | null
  result?: string | null
  exit_status?: number | null
  uptime_seconds?: number | null
  last_error?: string | null
  last_error_at?: string | null
  error?: string | null
}
export interface ProcessInfo {
  group_kind?: 'service' | 'browser' | 'process' | null
  ppid?: number | null
  parent_name?: string | null
  service?: string | null
  instance_pid?: number | null
  instance_name?: string | null
  browser_instance_pid?: number | null
  browser_instance_count?: number | null
  process_count?: number | null
  member_pids?: number[] | null
  pid: number
  name: string
  rss_bytes: number
  cpu_percent?: number | null
}
// CPU values are averaged over sample_seconds, the time since the previous
// collector run. It is null (and every cpu_percent with it) on a first run.
export interface Processes {
  items: ProcessInfo[]
  groups: ProcessInfo[]
  sample_seconds: number | null
  cpu_basis: string
}
export interface ContainerInfo {
  virtualization: string
  cpu_count: number
  cpuset: string
  cpu_quota_cores?: number | null
  effective_cpu_cores?: number | null
  cpu_capacity_cores?: number | null
  memory_limit_bytes?: number | null
  visible_memory_bytes: number
  memory_current_bytes?: number | null
  memory_working_set_bytes?: number | null
  container_uptime_seconds: number
  host_uptime_seconds: number
  limit_scope: string
}
export interface TailscaleInfo {
  state: string
  online: boolean
  hostname?: string | null
  dns_name?: string | null
  addresses?: string[] | null
  expires_at?: string | null
  key_days_remaining?: number | null
  services?: { address: string; paths: string[]; funnel: boolean }[] | null
  error?: string | null
}
export interface DirectoryInfo {
  name: string
  bytes?: number | null
  collected_at?: string | null
  error?: string | null
}
export type JobState = 'success' | 'failure' | 'running' | 'unknown'
export type JobHealth = JobState | 'overdue'
export interface Job {
  name: string
  kind: 'systemd' | 'github'
  category?: string | null
  status: JobState
  last_run_at?: string | null
  completed_at?: string | null
  last_success_at?: string | null
  max_age_seconds?: number | null
  next_run_at?: string | null
  timer_state?: string | null
  last_error?: string | null
  source_url?: string | null
  checked_at?: string | null
  error?: string | null
}
export type HistoryMetric = 'cpu_percent' | 'memory_percent' | 'disk_percent'
// directory_bytes is present only on samples where a directory was rescanned.
export interface HistoryPoint {
  at: string
  cpu_capacity_cores?: number | null
  cpu_percent: number | null
  memory_percent: number | null
  disk_percent: number | null
  memory_bytes?: number | null
  disk_used_bytes?: number | null
  directory_bytes?: Record<string, number> | null
}
export interface DatabaseInfo {
  name: string
  status: 'healthy' | 'warning' | 'failure' | 'unknown'
  checked_at?: string | null
  limit_bytes: number
  bytes?: number | null
  available_bytes?: number | null
  used_percent?: number | null
  connections?: number | null
  tls?: boolean | null
  latency_ms?: number | null
  error?: string | null
}
export interface BackupStoreInfo {
  name: string
  status: 'healthy' | 'warning' | 'failure' | 'unknown'
  checked_at?: string | null
  max_age_seconds: number
  bytes?: number | null
  limit_bytes?: number | null
  available_bytes?: number | null
  used_percent?: number | null
  backup_count?: number | null
  latest_backup_bytes?: number | null
  last_success_at?: string | null
  error?: string | null
}
export interface TunnelInfo {
  name: string
  hostnames: string[]
  status: 'healthy' | 'degraded' | 'failure' | 'unknown'
  checked_at?: string | null
  expected_connections: number
  connections?: number | null
  requests?: number | null
  request_errors?: number | null
  locations?: string[] | null
  error?: string | null
}
export interface SoftwareVersion {
  source_url?: string | null
  name: string
  source: string
  channel?: string | null
  installed_version?: string | null
  available_version?: string | null
  status: 'current' | 'update_available' | 'unknown'
  checked_at?: string | null
  error?: string | null
}
export interface SoftwareInfo {
  checked_at?: string | null
  interval_seconds: number
  tools: SoftwareVersion[]
  apt?: {
    status: 'current' | 'update_available' | 'unknown'
    checked_at?: string | null
    security_index_at?: string | null
    error?: string | null
    updates: {
      name: string
      installed_version: string
      available_version: string
      source_url?: string | null
    }[]
  } | null
}
// A module is one part of the dashboard that can be turned off. Off for the
// server means the collector skips it and the API does not serve it.
export const moduleIds = [
  'resources',
  'services',
  'ports',
  'processes',
  'filesystems',
  'directories',
  'databases',
  'backup_stores',
  'network',
  'tailscale',
  'tunnels',
  'system',
  'tasks',
  'software',
] as const
export type ModuleId = (typeof moduleIds)[number]
export type Modules = Record<ModuleId, boolean>

// The /api/telemetry payload. `resources` is the current sample; the 24-hour
// series is served separately by /api/history. A section is null while its
// module is turned off; `modules` says which ones this sample covers.
export interface TelemetryData {
  enabled: true
  schema_version: 3
  collected_at: string
  sample_interval_seconds: number
  config_error?: string | null
  modules: Modules
  container: ContainerInfo
  resources: HistoryPoint | null
  services: ServiceHealth[] | null
  processes: Processes | null
  tailscale: TailscaleInfo | null
  databases: DatabaseInfo[] | null
  backup_stores: BackupStoreInfo[] | null
  software: SoftwareInfo | null
  tunnels: TunnelInfo[] | null
  directories: DirectoryInfo[] | null
  jobs: Job[] | null
}
// The dashboard's view of monitoring: telemetry joined with recorded history.
// Without a loaded history it holds the current sample only.
export interface TelemetrySnapshot extends TelemetryData {
  history: HistoryPoint[]
}
export type Telemetry = TelemetryData | { enabled: false }

// Monitoring settings, editable in the Settings page. Optional strings may be
// omitted by the server when empty.
export interface MonitoringPort {
  name: string
  port: number
}
export interface MonitoringService {
  name: string
  unit: string
  user?: string
}
export interface MonitoringDirectory {
  name: string
  path: string
}
export interface MonitoringTask {
  name: string
  kind: 'systemd' | 'github'
  category?: string
  unit?: string
  user?: string
  timer?: string
  repository?: string
  workflow?: string
  max_age_seconds: number
}
export interface MonitoringDatabase {
  name: string
  kind: 'postgres' | 'mysql' | 'mariadb'
  limit_bytes: number
  service?: string
  service_file?: string
  config_file?: string
}
export interface MonitoringTunnel {
  name: string
  hostnames: string[]
  metrics_port: number
  expected_connections: number
}
export interface MonitoringBackupStore {
  name: string
  status_file: string
  max_age_seconds: number
}
export interface MonitoringTool {
  name: string
  kind: 'npm' | 'github' | 'node' | 'go' | 'apt' | 'manual'
  command?: string
  package?: string
  repository?: string
  channel?: string
  version_command?: '' | 'version'
}
// When a reading is reported as an issue.
export interface Alerts {
  cpu_percent: number
  memory_percent: number
  disk_percent: number
  software_updates: boolean
  tailscale_key_days: number
}
export interface Monitoring {
  modules: Modules
  alerts: Alerts
  ports: { hosts: string[]; services: MonitoringPort[] }
  intervals: { directories_seconds: number; remote_seconds: number; software_seconds: number }
  cpu_capacity_cores: number | null
  services: MonitoringService[]
  directories: MonitoringDirectory[]
  tasks: MonitoringTask[]
  databases: MonitoringDatabase[]
  tunnels: MonitoringTunnel[]
  discover_tunnels: boolean
  backup_stores: MonitoringBackupStore[]
  software: { apt: boolean; tools: MonitoringTool[] }
}
// Server settings. `values` are in force; `defaults` are the configuration
// file's values, which a setting returns to when reset; `overrides` names the
// settings (paths below monitoring) that currently differ from them.
// `server` and `collector` are managed in the root-owned configuration file
// and are read-only here; they never contain secrets.
export interface SettingsState {
  editable: boolean
  values: Monitoring
  defaults: Monitoring
  overrides: string[]
  updated_at: string | null
  error: string | null
  server: { listen: string; session_ttl_seconds: number; users: string[] }
  collector: {
    enabled: boolean
    data_dir: string
    sample_interval_seconds: number
    commands: Record<string, string>
    github_config_dir: string
  }
}
// One request changes single settings: values by path, and paths to return to
// their default.
export interface SettingsPatch {
  set?: Record<string, unknown>
  reset?: string[]
}
export interface EndpointMap {
  ok: string
  system: SystemInfo
  memory: MemoryInfo
  'load-average': [number, number, number]
  'file-system': FileSystem[]
  net: NetworkInterface[]
  services: PortService[]
  telemetry: Telemetry
  history: HistoryPoint[]
  settings: SettingsState
}
export type Endpoint = keyof EndpointMap
export type Page =
  | 'overview'
  | 'services'
  | 'processes'
  | 'storage'
  | 'network'
  | 'system'
  | 'tasks'
  | 'software'
  | 'settings'
