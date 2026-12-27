import type {
  Alerts,
  BackupStoreInfo,
  HistoryMetric,
  HistoryPoint,
  Job,
  JobHealth,
  ModuleId,
  Page,
  ServiceHealth,
  SoftwareInfo,
  TelemetrySnapshot,
} from '@/types'
import { formatPercent, isNumber } from './format'

// The thresholds a server uses until its settings say otherwise.
export const defaultAlerts: Alerts = {
  cpu_percent: 85,
  memory_percent: 90,
  disk_percent: 85,
  software_updates: true,
  tailscale_key_days: 14,
}

export function ageSeconds(value?: string | null, now = Date.now()): number | null {
  const at = value ? Date.parse(value) : NaN
  return Number.isFinite(at) ? Math.max(0, (now - at) / 1000) : null
}

export function snapshotIsStale(snapshot?: Partial<TelemetrySnapshot>, now = Date.now()): boolean {
  const age = ageSeconds(snapshot?.collected_at, now)
  const at = Date.parse(snapshot?.collected_at || '')
  return (
    age === null ||
    at > now + 60000 ||
    age > Math.max(180, (snapshot?.sample_interval_seconds || 60) * 3)
  )
}

export function jobHealth(job: Job, now = Date.now()): JobHealth {
  if (job.error || job.status === 'unknown') return 'unknown'
  if (job.status === 'failure') return 'failure'
  if (Date.parse(job.last_success_at || '') > now + 60000) return 'unknown'
  const age = ageSeconds(job.last_success_at, now)
  if (age === null || age > (job.max_age_seconds || 86400)) return 'overdue'
  return job.status === 'running' ? 'running' : 'success'
}

export function backupStoreIsStale(store: BackupStoreInfo, now = Date.now()): boolean {
  const age = ageSeconds(store.checked_at, now)
  return (
    age === null || Date.parse(store.checked_at || '') > now + 60000 || age > store.max_age_seconds
  )
}

export function directoryGrowth(history: HistoryPoint[], name: string): number | null {
  const points = [...history]
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .map((p) => p.directory_bytes?.[name])
    .filter(isNumber)
  return points.length < 2 ? null : points[points.length - 1] - points[0]
}

export function hasFullHistoryWindow(recordedSeconds: number, sampleInterval = 60): boolean {
  return recordedSeconds >= 86400 - Math.max(120, sampleInterval * 2)
}

// Null points make Recharts leave real gaps instead of inventing continuity.
export function chartHistory(
  history: HistoryPoint[],
  start: number,
  end: number,
  maxGapSeconds: number,
): HistoryPoint[] {
  const rows: HistoryPoint[] = []
  let last = 0
  for (const point of [...history].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
    const at = Date.parse(point.at)
    if (!Number.isFinite(at) || at < start || at > end) continue
    if (last && at - last > maxGapSeconds * 1000)
      rows.push({
        at: new Date(last + 1).toISOString(),
        cpu_percent: null,
        memory_percent: null,
        disk_percent: null,
      })
    rows.push(point)
    last = at
  }
  return rows
}

export interface MonitoringIssue {
  id: string
  message: string
  page: Page
  severity: 'critical' | 'warning'
  // The module the issue belongs to; none for the collector itself.
  module?: ModuleId
}

// The current sample is polled more often than the recorded series, so join
// them: charts and current readings then never disagree about the latest point.
export function withCurrentSample(
  history: HistoryPoint[] | undefined,
  current: HistoryPoint | null,
): HistoryPoint[] {
  if (!current) return history ?? []
  if (!history?.length) return [current]
  const last = Date.parse(history[history.length - 1].at)
  const at = Date.parse(current.at)
  return Number.isFinite(at) && (!Number.isFinite(last) || at > last)
    ? [...history, current]
    : history
}

export function latestHistoryPoint(
  history: HistoryPoint[],
  now = Date.now(),
): HistoryPoint | undefined {
  let latest: HistoryPoint | undefined
  let last = -Infinity
  for (const point of history) {
    const at = Date.parse(point.at)
    if (Number.isFinite(at) && at <= now + 60000 && at >= last) {
      latest = point
      last = at
    }
  }
  return latest
}

