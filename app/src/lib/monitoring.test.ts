import { describe, expect, it } from 'vitest'
import { demoTelemetry } from './demo'
import {
  ageSeconds,
  chartHistory,
  defaultAlerts,
  serviceNeedsAttention,
  serviceSummary,
  softwareUpdateCount,
  directoryGrowth,
  jobHealth,
  monitoringIssues,
  resourceSampleIsStale,
  latestHistoryPoint,
  hasFullHistoryWindow,
  snapshotIsStale,
  withCurrentSample,
} from './monitoring'
import {
  moduleIds,
  type Alerts,
  type HistoryPoint,
  type Job,
  type Modules,
  type TelemetrySnapshot,
} from '@/types'

const monitoringAlerts = (snapshot: TelemetrySnapshot, at: number, alerts?: Alerts) =>
  monitoringIssues(snapshot, at, alerts).map((issue) => issue.message)

const now = Date.parse('2026-01-05T12:00:00Z')
const goodJob: Job = {
  name: 'Example task',
  kind: 'systemd',
  status: 'success',
  last_success_at: '2026-01-05T11:00:00Z',
  max_age_seconds: 7200,
}

describe('freshness and health', () => {
  it('does not treat missing, old or future-dated snapshots as healthy', () => {
    expect(snapshotIsStale({}, now)).toBe(true)
    expect(snapshotIsStale({ collected_at: '2026-01-05T11:50:00Z' }, now)).toBe(true)
    expect(snapshotIsStale({ collected_at: '2026-01-06T11:59:00Z' }, now)).toBe(true)
    expect(snapshotIsStale({ collected_at: '2026-01-05T11:59:00Z' }, now)).toBe(false)
    expect(ageSeconds('invalid', now)).toBeNull()
  })
  it('separates failed, running, unknown and overdue tasks', () => {
    expect(jobHealth(goodJob, now)).toBe('success')
    expect(jobHealth({ ...goodJob, status: 'failure' }, now)).toBe('failure')
    expect(jobHealth({ ...goodJob, status: 'running' }, now)).toBe('running')
    expect(jobHealth({ ...goodJob, error: 'Unavailable' }, now)).toBe('unknown')
    expect(jobHealth({ ...goodJob, max_age_seconds: 60 }, now)).toBe('overdue')
    expect(jobHealth({ ...goodJob, last_success_at: null }, now)).toBe('overdue')
  })
  it('flags database capacity, unavailable metrics and unencrypted connections', () => {
    const snapshot = demoTelemetry(now)
    snapshot.databases = [
      {
        name: 'Shared database',
        status: 'warning',
        checked_at: new Date(now).toISOString(),
        limit_bytes: 200_000_000,
        tls: false,
      },
    ]
    expect(monitoringAlerts(snapshot, now)).toContain('Shared database: database warning')
    expect(monitoringAlerts(snapshot, now)).toContain(
      'Shared database: database connection is not encrypted',
    )
    snapshot.databases[0].status = 'unknown'
    expect(monitoringAlerts(snapshot, now)).toContain('Shared database: database unknown')
  })
  it('reports stale data, stopped schedulers, public exposure and resource pressure', () => {
    const snapshot = demoTelemetry(now)
    snapshot.collected_at = '2026-01-04T00:00:00Z'
    snapshot.jobs = [{ ...goodJob, timer_state: 'inactive' }]
    snapshot.services![0].state = 'failed'
    snapshot.history.at(-1)!.memory_percent = 95
    snapshot.tailscale!.services![0].funnel = true
    snapshot.tailscale!.key_days_remaining = 2
    const alerts = monitoringAlerts(snapshot, now)
    expect(alerts).toContain('A Tailscale route is publicly exposed through Funnel.')
    expect(alerts).toContain('Example task: scheduler is inactive')
    expect(alerts.some((row) => row.includes('stale'))).toBe(true)
    expect(alerts.some((row) => row.includes('Memory working set'))).toBe(true)
    expect(alerts.some((row) => row.includes('expires'))).toBe(true)
    expect(alerts.some((row) => row.includes('SSH: failed'))).toBe(true)
  })
  it('does not invent alerts for a healthy snapshot', () => {
    const snapshot = demoTelemetry(now)
    snapshot.software!.tools.forEach((t) => {
      t.status = 'current'
      delete t.error
    })
    snapshot.software!.apt!.updates = []
    snapshot.software!.apt!.status = 'current'
    expect(monitoringAlerts(snapshot, now)).toEqual([])
  })
  it('does not mistake a newly published snapshot for fresh resource samples', () => {
    const snapshot = demoTelemetry(now - 600000)
    snapshot.collected_at = new Date(now).toISOString()
    expect(snapshotIsStale(snapshot, now)).toBe(false)
    expect(resourceSampleIsStale(snapshot, now)).toBe(true)
    expect(monitoringIssues(snapshot, now)).toContainEqual(
      expect.objectContaining({ id: 'samples', page: 'overview' }),
    )
  })
  it('prioritizes critical issues and links each issue to its diagnostic view', () => {
    const snapshot = demoTelemetry(now)
    snapshot.tailscale!.key_days_remaining = 3
    snapshot.services![0].state = 'failed'
    const issues = monitoringIssues(snapshot, now)
    expect(issues[0]).toMatchObject({ severity: 'critical', page: 'services' })
    expect(issues.find((issue) => issue.id === 'node-key')).toMatchObject({ page: 'network' })
  })
  it('does not trust success timestamps far in the future', () => {
    expect(jobHealth({ ...goodJob, last_success_at: '2027-01-01T00:00:00Z' }, now)).toBe('unknown')
  })
  it('alerts on degraded, disconnected and unavailable tunnel monitoring', () => {
    const snapshot = demoTelemetry(now)
    for (const status of ['degraded', 'failure', 'unknown'] as const) {
      snapshot.tunnels![0].status = status
      expect(monitoringAlerts(snapshot, now)).toContain(
        `Example application tunnel: tunnel ${status}`,
      )
    }
    snapshot.tunnels = null
    snapshot.software = null
    expect(monitoringAlerts(snapshot, now)).toEqual([])
  })
})

