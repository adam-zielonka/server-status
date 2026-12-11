import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AuthProvider } from '@/features/auth/auth-context'
import { demoEndpoint } from '@/lib/demo'
import type { ConfigState, Monitoring } from '@/types'
import SettingsPage from './settings'

let state: ConfigState
let rejection: { status: number; errors: string[] } | undefined
let loadFailures = 0
const requests: { method: string; body?: { monitoring: Monitoring } }[] = []

beforeEach(() => {
  state = structuredClone(demoEndpoint('config'))
  rejection = undefined
  loadFailures = 0
  requests.length = 0
  localStorage.setItem(
    'server-status.session',
    JSON.stringify({ user: 'example-user', token: 'test-session' }),
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (!String(url).endsWith('/config')) return new Response(JSON.stringify({ data: 'ok' }))
      const method = init?.method || 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      if (method !== 'GET') requests.push({ method, body })
      if (method === 'GET' && loadFailures-- > 0)
        return new Response(JSON.stringify({ errors: ['Settings are unavailable'] }), {
          status: 500,
        })
      if (method !== 'GET' && rejection)
        return new Response(JSON.stringify({ errors: rejection.errors }), {
          status: rejection.status,
        })
      if (method === 'PUT')
        state = {
          ...state,
          source: 'panel',
          updated_at: '2026-11-05T12:00:00Z',
          monitoring: body.monitoring,
        }
      if (method === 'DELETE') state = structuredClone(demoEndpoint('config'))
      return new Response(JSON.stringify({ data: state }))
    }),
  )
})

function renderSettings() {
  const client = new QueryClient()
  render(
    <QueryClientProvider client={client}>
      <AuthProvider>
        <SettingsPage />
      </AuthProvider>
    </QueryClientProvider>,
  )
  return client
}
const row = (name: string) => within(screen.getByRole('group', { name }))
const unsaved = () => screen.queryByRole('region', { name: 'Unsaved changes' })

