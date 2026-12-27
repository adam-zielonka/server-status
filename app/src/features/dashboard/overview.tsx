import { lazy, Suspense, type ReactNode } from 'react'
import { ArrowRight, Boxes, Cpu, HardDrive, MemoryStick } from 'lucide-react'
import { DataCard, EmptyState, Facts } from '@/components/data-card'
import { MetricCard } from '@/components/metric-card'
import { MonitoringIssues } from '@/components/monitoring-issues'
import { StatusBadge } from '@/components/status-badge'
import { AwaitingCollector, TelemetryCard } from '@/components/telemetry-card'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { useApi } from '@/hooks/use-api'
import { usePreferences } from '@/hooks/use-preferences'
import { useTelemetrySource } from '@/hooks/use-telemetry-source'
import {
  availableDiskSpace,
  formatBytes,
  formatDate,
  formatDuration,
  formatPercent,
} from '@/lib/format'
import { visible } from '@/lib/modules'
import {
  backupStoreIsStale,
  latestHistoryPoint,
  resourceSampleIsStale,
  serviceNeedsAttention,
  serviceSummary,
  snapshotIsStale,
  softwareUpdateCount,
  type MonitoringIssue,
} from '@/lib/monitoring'
import { hashFor, navigateLink } from '@/lib/navigation'
import { widgets } from '@/lib/overview'
import type { WidgetId } from '@/lib/preferences'
import type { Page, SystemInfo, TelemetrySnapshot } from '@/types'
import { useDashboard } from './context'
import { ServiceTable } from './services'
import { TaskTable } from './tasks'

const ResourceHistory = lazy(() => import('./resource-history'))

function ViewAll({ page, label = 'View all' }: { page: Page; label?: string }) {
  const { go } = useDashboard()
  return (
    <Button asChild variant="ghost" size="xs" className="text-muted-foreground">
      <a href={hashFor({ page })} onClick={(event) => navigateLink(event, () => go({ page }))}>
        {label}
        <ArrowRight className="size-3" />
      </a>
    </Button>
  )
}

interface WidgetProps {
  system?: SystemInfo
  snapshot?: TelemetrySnapshot
  now: number
  loading: boolean
}

function Tiles({ snapshot, now, loading }: WidgetProps) {
  const { modules } = useDashboard()
  const memory = useApi('memory')
  const fs = useApi('file-system')
  const sampleStale = snapshot ? resourceSampleIsStale(snapshot, now) : false
  const latest = snapshot && !sampleStale ? latestHistoryPoint(snapshot.history, now) : undefined
  const root = fs.data?.find((row) => row.mount === '/')
  const memPercent =
    latest?.memory_percent ??
    (memory.data && memory.data.total > 0
      ? (memory.data.used / memory.data.total) * 100
      : undefined)
  const diskPercent = latest?.disk_percent ?? root?.use
  const source = useTelemetrySource(snapshot, now)
  const services = serviceSummary(snapshot, source.state)
  const showServices = modules.services.visible
  return (
    <>
      {(memory.error || fs.error) && (
        <p
          role="alert"
          className="rounded-xl border border-amber-500/25 bg-amber-500/5 px-4 py-3 text-xs text-amber-800 dark:text-amber-300"
        >
          Some resource metrics could not refresh. The last available readings are shown.
        </p>
      )}
      <div
        className={
          showServices
            ? 'grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4'
            : 'grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4'
        }
      >
        <MetricCard
          title="CPU usage"
          value={formatPercent(latest?.cpu_percent)}
          detail={
            sampleStale
              ? 'Waiting for a current collector sample'
              : snapshot
                ? latest?.cpu_percent != null
                  ? 'Current utilization'
                  : 'Waiting for a CPU sample'
                : 'Needs the collector'
          }
          icon={Cpu}
          progress={latest?.cpu_percent}
          loading={loading}
        />
        <MetricCard
          title="Memory usage"
          value={formatPercent(memPercent)}
          detail={
            latest?.memory_percent != null && snapshot
              ? `${formatBytes(snapshot.container.memory_working_set_bytes)} working set`
              : `${formatBytes(memory.data?.used)} of ${formatBytes(memory.data?.total)}`
          }
          icon={MemoryStick}
          progress={memPercent}
          loading={loading || memory.isPending}
        />
        <MetricCard
          title="Disk usage"
          value={formatPercent(diskPercent)}
          detail={
            root ? `${formatBytes(availableDiskSpace(root))} available on /` : 'Root filesystem'
          }
          icon={HardDrive}
          progress={diskPercent}
          loading={fs.isPending}
          className={showServices ? undefined : 'col-span-2 sm:col-span-1'}
        />
        {showServices && (
          <MetricCard
            title="Services running"
            value={services.value}
            detail={services.detail}
            icon={Boxes}
            loading={source.state === 'loading'}
          />
        )}
      </div>
    </>
  )
}

