import { AwaitingCollector, TelemetryCard } from '@/components/telemetry-card'
import { useState } from 'react'
import { HardDrive, FolderOpen } from 'lucide-react'
import { DataCard, EmptyState } from '@/components/data-card'
import { StatusBadge } from '@/components/status-badge'
import { MetricCard } from '@/components/metric-card'
import { Progress } from '@/components/ui/progress'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { useApi } from '@/hooks/use-api'
import { availableDiskSpace, formatBytes, formatDate, formatPercent } from '@/lib/format'
import { directoryGrowth, snapshotIsStale } from '@/lib/monitoring'
import type { DatabaseInfo, TelemetrySnapshot } from '@/types'
import { BackupStores } from './backup-stores'
import { useDashboard } from './context'

const databaseSize = (bytes?: number | null) =>
  bytes == null ? 'Unavailable' : `${Number((bytes / 1_000_000).toFixed(1))} MB`

export function StoragePage({ snapshot, now }: { snapshot?: TelemetrySnapshot; now: number }) {
  const { modules } = useDashboard()
  const stale = snapshotIsStale(snapshot, now)
  return (
    <div className="space-y-5">
      {modules.filesystems.visible && <Filesystems />}
      {modules.databases.visible && snapshot && (
        <Databases databases={snapshot.databases} stale={stale} />
      )}
      {modules.backup_stores.visible &&
        snapshot &&
        (snapshot.backup_stores ? (
          <BackupStores stores={snapshot.backup_stores} now={now} stale={stale} />
        ) : (
          <TelemetryCard title="Backup storage">
            <AwaitingCollector />
          </TelemetryCard>
        ))}
      {modules.directories.visible && <Directories snapshot={snapshot} now={now} />}
    </div>
  )
}

function Filesystems() {
  const fs = useApi('file-system')
  const root = fs.data?.find((row) => row.mount === '/')
  const filesystems = fs.data?.filter((row) => !row.mount.startsWith('/snap/'))
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-3">
        <MetricCard
          title="Root disk"
          value={formatBytes(root?.size)}
          detail={root ? `${root.type} · ${root.mount}` : 'Filesystem capacity'}
          icon={HardDrive}
          loading={fs.isPending}
        />
        <MetricCard
          title="Used space"
          value={formatBytes(root?.used)}
          detail={
            root ? `${formatPercent(root.use)} of root disk` : 'Waiting for filesystem metrics'
          }
          progress={root?.use}
          icon={HardDrive}
          loading={fs.isPending}
        />
        <MetricCard
          title="Available space"
          value={formatBytes(availableDiskSpace(root))}
          detail="Root filesystem"
          icon={FolderOpen}
          loading={fs.isPending}
        />
      </div>
      <DataCard
        title="Filesystems"
        description="Capacity and usage per mount. Snap package mounts are excluded."
        loading={fs.isPending}
        error={fs.error}
        retry={() => void fs.refetch()}
      >
        {filesystems?.length ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Mount</TableHead>
                <TableHead>Filesystem</TableHead>
                <TableHead>Capacity</TableHead>
                <TableHead>Used</TableHead>
                <TableHead>Available</TableHead>
                <TableHead className="min-w-28">Utilization</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filesystems.map((row) => (
                <TableRow key={`${row.fs}-${row.mount}`}>
                  <TableCell className="font-mono font-medium">{row.mount}</TableCell>
                  <TableCell className="text-muted-foreground">{row.type}</TableCell>
                  <TableCell>{formatBytes(row.size)}</TableCell>
                  <TableCell>{formatBytes(row.used)}</TableCell>
                  <TableCell>{formatBytes(availableDiskSpace(row))}</TableCell>
                  <TableCell>
                    <div className="flex items-center gap-3">
                      <Progress
                        value={row.use}
                        aria-label={`${row.mount} disk utilization`}
                        className="h-1.5"
                      />
                      <span className="text-[10px] tabular-nums text-muted-foreground">
                        {formatPercent(row.use)}
                      </span>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          !fs.error && (
            <EmptyState
              title="No filesystems reported"
              description="Mounted filesystems will appear here when available."
            />
          )
        )}
      </DataCard>
    </>
  )
}

