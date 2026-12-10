import type { ConfigState, Endpoint, EndpointMap, Monitoring, Session } from '@/types'
import { validEndpoint } from './validation'

export const isDemo = import.meta.env.VITE_FAKE_API === 'true'
const baseUrl = (import.meta.env.VITE_API_URL || '/api/').replace(/\/?$/, '/')

export class ApiError extends Error {
  constructor(
    message: string,
    public status = 0,
    // Individual server messages, e.g. one per rejected setting.
    public details: string[] = [],
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

interface RequestOptions {
  signal?: AbortSignal
  method?: 'GET' | 'PUT' | 'DELETE'
  body?: unknown
  etag?: string
}
interface Result {
  data: unknown
  etag: string | null
  notModified: boolean
}

async function request(
  path: string,
  authorization: string,
  { signal, method = 'GET', body, etag }: RequestOptions = {},
): Promise<Result> {
  let response: Response
  try {
    response = await fetch(baseUrl + path, {
      method,
      headers: {
        Authorization: authorization,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(etag ? { 'If-None-Match': etag } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: 'no-store',
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
        : AbortSignal.timeout(15000),
    })
  } catch (error) {
    if (error && typeof error === 'object' && 'name' in error && error.name === 'AbortError')
      throw error
    throw new ApiError('Could not reach the server. Check your connection and try again.')
  }
  if (response.status === 401) throw new ApiError('Your session has expired. Sign in again.', 401)
  if (response.status === 304 && etag) return { data: undefined, etag, notModified: true }
  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    throw new ApiError('The server returned an invalid response.', response.status)
  }
  if (!payload || typeof payload !== 'object')
    throw new ApiError('The server returned an invalid response.', response.status)
  const envelope = payload as { data?: unknown; errors?: unknown }
  if (!response.ok || (Array.isArray(envelope.errors) && envelope.errors.length)) {
    const details = Array.isArray(envelope.errors)
      ? envelope.errors.filter((e): e is string => typeof e === 'string')
      : []
    throw new ApiError(
      details.join(', ') || 'This information is temporarily unavailable.',
      response.status,
      details,
    )
  }
  if (!('data' in envelope))
    throw new ApiError('The server returned an incomplete response.', response.status)
  return { data: envelope.data, etag: response.headers.get('ETag'), notModified: false }
}

// Validated responses of the large, rarely changing endpoints, kept in memory
// only so an unchanged snapshot costs a 304 instead of a transfer and a parse.
const conditional = new Map<Endpoint, { token: string; etag: string; data: unknown }>()
const conditionalEndpoints: Endpoint[] = ['telemetry', 'history']

export function clearResponseCache(): void {
  conditional.clear()
}

// Go encodes empty lists as null and may omit empty strings.
function normalizeConfig(data: unknown): unknown {
  if (!data || typeof data !== 'object') return data
  const state = data as Record<string, Record<string, unknown> | undefined>
  const monitoring = state.monitoring
  if (monitoring && typeof monitoring === 'object') {
    for (const key of ['services', 'directories', 'tasks', 'databases', 'tunnels', 'backup_stores'])
      monitoring[key] ??= []
    const ports = monitoring.ports as Record<string, unknown> | undefined
    if (ports && typeof ports === 'object') {
      ports.hosts ??= []
      ports.services ??= []
    }
    const software = monitoring.software as Record<string, unknown> | undefined
    if (software && typeof software === 'object') software.tools ??= []
    if (Array.isArray(monitoring.tunnels))
      for (const tunnel of monitoring.tunnels as unknown[])
        if (tunnel && typeof tunnel === 'object')
          (tunnel as Record<string, unknown>).hostnames ??= []
  }
  if (state.server && typeof state.server === 'object') state.server.users ??= []
  if (state.collector && typeof state.collector === 'object') {
    state.collector.data_dir ??= ''
    state.collector.github_config_dir ??= ''
    state.collector.commands ??= {}
  }
  const top = data as Record<string, unknown>
  top.updated_at ??= null
  top.error ??= null
  return data
}

function validConfigState(data: unknown): ConfigState {
  const state = normalizeConfig(data)
  if (!validEndpoint('config', state))
    throw new ApiError('The server returned invalid settings. Try again.')
  return state as ConfigState
}

export async function fetchEndpoint<K extends Endpoint>(
  endpoint: K,
  token: string,
  signal?: AbortSignal,
): Promise<EndpointMap[K]> {
  if (isDemo) return (await import('./demo')).demoEndpoint(endpoint)
  const cached = conditionalEndpoints.includes(endpoint) ? conditional.get(endpoint) : undefined
  const known = cached?.token === token ? cached : undefined
  const result = await request(endpoint, `Bearer ${token}`, { signal, etag: known?.etag })
  if (result.notModified && known) return known.data as EndpointMap[K]
  let data = result.data
  if (['services', 'net', 'file-system', 'history'].includes(endpoint) && data === null) data = []
  if (endpoint === 'config') return validConfigState(data) as EndpointMap[K]
  if (!validEndpoint(endpoint, data))
    throw new ApiError(
      endpoint === 'telemetry' || endpoint === 'history'
        ? 'This monitoring snapshot is not supported. Update the collector and try again.'
        : 'The server returned invalid monitoring data. Try refreshing this source.',
    )
  if (conditionalEndpoints.includes(endpoint)) {
    if (result.etag) conditional.set(endpoint, { token, etag: result.etag, data })
    else conditional.delete(endpoint)
  }
  return data as EndpointMap[K]
}

// Replaces the monitoring settings kept by the panel. The server validates
// them; rejected settings arrive as ApiError.details, one message per problem.
export async function saveConfig(monitoring: Monitoring, token: string): Promise<ConfigState> {
  if (isDemo) return (await import('./demo')).demoSaveConfig(monitoring)
  const result = await request('config', `Bearer ${token}`, {
    method: 'PUT',
    body: { monitoring },
  })
  return validConfigState(result.data)
}

// Discards the panel's settings so the configuration file applies again.
export async function resetConfig(token: string): Promise<ConfigState> {
  if (isDemo) return (await import('./demo')).demoResetConfig()
  const result = await request('config', `Bearer ${token}`, { method: 'DELETE' })
  return validConfigState(result.data)
}

export async function authenticate(user: string, password: string): Promise<Session> {
  if (isDemo) return { user: user || 'demo', token: 'demo-session' }
  const bytes = new TextEncoder().encode(`${user}:${password}`)
  const basic = btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''))
  let data: unknown
  try {
    data = (await request('auth', `Basic ${basic}`)).data
  } catch (error) {
    if (error instanceof ApiError && error.status === 401)
      throw new ApiError('Incorrect username or password.', 401)
    throw error
  }
  if (
    !data ||
    typeof data !== 'object' ||
    !('token' in data) ||
    typeof data.token !== 'string' ||
    !data.token
  )
    throw new ApiError('The server did not return a valid session.')
  return { user, token: data.token }
}
