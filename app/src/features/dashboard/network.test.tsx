import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { NetworkPage } from './network'
import { demoTelemetry } from '@/lib/demo'
import { InDashboard } from '@/test/dashboard'

vi.mock('@/hooks/use-api', () => ({ useApi: () => ({ data: [], isPending: false }) }))

describe('Cloudflare tunnel monitoring', () => {
  it('shows configured routes, active connections and connector counters', () => {
    render(
      <InDashboard>
        <NetworkPage now={Date.now()} snapshot={demoTelemetry()} />
      </InDashboard>,
    )
    expect(screen.getByText('Cloudflare Tunnels')).toBeInTheDocument()
    expect(screen.getByText('app.example.com')).toBeInTheDocument()
    expect(screen.getByText('4 / 4')).toBeInTheDocument()
    expect(screen.getByText('ams01, fra01')).toBeInTheDocument()
    expect(screen.getByText('healthy')).toBeInTheDocument()
    expect(screen.getByText(/This does not verify application availability/)).toBeInTheDocument()
  })
  it('labels stale readings and keeps missing connection counts unavailable', () => {
    const snapshot = demoTelemetry(Date.now() - 600_000)
    delete snapshot.tunnels![0].connections
    snapshot.tunnels![0].status = 'unknown'
    snapshot.tunnels![0].error = 'Local connector metrics are unavailable'
    render(
      <InDashboard>
        <NetworkPage now={Date.now()} snapshot={snapshot} />
      </InDashboard>,
    )
    expect(screen.getAllByText('Stale')).toHaveLength(3)
    expect(screen.queryByText('connected')).not.toBeInTheDocument()
    expect(screen.queryByText('healthy')).not.toBeInTheDocument()
    expect(screen.queryByText('0 / 4')).not.toBeInTheDocument()
    expect(screen.getByText('Local connector metrics are unavailable')).toBeInTheDocument()
  })
  it('tells an empty list from a module awaiting its first run', () => {
    const snapshot = demoTelemetry()
    snapshot.tunnels = []
    render(
      <InDashboard>
        <NetworkPage now={Date.now()} snapshot={snapshot} />
      </InDashboard>,
    )
    expect(screen.getByText('No Cloudflare Tunnels found')).toBeInTheDocument()
  })
  it('leaves out the cards of modules that are off or hidden on this device', () => {
    const snapshot = demoTelemetry()
    snapshot.tunnels = null
    const view = render(
      <InDashboard off={['tailscale']} hidden={['network']}>
        <NetworkPage now={Date.now()} snapshot={snapshot} />
      </InDashboard>,
    )
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Cloudflare Tunnels',
    ])
    expect(screen.getByText('Waiting for the next collector run')).toBeInTheDocument()
    view.rerender(
      <InDashboard off={['tunnels']}>
        <NetworkPage now={Date.now()} snapshot={snapshot} />
      </InDashboard>,
    )
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Network interfaces',
      'Tailscale connection',
      'Shared routes',
    ])
  })
})

it('marks both tailnet and public route exposure as stale', () => {
  const now = Date.now()
  const snapshot = demoTelemetry(now - 600_000)
  snapshot.tailscale!.services = [
    { address: 'private.example.test', paths: ['/'], funnel: false },
    { address: 'public.example.test', paths: ['/'], funnel: true },
  ]
  render(
    <InDashboard>
      <NetworkPage now={now} snapshot={snapshot} />
    </InDashboard>,
  )
  for (const exposure of ['tailnet', 'public']) {
    expect(screen.getByTitle(`Last reported status: ${exposure}`)).toHaveTextContent('Stale')
    expect(screen.queryByText(exposure)).not.toBeInTheDocument()
  }
})
