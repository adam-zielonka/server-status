// A relative path with its extension: the contract check runs this file in
// Node without a build.
import { moduleIds, type Endpoint } from '../types.ts'

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const number = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)
const string = (value: unknown): value is string => typeof value === 'string'
// Accept ISO and systemd dates, but reject calendar rollovers Date.parse normalizes.
function timestamp(value: unknown): value is string {
  if (!string(value) || !Number.isFinite(Date.parse(value))) return false
  const date = /(?:^|\s)(\d{4})-(\d{2})-(\d{2})(?=T|\s|$)/.exec(value)
  if (!date) return true
  const [, year, month, day] = date.map(Number)
  const calendar = new Date(0)
  calendar.setUTCFullYear(year, month - 1, day)
  return (
    calendar.getUTCFullYear() === year &&
    calendar.getUTCMonth() === month - 1 &&
    calendar.getUTCDate() === day
  )
}
const boolean = (value: unknown): value is boolean => typeof value === 'boolean'
const strings = (value: unknown): boolean => Array.isArray(value) && value.every(string)
const oneOf = (value: unknown, allowed: string[]): boolean =>
  string(value) && allowed.includes(value)
const array = (value: unknown, valid: (row: Record<string, unknown>) => boolean): boolean =>
  Array.isArray(value) &&
  value.every(
    (row) =>
      record(row) &&
      fields(row, ['error', 'last_error'], (field) => optional(field, string)) &&
      valid(row),
  )
const fields = (
  value: Record<string, unknown>,
  names: string[],
  valid: (field: unknown) => boolean,
): boolean => names.every((name) => valid(value[name]))
const optional = (value: unknown, valid: (field: unknown) => boolean): boolean =>
  value == null || valid(value)
const numbers = (value: Record<string, unknown>, names: string[]): boolean =>
  fields(value, names, number)
const text = (value: Record<string, unknown>, names: string[]): boolean =>
  fields(value, names, string)

// One recorded resource sample: the current reading in a snapshot and every
// row of the separately served history.
const historyPoint = (row: Record<string, unknown>): boolean =>
  timestamp(row.at) &&
  fields(
    row,
    ['cpu_percent', 'memory_percent', 'disk_percent'],
    (field) => field === null || number(field),
  ) &&
  fields(row, ['memory_bytes', 'disk_used_bytes'], (field) => optional(field, number)) &&
  optional(row.cpu_capacity_cores, (value) => number(value) && value > 0) &&
  optional(
    row.directory_bytes,
    (directories) => record(directories) && Object.values(directories).every(number),
  )

const validModules = (value: unknown): boolean =>
  record(value) && moduleIds.every((id) => boolean(value[id]))

