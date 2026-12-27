import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAuth } from '@/features/auth/auth-context'
import { ApiError, fetchEndpoint, patchSettings, resetSettings } from '@/lib/api'
import { applyPatch, errorsFor, patchPaths, revertPatch } from '@/lib/settings'
import type { SettingsPatch, SettingsState } from '@/types'

export const settingsKey = ['settings'] as const

// The server's settings. They decide what the dashboard shows, so they are
// kept fresh in the background: another operator may change them.
export function useSettings() {
  const { session, signOut } = useAuth()
  const query = useQuery({
    queryKey: settingsKey,
    queryFn: ({ signal }) => fetchEndpoint('settings', session?.token || '', signal),
    enabled: Boolean(session),
    refetchInterval: 60000,
    staleTime: 30000,
    retry: (count, error) => !(error instanceof ApiError && error.status === 401) && count < 1,
  })
  useEffect(() => {
    if (query.error instanceof ApiError && query.error.status === 401) signOut(query.error.message)
  }, [query.error, signOut])
  return query
}

export interface SettingsChanges {
  // Applies at once and resolves when the server accepts; rejects with the
  // server's reason after putting the previous value back.
  change: (patch: SettingsPatch) => Promise<SettingsState>
  // The same for single rows, which show the reason next to the setting.
  commit: (path: string, value: unknown) => void
  reset: (...paths: string[]) => void
  restoreAll: () => Promise<SettingsState>
  // Reasons the last request for a setting was rejected, by path.
  errors: Record<string, string>
  saving: boolean
}

export function useSettingsChanges(): SettingsChanges {
  const queryClient = useQueryClient()
  const { session, signOut } = useAuth()
  const token = session?.token || ''
  const [errors, setErrors] = useState<Record<string, string>>({})

  const failed = useCallback(
    (error: unknown) => {
      if (error instanceof ApiError && error.status === 401) signOut(error.message)
      // Whatever went wrong, the server's copy is the truth.
      void queryClient.invalidateQueries({ queryKey: settingsKey })
    },
    [queryClient, signOut],
  )
  // What is shown and measured follows the settings.
  const applied = useCallback(
    (state: SettingsState) => {
      if (queryClient.isMutating({ mutationKey: settingsKey }) <= 1)
        queryClient.setQueryData(settingsKey, state)
      void queryClient.invalidateQueries({ queryKey: ['metrics'] })
    },
    [queryClient],
  )

  const patch = useMutation({
    mutationKey: settingsKey,
    // Changes reach the server one at a time, in the order they were made.
    scope: { id: 'settings' },
    mutationFn: (request: SettingsPatch) => patchSettings(request, token),
    onMutate: async (request) => {
      await queryClient.cancelQueries({ queryKey: settingsKey })
      const before = queryClient.getQueryData<SettingsState>(settingsKey)
      if (before) queryClient.setQueryData(settingsKey, applyPatch(before, request))
      setErrors((current) => {
        const paths = patchPaths(request).filter((path) => path in current)
        if (!paths.length) return current
        const next = { ...current }
        for (const path of paths) delete next[path]
        return next
      })
      return { before }
    },
    onError: (error, request, context) => {
      const before = context?.before
      if (before)
        queryClient.setQueryData<SettingsState>(settingsKey, (current) =>
          current ? revertPatch(current, before, request) : current,
        )
      failed(error)
    },
    onSuccess: applied,
  })
  const restore = useMutation({
    mutationKey: settingsKey,
    scope: { id: 'settings' },
    mutationFn: () => resetSettings(token),
    onMutate: () => setErrors({}),
    onError: failed,
    onSuccess: applied,
  })

  const { mutateAsync } = patch
  const commit = useCallback(
    (path: string, value: unknown) => {
      mutateAsync({ set: { [path]: value } }).catch((error: unknown) => {
        const details = error instanceof ApiError ? error.details : []
        const reason =
          errorsFor(path, details)[0] ||
          (error instanceof Error ? error.message : 'This setting could not be saved.')
        setErrors((current) => ({ ...current, [path]: reason }))
      })
    },
    [mutateAsync],
  )
  const reset = useCallback(
    (...paths: string[]) => {
      mutateAsync({ reset: paths }).catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : 'This setting could not be reset.'
        setErrors((current) => ({
          ...current,
          ...Object.fromEntries(paths.map((path) => [path, reason])),
        }))
      })
    },
    [mutateAsync],
  )

  const saving = patch.isPending || restore.isPending
  const restoreAll = restore.mutateAsync
  return useMemo(
    () => ({ change: mutateAsync, commit, reset, restoreAll, errors, saving }),
    [mutateAsync, commit, reset, restoreAll, errors, saving],
  )
}
