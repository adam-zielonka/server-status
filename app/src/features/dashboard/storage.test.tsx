import { expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { demoTelemetry } from '@/lib/demo'
import { InDashboard } from '@/test/dashboard'
import { StoragePage } from './storage'

vi.mock('@/hooks/use-api', () => ({ useApi: () => ({ data: [], isPending: false }) }))

it('keeps null database measurements unavailable while preserving measured zero', () => {
  const now = Date.now()
  const snapshot = demoTelemetry(now)
  const database = {
    status: 'healthy' as const,
    checked_at: snapshot.collected_at,
    limit_bytes: 100_000_000,
  }
  snapshot.databases = [
    {
      ...database,
      name: 'Unavailable database',
      bytes: null,
      available_bytes: null,
      connections: null,
      used_percent: null,
      tls: null,
      latency_ms: null,
    },
    {
      ...database,
      name: 'Empty database',
      bytes: 0,
      available_bytes: 0,
      connections: 0,
      tls: false,
      latency_ms: 0,
    },
  ]
  render(
    <InDashboard>
      <StoragePage snapshot={snapshot} now={now} />
    </InDashboard>,
  )
  const missing = within(screen.getByText('Unavailable database').closest('tr')!)
  expect(missing.getByText(/^Unavailable \/ .* MB$/)).toBeInTheDocument()
  expect(missing.queryByText(/^0 MB/)).not.toBeInTheDocument()
  expect(missing.queryByText(/null|Unencrypted| ms/)).not.toBeInTheDocument()
  const measured = within(screen.getByText('Empty database').closest('tr')!)
  expect(measured.getByText(/^0 MB \/ .* MB$/)).toBeInTheDocument()
  expect(measured.getByText('Unencrypted / 0 ms')).toBeInTheDocument()
})

it('shows only the storage modules that are turned on and have something to show', () => {
  const now = Date.now()
  const snapshot = demoTelemetry(now)
  const page = (off: Parameters<typeof InDashboard>[0]['off'] = []) => (
    <InDashboard off={off}>
      <StoragePage snapshot={snapshot} now={now} />
    </InDashboard>
  )
  const headings = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
  const view = render(page())
  expect(headings()).toEqual(['Filesystems', 'Databases', 'Backup storage', 'Directory growth'])
  view.rerender(page(['filesystems', 'databases']))
  expect(headings()).toEqual(['Backup storage', 'Directory growth'])
  expect(screen.queryByRole('group', { name: 'Root disk' })).not.toBeInTheDocument()
  // Nothing chosen to watch needs no card; a module awaiting its first run says so.
  snapshot.databases = []
  snapshot.backup_stores = null
  snapshot.directories = null
  view.rerender(page())
  expect(headings()).toEqual(['Filesystems', 'Backup storage', 'Directory growth'])
  expect(screen.getAllByText('Waiting for the next collector run')).toHaveLength(2)
  snapshot.databases = null
  snapshot.directories = []
  view.rerender(page(['filesystems', 'backup_stores']))
  expect(headings()).toEqual(['Databases', 'Directory growth'])
  expect(screen.getByText('No directories chosen')).toBeInTheDocument()
})