function validTelemetry(value: Record<string, unknown>): boolean {
  if (value.enabled === false) return true
  if (
    value.enabled !== true ||
    value.schema_version !== 3 ||
    !timestamp(value.collected_at) ||
    !number(value.sample_interval_seconds) ||
    value.sample_interval_seconds <= 0 ||
    !optional(value.config_error, string) ||
    !validModules(value.modules) ||
    !optional(value.resources, (point) => record(point) && historyPoint(point))
  )
    return false
  const c = value.container
  const p = value.processes
  if (
    !record(c) ||
    !numbers(c, [
      'cpu_count',
      'visible_memory_bytes',
      'container_uptime_seconds',
      'host_uptime_seconds',
    ]) ||
    !text(c, ['virtualization', 'cpuset', 'limit_scope']) ||
    !fields(
      c,
      [
        'cpu_quota_cores',
        'effective_cpu_cores',
        'cpu_capacity_cores',
        'memory_limit_bytes',
        'memory_current_bytes',
        'memory_working_set_bytes',
      ],
      (field) => optional(field, number),
    )
  )
    return false
  if (
    p != null &&
    (!record(p) ||
      !optional(p.sample_seconds, number) ||
      !string(p.cpu_basis) ||
      !fields(p, ['items', 'groups'], (rows) =>
        array(
          rows,
          (row) =>
            text(row, ['name']) &&
            numbers(row, ['pid', 'rss_bytes']) &&
            optional(row.cpu_percent, number) &&
            fields(
              row,
              [
                'ppid',
                'instance_pid',
                'browser_instance_pid',
                'browser_instance_count',
                'process_count',
              ],
              (field) => optional(field, number),
            ) &&
            optional(
              row.group_kind,
              (kind) => string(kind) && ['service', 'browser', 'process'].includes(kind),
            ) &&
            fields(row, ['service', 'parent_name', 'instance_name'], (field) =>
              optional(field, string),
            ) &&
            optional(row.member_pids, (members) => Array.isArray(members) && members.every(number)),
        ),
      ))
  )
    return false
  // A section is null while its module is turned off.
  const section = (rows: unknown, valid: (row: Record<string, unknown>) => boolean): boolean =>
    rows == null || array(rows, valid)
  return (
    section(
      value.services,
      (row) =>
        text(row, ['id', 'name', 'unit', 'scope', 'state']) &&
        optional(row.last_error_at, timestamp) &&
        fields(row, ['substate', 'result'], (field) => optional(field, string)) &&
        fields(row, ['uptime_seconds', 'restarts', 'exit_status'], (field) =>
          optional(field, number),
        ),
    ) &&
    section(
      value.directories,
      (row) =>
        string(row.name) && optional(row.bytes, number) && optional(row.collected_at, timestamp),
    ) &&
    section(
      value.jobs,
      (row) =>
        text(row, ['name', 'kind', 'status']) &&
        ['systemd', 'github'].includes(row.kind as string) &&
        ['success', 'failure', 'running', 'unknown'].includes(row.status as string) &&
        fields(row, ['category', 'timer_state', 'source_url'], (field) =>
          optional(field, string),
        ) &&
        optional(row.max_age_seconds, number) &&
        fields(
          row,
          ['last_run_at', 'completed_at', 'last_success_at', 'next_run_at', 'checked_at'],
          (field) => optional(field, timestamp),
        ),
    ) &&
    optional(
      value.tailscale,
      (ts) =>
        record(ts) &&
        string(ts.state) &&
        typeof ts.online === 'boolean' &&
        fields(ts, ['error', 'dns_name', 'hostname'], (field) => optional(field, string)) &&
        optional(ts.expires_at, timestamp) &&
        optional(ts.key_days_remaining, number) &&
        optional(ts.addresses, strings) &&
        optional(ts.services, (rows) =>
          array(
            rows,
            (row) => string(row.address) && strings(row.paths) && typeof row.funnel === 'boolean',
          ),
        ),
    ) &&
    optional(
      value.software,
      (sw) =>
        record(sw) &&
        optional(sw.checked_at, timestamp) &&
        number(sw.interval_seconds) &&
        sw.interval_seconds >= 3600 &&
        array(
          sw.tools,
          (row) =>
            text(row, ['name', 'source', 'status']) &&
            optional(row.checked_at, timestamp) &&
            ['current', 'update_available', 'unknown'].includes(row.status as string) &&
            fields(row, ['installed_version', 'available_version', 'channel', 'source_url'], (f) =>
              optional(f, string),
            ),
        ) &&
        optional(
          sw.apt,
          (apt) =>
            record(apt) &&
            string(apt.status) &&
            optional(apt.checked_at, timestamp) &&
            ['current', 'update_available', 'unknown'].includes(apt.status as string) &&
            optional(apt.error, string) &&
            optional(apt.security_index_at, timestamp) &&
            array(
              apt.updates,
              (row) =>
                text(row, ['name', 'installed_version', 'available_version']) &&
                optional(row.source_url, string),
            ),
        ),
    ) &&
    optional(value.backup_stores, (rows) =>
      array(
        rows,
        (row) =>
          text(row, ['name', 'status']) &&
          ['healthy', 'warning', 'failure', 'unknown'].includes(row.status as string) &&
          optional(row.checked_at, timestamp) &&
          number(row.max_age_seconds) &&
          row.max_age_seconds > 0 &&
          optional(row.last_success_at, timestamp) &&
          fields(
            row,
            [
              'bytes',
              'limit_bytes',
              'available_bytes',
              'used_percent',
              'backup_count',
              'latest_backup_bytes',
            ],
            (field) => optional(field, number),
          ),
      ),
    ) &&
    optional(value.databases, (rows) =>
      array(
        rows,
        (row) =>
          text(row, ['name', 'status']) &&
          optional(row.checked_at, timestamp) &&
          ['healthy', 'warning', 'failure', 'unknown'].includes(row.status as string) &&
          number(row.limit_bytes) &&
          optional(row.tls, (field) => typeof field === 'boolean') &&
          fields(
            row,
            ['bytes', 'available_bytes', 'used_percent', 'connections', 'latency_ms'],
            (field) => optional(field, number),
          ),
      ),
    ) &&
    optional(value.tunnels, (rows) =>
      array(
        rows,
        (row) =>
          text(row, ['name', 'status']) &&
          optional(row.checked_at, timestamp) &&
          ['healthy', 'degraded', 'failure', 'unknown'].includes(row.status as string) &&
          strings(row.hostnames) &&
          number(row.expected_connections) &&
          fields(row, ['connections', 'requests', 'request_errors'], (field) =>
            optional(field, number),
          ) &&
          optional(row.locations, strings),
      ),
    )
  )
}

