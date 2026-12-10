import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { useAuth } from '@/features/auth/auth-context'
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

export function useApi<K extends Endpoint>(endpoint: K, enabled = true, interval = 30000) {
  const { session, signOut } = useAuth()
  const query = useQuery({
    queryKey: ['metrics', endpoint],
    queryFn: ({ signal }) => fetchEndpoint(endpoint, session?.token || '', signal),
    enabled: Boolean(session) && enabled,
    refetchInterval: interval,
    staleTime: interval / 2,
    retry: (count, error) => !(error instanceof ApiError && error.status === 401) && count < 1,
  })
  useEffect(() => {
    if (query.error instanceof ApiError && query.error.status === 401) signOut(query.error.message)
  }, [query.error, signOut])
  return query
}