describe('current sample and rejected settings', () => {
  const sample = (at: string): HistoryPoint => ({
    at,
    cpu_percent: 1,
    memory_percent: 2,
    disk_percent: 3,
  })
  it('appends only a newer current sample to the recorded series', () => {
    const recorded = [sample('2026-01-05T11:00:00Z'), sample('2026-01-05T11:01:00Z')]
    const current = sample('2026-01-05T11:02:00Z')
    expect(withCurrentSample(undefined, current)).toEqual([current])
    expect(withCurrentSample([], current)).toEqual([current])
    expect(withCurrentSample(recorded, current)).toEqual([...recorded, current])
    expect(withCurrentSample(recorded, recorded[1])).toBe(recorded)
    expect(withCurrentSample(recorded, recorded[0])).toBe(recorded)
  })
  it('links rejected panel settings to the Settings view', () => {
    const snapshot = demoTelemetry(now)
    expect(monitoringIssues(snapshot, now).some((issue) => issue.page === 'settings')).toBe(false)
    snapshot.config_error = 'Example problem'
    expect(monitoringIssues(snapshot, now)).toContainEqual({
      id: 'settings',
      message: 'Saved settings were rejected; the collector is using the configuration file.',
      page: 'settings',
      severity: 'warning',
      module: undefined,
    })
  })
})

