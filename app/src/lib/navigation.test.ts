import { describe, expect, it, vi } from 'vitest'
import type { MouseEvent } from 'react'
import { moduleInfo, modules, moduleStates, visible } from './modules'
import {
  hashFor,
  navigateLink,
  pageInfo,
  pages,
  routeFromHash,
  sameRoute,
  visiblePages,
} from './navigation'
import { widgets } from './overview'
import { widgetIds } from './preferences'
import {
  deviceSetting,
  searchSettings,
  sectionInfo,
  serverSetting,
  setting,
  settings,
  settingsSections,
} from './settings-catalog'
import { moduleIds, type Modules } from '@/types'

const all = (on: boolean): Modules => Object.fromEntries(moduleIds.map((id) => [id, on])) as Modules

describe('modules', () => {
  it('describes every module once, on a page that lists it', () => {
    expect(modules.map((item) => item.id)).toEqual([...moduleIds])
    for (const item of modules) {
      expect(moduleInfo[item.id]).toBe(item)
      if (item.page !== 'overview') expect(pageInfo[item.page].modules).toContain(item.id)
      if (item.settings) expect(sectionInfo[item.settings]).toBeDefined()
    }
  })
  it('shows a module only while it is on, available and not hidden here', () => {
    const states = moduleStates({ ...all(true), software: false }, ['tasks'], true)
    expect(states.services).toEqual({ on: true, hidden: false, available: true, visible: true })
    expect(states.software.visible).toBe(false)
    expect(states.tasks).toMatchObject({ on: true, hidden: true, visible: false })
    expect(visible(states, 'software', 'tasks')).toBe(false)
    expect(visible(states, 'software', 'services')).toBe(true)
    // Before the settings are known nothing is on.
    expect(Object.values(moduleStates(undefined, [], true)).some((s) => s.visible)).toBe(false)
  })
  it('keeps only what the API serves when the collector is not installed', () => {
    const states = moduleStates(all(true), [], false)
    const shown = moduleIds.filter((id) => states[id].visible)
    expect(shown).toEqual(['resources', 'ports', 'filesystems', 'network', 'system'])
    expect(visiblePages(states).map((page) => page.id)).toEqual([
      'overview',
      'services',
      'storage',
      'network',
      'system',
    ])
  })
})

describe('navigation', () => {
  it('lists a page while one of its modules is shown, and never Settings', () => {
    const everything = visiblePages(moduleStates(all(true), [], true)).map((page) => page.id)
    expect(everything).toEqual(pages.filter((page) => page.id !== 'settings').map((p) => p.id))
    expect(visiblePages(moduleStates(all(false), [], true)).map((page) => page.id)).toEqual([
      'overview',
    ])
    const storage = moduleStates({ ...all(false), databases: true }, [], true)
    expect(visiblePages(storage).map((page) => page.id)).toEqual(['overview', 'storage'])
  })
  it('reads pages and settings sections from the address', () => {
    expect(routeFromHash('#storage')).toEqual({ page: 'storage' })
    expect(routeFromHash('#settings')).toEqual({ page: 'settings', section: 'modules' })
    expect(routeFromHash('#settings/alerts')).toEqual({ page: 'settings', section: 'alerts' })
    for (const hash of ['', '#', '#unknown', '#storage/extra', '#settings/unknown'])
      expect(routeFromHash(hash)).toBeUndefined()
    window.history.replaceState(null, '', '#network')
    expect(routeFromHash()).toEqual({ page: 'network' })
  })
  it('writes the shortest address for a route and compares routes by meaning', () => {
    expect(hashFor({ page: 'overview' })).toBe('#overview')
    expect(hashFor({ page: 'settings' })).toBe('#settings')
    expect(hashFor({ page: 'settings', section: 'modules' })).toBe('#settings')
    expect(hashFor({ page: 'settings', section: 'about' })).toBe('#settings/about')
    for (const section of settingsSections)
      expect(routeFromHash(hashFor({ page: 'settings', section: section.id }))).toEqual({
        page: 'settings',
        section: section.id,
      })
    expect(sameRoute({ page: 'settings' }, { page: 'settings', section: 'modules' })).toBe(true)
    expect(sameRoute({ page: 'settings' }, { page: 'settings', section: 'about' })).toBe(false)
    expect(sameRoute({ page: 'tasks' }, { page: 'tasks' })).toBe(true)
    expect(sameRoute({ page: 'tasks' }, { page: 'system' })).toBe(false)
  })
  it('leaves modified clicks to the browser', () => {
    const click = (init: Partial<MouseEvent<HTMLAnchorElement>>) => {
      const go = vi.fn()
      const preventDefault = vi.fn()
      navigateLink({ button: 0, preventDefault, ...init } as MouseEvent<HTMLAnchorElement>, go)
      return go.mock.calls.length === 1 && preventDefault.mock.calls.length === 1
    }
    expect(click({})).toBe(true)
    for (const init of [
      { button: 1 },
      { metaKey: true },
      { ctrlKey: true },
      { shiftKey: true },
      { altKey: true },
    ])
      expect(click(init)).toBe(false)
  })
})

describe('settings catalog', () => {
  it('gives every setting a unique id in a known section', () => {
    const ids = settings.map((item) => item.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const item of settings) {
      expect(sectionInfo[item.section]).toBeDefined()
      expect(setting(item.id)).toBe(item)
      expect(item.title && item.description).toBeTruthy()
    }
    expect(() => setting('missing')).toThrow('Unknown setting')
  })
  it('covers every module, overview section and preference', () => {
    for (const id of moduleIds)
      expect(setting(`module-${id.replace(/_/g, '-')}`).path).toBe(`modules.${id}`)
    expect(widgets.map((widget) => widget.id)).toEqual([...widgetIds])
    for (const widget of widgets) expect(setting(`widget-${widget.id}`).section).toBe('overview')
    expect(deviceSetting('theme').section).toBe('appearance')
    expect(deviceSetting('startPage').section).toBe('general')
    expect(serverSetting('alerts.cpu_percent').title).toBe('High CPU usage')
    expect(serverSetting('software.tools').section).toBe('software')
  })
  it('finds settings by any of their words, whatever the case', () => {
    expect(searchSettings('')).toEqual([])
    expect(searchSettings('   ')).toEqual([])
    expect(searchSettings('accent').map((item) => item.id)).toEqual(['device-accent'])
    expect(searchSettings('DARK mode').map((item) => item.id)).toEqual(['device-theme'])
    expect(searchSettings('tailscale').map((item) => item.id)).toEqual([
      'module-tailscale',
      'widget-connectivity',
      'server-alerts-tailscale-key-days',
    ])
    // A section's name finds everything in it.
    expect(searchSettings('alerts').map((item) => item.section)).toContain('alerts')
    expect(searchSettings('no such setting')).toEqual([])
  })
})