describe('settings page', () => {
  it('shows the active settings and the read-only file-managed values', async () => {
    renderSettings()
    expect(await screen.findByText('Using the configuration file')).toBeInTheDocument()
    for (const title of [
      'Collection',
      'Listening ports',
      'Services',
      'Directories',
      'Tasks & backups',
      'Databases',
      'Cloudflare Tunnels',
      'Backup storage',
      'Software versions',
      'Managed in the configuration file',
    ])
      expect(screen.getByRole('heading', { name: title, level: 2 })).toBeInTheDocument()
    expect(row('service SSH').getByLabelText('Unit')).toHaveValue('example-0.service')
    expect(row('port SSH').getByLabelText('Port')).toHaveValue(22)
    expect(screen.getByLabelText('Hosts')).toHaveValue('127.0.0.1, 100.64.0.10')
    expect(screen.getByLabelText('Tailscale')).toBeChecked()
    expect(screen.getByLabelText('Directory scans')).toHaveValue(900)
    expect(screen.getByText('15 minutes')).toBeInTheDocument()
    expect(row('tool Node.js').getByLabelText('Command')).toHaveValue('node')
    expect(screen.getByText('127.0.0.1:4000')).toBeInTheDocument()
    expect(screen.getByText('node → /usr/bin/node')).toBeInTheDocument()
    expect(unsaved()).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Restore file configuration' }),
    ).not.toBeInTheDocument()
  })

  it('saves edits, then restores the file configuration after confirmation', async () => {
    const user = userEvent.setup()
    renderSettings()
    await screen.findByText('Using the configuration file')
    const unit = row('service SSH').getByLabelText('Unit')
    await user.clear(unit)
    await user.type(unit, 'sshd.service')
    await user.click(screen.getByRole('button', { name: 'Add directory' }))
    const added = row('directory 3')
    await user.type(added.getByLabelText('Path'), '/srv/data')
    await user.type(added.getByLabelText('Name'), 'Data')
    await user.type(screen.getByLabelText('Hosts'), ', 192.0.2.7')
    await user.click(screen.getByLabelText('Tailscale'))
    await user.click(screen.getByLabelText('Discover running connectors'))
    expect(screen.getByText("From the container's CPU limits")).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('CPU capacity'), 'custom')
    const cpu = screen.getByLabelText('CPU capacity in logical CPUs')
    expect(cpu).toHaveValue(1)
    await user.clear(cpu)
    expect(screen.getByLabelText('CPU capacity')).toHaveValue('custom')
    await user.type(cpu, '1.5')
    await user.click(screen.getByRole('button', { name: 'Remove port Application' }))
    expect(unsaved()).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(await screen.findByText(/Settings saved\. Port checks use them now/)).toBeInTheDocument()
    const sent = requests[0].body!.monitoring
    expect(requests[0].method).toBe('PUT')
    expect(sent.services[0]).toEqual({ name: 'SSH', unit: 'sshd.service' })
    expect(sent.directories.at(-1)).toEqual({ name: 'Data', path: '/srv/data' })
    expect(sent.ports).toEqual({
      hosts: ['127.0.0.1', '100.64.0.10', '192.0.2.7'],
      services: [{ name: 'SSH', port: 22 }],
    })
    expect(sent.tailscale).toBe(false)
    expect(sent.discover_tunnels).toBe(true)
    expect(sent.cpu_capacity_cores).toBe(1.5)
    expect(unsaved()).not.toBeInTheDocument()
    expect(screen.getByText('Using settings saved in this panel')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Restore file configuration' }))
    expect(requests).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.click(screen.getByRole('button', { name: 'Restore file configuration' }))
    await user.click(screen.getByRole('button', { name: 'Restore' }))
    expect(await screen.findByText('Using the configuration file')).toBeInTheDocument()
    expect(requests[1]).toEqual({ method: 'DELETE', body: undefined })
    expect(row('service SSH').getByLabelText('Unit')).toHaveValue('example-0.service')
    expect(screen.getByLabelText('Tailscale')).toBeChecked()
  })

  it('shows rejected settings verbatim, marks their fields and keeps the edits', async () => {
    const user = userEvent.setup()
    rejection = {
      status: 400,
      errors: [
        'monitoring.services[0].unit: must be a systemd service or timer unit name',
        'monitoring.intervals.remote_seconds: must be between 60 and 86400',
        'monitoring.tasks[1]: repository and workflow are required',
      ],
    }
    renderSettings()
    await screen.findByText('Using the configuration file')
    const unit = row('service SSH').getByLabelText('Unit')
    await user.clear(unit)
    await user.type(unit, 'not a unit')
    const interval = screen.getByLabelText('GitHub workflows and databases')
    await user.clear(interval)
    await user.type(interval, '5')
    await user.click(screen.getByRole('button', { name: 'Save settings' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Some settings were not accepted. Nothing was saved.')
    for (const message of rejection.errors) expect(within(alert).getByText(message)).toBeVisible()
    expect(unit).toHaveValue('not a unit')
    expect(unit).toBeInvalid()
    expect(unit).toHaveAccessibleDescription(/must be a systemd service or timer unit name/)
    expect(interval).toBeInvalid()
    expect(
      row('task Application backup').getByText('repository and workflow are required'),
    ).toBeInTheDocument()
    expect(row('service Application').getByLabelText('Unit')).toBeValid()
    expect(unsaved()).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(row('service SSH').getByLabelText('Unit')).toHaveValue('example-0.service')
    expect(unsaved()).not.toBeInTheDocument()
  })

  it('offers only the fields of the selected kind and never submits hidden ones', async () => {
    const user = userEvent.setup()
    renderSettings()
    await screen.findByText('Using the configuration file')
    const task = row('task Scheduled maintenance')
    expect(task.getByLabelText('Timer')).toHaveValue('example-maintenance.timer')
    expect(task.queryByLabelText('Repository')).not.toBeInTheDocument()
    await user.selectOptions(task.getByLabelText('Source'), 'github')
    expect(task.queryByLabelText('Unit')).not.toBeInTheDocument()
    await user.type(task.getByLabelText('Repository'), 'example/tools')
    await user.type(task.getByLabelText('Workflow file'), 'maintenance.yml')

    await user.click(screen.getByRole('button', { name: 'Add tool' }))
    const tool = row('tool 4')
    await user.type(tool.getByLabelText('Name'), 'Git')
    await user.selectOptions(row('tool Git').getByLabelText('Release source'), 'apt')
    expect(row('tool Git').queryByLabelText('Command')).not.toBeInTheDocument()
    await user.type(row('tool Git').getByLabelText('Package'), 'git')

    await user.click(screen.getByRole('button', { name: 'Add database' }))
    const database = row('database 1')
    await user.type(database.getByLabelText('Capacity'), '200000000')
    expect(database.getByText('190.7 MB')).toBeInTheDocument()
    await user.selectOptions(database.getByLabelText('Engine'), 'mysql')
    expect(database.queryByLabelText('Service file')).not.toBeInTheDocument()
    expect(database.getByLabelText('Connection file')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(requests).toHaveLength(1))
    const sent = requests[0].body!.monitoring
    expect(sent.tasks[0]).toEqual({
      name: 'Scheduled maintenance',
      kind: 'github',
      category: 'maintenance',
      repository: 'example/tools',
      workflow: 'maintenance.yml',
      max_age_seconds: 7200,
    })
    expect(sent.software.tools.at(-1)).toEqual({ name: 'Git', kind: 'apt', package: 'git' })
    expect(sent.databases).toEqual([{ name: '', kind: 'mysql', limit_bytes: 200000000 }])
  })

  it('is read-only without a writable settings directory and reports ignored settings', async () => {
    state.editable = false
    state.source = 'panel'
    state.error = 'monitoring.tasks[0].unit: must be a systemd service or timer unit name.'
    renderSettings()
    expect(await screen.findByText('Settings are read-only on this server')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Saved panel settings are invalid and ignored',
    )
    expect(screen.getByRole('alert')).toHaveTextContent(state.error)
    expect(row('service SSH').getByLabelText('Unit')).toBeDisabled()
    expect(screen.getByLabelText('Tailscale')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Add service' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Remove service SSH' })).toBeDisabled()
    expect(
      screen.queryByRole('button', { name: 'Restore file configuration' }),
    ).not.toBeInTheDocument()
    expect(screen.getByText('node → /usr/bin/node')).toBeInTheDocument()
  })

  it('keeps unsaved edits across a visit to another view', async () => {
    const user = userEvent.setup()
    const client = new QueryClient()
    const view = () => (
      <QueryClientProvider client={client}>
        <AuthProvider>
          <SettingsPage />
        </AuthProvider>
      </QueryClientProvider>
    )
    const first = render(view())
    await screen.findByText('Using the configuration file')
    await user.click(screen.getByLabelText('APT package updates'))
    first.unmount()
    render(view())
    expect(await screen.findByLabelText('APT package updates')).not.toBeChecked()
    expect(unsaved()).toBeInTheDocument()
  })

  it('explains a failed load and a refused save', async () => {
    const user = userEvent.setup()
    loadFailures = 2
    rejection = { status: 409, errors: ['Panel editing is not enabled on this server'] }
    renderSettings()
    expect(await screen.findByRole('alert', {}, { timeout: 4000 })).toHaveTextContent(
      'Settings are unavailable',
    )
    await user.click(screen.getByRole('button', { name: 'Retry Monitoring settings' }))
    await screen.findByText('Using the configuration file')
    await user.click(screen.getByLabelText('Tailscale'))
    await user.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Settings cannot be changed from the panel on this server.',
    )
  })
})
