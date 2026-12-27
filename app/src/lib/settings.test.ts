import { describe, expect, it } from 'vitest'
import { demoEndpoint } from './demo'
import {
  applyPatch,
  canonical,
  errorsByPath,
  errorsFor,
  getPath,
  listSections,
  parseList,
  patchPaths,
  revertPatch,
  setPath,
  updateRow,
} from './settings'

describe('settings form helpers', () => {
  it('reads and replaces nested values without mutating their siblings', () => {
    const monitoring = demoEndpoint('settings').values
    const next = setPath(monitoring, 'ports.hosts', ['192.0.2.1'])
    expect(getPath(next, 'ports.hosts')).toEqual(['192.0.2.1'])
    expect(monitoring.ports.hosts).not.toEqual(['192.0.2.1'])
    expect(next.ports.services).toBe(monitoring.ports.services)
    expect(next.services).toBe(monitoring.services)
    expect(getPath(next, 'missing.value')).toBeUndefined()
  })
  it('compares values by meaning, not key order or empty optional values', () => {
    expect(canonical({ b: [{ d: null, c: 0 }], a: false })).toBe('{"a":false,"b":[{"c":0}]}')
    expect(canonical([{ name: 'SSH', user: '' }])).toBe(canonical([{ name: 'SSH' }]))
  })
  it('describes every list entry in one line', () => {
    const sections = Object.fromEntries(listSections([]).map((section) => [section.id, section]))
    const state = demoEndpoint('settings').values
    expect(sections['ports.services'].summary({ name: 'SSH', port: 22 })).toBe('TCP 22')
    expect(sections['ports.services'].summary({ name: 'SSH', port: null })).toBe('')
    expect(sections.services.summary({ name: 'App', unit: 'app.service', user: 'deploy' })).toBe(
      'app.service · user deploy',
    )
    expect(sections.directories.summary(state.directories[0] as never)).toBe('/srv/example')
    expect(sections.tasks.summary(state.tasks[0] as never)).toBe(
      'systemd · example-maintenance.service · overdue after 2 hours',
    )
    expect(sections.tasks.summary(state.tasks[1] as never)).toBe(
      'GitHub Actions · example/project · backup.yml · overdue after 2 days',
    )
    expect(sections.databases.summary(state.databases[0] as never)).toBe(
      'PostgreSQL · capacity 476.8 MB',
    )
    expect(sections.tunnels.summary(state.tunnels[0] as never)).toBe(
      'metrics port 20241 · app.example.com',
    )
    expect(sections.backup_stores.summary(state.backup_stores[0] as never)).toBe(
      '/var/lib/example-backup/status.json',
    )
    expect(sections['software.tools'].summary(state.software.tools[1] as never)).toBe(
      'npm registry · pnpm',
    )
    for (const section of Object.values(sections))
      expect(typeof section.summary(section.create())).toBe('string')
  })
  it('drops values of fields hidden by a changed kind', () => {
    const tasks = listSections([]).find((section) => section.id === 'tasks')!
    const row = { name: 'Backup', kind: 'systemd', unit: 'backup.service', timer: 'backup.timer' }
    expect(updateRow(tasks.fields, row, 'kind', 'github')).toEqual({
      name: 'Backup',
      kind: 'github',
    })
    expect(updateRow(tasks.fields, row, 'unit', 'other.service')).toMatchObject({
      unit: 'other.service',
      timer: 'backup.timer',
    })
    const tools = listSections(['node']).find((section) => section.id === 'software.tools')!
    expect(
      updateRow(tools.fields, { name: 'Git', kind: 'npm', command: 'node' }, 'kind', 'apt'),
    ).toEqual({ name: 'Git', kind: 'apt' })
    expect(
      tools.fields.find((field) => field.key === 'command')!.options!.map((o) => o.value),
    ).toEqual(['', 'node'])
  })
  it('maps server messages to their setting and keeps the first one per path', () => {
    expect(
      errorsByPath([
        'monitoring.services[1].unit: must be a systemd service or timer unit name',
        'monitoring.services[1].unit: second message',
        'monitoring.ports.hosts: at least one host is required',
        'monitoring: too large',
        'The request could not be read',
      ]),
    ).toEqual({
      'monitoring.services[1].unit': 'must be a systemd service or timer unit name',
      'monitoring.ports.hosts': 'at least one host is required',
      monitoring: 'too large',
    })
  })
  it('splits lists on commas and whitespace', () => {
    expect(parseList(' a.example.com,b.example.com \n 192.0.2.1,, ')).toEqual([
      'a.example.com',
      'b.example.com',
      '192.0.2.1',
    ])
    expect(parseList('')).toEqual([])
  })
})

describe('single-setting changes', () => {
  const state = () => structuredClone(demoEndpoint('settings'))
  it('applies a change at once and tracks what differs from the defaults', () => {
    const before = state()
    const next = applyPatch(before, {
      set: { 'modules.tailscale': false, 'alerts.cpu_percent': 70 },
    })
    expect(next.values.modules.tailscale).toBe(false)
    expect(next.values.alerts.cpu_percent).toBe(70)
    expect(next.overrides).toEqual(['alerts.cpu_percent', 'modules.tailscale'])
    expect(before.values.modules.tailscale).toBe(true)
    // Setting a value back to its default is not an override.
    const back = applyPatch(next, { set: { 'alerts.cpu_percent': 85 } })
    expect(back.overrides).toEqual(['modules.tailscale'])
    const reset = applyPatch(back, { reset: ['modules.tailscale'] })
    expect(reset.values.modules.tailscale).toBe(true)
    expect(reset.overrides).toEqual([])
  })
  it('puts back only what a rejected request changed', () => {
    const before = applyPatch(state(), { set: { 'alerts.disk_percent': 70 } })
    const first = { set: { 'intervals.remote_seconds': 5 } }
    const second = { reset: ['alerts.disk_percent'], set: { discover_tunnels: true } }
    const pending = applyPatch(applyPatch(before, first), second)
    const reverted = revertPatch(pending, before, first)
    expect(reverted.values.intervals.remote_seconds).toBe(300)
    expect(reverted.values.discover_tunnels).toBe(true)
    expect(reverted.overrides).toEqual(['discover_tunnels'])
    const all = revertPatch(reverted, before, second)
    expect(all.values).toEqual(before.values)
    expect(all.overrides).toEqual(['alerts.disk_percent'])
    expect(patchPaths(second)).toEqual(['alerts.disk_percent', 'discover_tunnels'])
    expect(patchPaths({})).toEqual([])
  })
  it('finds the server messages about one setting', () => {
    const messages = [
      'monitoring.alerts.cpu_percent: must be between 1 and 100',
      'monitoring.services[1].unit: must be a systemd service or timer unit name',
      'monitoring.servicesx: not this one',
      'monitoring.ports.hosts: at least one host is required',
    ]
    expect(errorsFor('alerts.cpu_percent', messages)).toEqual(['must be between 1 and 100'])
    expect(errorsFor('services', messages)).toEqual([
      'must be a systemd service or timer unit name',
    ])
    expect(errorsFor('ports.hosts', messages)).toEqual(['at least one host is required'])
    expect(errorsFor('tasks', messages)).toEqual([])
  })
})