export function resourceSampleIsStale(snapshot: TelemetrySnapshot, now = Date.now()): boolean {
  return snapshotIsStale(
    {
      collected_at: latestHistoryPoint(snapshot.history, now)?.at,
      sample_interval_seconds: snapshot.sample_interval_seconds,
    },
    now,
  )
}

export function monitoringIssues(
  snapshot: TelemetrySnapshot,
  now = Date.now(),
  alerts: Alerts = defaultAlerts,
): MonitoringIssue[] {
  const issues: MonitoringIssue[] = []
  const add = (
    id: string,
    message: string,
    page: Page,
    module?: ModuleId,
    severity: MonitoringIssue['severity'] = 'warning',
  ) => issues.push({ id, message, page, severity, module })
  const on = snapshot.modules
  if (snapshotIsStale(snapshot, now))
    add('snapshot', 'Monitoring data is stale. Current health cannot be confirmed.', 'overview')
  else if (on.resources && resourceSampleIsStale(snapshot, now))
    add(
      'samples',
      'Resource samples are stale or unavailable. Current CPU usage cannot be confirmed.',
      'overview',
      'resources',
    )
  if (snapshot.config_error)
    add(
      'settings',
      'Saved settings were rejected; the collector is using the configuration file.',
      'settings',
    )
  for (const service of snapshot.services || [])
    if (service.error || service.state !== 'active')
      add(
        `service:${service.id}`,
        `${service.name}: ${service.error ? 'state unavailable' : service.state}`,
        'services',
        'services',
        service.state === 'failed' ? 'critical' : 'warning',
      )
  const point = on.resources ? latestHistoryPoint(snapshot.history, now) : undefined
  const thresholds: [HistoryMetric, number, string, Page][] = [
    ['cpu_percent', alerts.cpu_percent, 'CPU usage', 'processes'],
    ['memory_percent', alerts.memory_percent, 'Memory working set', 'processes'],
    ['disk_percent', alerts.disk_percent, 'Disk usage', 'storage'],
  ]
  for (const [field, threshold, label, page] of thresholds) {
    const value = point?.[field]
    if (isNumber(value) && value >= threshold)
      add(
        field,
        resourceSampleIsStale(snapshot, now)
          ? `${label} was high (${formatPercent(value)}) in the last recorded sample.`
          : `${label} is high (${formatPercent(value)}).`,
        page,
        'resources',
        value >= Math.max(95, threshold) ? 'critical' : 'warning',
      )
  }
  const ts = snapshot.tailscale
  if (ts && (ts.error || ts.state !== 'Running' || !ts.online))
    add('tailscale', 'Tailscale connectivity needs attention.', 'network', 'tailscale')
  if (ts?.services?.some((s) => s.funnel))
    add('funnel', 'A Tailscale route is publicly exposed through Funnel.', 'network', 'tailscale')
  if (isNumber(ts?.key_days_remaining) && ts.key_days_remaining <= alerts.tailscale_key_days)
    add(
      'node-key',
      ts.key_days_remaining <= 0
        ? 'The Tailscale node key has expired.'
        : `The Tailscale node key expires in ${ts.key_days_remaining} ${ts.key_days_remaining === 1 ? 'day' : 'days'}.`,
      'network',
      'tailscale',
    )
  for (const job of snapshot.jobs || []) {
    const health = jobHealth(job, now)
    if (['failure', 'overdue', 'unknown'].includes(health))
      add(
        `job:${job.name}`,
        `${job.name}: ${health}`,
        'tasks',
        'tasks',
        health === 'failure' ? 'critical' : 'warning',
      )
    if (job.timer_state && job.timer_state !== 'active')
      add(`timer:${job.name}`, `${job.name}: scheduler is ${job.timer_state}`, 'tasks', 'tasks')
  }
  for (const directory of snapshot.directories || [])
    if (directory.error)
      add(
        `directory:${directory.name}`,
        `${directory.name}: directory size could not be refreshed.`,
        'storage',
        'directories',
      )
  for (const database of snapshot.databases || []) {
    if (database.error || database.status !== 'healthy')
      add(
        `database:${database.name}`,
        `${database.name}: database ${database.error ? 'unknown' : database.status}`,
        'storage',
        'databases',
        database.status === 'failure' ? 'critical' : 'warning',
      )
    if (database.tls === false)
      add(
        `tls:${database.name}`,
        `${database.name}: database connection is not encrypted`,
        'storage',
        'databases',
      )
  }
  for (const store of snapshot.backup_stores || []) {
    const stale = backupStoreIsStale(store, now)
    if (store.error || stale || store.status !== 'healthy')
      add(
        `backup-store:${store.name}`,
        `${store.name}: backup storage ${stale ? 'stale' : store.error ? 'unknown' : store.status}`,
        'storage',
        'backup_stores',
        !stale && !store.error && store.status === 'failure' ? 'critical' : 'warning',
      )
  }
  for (const tunnel of snapshot.tunnels || [])
    if (tunnel.error || tunnel.status !== 'healthy')
      add(
        `tunnel:${tunnel.name}`,
        `${tunnel.name}: tunnel ${tunnel.error ? 'unknown' : tunnel.status}`,
        'network',
        'tunnels',
        tunnel.status === 'failure' ? 'critical' : 'warning',
      )
  const software = snapshot.software
  if (software) {
    if (softwareIsStale(software, now))
      add('software-stale', 'Software update checks are stale.', 'software', 'software')
    const count = softwareUpdateCount(software)
    if (count && alerts.software_updates)
      add(
        'software-updates',
        `${count} software ${count === 1 ? 'update' : 'updates'} available.`,
        'software',
        'software',
      )
    if (software.apt?.error || software.tools.some((t) => t.error || t.status === 'unknown'))
      add(
        'software-unknown',
        'Some software versions could not be checked.',
        'software',
        'software',
      )
  }
  return issues.sort(
    (a, b) => Number(b.severity === 'critical') - Number(a.severity === 'critical'),
  )
}

