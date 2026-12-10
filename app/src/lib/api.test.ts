import { describe, expect, it, vi } from 'vitest'
import {
  ApiError,
  authenticate,
  clearResponseCache,
  fetchEndpoint,
  resetConfig,
  saveConfig,
} from './api'
import { demoEndpoint, demoTelemetry } from './demo'

function mockResponse(body: unknown, status = 200) {
  const fetch = vi.fn().mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  )
  vi.stubGlobal('fetch', fetch)
  return fetch
}

describe('typed API client', () => {
  it('uses only synthetic data in demo mode without making HTTP requests', async () => {
    vi.stubEnv('VITE_FAKE_API', 'true')
    vi.resetModules()
    const network = vi.fn()
    vi.stubGlobal('fetch', network)
    const demoApi = await import('./api')
    expect((await demoApi.fetchEndpoint('system', 'demo')).system.hostname).toBe('example-node')
    expect(await demoApi.authenticate('demo-user', 'test-only')).toEqual({
      user: 'demo-user',
      token: 'demo-session',
    })
    expect(network).not.toHaveBeenCalled()
  })
  it('sends bearer authentication, no-store and cancellation', async () => {
    const fetch = mockResponse({ data: 'ok' })
    const controller = new AbortController()
    expect(await fetchEndpoint('ok', 'test-token', controller.signal)).toBe('ok')
    expect(fetch).toHaveBeenCalledWith(
      '/api/ok',
      expect.objectContaining({
        headers: { Authorization: 'Bearer test-token', Accept: 'application/json' },
        cache: 'no-store',
        signal: expect.any(AbortSignal),
      }),
    )
    const signal = fetch.mock.calls[0][1].signal as AbortSignal
    controller.abort()
    expect(signal.aborted).toBe(true)
  })
  it('keeps a timeout when the query supplies its own cancellation signal', async () => {
    const timeout = new AbortController()
    const spy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal)
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url, { signal }: RequestInit) =>
          new Promise((_resolve, reject) => {
            signal!.addEventListener('abort', () => reject(signal!.reason), { once: true })
          }),
      ),
    )
    try {
      const request = expect(
        fetchEndpoint('ok', 'test', new AbortController().signal),
      ).rejects.toThrow('Could not reach the server')
      timeout.abort(new DOMException('Timed out', 'TimeoutError'))
      await request
    } finally {
      spy.mockRestore()
    }
  })
  it('rejects malformed basic metrics before rendering them', async () => {
    for (const endpoint of [
      'system',
      'memory',
      'load-average',
      'net',
      'services',
      'file-system',
    ] as const) {
      mockResponse({ data: { unexpected: true } })
      await expect(fetchEndpoint(endpoint, 'test')).rejects.toThrow('invalid monitoring data')
    }
  })
  it('rejects invalid rows inside an otherwise supported snapshot', async () => {
    for (const key of [
      'services',
      'jobs',
      'directories',
      'databases',
      'tunnels',
      'backup_stores',
    ] as const) {
      mockResponse({ data: { ...demoTelemetry(), [key]: [null] } })
      await expect(fetchEndpoint('telemetry', 'test')).rejects.toThrow('not supported')
    }
    mockResponse({ data: { ...demoTelemetry(), tailscale: { services: [null] } } })
    await expect(fetchEndpoint('telemetry', 'test')).rejects.toThrow('not supported')
    mockResponse({ data: [null] })
    await expect(fetchEndpoint('history', 'test')).rejects.toThrow('not supported')
  })
  it('validates backup measurements while accepting missing monitoring and failed checks', async () => {
    const snapshot = demoTelemetry()
    for (const backup_stores of [
      undefined,
      [],
      [
        {
          name: 'Example backup',
          status: 'unknown',
          checked_at: null,
          max_age_seconds: 1800,
          error: 'Check failed',
        },
      ],
    ]) {
      mockResponse({ data: { ...snapshot, backup_stores } })
      await expect(fetchEndpoint('telemetry', 'test')).resolves.toBeDefined()
    }
    const store = snapshot.backup_stores![0]
    for (const invalid of [
      { backup_count: 'seven' },
      { last_success_at: {} },
      { max_age_seconds: 0 },
      { used_percent: 'full' },
    ]) {
      mockResponse({ data: { ...snapshot, backup_stores: [{ ...store, ...invalid }] } })
      await expect(fetchEndpoint('telemetry', 'test')).rejects.toThrow('not supported')
    }
  })
  it('turns malformed job success dates into recoverable source errors', async () => {
    const snapshot = demoTelemetry()
    mockResponse({
      data: {
        ...snapshot,
        jobs: [{ ...snapshot.jobs[0], status: 'success', last_success_at: { toString: 0 } }],
      },
    })
    await expect(fetchEndpoint('telemetry', 'test')).rejects.toThrow('not supported')
  })
  it('supports Unicode credentials without storing a password', async () => {
    const fetch = mockResponse({ data: { token: 'example-session' } })
    expect(await authenticate('example-user', 'pąssword')).toEqual({
      user: 'example-user',
      token: 'example-session',
    })
    const header = fetch.mock.calls[0][1].headers.Authorization as string
    const decoded = new TextDecoder().decode(
      Uint8Array.from(atob(header.slice(6)), (char) => char.charCodeAt(0)),
    )
    expect(decoded).toBe('example-user:pąssword')
  })
  it('accepts snapshots from an older collector with retired extra fields', async () => {
    const snapshot = { ...demoTelemetry(), agent_queue: { status: 'unavailable' } }
    mockResponse({ data: snapshot })
    await expect(fetchEndpoint('telemetry', 'test')).resolves.toEqual(snapshot)
  })
  it('distinguishes an invalid login from an expired session', async () => {
    mockResponse({ errors: ['Invalid credentials'] }, 401)
    await expect(authenticate('example', 'wrong')).rejects.toThrow(
      'Incorrect username or password.',
    )
    await expect(fetchEndpoint('ok', 'expired')).rejects.toEqual(
      expect.objectContaining({ status: 401 }),
    )
  })
  it('normalizes empty Go slices and accepts a disabled collector', async () => {
    mockResponse({ data: null })
    expect(await fetchEndpoint('net', 'test')).toEqual([])
    mockResponse({ data: { enabled: false } })
    expect(await fetchEndpoint('telemetry', 'test')).toEqual({ enabled: false })
  })
  it('rejects unsupported or incomplete snapshots', async () => {
    mockResponse({ data: { enabled: true, schema_version: 2 } })
    await expect(fetchEndpoint('telemetry', 'test')).rejects.toThrow('not supported')
    mockResponse({ data: { ...demoTelemetry(), schema_version: 1 } })
    await expect(fetchEndpoint('telemetry', 'test')).rejects.toThrow('Update the collector')
  })
  it('accepts the recorded history and an empty Go slice', async () => {
    const history = demoTelemetry().history
    mockResponse({ data: history })
    expect(await fetchEndpoint('history', 'test')).toEqual(history)
    mockResponse({ data: null })
    expect(await fetchEndpoint('history', 'test')).toEqual([])
  })
  it('requires complete process and group lists', async () => {
    const snapshot = demoTelemetry()
    mockResponse({ data: snapshot })
    expect(await fetchEndpoint('telemetry', 'test')).toEqual(snapshot)
    for (const field of ['items', 'groups']) {
      mockResponse({ data: { ...snapshot, processes: { ...snapshot.processes, [field]: null } } })
      await expect(fetchEndpoint('telemetry', 'test')).rejects.toThrow('not supported')
    }
  })
  it('handles non-JSON responses without exposing their HTML', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(new Response('<html>private server details</html>', { status: 502 })),
    )
    await expect(fetchEndpoint('ok', 'test')).rejects.toThrow('invalid response')
  })
  it('reports network errors and does not replace cancellations', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('private upstream URL')))
    await expect(fetchEndpoint('ok', 'test')).rejects.toThrow('Could not reach the server')
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new DOMException('Aborted', 'AbortError')))
    await expect(fetchEndpoint('ok', 'test')).rejects.toEqual(
      expect.objectContaining({ name: 'AbortError' }),
    )
  })
  it('rejects failed and incomplete responses', async () => {
    mockResponse({ errors: ['Temporarily unavailable'] }, 500)
    await expect(fetchEndpoint('ok', 'test')).rejects.toBeInstanceOf(ApiError)
    mockResponse({})
    await expect(fetchEndpoint('ok', 'test')).rejects.toThrow('incomplete')
    mockResponse({ data: {} })
    await expect(authenticate('example', 'test')).rejects.toThrow('valid session')
  })
})