function Databases({
  databases,
  stale,
}: {
  databases: TelemetrySnapshot['databases']
  stale: boolean
}) {
  // Nothing chosen to watch is not worth a card; a module that was just
  // turned on says so.
  if (databases && !databases.length) return null
  return (
    <TelemetryCard
      title="Databases"
      description="Size against the capacity chosen for each database. Alerts start at 80% usage; critical at 95%. 1 MB = 1,000,000 bytes."
    >
      {!databases ? <AwaitingCollector /> : <DatabaseTable databases={databases} stale={stale} />}
    </TelemetryCard>
  )
}

function Directories({ snapshot, now }: { snapshot?: TelemetrySnapshot; now: number }) {
  const [hours, setHours] = useState('24')
  const history =
    snapshot?.history.filter(
      (row) => Date.parse(row.at) >= now - Number(hours) * 3600000 && Date.parse(row.at) <= now,
    ) || []
  return (
    <TelemetryCard
      title="Directory growth"
      description="Allocated bytes, scanned periodically without reading file contents. Growth compares recorded observations."
      action={
        <Tabs value={hours} onValueChange={setHours}>
          <TabsList className="h-7">
            <TabsTrigger value="1" className="px-2 text-[10px]">
              1h
            </TabsTrigger>
            <TabsTrigger value="6" className="px-2 text-[10px]">
              6h
            </TabsTrigger>
            <TabsTrigger value="24" className="px-2 text-[10px]">
              24h
            </TabsTrigger>
          </TabsList>
        </Tabs>
      }
    >
      {snapshot && !snapshot.directories ? (
        <AwaitingCollector />
      ) : snapshot?.directories?.length ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Directory</TableHead>
              <TableHead className="text-right">Size</TableHead>
              <TableHead className="text-right">Change in {hours}h</TableHead>
              <TableHead className="text-right">Last scan</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {snapshot.directories.map((row) => {
              const growth = directoryGrowth(history, row.name)
              return (
                <TableRow key={row.name}>
                  <TableCell className="font-medium">
                    {row.name}
                    {row.error && (
                      <span className="mt-1 block max-w-64 whitespace-normal text-[10px] text-amber-800 dark:text-amber-300">
                        {row.error}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-right font-mono">{formatBytes(row.bytes)}</TableCell>
                  <TableCell className="text-right font-mono text-muted-foreground">
                    {growth === null
                      ? 'Collecting baseline'
                      : `${growth > 0 ? '+' : ''}${formatBytes(growth)}`}
                  </TableCell>
                  <TableCell className="text-right text-muted-foreground">
                    {formatDate(row.collected_at)}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      ) : (
        <EmptyState
          title="No directories chosen"
          description="Add directories in Settings → Storage to track disk growth."
        />
      )}
    </TelemetryCard>
  )
}

function DatabaseTable({ databases, stale }: { databases: DatabaseInfo[]; stale: boolean }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Database</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Used / Limit</TableHead>
          <TableHead>Available</TableHead>
          <TableHead>Utilization</TableHead>
          <TableHead>Connections</TableHead>
          <TableHead>TLS / Latency</TableHead>
          <TableHead>Checked</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {databases.map((row) => (
          <TableRow key={row.name}>
            <TableCell className="font-medium">
              {row.name}
              {row.error && (
                <span className="block text-xs text-amber-800 dark:text-amber-300">
                  {row.error}
                </span>
              )}
            </TableCell>
            <TableCell>
              <StatusBadge state={row.error ? 'unknown' : row.status} stale={stale} />
            </TableCell>
            <TableCell>
              {databaseSize(row.bytes)} / {databaseSize(row.limit_bytes)}
            </TableCell>
            <TableCell>{databaseSize(row.available_bytes)}</TableCell>
            <TableCell>
              <Progress
                value={row.used_percent ?? 0}
                aria-label={`${row.name} database utilization`}
                className="h-1.5"
              />
              {formatPercent(row.used_percent)}
            </TableCell>
            <TableCell>{row.connections ?? 'Unavailable'}</TableCell>
            <TableCell>
              {row.tls == null ? 'Unavailable' : row.tls ? 'TLS' : 'Unencrypted'} /{' '}
              {row.latency_ms == null ? 'Unavailable' : `${row.latency_ms} ms`}
            </TableCell>
            <TableCell>{formatDate(row.checked_at)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