export function softwareUpdateCount(software: SoftwareInfo): number {
  return (
    software.tools.filter((t) => t.status === 'update_available').length +
    (software.apt?.updates.length || 0)
  )
}

export function softwareIsStale(software: SoftwareInfo, now: number): boolean {
  const age = ageSeconds(software.checked_at, now)
  return (
    age === null ||
    Date.parse(software.checked_at || '') > now + 60000 ||
    age > software.interval_seconds * 1.25 + 60
  )
}

export const serviceNeedsAttention = (row: ServiceHealth): boolean =>
  !!row.error || row.state !== 'active'

// A single summary keeps the overview metric and Services header in agreement.
export function serviceSummary(
  snapshot: TelemetrySnapshot | undefined,
  sourceState: 'loading' | 'error' | 'disabled' | 'stale' | 'ready',
) {
  const active =
    snapshot?.services?.filter((row) => row.state === 'active' && !row.error).length || 0
  const total = snapshot?.services?.length || 0
  if (sourceState === 'loading')
    return { value: 'Loading', label: 'Loading', state: 'loading', detail: 'Waiting for telemetry' }
  if (sourceState === 'error')
    return {
      value: snapshot && total ? `${active} / ${total}` : 'Unavailable',
      label: snapshot ? 'Refresh failed' : 'Unavailable',
      state: 'error',
      detail: snapshot
        ? 'Last observed state · telemetry refresh failed'
        : 'Telemetry could not be loaded',
    }
  if (sourceState === 'disabled')
    return {
      value: 'Not enabled',
      label: 'Not enabled',
      state: 'disabled',
      detail: 'Needs the collector',
    }
  if (sourceState === 'stale')
    return {
      value: total ? `${active} / ${total}` : 'Stale',
      label: 'Stale',
      state: 'stale',
      detail: 'Last observed state · monitoring data is stale',
    }
  if (!total)
    return {
      value: 'Not configured',
      label: 'Not configured',
      state: 'unconfigured',
      detail: 'No services chosen for monitoring',
    }
  return {
    value: `${active} / ${total}`,
    label: `${active} active`,
    state: active === total ? 'active' : 'warning',
    detail: active === total ? 'All monitored services are active' : 'Some services need attention',
  }
}