function Services({ snapshot, now, loading }: WidgetProps) {
  const services = snapshot?.services
  return (
    <TelemetryCard
      title="Service health"
      description="Monitored services, those needing attention first."
      action={<ViewAll page="services" />}
      loading={loading}
    >
      {snapshot && !services ? (
        <AwaitingCollector />
      ) : services?.length ? (
        <ServiceTable
          services={[...services]
            .sort((a, b) => Number(serviceNeedsAttention(b)) - Number(serviceNeedsAttention(a)))
            .slice(0, 6)}
          compact
          stale={snapshotIsStale(snapshot, now)}
        />
      ) : (
        <EmptyState
          title={snapshot ? 'No services chosen' : 'Service health needs the collector'}
          description={
            snapshot
              ? 'Add systemd units in Settings → Services & ports.'
              : 'Install the collector to track systemd units.'
          }
        />
      )}
    </TelemetryCard>
  )
}

function System({ system, snapshot, loading }: WidgetProps) {
  const memory = useApi('memory')
  const container = snapshot?.container
  return (
    <DataCard
      title="System at a glance"
      description="Operating system and available resources."
      action={<ViewAll page="system" label="Details" />}
      loading={!system && loading}
    >
      <Facts
        rows={[
          ['Hostname', system?.system.hostname || 'Unavailable'],
          [
            'Operating system',
            system ? `${system.system.distro} ${system.system.release}` : 'Unavailable',
          ],
          ['Environment', container?.virtualization || 'Not reported'],
          ['Uptime', formatDuration(container?.container_uptime_seconds ?? system?.time.uptime)],
          ['Logical CPUs', String(container?.cpu_count ?? system?.cpu.cores ?? 'Unavailable')],
          ['Memory', formatBytes(container?.visible_memory_bytes ?? memory.data?.total)],
        ]}
      />
    </DataCard>
  )
}

function Tasks({ snapshot, now }: WidgetProps) {
  const jobs = snapshot?.jobs
  return (
    <TelemetryCard
      title="Recent tasks & backups"
      description="The latest results of scheduled jobs."
      action={<ViewAll page="tasks" />}
    >
      {snapshot && !jobs ? (
        <AwaitingCollector />
      ) : jobs?.length ? (
        <TaskTable
          jobs={[...jobs]
            .sort(
              (a, b) =>
                (Date.parse(b.last_run_at || '') || 0) - (Date.parse(a.last_run_at || '') || 0),
            )
            .slice(0, 5)}
          now={now}
          compact
          stale={snapshotIsStale(snapshot, now)}
        />
      ) : (
        <EmptyState
          title={snapshot ? 'No tasks chosen' : 'Tasks need the collector'}
          description={
            snapshot
              ? 'Add systemd tasks or GitHub Actions workflows in Settings → Tasks & backups.'
              : 'Install the collector to follow scheduled jobs.'
          }
        />
      )}
    </TelemetryCard>
  )
}

// One line of a summary card: a name, an optional bar and a reading.
function Line({
  name,
  detail,
  percent,
  children,
}: {
  name: string
  detail?: string
  percent?: number | null
  children: ReactNode
}) {
  return (
    <li className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs font-medium">{name}</p>
        {detail && <p className="truncate text-[11px] text-muted-foreground">{detail}</p>}
      </div>
      {percent != null && (
        <Progress
          value={Math.min(100, Math.max(0, percent))}
          aria-label={`${name} utilization`}
          className="hidden h-1.5 w-24 shrink-0 sm:block"
        />
      )}
      <div className="shrink-0 text-right text-xs tabular-nums">{children}</div>
    </li>
  )
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <p className="mb-2 text-[10px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
        {label}
      </p>
      <ul className="divide-y divide-border/60">{children}</ul>
    </div>
  )
}

