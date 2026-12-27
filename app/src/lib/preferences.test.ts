import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyAppearance,
  changedPreferences,
  defaultPreferences,
  forgetPreferencesCache,
  getPreferences,
  hour12,
  resetPreferences,
  resolvedTheme,
  setPreference,
  subscribePreferences,
} from './preferences'

const KEY = 'server-status.preferences'
const stored = () => JSON.parse(localStorage.getItem(KEY) || 'null') as unknown

beforeEach(() => {
  localStorage.clear()
  forgetPreferencesCache()
})

describe('device preferences', () => {
  it('starts from the defaults and stores only what differs from them', () => {
    expect(getPreferences()).toEqual(defaultPreferences)
    expect(changedPreferences()).toEqual([])
    setPreference('accent', 'teal')
    setPreference('hiddenModules', ['tailscale'])
    expect(stored()).toEqual({ accent: 'teal', hiddenModules: ['tailscale'] })
    expect(changedPreferences()).toEqual(['accent', 'hiddenModules'])
    expect(getPreferences()).toMatchObject({ accent: 'teal', theme: 'system' })
    // Returning to a default removes the stored value, in any list order.
    setPreference('accent', 'blue')
    setPreference('hiddenModules', [])
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(getPreferences()).toEqual(defaultPreferences)
  })
  it('keeps one snapshot between changes and tells subscribers about each one', () => {
    const listener = vi.fn()
    const unsubscribe = subscribePreferences(listener)
    const before = getPreferences()
    expect(getPreferences()).toBe(before)
    setPreference('refreshSeconds', 60)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(getPreferences()).not.toBe(before)
    unsubscribe()
    setPreference('refreshSeconds', 0)
    expect(listener).toHaveBeenCalledTimes(1)
  })
  it('resets single preferences or all of them', () => {
    setPreference('theme', 'dark')
    setPreference('timeFormat', '24h')
    setPreference('hiddenWidgets', ['history', 'tasks'])
    resetPreferences(['theme'])
    expect(changedPreferences()).toEqual(['timeFormat', 'hiddenWidgets'])
    resetPreferences()
    expect(getPreferences()).toEqual(defaultPreferences)
    expect(localStorage.getItem(KEY)).toBeNull()
  })
  it('ignores stored values it does not understand', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        theme: 'neon',
        accent: 'rose',
        refreshSeconds: 7,
        startPage: 'settings',
        hiddenModules: ['tailscale', 'unknown'],
        hiddenWidgets: 'all',
        extra: true,
      }),
    )
    expect(getPreferences()).toEqual({ ...defaultPreferences, accent: 'rose' })
    for (const broken of ['{', '[]', '"text"', 'null']) {
      localStorage.setItem(KEY, broken)
      forgetPreferencesCache()
      expect(getPreferences()).toEqual(defaultPreferences)
    }
  })
  it('takes over the theme remembered by earlier versions', () => {
    localStorage.setItem('server-status.theme', 'dark')
    expect(getPreferences().theme).toBe('dark')
    setPreference('accent', 'violet')
    expect(localStorage.getItem('server-status.theme')).toBeNull()
    expect(stored()).toEqual({ theme: 'dark', accent: 'violet' })
    localStorage.clear()
    forgetPreferencesCache()
    localStorage.setItem('server-status.theme', 'sepia')
    expect(getPreferences().theme).toBe('system')
  })
  it('follows changes made in another tab', () => {
    const listener = vi.fn()
    const unsubscribe = subscribePreferences(listener)
    expect(getPreferences().accent).toBe('blue')
    localStorage.setItem(KEY, JSON.stringify({ accent: 'green' }))
    window.dispatchEvent(new StorageEvent('storage', { key: 'another-key' }))
    expect(listener).not.toHaveBeenCalled()
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }))
    expect(listener).toHaveBeenCalledTimes(1)
    expect(getPreferences().accent).toBe('green')
    unsubscribe()
  })
  it('keeps working in memory when storage is blocked', () => {
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    setPreference('theme', 'light')
    expect(getPreferences().theme).toBe('light')
    blocked.mockRestore()
  })
})

describe('appearance', () => {
  it('resolves the system theme and the clock format', () => {
    expect(resolvedTheme('dark')).toBe('dark')
    expect(resolvedTheme('light')).toBe('light')
    expect(resolvedTheme('system')).toBe('light')
    vi.mocked(window.matchMedia).mockReturnValueOnce({ matches: true } as MediaQueryList)
    expect(resolvedTheme('system')).toBe('dark')
    expect(hour12('system')).toBeUndefined()
    expect(hour12('12h')).toBe(true)
    expect(hour12('24h')).toBe(false)
  })
  it('puts the theme and a non-default accent on the document', () => {
    const root = document.documentElement
    applyAppearance('dark', 'rose')
    expect(root).toHaveClass('dark')
    expect(root.dataset.accent).toBe('rose')
    applyAppearance('light', 'blue')
    expect(root).not.toHaveClass('dark')
    expect(root.dataset.accent).toBeUndefined()
  })
})
