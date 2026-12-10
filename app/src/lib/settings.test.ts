import { describe, expect, it } from 'vitest'
import { demoEndpoint } from './demo'
import {
  canonical,
  errorsByPath,
  getPath,
  listSections,
  parseList,
  sameSettings,
  setPath,
  updateRow,
} from './settings'

describe('settings form helpers', () => {
  it('reads and replaces nested values without mutating their siblings', () => {
    const monitoring = demoEndpoint('config').monitoring
    const next = setPath(monitoring, 'ports.hosts', ['192.0.2.1'])
    expect(getPath(next, 'ports.hosts')).toEqual(['192.0.2.1'])
    expect(monitoring.ports.hosts).not.toEqual(['192.0.2.1'])
    expect(next.ports.services).toBe(monitoring.ports.services)
    expect(next.services).toBe(monitoring.services)
    expect(getPath(next, 'missing.value')).toBeUndefined()
  })
  it('compares settings by meaning, not key order or empty optional values', () => {
    const monitoring = demoEndpoint('config').monitoring
    const reordered = {
      ...monitoring,
      services: monitoring.services.map(({ unit, name }) => ({ user: '', unit, name })),
      cpu_capacity_cores: undefined,
    }
    expect(sameSettings(monitoring, reordered)).toBe(true)
    expect(sameSettings(monitoring, { ...monitoring, tailscale: false })).toBe(false)
    expect(canonical({ b: [{ d: null, c: 0 }], a: false })).toBe('{"a":false,"b":[{"c":0}]}')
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
