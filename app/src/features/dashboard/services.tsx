import { useState } from 'react'
import { Search } from 'lucide-react'
import { DataCard, EmptyState } from '@/components/data-card'
import { StatusBadge } from '@/components/status-badge'
import { AwaitingCollector, TelemetryCard } from '@/components/telemetry-card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { useApi } from '@/hooks/use-api'
import { useTelemetrySource } from '@/hooks/use-telemetry-source'
import { formatDate, formatDuration } from '@/lib/format'
import { serviceNeedsAttention, serviceSummary, snapshotIsStale } from '@/lib/monitoring'
import type { PortService, ServiceHealth, TelemetrySnapshot } from '@/types'
import { useDashboard } from './context'

export function ServiceTable({
  services,
  compact = false,
  stale = false,
}: {
  services: ServiceHealth[]
  compact?: boolean
  stale?: boolean
}) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Service</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Uptime</TableHead>
          {!compact && (
            <>
              <TableHead className="text-right">Restarts</TableHead>
              <TableHead>Last observed error</TableHead>
            </>
          )}
        </TableRow>
      </TableHeader>
      <TableBody>
        {services.map((row) => (
          <TableRow key={row.id}>
            <TableCell className="font-medium">
              {row.name}
              {!compact && (
                <span className="mt-1 block text-[10px] font-normal text-muted-foreground">
                  {row.unit} · {row.scope}
                </span>
              )}
            </TableCell>
            <TableCell>
              <StatusBadge state={row.error ? 'unknown' : row.state} stale={stale} />
            </TableCell>
            <TableCell className="text-muted-foreground">
              {formatDuration(row.uptime_seconds)}
            </TableCell>
            {!compact && (
              <>
                <TableCell className="text-right tabular-nums">{row.restarts ?? '—'}</TableCell>
                <TableCell className="max-w-64 whitespace-normal text-muted-foreground">
                  {row.error || row.last_error || 'None observed'}
                  {row.last_error_at && (
                    <span className="mt-1 block text-[10px]">{formatDate(row.last_error_at)}</span>
                  )}
                </TableCell>
              </>
            )}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

export function PortTable({ ports }: { ports: PortService[] }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Service</TableHead>
          <TableHead>Port</TableHead>
          <TableHead>Host checks</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {ports.map((row, i) => (
          <TableRow key={`${row.name}-${row.port}-${i}`}>
            <TableCell className="font-medium">{row.name}</TableCell>
            <TableCell className="font-mono text-muted-foreground">{row.port}</TableCell>
            <TableCell>
              <div className="flex flex-wrap gap-2">
                {row.hosts.map((host) => (
                  <StatusBadge
                    key={host.name}
                    state={host.open ? 'open' : 'closed'}
                    label={`${host.name} · ${host.open ? 'Open' : 'Closed'}`}
                  />
                ))}
              </div>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

function SystemServices({ snapshot, now }: { snapshot?: TelemetrySnapshot; now: number }) {
  const [search, setSearch] = useState('')
  const [attentionOnly, setAttentionOnly] = useState(false)
  const all = snapshot?.services
  const attentionCount = all?.filter(serviceNeedsAttention).length || 0
  const stale = snapshotIsStale(snapshot, now)
  const source = useTelemetrySource(snapshot, now)
  const summary = serviceSummary(snapshot, source.state)
  const services =
    all
      ?.filter(
        (row) =>
          (!attentionOnly || serviceNeedsAttention(row)) &&
          `${row.name} ${row.unit} ${row.scope} ${row.state}`
            .toLowerCase()
            .includes(search.trim().toLowerCase()),
      )
      .sort(
        (a, b) =>
          Number(serviceNeedsAttention(b)) - Number(serviceNeedsAttention(a)) ||
          a.name.localeCompare(b.name),
      ) || []
  return (
    <TelemetryCard
      title="System services"
      description="Read-only systemd health. Last errors are retained once observed."
      action={
        // A module awaiting its first run has no state to summarize yet.
        snapshot && !all ? undefined : (
          <StatusBadge
            state={summary.state}
            stale={source.state === 'stale'}
            label={summary.label}
          />
        )
      }
    >
      {!snapshot ? (
        <EmptyState
          title="Service health needs the collector"
          description="Install the collector to track systemd units."
        />
      ) : !all ? (
        <AwaitingCollector />
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <div className="relative w-full max-w-xs">
              <Search className="absolute top-2.5 left-3 size-3.5 text-muted-foreground" />
              <Input
                aria-label="Search services"
                placeholder="Search services…"
                className="h-8 pl-9 text-xs"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <Button
              variant={attentionOnly ? 'secondary' : 'outline'}
              size="sm"
              aria-pressed={attentionOnly}
              onClick={() => setAttentionOnly(!attentionOnly)}
            >
              Needs attention ({attentionCount})
            </Button>
            <span className="text-xs text-muted-foreground">
              {services.length} / {all.length} services
            </span>
          </div>
          {services.length ? (
            <ServiceTable services={services} stale={stale} />
          ) : (
            <EmptyState
              title={all.length ? 'No matching services' : 'No services chosen'}
              description={
                all.length
                  ? 'Try a different filter or service name.'
                  : 'Add systemd units in Settings → Services & ports.'
              }
            />
          )}
        </>
      )}
    </TelemetryCard>
  )
}

function PortChecks() {
  const ports = useApi('services')
  return (
    <DataCard
      title="Port availability"
      description="An open port confirms connectivity, not health. Local-only services may intentionally be closed on other addresses."
      loading={ports.isPending}
      error={ports.error}
      retry={() => void ports.refetch()}
    >
      {ports.data?.length ? (
        <PortTable ports={ports.data} />
      ) : (
        !ports.error && (
          <EmptyState
            title="No port checks chosen"
            description="Add ports and hosts in Settings → Services & ports."
          />
        )
      )}
    </DataCard>
  )
}

export function ServicesPage({ snapshot, now }: { snapshot?: TelemetrySnapshot; now: number }) {
  const { modules } = useDashboard()
  return (
    <div className="space-y-5">
      {modules.services.visible && <SystemServices snapshot={snapshot} now={now} />}
      {modules.ports.visible && <PortChecks />}
    </div>
  )
}