function Storage({ snapshot, now }: WidgetProps) {
  const { modules } = useDashboard()
  const fs = useApi('file-system', modules.filesystems.visible)
  const stale = snapshotIsStale(snapshot, now)
  const filesystems = [...(fs.data || [])]
    .filter((row) => !row.mount.startsWith('/snap/') && row.size > 0)
    .sort((a, b) => b.use - a.use)
    .slice(0, 3)
  const databases = modules.databases.visible ? snapshot?.databases || [] : []
  const stores = modules.backup_stores.visible ? snapshot?.backup_stores || [] : []
  const empty = !filesystems.length && !databases.length && !stores.length
  return (
    <DataCard
      title="Storage"
      description="The fullest filesystems, databases and backup storage."
      action={<ViewAll page="storage" />}
      loading={modules.filesystems.visible && fs.isPending}
      error={fs.error}
      retry={() => void fs.refetch()}
    >
      {empty ? (
        !fs.error && (
          <EmptyState
            title="Nothing to summarize yet"
            description="Filesystems, databases and backup storage appear here once they report."
          />
        )
      ) : (
        <div className="space-y-5">
          {!!filesystems.length && (
            <Group label="Filesystems">
              {filesystems.map((row) => (
                <Line
                  key={`${row.fs}-${row.mount}`}
                  name={row.mount}
                  detail={`${formatBytes(availableDiskSpace(row))} available of ${formatBytes(row.size)}`}
                  percent={row.use}
                >
                  {formatPercent(row.use)}
                </Line>
              ))}
            </Group>
          )}
          {!!databases.length && (
            <Group label="Databases">
              {databases.map((row) => (
                <Line
                  key={row.name}
                  name={row.name}
                  detail={`${formatBytes(row.bytes)} used`}
                  percent={row.used_percent}
                >
                  <StatusBadge state={row.error ? 'unknown' : row.status} stale={stale} />
                </Line>
              ))}
            </Group>
          )}
          {!!stores.length && (
            <Group label="Backup storage">
              {stores.map((row) => (
                <Line
                  key={row.name}
                  name={row.name}
                  detail={`Latest copy ${formatDate(row.last_success_at)}`}
                  percent={row.used_percent}
                >
                  <StatusBadge
                    state={row.error ? 'unknown' : row.status}
                    stale={stale || backupStoreIsStale(row, now)}
                  />
                </Line>
              ))}
            </Group>
          )}
        </div>
      )}
    </DataCard>
  )
}

function Connectivity({ snapshot, now }: WidgetProps) {
  const { modules } = useDashboard()
  const ports = useApi('services', modules.ports.visible)
  const stale = snapshotIsStale(snapshot, now)
  const ts = modules.tailscale.visible ? snapshot?.tailscale : undefined
  const tunnels = modules.tunnels.visible ? snapshot?.tunnels || [] : []
  const checks = (ports.data || []).flatMap((row) => row.hosts)
  const open = checks.filter((host) => host.open).length
  const empty = !ts && !tunnels.length && !checks.length
  return (
    <DataCard
      title="Connectivity"
      description="Tailscale, Cloudflare Tunnels and port checks in one place."
      action={<ViewAll page={visible(modules, 'tailscale', 'tunnels') ? 'network' : 'services'} />}
      loading={modules.ports.visible && ports.isPending}
      error={ports.error}
      retry={() => void ports.refetch()}
    >
      {empty ? (
        !ports.error && (
          <EmptyState
            title="Nothing to summarize yet"
            description="Tailscale, tunnels and port checks appear here once they report."
          />
        )
      ) : (
        <ul className="divide-y divide-border/60">
          {ts && (
            <Line
              name="Tailscale"
              detail={
                ts.key_days_remaining == null
                  ? ts.dns_name || undefined
                  : `Node key expires in ${ts.key_days_remaining} days`
              }
            >
              <StatusBadge
                stale={stale}
                state={
                  !ts.error && ts.online && ts.state === 'Running' ? 'connected' : 'unavailable'
                }
              />
            </Line>
          )}
          {tunnels.map((tunnel) => (
            <Line
              key={tunnel.name}
              name={tunnel.name}
              detail={
                tunnel.connections == null
                  ? 'Cloudflare Tunnel'
                  : `Cloudflare Tunnel · ${tunnel.connections} / ${tunnel.expected_connections} connections`
              }
            >
              <StatusBadge state={tunnel.error ? 'unknown' : tunnel.status} stale={stale} />
            </Line>
          ))}
          {!!checks.length && (
            <Line name="Port checks" detail={`${ports.data!.length} ports on their hosts`}>
              <StatusBadge
                state={open === checks.length ? 'open' : 'warning'}
                label={`${open} / ${checks.length} open`}
              />
            </Line>
          )}
        </ul>
      )}
    </DataCard>
  )
}

function Processes({ snapshot }: WidgetProps) {
  const processes = snapshot?.processes
  const top = [...(processes?.groups || [])].sort((a, b) => b.rss_bytes - a.rss_bytes).slice(0, 5)
  const limit = snapshot?.container.memory_limit_bytes ?? snapshot?.container.visible_memory_bytes
  return (
    <TelemetryCard
      title="Top processes"
      description="The services and programs using the most memory."
      action={<ViewAll page="processes" />}
    >
      {snapshot && !processes ? (
        <AwaitingCollector />
      ) : top.length ? (
        <ul className="divide-y divide-border/60">
          {top.map((row) => (
            <Line
              key={row.pid}
              name={row.name}
              detail={
                row.cpu_percent == null ? undefined : `${formatPercent(row.cpu_percent)} of one CPU`
              }
              percent={limit ? (row.rss_bytes / limit) * 100 : undefined}
            >
              {formatBytes(row.rss_bytes)}
            </Line>
          ))}
        </ul>
      ) : (
        <EmptyState
          title="Processes need the collector"
          description="Install the collector to see what is using CPU and memory."
        />
      )}
    </TelemetryCard>
  )
}

