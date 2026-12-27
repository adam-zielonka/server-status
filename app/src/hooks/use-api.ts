import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { useAuth } from '@/features/auth/auth-context'
import { usePreferences } from '@/hooks/use-preferences'
import { ApiError, fetchEndpoint } from '@/lib/api'
import type { Endpoint } from '@/types'

export function useMetricSourceErrors(): number {
  const cache = useQueryClient().getQueryCache()
  const subscribe = useCallback((notify: () => void) => cache.subscribe(notify), [cache])
  const count = useCallback(
    () =>
      cache
        .findAll({ queryKey: ['metrics'], type: 'active' })
        .filter((query) => query.state.status === 'error').length,
    [cache],
  )
  return useSyncExternalStore(subscribe, count, count)
}

// Readings reload at the pace chosen on this device; `slowest` keeps a source
// that changes rarely from being asked more often than that many seconds.
export function useApi<K extends Endpoint>(endpoint: K, enabled = true, slowest = 0) {
  const { session, signOut } = useAuth()
  const { refreshSeconds } = usePreferences()
  const interval = refreshSeconds ? Math.max(refreshSeconds, slowest) * 1000 : 0
  const query = useQuery({
    queryKey: ['metrics', endpoint],
    queryFn: ({ signal }) => fetchEndpoint(endpoint, session?.token || '', signal),
    enabled: Boolean(session) && enabled,
    refetchInterval: interval || false,
    staleTime: interval ? interval / 2 : 15000,
    retry: (count, error) => !(error instanceof ApiError && error.status === 401) && count < 1,
  })
  useEffect(() => {
    if (query.error instanceof ApiError && query.error.status === 401) signOut(query.error.message)
  }, [query.error, signOut])
  return query
}
