import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '@/App'
import { demoEndpoint, demoTelemetry } from '@/lib/demo'
import { forgetPreferencesCache, getPreferences } from '@/lib/preferences'
import { applyPatch } from '@/lib/settings'
import type { Endpoint, SettingsPatch, SettingsState } from '@/types'

vi.mock('@/features/dashboard/resource-history', () => ({
  default: () => <div role="img" aria-label="Resource history chart" />,
}))

// A stand-in for the server: it keeps settings between requests, like the
// real one, and can be told to reject a change.
let server: SettingsState
let reject: string[] | null
let requests: { method: string; body?: SettingsPatch }[]

beforeEach(() => {
  forgetPreferencesCache()
  server = structuredClone(demoEndpoint('settings'))
  reject = null
  requests = []
  localStorage.setItem(
    'server-status.session',
    JSON.stringify({ user: 'example-user', token: 'test-session' }),
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const endpoint = String(url).split('/').at(-1) as Endpoint
      const method = init?.method || 'GET'
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
      if (endpoint === 'settings') {
        const body = init?.body ? (JSON.parse(String(init.body)) as SettingsPatch) : undefined
        if (method !== 'GET') requests.push({ method, body })
        if (method !== 'GET' && reject) return json({ errors: reject }, 400)
        if (method === 'PATCH') {
          server = applyPatch(server, body!)
          server.updated_at = new Date().toISOString()
        }
        if (method === 'DELETE')
          server = { ...server, values: structuredClone(server.defaults), overrides: [] }
        return json({ data: server })
      }
      if (endpoint === 'telemetry')
        return json({ data: demoTelemetry(Date.now(), server.values.modules) })
      if (endpoint === 'history') return json({ data: demoTelemetry().history })
      return json({ data: demoEndpoint(endpoint) })
    }),
  )
})

const mainNav = () => within(screen.getByRole('navigation', { name: 'Main navigation' }))
const pageLinks = () =>
  mainNav()
    .getAllByRole('link')
    .map((link) => link.textContent)
const row = (name: string) =>
  screen.getByRole('heading', { name, level: 3 }).closest('div[id]') as HTMLElement
async function open(hash: string) {
  window.history.replaceState(null, '', hash)
  render(<App />)
  await screen.findByRole('navigation', { name: 'Settings sections' })
  // The settings are loaded on demand; wait for their first group.
  await waitFor(() => expect(document.querySelector('main section')).not.toBeNull())
  return userEvent.setup()
}
const back = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole('link', { name: 'Back to dashboard' }))

