import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { AuthProvider } from '@/features/auth/auth-context'
import { demoEndpoint } from '@/lib/demo'
import { forgetPreferencesCache, setPreference } from '@/lib/preferences'
import { applyPatch } from '@/lib/settings'
import type { SettingsPatch, SettingsState } from '@/types'
import { useApi } from './use-api'
import { useAppearance, usePreferences, useResolvedTheme } from './use-preferences'
import { useSettings, useSettingsChanges } from './use-settings'

let server: SettingsState
let reject: string[] | null
let requests: { method: string; body?: SettingsPatch }[]
let release: (() => void) | null

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <AuthProvider>{children}</AuthProvider>
    </QueryClientProvider>
  )
  return { client, wrapper }
}

beforeEach(() => {
  forgetPreferencesCache()
  server = structuredClone(demoEndpoint('settings'))
  reject = null
  requests = []
  release = null
  localStorage.setItem('server-status.session', JSON.stringify({ user: 'user', token: 'token' }))
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const endpoint = String(url).split('/').at(-1)
      const method = init?.method || 'GET'
      if (endpoint !== 'settings') return new Response(JSON.stringify({ data: 'ok' }))
      const body = init?.body ? (JSON.parse(String(init.body)) as SettingsPatch) : undefined
      requests.push({ method, body })
      if (release === null && method === 'PATCH' && body?.set?.['alerts.disk_percent'] === 1)
        await new Promise<void>((resolve) => (release = resolve))
      if (method !== 'GET' && reject)
        return new Response(JSON.stringify({ errors: reject }), { status: 400 })
      if (method === 'PATCH') server = applyPatch(server, body!)
      if (method === 'DELETE') server = structuredClone(demoEndpoint('settings'))
      return new Response(JSON.stringify({ data: server }))
    }),
  )
})

function useBoth() {
  return { settings: useSettings(), changes: useSettingsChanges() }
}