const optionalText = (value: Record<string, unknown>, names: string[]): boolean =>
  fields(value, names, (field) => optional(field, string))

function validMonitoring(m: unknown): boolean {
  return (
    record(m) &&
    validModules(m.modules) &&
    record(m.alerts) &&
    numbers(m.alerts, ['cpu_percent', 'memory_percent', 'disk_percent', 'tailscale_key_days']) &&
    boolean(m.alerts.software_updates) &&
    record(m.ports) &&
    strings(m.ports.hosts) &&
    array(m.ports.services, (row) => string(row.name) && number(row.port)) &&
    record(m.intervals) &&
    numbers(m.intervals, ['directories_seconds', 'remote_seconds', 'software_seconds']) &&
    optional(m.cpu_capacity_cores, number) &&
    array(m.services, (row) => text(row, ['name', 'unit']) && optionalText(row, ['user'])) &&
    array(m.directories, (row) => text(row, ['name', 'path'])) &&
    array(
      m.tasks,
      (row) =>
        string(row.name) &&
        oneOf(row.kind, ['systemd', 'github']) &&
        number(row.max_age_seconds) &&
        optionalText(row, ['category', 'unit', 'user', 'timer', 'repository', 'workflow']),
    ) &&
    array(
      m.databases,
      (row) =>
        string(row.name) &&
        oneOf(row.kind, ['postgres', 'mysql', 'mariadb']) &&
        number(row.limit_bytes) &&
        optionalText(row, ['service', 'service_file', 'config_file']),
    ) &&
    array(
      m.tunnels,
      (row) =>
        string(row.name) &&
        strings(row.hostnames) &&
        numbers(row, ['metrics_port', 'expected_connections']),
    ) &&
    boolean(m.discover_tunnels) &&
    array(
      m.backup_stores,
      (row) => text(row, ['name', 'status_file']) && number(row.max_age_seconds),
    ) &&
    record(m.software) &&
    boolean(m.software.apt) &&
    array(
      m.software.tools,
      (row) =>
        string(row.name) &&
        oneOf(row.kind, ['npm', 'github', 'node', 'go', 'apt', 'manual']) &&
        optionalText(row, ['command', 'package', 'repository', 'channel']) &&
        optional(row.version_command, (field) => oneOf(field, ['', 'version'])),
    )
  )
}

function validSettings(value: unknown): boolean {
  return (
    record(value) &&
    boolean(value.editable) &&
    optional(value.updated_at, timestamp) &&
    optional(value.error, string) &&
    validMonitoring(value.values) &&
    validMonitoring(value.defaults) &&
    strings(value.overrides) &&
    record(value.server) &&
    string(value.server.listen) &&
    number(value.server.session_ttl_seconds) &&
    strings(value.server.users) &&
    record(value.collector) &&
    boolean(value.collector.enabled) &&
    text(value.collector, ['data_dir', 'github_config_dir']) &&
    number(value.collector.sample_interval_seconds) &&
    record(value.collector.commands) &&
    Object.values(value.collector.commands).every(string)
  )
}

// Validate at the network boundary so malformed snapshots become recoverable
// source errors instead of exceptions that take down the entire dashboard.
export function validEndpoint(endpoint: Endpoint, value: unknown): boolean {
  switch (endpoint) {
    case 'ok':
      return value === 'ok'
    case 'telemetry':
      return record(value) && validTelemetry(value)
    case 'history':
      return array(value, historyPoint)
    case 'settings':
      return validSettings(value)
    case 'system':
      return (
        record(value) &&
        record(value.system) &&
        record(value.cpu) &&
        record(value.time) &&
        text(value.system, ['distro', 'release', 'kernel', 'arch', 'hostname']) &&
        text(value.cpu, ['manufacturer', 'brand']) &&
        numbers(value.cpu, ['speed', 'cores']) &&
        number(value.time.uptime)
      )
    case 'memory':
      return (
        record(value) &&
        numbers(value, ['used', 'cached', 'free', 'total', 'swapfree', 'swaptotal', 'swapused'])
      )
    case 'load-average':
      return Array.isArray(value) && value.length === 3 && value.every(number)
    case 'file-system':
      return array(
        value,
        (row) =>
          text(row, ['fs', 'type', 'mount']) &&
          numbers(row, ['size', 'used', 'use']) &&
          optional(row.available, number),
      )
    case 'net':
      return array(
        value,
        (row) =>
          string(row.iface) && strings(row.addresses) && numbers(row, ['rx_bytes', 'tx_bytes']),
      )
    case 'services':
      return array(
        value,
        (row) =>
          text(row, ['name', 'port']) &&
          array(
            row.hosts,
            (host) => text(host, ['name', 'port']) && typeof host.open === 'boolean',
          ),
      )
  }
}