describe('conditional requests', () => {
  function sequence(...responses: Response[]) {
    const fetch = vi.fn()
    for (const response of responses) fetch.mockResolvedValueOnce(response)
    vi.stubGlobal('fetch', fetch)
    return fetch
  }
  const json = (data: unknown, etag?: string) =>
    new Response(JSON.stringify({ data }), { headers: etag ? { ETag: etag } : {} })
  const unchanged = () => new Response(null, { status: 304 })

  it('revalidates snapshots and reuses the validated object on 304', async () => {
    clearResponseCache()
    const fetch = sequence(
      json(demoTelemetry(), '"v1"'),
      unchanged(),
      json(demoTelemetry(), '"v2"'),
    )
    const first = await fetchEndpoint('telemetry', 'test')
    expect(fetch.mock.calls[0][1].headers['If-None-Match']).toBeUndefined()
    const second = await fetchEndpoint('telemetry', 'test')
    expect(fetch.mock.calls[1][1].headers['If-None-Match']).toBe('"v1"')
    expect(fetch.mock.calls[1][1].cache).toBe('no-store')
    expect(second).toBe(first)
    const third = await fetchEndpoint('telemetry', 'test')
    expect(third).not.toBe(first)
    expect(fetch.mock.calls[2][1].headers['If-None-Match']).toBe('"v1"')
  })
  it('keeps history and telemetry validators apart and forgets them on sign-out', async () => {
    clearResponseCache()
    const history = demoTelemetry().history
    const fetch = sequence(json(history, '"h1"'), json(demoTelemetry(), '"t1"'), unchanged())
    const first = await fetchEndpoint('history', 'test')
    await fetchEndpoint('telemetry', 'test')
    expect(await fetchEndpoint('history', 'test')).toBe(first)
    expect(fetch.mock.calls[2][1].headers['If-None-Match']).toBe('"h1"')
    clearResponseCache()
    sequence(json(history, '"h1"'))
    await fetchEndpoint('history', 'test')
    expect(vi.mocked(globalThis.fetch).mock.calls[0][1]!.headers).not.toHaveProperty(
      'If-None-Match',
    )
  })
  it('never offers one session the cached snapshot of another', async () => {
    clearResponseCache()
    const fetch = sequence(json(demoTelemetry(), '"v1"'), json(demoTelemetry(), '"v1"'))
    await fetchEndpoint('telemetry', 'first-session')
    await fetchEndpoint('telemetry', 'second-session')
    expect(fetch.mock.calls[1][1].headers['If-None-Match']).toBeUndefined()
  })
  it('does not send validators for uncached endpoints or accept an unexpected 304', async () => {
    clearResponseCache()
    const fetch = sequence(json('ok', '"ok"'), unchanged())
    await fetchEndpoint('ok', 'test')
    await expect(fetchEndpoint('ok', 'test')).rejects.toThrow('invalid response')
    expect(fetch.mock.calls[1][1].headers['If-None-Match']).toBeUndefined()
  })
})