describe('settings changes', () => {
  it('shows a change at once and keeps the answer of the server', async () => {
    const { wrapper } = setup()
    const { result } = renderHook(useBoth, { wrapper })
    await waitFor(() => expect(result.current.settings.data).toBeDefined())
    act(() => result.current.changes.commit('modules.tailscale', false))
    await waitFor(() => expect(result.current.settings.data!.values.modules.tailscale).toBe(false))
    await waitFor(() => expect(result.current.changes.saving).toBe(false))
    expect(result.current.settings.data!.overrides).toEqual(['modules.tailscale'])
    expect(requests.at(-1)).toEqual({
      method: 'PATCH',
      body: { set: { 'modules.tailscale': false } },
    })
    act(() => result.current.changes.reset('modules.tailscale'))
    await waitFor(() => expect(result.current.settings.data!.overrides).toEqual([]))
    expect(result.current.settings.data!.values.modules.tailscale).toBe(true)
    expect(result.current.changes.errors).toEqual({})
  })
  it('puts a rejected value back and explains why next to the setting', async () => {
    const { wrapper } = setup()
    const { result } = renderHook(useBoth, { wrapper })
    await waitFor(() => expect(result.current.settings.data).toBeDefined())
    reject = ['monitoring.alerts.cpu_percent: must be between 1 and 100']
    act(() => result.current.changes.commit('alerts.cpu_percent', 500))
    await waitFor(() =>
      expect(result.current.changes.errors).toEqual({
        'alerts.cpu_percent': 'must be between 1 and 100',
      }),
    )
    expect(result.current.settings.data!.values.alerts.cpu_percent).toBe(85)
    // A message that names no setting is shown as it is.
    reject = ['Settings cannot be changed on this server']
    act(() => result.current.changes.reset('alerts.cpu_percent', 'services'))
    await waitFor(() =>
      expect(result.current.changes.errors.services).toBe(
        'Settings cannot be changed on this server',
      ),
    )
    // The next attempt clears the earlier reason.
    reject = null
    act(() => result.current.changes.commit('alerts.cpu_percent', 70))
    await waitFor(() => expect(result.current.changes.errors['alerts.cpu_percent']).toBeUndefined())
    await waitFor(() => expect(result.current.settings.data!.values.alerts.cpu_percent).toBe(70))
  })
  it('sends changes in order and lets a caller handle its own rejection', async () => {
    const { wrapper } = setup()
    const { result } = renderHook(useBoth, { wrapper })
    await waitFor(() => expect(result.current.settings.data).toBeDefined())
    act(() => {
      result.current.changes.commit('alerts.disk_percent', 1)
      result.current.changes.commit('discover_tunnels', true)
    })
    // Both are visible while the first is still on its way.
    await waitFor(() => expect(release).not.toBeNull())
    expect(result.current.settings.data!.values.alerts.disk_percent).toBe(1)
    expect(result.current.settings.data!.values.discover_tunnels).toBe(true)
    expect(requests.filter((request) => request.method === 'PATCH')).toHaveLength(1)
    act(() => release!())
    await waitFor(() => expect(result.current.changes.saving).toBe(false))
    expect(requests.filter((request) => request.method === 'PATCH').map((r) => r.body)).toEqual([
      { set: { 'alerts.disk_percent': 1 } },
      { set: { discover_tunnels: true } },
    ])
    expect(result.current.settings.data!.overrides).toEqual([
      'alerts.disk_percent',
      'discover_tunnels',
    ])
    reject = ['monitoring.services[0].unit: must be a systemd service or timer unit name']
    await act(async () => {
      await expect(result.current.changes.change({ set: { services: [] } })).rejects.toMatchObject({
        details: reject,
      })
    })
    expect(result.current.changes.errors).toEqual({})
  })
  it('restores every setting and signs out when the session has ended', async () => {
    const { wrapper } = setup()
    const { result } = renderHook(useBoth, { wrapper })
    await waitFor(() => expect(result.current.settings.data).toBeDefined())
    act(() => result.current.changes.commit('software.apt', false))
    await waitFor(() => expect(result.current.settings.data!.overrides).toEqual(['software.apt']))
    await act(async () => {
      await result.current.changes.restoreAll()
    })
    await waitFor(() => expect(result.current.settings.data!.overrides).toEqual([]))
    expect(requests.at(-1)!.method).toBe('DELETE')
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () => new Response(JSON.stringify({ errors: ['Unauthorized'] }), { status: 401 }),
      ),
    )
    act(() => result.current.changes.commit('software.apt', false))
    await waitFor(() => expect(localStorage.getItem('server-status.session')).toBeNull())
  })
})

describe('preferences in hooks', () => {
  it('re-renders on a change and applies the appearance to the document', () => {
    const { wrapper } = setup()
    const { result } = renderHook(
      () => {
        useAppearance()
        return { preferences: usePreferences(), theme: useResolvedTheme() }
      },
      { wrapper },
    )
    expect(result.current.theme).toBe('light')
    act(() => setPreference('theme', 'dark'))
    expect(result.current).toMatchObject({ theme: 'dark', preferences: { theme: 'dark' } })
    expect(document.documentElement).toHaveClass('dark')
    act(() => setPreference('accent', 'green'))
    expect(document.documentElement.dataset.accent).toBe('green')
    act(() => setPreference('accent', 'blue'))
    expect(document.documentElement.dataset.accent).toBeUndefined()
  })
  it('refreshes readings at the pace chosen on this device', async () => {
    const { client, wrapper } = setup()
    const interval = () =>
      client.getQueryCache().find({ queryKey: ['metrics', 'ok'] })!.observers[0].options
        .refetchInterval
    const { result, rerender } = renderHook(({ slowest }) => useApi('ok', true, slowest), {
      wrapper,
      initialProps: { slowest: 0 },
    })
    await waitFor(() => expect(result.current.data).toBe('ok'))
    expect(interval()).toBe(30000)
    rerender({ slowest: 60 })
    expect(interval()).toBe(60000)
    act(() => setPreference('refreshSeconds', 300))
    expect(interval()).toBe(300000)
    act(() => setPreference('refreshSeconds', 0))
    expect(interval()).toBe(false)
  })
})
