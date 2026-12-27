import { usePreferences } from '@/hooks/use-preferences'
import {
  changedPreferences,
  resetPreferences,
  setPreference,
  type PreferenceKey,
  type Preferences,
} from '@/lib/preferences'
import { getPath } from '@/lib/settings'
import { deviceSetting, serverSetting } from '@/lib/settings-catalog'
import { useSettingsContext } from './context'

// One preference of this device: its value, how to change it, and how to
// return it to the default once it differs.
export function useDevicePreference<K extends PreferenceKey>(key: K) {
  const value = usePreferences()[key]
  return {
    info: deviceSetting(key),
    value,
    set: (next: Preferences[K]) => setPreference(key, next),
    onReset: changedPreferences().includes(key) ? () => resetPreferences([key]) : undefined,
  }
}

// One setting of the server, addressed by its path below the monitoring
// settings.
export function useServerSetting<T>(path: string) {
  const { state, editable, commit, reset, errors } = useSettingsContext()
  return {
    info: serverSetting(path),
    value: getPath(state.values, path) as T,
    fallback: getPath(state.defaults, path) as T,
    disabled: !editable,
    set: (next: T) => commit(path, next),
    onReset: editable && state.overrides.includes(path) ? () => reset(path) : undefined,
    error: errors[path],
  }
}