function Software({ snapshot }: WidgetProps) {
  const software = snapshot?.software
  const updates = software
    ? [
        ...software.tools
          .filter((tool) => tool.status === 'update_available')
          .map((tool) => ({
            name: tool.name,
            from: tool.installed_version,
            to: tool.available_version,
          })),
        ...(software.apt?.updates || []).map((row) => ({
          name: row.name,
          from: row.installed_version,
          to: row.available_version,
        })),
      ]
    : []
  const count = software ? softwareUpdateCount(software) : 0
  return (
    <TelemetryCard
      title="Software updates"
      description={
        software
          ? `Checked ${formatDate(software.checked_at)}.`
          : 'Installed versions compared with releases.'
      }
      action={<ViewAll page="software" />}
    >
      {snapshot && !software ? (
        <AwaitingCollector />
      ) : !software ? (
        <EmptyState
          title="Software updates need the collector"
          description="Install the collector to compare installed versions with their releases."
        />
      ) : count ? (
        <ul className="divide-y divide-border/60">
          {updates.slice(0, 5).map((row) => (
            <Line key={row.name} name={row.name} detail={row.from ? `Installed ${row.from}` : ''}>
              <span className="font-mono">{row.to || 'Newer'}</span>
            </Line>
          ))}
          {updates.length > 5 && (
            <li className="pt-2.5 text-[11px] text-muted-foreground">
              and {updates.length - 5} more
            </li>
          )}
        </ul>
      ) : (
        <EmptyState title="Everything is up to date" description="No updates were reported." />
      )}
    </TelemetryCard>
  )
}

// Half-width sections pair up; the others take the full width.
const half: WidgetId[] = ['system', 'storage', 'connectivity', 'processes', 'software']

export function Overview({
  issues,
  ...props
}: WidgetProps & {
  issues: MonitoringIssue[]
}) {
  const { modules, go } = useDashboard()
  const { hiddenWidgets } = usePreferences()
  const shown = widgets
    .filter(
      (widget) =>
        !hiddenWidgets.includes(widget.id) &&
        (!widget.modules.length || visible(modules, ...widget.modules)),
    )
    .map((widget) => widget.id)
  const render: Record<WidgetId, () => ReactNode> = {
    issues: () => (
      <MonitoringIssues issues={issues} onPageChange={(page) => go({ page })} current="overview" />
    ),
    tiles: () => <Tiles {...props} />,
    history: () => (
      <Suspense fallback={<Skeleton className="h-[360px] w-full rounded-xl" />}>
        <ResourceHistory snapshot={props.snapshot} now={props.now} />
      </Suspense>
    ),
    services: () => <Services {...props} />,
    system: () => <System {...props} />,
    tasks: () => <Tasks {...props} />,
    storage: () => <Storage {...props} />,
    connectivity: () => <Connectivity {...props} />,
    processes: () => <Processes {...props} />,
    software: () => <Software {...props} />,
  }
  if (!shown.length || (shown.length === 1 && shown[0] === 'issues' && !issues.length))
    return (
      <div className="rounded-xl border bg-card pb-8">
        <EmptyState
          title="Every section of the overview is turned off"
          description="Choose what this page shows on this device."
        />
        <div className="flex justify-center">
          <Button
            variant="outline"
            size="sm"
            onClick={() => go({ page: 'settings', section: 'overview' })}
          >
            Open overview settings
          </Button>
        </div>
      </div>
    )
  // Service health and the system summary sit side by side when both are
  // shown; other consecutive half-width sections share a row in pairs.
  const paired = shown.includes('services') && shown.includes('system')
  const rows: WidgetId[][] = []
  for (const id of shown) {
    if (paired && id === 'system') continue
    const last = rows.at(-1)
    if (half.includes(id) && last && last.length === 1 && half.includes(last[0])) last.push(id)
    else rows.push([id])
  }
  return (
    <div className="space-y-5">
      {rows.map((row) =>
        paired && row[0] === 'services' ? (
          <div key="services" className="grid gap-5 xl:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
            {render.services()}
            {render.system()}
          </div>
        ) : row.length === 2 ? (
          <div key={row[0]} className="grid gap-5 xl:grid-cols-2">
            {render[row[0]]()}
            {render[row[1]]()}
          </div>
        ) : (
          <div key={row[0]}>{render[row[0]]()}</div>
        ),
      )}
    </div>
  )
}