describe('alert settings and modules', () => {
  it('uses the thresholds chosen in the settings', () => {
    const snapshot = demoTelemetry(now)
    snapshot.history.at(-1)!.cpu_percent = 70
    snapshot.history.at(-1)!.memory_percent = 96
    expect(monitoringAlerts(snapshot, now)).toContain('Memory working set is high (96.0%).')
    expect(monitoringAlerts(snapshot, now).join()).not.toContain('CPU usage')
    const alerts = { ...defaultAlerts, cpu_percent: 60, memory_percent: 99 }
    expect(monitoringAlerts(snapshot, now, alerts)).toContain('CPU usage is high (70.0%).')
    expect(monitoringAlerts(snapshot, now, alerts).join()).not.toContain('Memory working set')
    // Critical starts at 95%, or at the threshold when that is higher.
    expect(
      monitoringIssues(snapshot, now).find((issue) => issue.id === 'memory_percent'),
    ).toMatchObject({ severity: 'critical', module: 'resources', page: 'processes' })
    snapshot.history.at(-1)!.memory_percent = 99.5
    expect(
      monitoringIssues(snapshot, now, alerts).find((issue) => issue.id === 'memory_percent'),
    ).toMatchObject({ severity: 'critical' })
  })
  it('reports software updates and the Tailscale key only as configured', () => {
    const snapshot = demoTelemetry(now)
    expect(monitoringAlerts(snapshot, now)).toContain('2 software updates available.')
    const quiet = { ...defaultAlerts, software_updates: false, tailscale_key_days: 0 }
    expect(monitoringAlerts(snapshot, now, quiet).join()).not.toContain('software updates')
    snapshot.software!.tools = snapshot.software!.tools.slice(1)
    snapshot.software!.apt!.updates = snapshot.software!.apt!.updates.slice(0, 1)
    snapshot.software!.tools[0].status = 'current'
    expect(monitoringAlerts(snapshot, now)).toContain('1 software update available.')
    snapshot.tailscale!.key_days_remaining = 5
    expect(monitoringAlerts(snapshot, now)).toContain('The Tailscale node key expires in 5 days.')
    expect(monitoringAlerts(snapshot, now, quiet).join()).not.toContain('node key')
    snapshot.tailscale!.key_days_remaining = 1
    expect(monitoringAlerts(snapshot, now)).toContain('The Tailscale node key expires in 1 day.')
    snapshot.tailscale!.key_days_remaining = 0
    expect(monitoringAlerts(snapshot, now, quiet)).toContain('The Tailscale node key has expired.')
  })
  it('names the module of every issue and stays silent about modules that are off', () => {
    const snapshot = demoTelemetry(now)
    snapshot.services![0].state = 'failed'
    snapshot.jobs![0].status = 'failure'
    snapshot.jobs![1].timer_state = 'inactive'
    snapshot.directories![0].error = 'Unavailable'
    snapshot.backup_stores![0].status = 'failure'
    snapshot.tailscale!.online = false
    const modules = new Set(monitoringIssues(snapshot, now).map((issue) => issue.module))
    for (const id of ['services', 'tasks', 'directories', 'backup_stores', 'tailscale', 'software'])
      expect(modules).toContain(id)
    const off = demoTelemetry(
      now,
      Object.fromEntries(moduleIds.map((id) => [id, false])) as Modules,
    )
    expect(monitoringIssues(off, now)).toEqual([])
    expect(serviceSummary(off, 'ready')).toMatchObject({ state: 'unconfigured' })
    expect(withCurrentSample(undefined, null)).toEqual([])
    expect(softwareUpdateCount(demoTelemetry(now).software!)).toBe(2)
    expect(serviceNeedsAttention(snapshot.services![0])).toBe(true)
    expect(serviceNeedsAttention(snapshot.services![1])).toBe(false)
  })
})

describe('history integrity', () => {
  it('recognizes a full sampled window without requiring an exact 24-hour endpoint', () => {
    expect(hasFullHistoryWindow(1439 * 60)).toBe(true)
    expect(hasFullHistoryWindow(3600)).toBe(false)
  })
  const point = (at: string, value: number | null): HistoryPoint => ({
    at,
    cpu_percent: value,
    memory_percent: value,
    disk_percent: value,
  })
  it('inserts a null sample across recording gaps and clips the requested window', () => {
    const rows = chartHistory(
      [
        point('2026-01-05T10:00:00Z', 1),
        point('2026-01-05T11:00:00Z', 10),
        point('2026-01-05T11:10:00Z', 20),
        point('2026-01-05T12:01:00Z', 30),
      ],
      now - 3600000,
      now,
      180,
    )
    expect(rows.map((row) => row.cpu_percent)).toEqual([10, null, 20])
  })
  it('requires a real growth baseline and preserves decreases', () => {
    const first = { ...point('2026-01-05T11:00:00Z', 0), directory_bytes: { Data: 100 } }
    const second = { ...first, directory_bytes: { Data: 80 } }
    expect(directoryGrowth([first], 'Data')).toBeNull()
    expect(directoryGrowth([first, second], 'Data')).toBe(-20)
    expect(directoryGrowth([], 'Missing')).toBeNull()
  })
  it('orders observations chronologically without allowing future samples to become current', () => {
    const early = point('2026-01-05T11:00:00Z', 10)
    const late = point('2026-01-05T11:01:00Z', 20)
    const future = point('2026-01-06T12:00:00Z', 99)
    expect(
      chartHistory([late, early, future], now - 3600000, now, 180).map((row) => row.cpu_percent),
    ).toEqual([10, 20])
    expect(latestHistoryPoint([late, future, early], now)).toEqual(late)
  })
})