describe('modules', () => {
  it('turns a module off for everyone: saved on the server, gone from the dashboard', async () => {
    const user = await open('#settings')
    const software = within(row('Software updates'))
    expect(software.getByRole('combobox')).toHaveValue('on')
    await user.selectOptions(software.getByRole('combobox'), 'Off for everyone')
    await waitFor(() =>
      expect(requests).toEqual([{ method: 'PATCH', body: { set: { 'modules.software': false } } }]),
    )
    expect(software.getByRole('combobox')).toHaveValue('off')
    expect(screen.getByText(/13 of 14 modules are on/)).toBeInTheDocument()
    await back(user)
    expect(pageLinks()).not.toContain('Software')
    expect(screen.queryByText('Software updates')).not.toBeInTheDocument()
    // Its issues leave with it.
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Monitoring issues' })).not.toBeInTheDocument(),
    )
    // A bookmark of the page explains itself and leads to the switch.
    await user.click(mainNav().getByRole('link', { name: 'Settings' }))
    window.history.replaceState(null, '', '#software')
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    expect(await screen.findByText('Software is turned off')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Open module settings' }))
    // The row offers the way back to the configuration file's value.
    await user.click(
      within(row('Software updates')).getByRole('button', {
        name: 'Reset Software updates to default',
      }),
    )
    await waitFor(() =>
      expect(requests.at(-1)).toEqual({ method: 'PATCH', body: { reset: ['modules.software'] } }),
    )
    expect(within(row('Software updates')).getByRole('combobox')).toHaveValue('on')
    expect(
      within(row('Software updates')).queryByRole('button', { name: /Reset/ }),
    ).not.toBeInTheDocument()
  })
  it('hides a module on this device without telling the server', async () => {
    const user = await open('#settings')
    await user.selectOptions(
      within(row('Processes')).getByRole('combobox'),
      'Hidden on this device',
    )
    expect(getPreferences().hiddenModules).toEqual(['processes'])
    expect(screen.getByText(/14 of 14 modules are on, 1 hidden on this device/)).toBeInTheDocument()
    await back(user)
    expect(pageLinks()).not.toContain('Processes')
    expect(screen.queryByText('Top processes')).not.toBeInTheDocument()
    await user.click(mainNav().getByRole('link', { name: 'Settings' }))
    // Turning it off for everyone forgets the device's choice.
    await user.selectOptions(within(row('Processes')).getByRole('combobox'), 'Off for everyone')
    expect(getPreferences().hiddenModules).toEqual([])
    await waitFor(() =>
      expect(requests).toEqual([
        { method: 'PATCH', body: { set: { 'modules.processes': false } } },
      ]),
    )
    await user.selectOptions(
      within(row('Processes')).getByRole('combobox'),
      'Hidden on this device',
    )
    await waitFor(() =>
      expect(requests.at(-1)).toEqual({
        method: 'PATCH',
        body: { set: { 'modules.processes': true } },
      }),
    )
    expect(getPreferences().hiddenModules).toEqual(['processes'])
    await user.click(
      within(row('Processes')).getByRole('button', { name: 'Reset Processes to default' }),
    )
    expect(getPreferences().hiddenModules).toEqual([])
  })
  it('keeps a page while one of its modules is still shown', async () => {
    const user = await open('#settings')
    await user.selectOptions(within(row('Services')).getByRole('combobox'), 'Off for everyone')
    await back(user)
    await user.click(mainNav().getByRole('link', { name: 'Services' }))
    expect(await screen.findByText('Port availability')).toBeInTheDocument()
    expect(screen.queryByText('System services')).not.toBeInTheDocument()
    await user.click(mainNav().getByRole('link', { name: 'Overview' }))
    expect(screen.queryByText('Service health')).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Services running' })).not.toBeInTheDocument()
  })
  it('says why a setting was not saved and puts the previous value back', async () => {
    const user = await open('#settings')
    reject = ['Settings cannot be changed on this server']
    await user.selectOptions(within(row('System')).getByRole('combobox'), 'Off for everyone')
    expect(await within(row('System')).findByRole('alert')).toHaveTextContent(
      'Settings cannot be changed on this server',
    )
    expect(within(row('System')).getByRole('combobox')).toHaveValue('on')
  })
})

describe('this device', () => {
  it('chooses the sections of the overview', async () => {
    const user = await open('#settings/overview')
    expect(screen.getByText('Saved in this browser only.')).toBeInTheDocument()
    await user.click(within(row('Resource history')).getByRole('switch'))
    await user.click(within(row('System at a glance')).getByRole('switch'))
    expect(getPreferences().hiddenWidgets).toEqual(['history', 'system'])
    expect(requests).toEqual([])
    await back(user)
    await screen.findByText('Service health')
    expect(screen.queryByRole('img', { name: 'Resource history chart' })).not.toBeInTheDocument()
    expect(screen.queryByText('System at a glance')).not.toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'CPU usage' })).toBeInTheDocument()
  })
  it('disables an overview section whose modules are all off', async () => {
    server = applyPatch(server, { set: { 'modules.tasks': false } })
    await open('#settings/overview')
    const tasks = within(row('Recent tasks & backups'))
    expect(tasks.getByRole('switch')).toBeDisabled()
    expect(tasks.getByRole('switch')).not.toBeChecked()
    expect(tasks.getByText('Needs Tasks & backups to be on and shown here.')).toBeInTheDocument()
  })
  it('offers a way back to the settings when the whole overview is off', async () => {
    localStorage.setItem(
      'server-status.preferences',
      JSON.stringify({
        hiddenWidgets: [
          'issues',
          'tiles',
          'history',
          'services',
          'system',
          'tasks',
          'storage',
          'connectivity',
          'processes',
          'software',
        ],
      }),
    )
    window.history.replaceState(null, '', '#overview')
    render(<App />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Open overview settings' }))
    expect(screen.getByRole('heading', { name: 'Overview', level: 1 })).toBeInTheDocument()
    expect(window.location.hash).toBe('#settings/overview')
  })
  it('changes the theme, accent, time format and start page', async () => {
    const user = await open('#settings/appearance')
    await user.click(screen.getByRole('radio', { name: 'Dark' }))
    expect(document.documentElement).toHaveClass('dark')
    await user.click(screen.getByRole('radio', { name: 'Violet' }))
    expect(document.documentElement.dataset.accent).toBe('violet')
    expect(screen.getByRole('radio', { name: 'Violet' })).toBeChecked()
    await user.click(screen.getByRole('button', { name: 'Reset Accent color to default' }))
    expect(document.documentElement.dataset.accent).toBeUndefined()
    const sections = within(screen.getByRole('navigation', { name: 'Settings sections' }))
    await user.click(sections.getByRole('link', { name: 'General' }))
    await user.selectOptions(within(row('Time format')).getByRole('combobox'), '24-hour')
    await user.selectOptions(within(row('Start page')).getByRole('combobox'), 'Storage')
    await user.selectOptions(within(row('Automatic refresh')).getByRole('combobox'), 'Off')
    expect(getPreferences()).toMatchObject({
      theme: 'dark',
      timeFormat: '24h',
      startPage: 'storage',
      refreshSeconds: 0,
    })
    expect(requests).toEqual([])
  })
  it('opens the chosen start page when no page is named', async () => {
    localStorage.setItem('server-status.preferences', JSON.stringify({ startPage: 'system' }))
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'System', level: 1 })).toBeInTheDocument()
  })
})