describe('settings requests', () => {
  it('normalizes empty Go lists and omitted strings before validating settings', async () => {
    const state = structuredClone(demoEndpoint('config')) as unknown as Record<
      string,
      Record<string, unknown>
    >
    state.monitoring.databases = null as never
    state.monitoring.services = null as never
    ;(state.monitoring.ports as Record<string, unknown>).hosts = null
    delete state.collector.github_config_dir
    delete (state as Record<string, unknown>).updated_at
    mockResponse({ data: state })
    const config = await fetchEndpoint('config', 'test')
    expect(config.monitoring.databases).toEqual([])
    expect(config.monitoring.ports.hosts).toEqual([])
    expect(config.collector.github_config_dir).toBe('')
    expect(config.updated_at).toBeNull()
    mockResponse({ data: { ...state, monitoring: { tailscale: 'yes' } } })
    await expect(fetchEndpoint('config', 'test')).rejects.toThrow('invalid settings')
  })
  it('saves settings with PUT and restores the file with DELETE', async () => {
    const state = demoEndpoint('config')
    const fetch = mockResponse({ data: { ...state, source: 'panel' } })
    expect((await saveConfig(state.monitoring, 'test-token')).source).toBe('panel')
    expect(fetch).toHaveBeenCalledWith(
      '/api/config',
      expect.objectContaining({
        method: 'PUT',
        headers: {
          Authorization: 'Bearer test-token',
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ monitoring: state.monitoring }),
      }),
    )
    const remove = mockResponse({ data: state })
    expect((await resetConfig('test-token')).source).toBe('file')
    expect(remove.mock.calls[0][1]).toMatchObject({ method: 'DELETE' })
    expect(remove.mock.calls[0][1].body).toBeUndefined()
  })
  it('reports each rejected setting separately', async () => {
    const errors = [
      'monitoring.services[1].unit: must be a systemd service or timer unit name',
      'monitoring.ports.hosts: at least one host is required',
    ]
    mockResponse({ errors }, 400)
    const failure = await saveConfig(demoEndpoint('config').monitoring, 'test').catch(
      (error: unknown) => error,
    )
    expect(failure).toBeInstanceOf(ApiError)
    expect(failure).toMatchObject({ status: 400, details: errors })
  })
  it('keeps settings changes inside the demo session', async () => {
    vi.stubEnv('VITE_FAKE_API', 'true')
    vi.resetModules()
    const network = vi.fn()
    vi.stubGlobal('fetch', network)
    const demoApi = await import('./api')
    const state = await demoApi.fetchEndpoint('config', 'demo')
    expect(state).toMatchObject({ editable: true, source: 'file' })
    const saved = await demoApi.saveConfig({ ...state.monitoring, tailscale: false }, 'demo')
    expect(saved.source).toBe('panel')
    expect((await demoApi.fetchEndpoint('config', 'demo')).monitoring.tailscale).toBe(false)
    expect((await demoApi.resetConfig('demo')).monitoring.tailscale).toBe(true)
    expect((await demoApi.fetchEndpoint('config', 'demo')).source).toBe('file')
    expect(network).not.toHaveBeenCalled()
  })
})