describe('server settings', () => {
  it('saves a threshold when the field is left and uses it for issues', async () => {
    const user = await open('#settings/alerts')
    expect(screen.getByText(/Applies to everyone using this server/)).toBeInTheDocument()
    const cpu = within(row('High CPU usage')).getByRole('spinbutton')
    expect(cpu).toHaveValue(85)
    await user.clear(cpu)
    await user.type(cpu, '15')
    expect(requests).toEqual([])
    await user.tab()
    await waitFor(() =>
      expect(requests).toEqual([{ method: 'PATCH', body: { set: { 'alerts.cpu_percent': 15 } } }]),
    )
    await user.click(within(row('Available updates')).getByRole('switch'))
    await waitFor(() => expect(requests).toHaveLength(2))
    await back(user)
    const issues = await screen.findByRole('region', { name: 'Monitoring issues' })
    expect(within(issues).getByText(/CPU usage is high/)).toBeInTheDocument()
    expect(within(issues).queryByText(/software updates? available/)).not.toBeInTheDocument()
  })
  it('keeps what was typed out of the server until it is a number, and Escape discards it', async () => {
    const user = await open('#settings/alerts')
    const disk = within(row('High disk usage')).getByRole('spinbutton')
    await user.clear(disk)
    await user.tab()
    expect(disk).toHaveValue(85)
    await user.clear(disk)
    await user.type(disk, '40{Escape}')
    expect(disk).toHaveValue(85)
    reject = ['monitoring.alerts.disk_percent: must be between 1 and 100']
    await user.clear(disk)
    await user.type(disk, '400{Enter}')
    expect(await within(row('High disk usage')).findByRole('alert')).toHaveTextContent(
      'must be between 1 and 100',
    )
    await waitFor(() => expect(disk).toHaveValue(85))
  })
  it('adds, changes and removes list entries, showing what the server rejects', async () => {
    const user = await open('#settings/services')
    const services = within(screen.getByRole('region', { name: 'Services' }))
    // An open dialog hides the page behind it from assistive technology.
    const items = () => services.getAllByRole('listitem', { hidden: true })
    expect(items()).toHaveLength(6)
    await user.click(services.getByRole('button', { name: 'Add service' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Add service' }))
    await user.type(dialog.getByLabelText('Name'), 'Cache')
    await user.type(dialog.getByLabelText('Unit'), 'not a unit')
    reject = ['monitoring.services[6].unit: must be a systemd service or timer unit name']
    await user.click(dialog.getByRole('button', { name: 'Add service' }))
    expect(await dialog.findByRole('alert')).toHaveTextContent(
      'must be a systemd service or timer unit name',
    )
    expect(dialog.getByLabelText('Unit')).toBeInvalid()
    expect(items()).toHaveLength(6)
    reject = null
    await user.clear(dialog.getByLabelText('Unit'))
    expect(dialog.queryByRole('alert')).not.toBeInTheDocument()
    await user.type(dialog.getByLabelText('Unit'), 'cache.service')
    await user.click(dialog.getByRole('button', { name: 'Add service' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(items()).toHaveLength(7)
    expect(services.getByText('cache.service')).toBeInTheDocument()
    expect(requests.at(-1)!.body!.set!.services).toHaveLength(7)

    await user.click(services.getByRole('button', { name: 'Edit service SSH' }))
    const edit = within(screen.getByRole('dialog', { name: 'Edit service' }))
    expect(edit.getByLabelText('Unit')).toHaveValue('example-0.service')
    await user.clear(edit.getByLabelText('Unit'))
    await user.type(edit.getByLabelText('Unit'), 'sshd.service')
    await user.click(edit.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(services.getByText('sshd.service')).toBeInTheDocument()

    await user.click(services.getByRole('button', { name: 'Remove service Cache' }))
    await user.click(services.getByRole('button', { name: 'Keep' }))
    expect(items()).toHaveLength(7)
    await user.click(services.getByRole('button', { name: 'Remove service Cache' }))
    await user.click(services.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(items()).toHaveLength(6))
    await user.click(services.getByRole('button', { name: 'Reset Services to default' }))
    await waitFor(() => expect(services.getByText('example-0.service')).toBeInTheDocument())
    expect(server.overrides).toEqual([])
  })
  it('shows only the fields of the chosen kind and reports problems outside the form', async () => {
    const user = await open('#settings/tasks')
    await user.click(screen.getByRole('button', { name: 'Add task' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Add task' }))
    expect(dialog.getByLabelText('Unit')).toBeInTheDocument()
    expect(dialog.queryByLabelText('Repository')).not.toBeInTheDocument()
    expect(dialog.getByText('1 day')).toBeInTheDocument()
    await user.selectOptions(dialog.getByLabelText('Source'), 'GitHub Actions')
    expect(dialog.queryByLabelText('Unit')).not.toBeInTheDocument()
    await user.type(dialog.getByLabelText('Repository'), 'example/project')
    reject = ['Settings could not be saved']
    await user.click(dialog.getByRole('button', { name: 'Add task' }))
    expect(await dialog.findByRole('alert')).toHaveTextContent('Settings could not be saved')
    expect(requests.at(-1)!.body!.set!.tasks).toContainEqual(
      expect.objectContaining({ kind: 'github', repository: 'example/project' }),
    )
    await user.click(dialog.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
  it('saves the host list when it is left, and switches and CPU capacity at once', async () => {
    const user = await open('#settings/services')
    const hosts = within(row('Hosts')).getByRole('textbox')
    expect(hosts).toHaveValue('127.0.0.1, 100.64.0.10')
    await user.clear(hosts)
    await user.type(hosts, '127.0.0.1, ')
    expect(requests).toEqual([])
    await user.tab()
    await waitFor(() =>
      expect(requests).toEqual([
        { method: 'PATCH', body: { set: { 'ports.hosts': ['127.0.0.1'] } } },
      ]),
    )
    const sections = within(screen.getByRole('navigation', { name: 'Settings sections' }))
    await user.click(sections.getByRole('link', { name: 'Collection' }))
    const capacity = within(row('CPU capacity'))
    expect(capacity.queryByRole('spinbutton')).not.toBeInTheDocument()
    await user.selectOptions(capacity.getByRole('combobox'), 'Custom')
    await waitFor(() => expect(requests.at(-1)!.body).toEqual({ set: { cpu_capacity_cores: 1 } }))
    const cores = capacity.getByRole('spinbutton', { name: 'CPU capacity in logical CPUs' })
    await user.clear(cores)
    await user.type(cores, '1.5{Enter}')
    await waitFor(() => expect(requests.at(-1)!.body).toEqual({ set: { cpu_capacity_cores: 1.5 } }))
    await user.selectOptions(capacity.getByRole('combobox'), 'Automatic')
    await waitFor(() =>
      expect(requests.at(-1)!.body).toEqual({ set: { cpu_capacity_cores: null } }),
    )
    expect(within(row('Directory scans')).getByText('Every 15 minutes.')).toBeInTheDocument()
    await user.click(sections.getByRole('link', { name: 'Network' }))
    await user.click(within(row('Discover running connectors')).getByRole('switch'))
    await waitFor(() => expect(requests.at(-1)!.body).toEqual({ set: { discover_tunnels: true } }))
  })
  it('notes when the settings on a page belong to a module that is off', async () => {
    server = applyPatch(server, { set: { 'modules.ports': false } })
    const user = await open('#settings/services')
    expect(screen.getByText(/Port checks is turned off, so some of these/)).toBeInTheDocument()
    await user.click(within(screen.getByRole('main')).getByRole('link', { name: 'Modules' }))
    expect(screen.getByRole('heading', { name: 'Modules', level: 1 })).toBeInTheDocument()
  })
  it('is read-only where the server keeps no settings, but the device still has its own', async () => {
    server.editable = false
    server.collector.enabled = false
    const user = await open('#settings')
    expect(screen.getByText('Server settings are read-only here')).toBeInTheDocument()
    const software = within(row('Software updates'))
    expect(software.getByText(/Needs the collector/)).toBeInTheDocument()
    expect(software.getByRole('option', { name: 'Off for everyone' })).toBeDisabled()
    expect(
      within(row('System')).getByRole('option', { name: 'Hidden on this device' }),
    ).toBeEnabled()
    await user.selectOptions(within(row('System')).getByRole('combobox'), 'Hidden on this device')
    expect(getPreferences().hiddenModules).toEqual(['system'])
    const sections = within(screen.getByRole('navigation', { name: 'Settings sections' }))
    await user.click(sections.getByRole('link', { name: 'Alerts' }))
    expect(within(row('High CPU usage')).getByRole('spinbutton')).toBeDisabled()
    await user.click(sections.getByRole('link', { name: 'Services & ports' }))
    expect(screen.getByRole('button', { name: 'Add port' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Edit port SSH' })).toBeDisabled()
    await user.click(sections.getByRole('link', { name: 'Configuration file' }))
    expect(screen.getByText('Not installed')).toBeInTheDocument()
    expect(screen.queryByText('Registered commands')).not.toBeInTheDocument()
    expect(requests).toEqual([])
  })
  it('explains saved settings the server could not use', async () => {
    server.error = 'Saved settings are no longer valid for this server'
    await open('#settings/about')
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Saved settings are no longer valid for this server',
    )
  })
})

describe('finding and restoring settings', () => {
  it('searches every section and leads to the setting that was found', async () => {
    const user = await open('#settings')
    const search = screen.getByRole('searchbox', { name: 'Search settings' })
    await user.type(search, 'accent')
    expect(screen.getByRole('heading', { name: 'Search results', level: 1 })).toBeInTheDocument()
    const results = within(screen.getByRole('list', { name: 'Matching settings' }))
    expect(results.getAllByRole('listitem')).toHaveLength(1)
    await user.click(results.getByRole('link', { name: /Accent color/ }))
    expect(screen.getByRole('heading', { name: 'Appearance', level: 1 })).toBeInTheDocument()
    expect(search).toHaveValue('')
    expect(window.location.hash).toBe('#settings/appearance')
    await waitFor(() => expect(row('Accent color')).toHaveClass('setting-found'))
    await user.type(search, 'nothing like this')
    expect(screen.getByText('No settings match “nothing like this”')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(screen.getByRole('heading', { name: 'Appearance', level: 1 })).toBeInTheDocument()
  })
  it('restores the defaults of the server, this device, or both', async () => {
    server = applyPatch(server, {
      set: { 'modules.tailscale': false, 'alerts.cpu_percent': 70 },
    })
    localStorage.setItem(
      'server-status.preferences',
      JSON.stringify({ accent: 'teal', hiddenModules: ['tasks'] }),
    )
    const user = await open('#settings')
    await user.click(screen.getByRole('button', { name: 'Restore defaults' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Restore defaults?' }))
    expect(dialog.getByText(/2 changed for everyone/)).toBeInTheDocument()
    expect(dialog.getByText('High CPU usage, Tailscale')).toBeInTheDocument()
    expect(dialog.getByText('Accent color, Modules hidden on this device')).toBeInTheDocument()
    // Only this device first.
    await user.click(dialog.getByRole('checkbox', { name: /On this server/ }))
    await user.click(dialog.getByRole('button', { name: 'Restore defaults' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(getPreferences()).toMatchObject({ accent: 'blue', hiddenModules: [] })
    expect(requests).toEqual([])
    await user.click(screen.getByRole('button', { name: 'Restore defaults' }))
    const again = within(screen.getByRole('dialog', { name: 'Restore defaults?' }))
    expect(again.queryByRole('checkbox', { name: /On this device/ })).not.toBeInTheDocument()
    reject = ['Settings could not be saved']
    await user.click(again.getByRole('button', { name: 'Restore defaults' }))
    expect(await again.findByRole('alert')).toHaveTextContent('Settings could not be saved')
    reject = null
    await user.click(again.getByRole('button', { name: 'Restore defaults' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(requests.at(-1)).toEqual({ method: 'DELETE', body: undefined })
    expect(within(row('Tailscale')).getByRole('combobox')).toHaveValue('on')
    expect(screen.getByRole('button', { name: 'Restore defaults' })).toBeDisabled()
  })
  it('lists the server and its version for reference', async () => {
    const user = await open('#settings/server')
    expect(screen.getByText('127.0.0.1:4000')).toBeInTheDocument()
    expect(screen.getByText('/usr/bin/systemctl')).toBeInTheDocument()
    const sections = within(screen.getByRole('navigation', { name: 'Settings sections' }))
    await user.click(sections.getByRole('link', { name: 'About' }))
    expect(screen.getByText('Never: the configuration file applies')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Releases/ })).toHaveAttribute(
      'href',
      'https://github.com/adam-zielonka/server-status/releases',
    )
  })
})
