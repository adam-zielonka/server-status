import { useEffect, useMemo, useState } from 'react'
import { AlertCircle, Laptop, Lock, RotateCcw, SearchX, Server } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { useDashboard } from '@/features/dashboard/context'
import { usePreferences } from '@/hooks/use-preferences'
import { useSettingsChanges } from '@/hooks/use-settings'
import { isDemo } from '@/lib/api'
import { hashFor, navigateLink } from '@/lib/navigation'
import { changedPreferences, resetPreferences, type PreferenceKey } from '@/lib/preferences'
import {
  searchSettings,
  sectionInfo,
  settings as catalog,
  type SettingInfo,
  type SettingsSection,
} from '@/lib/settings-catalog'
import type { TelemetrySnapshot } from '@/types'
import { SettingsContext, useSettingsContext } from './context'
import { Section } from './sections'

// Whom a section's settings apply to.
const scope: Record<SettingsSection, 'device' | 'server' | 'both' | 'none'> = {
  modules: 'both',
  overview: 'device',
  alerts: 'server',
  general: 'device',
  appearance: 'device',
  services: 'server',
  storage: 'server',
  network: 'server',
  tasks: 'server',
  software: 'server',
  collection: 'server',
  server: 'none',
  about: 'none',
}

const preferenceLabels: Record<PreferenceKey, string> = {
  theme: 'Theme',
  accent: 'Accent color',
  timeFormat: 'Time format',
  startPage: 'Start page',
  refreshSeconds: 'Automatic refresh',
  hiddenModules: 'Modules hidden on this device',
  hiddenWidgets: 'Overview sections',
}

const serverLabel = (path: string): string =>
  catalog.find((item) => item.path === path)?.title ?? path

function RestoreDefaults() {
  const { state, editable, restoreAll } = useSettingsContext()
  usePreferences()
  const device = changedPreferences()
  const server = editable ? state.overrides : []
  const [open, setOpen] = useState(false)
  const [both, setBoth] = useState({ device: true, server: true })
  const [failure, setFailure] = useState('')
  const [working, setWorking] = useState(false)
  const nothing = !device.length && !server.length
  const chosen = (both.device && device.length > 0) || (both.server && server.length > 0)
  const restore = async () => {
    setWorking(true)
    setFailure('')
    try {
      if (both.server && server.length) await restoreAll()
      if (both.device && device.length) resetPreferences()
      setOpen(false)
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'The settings could not be restored.')
    } finally {
      setWorking(false)
    }
  }
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="text-xs"
        disabled={nothing}
        title={nothing ? 'Every setting is at its default' : undefined}
        onClick={() => {
          setBoth({ device: true, server: true })
          setFailure('')
          setOpen(true)
        }}
      >
        <RotateCcw className="size-3.5" />
        Restore defaults
      </Button>
      <Dialog open={open} onOpenChange={(next) => !working && setOpen(next)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Restore defaults?</DialogTitle>
            <DialogDescription>
              The settings below return to their defaults. Lists you changed go back to the
              configuration file's entries.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-4">
            {(
              [
                ['server', 'On this server', 'for everyone', server.map(serverLabel)],
                [
                  'device',
                  'On this device',
                  'in this browser',
                  device.map((key) => preferenceLabels[key]),
                ],
              ] as const
            ).map(([key, title, whom, labels]) =>
              labels.length ? (
                <label key={key} className="flex cursor-pointer items-start gap-3">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 shrink-0 accent-primary"
                    checked={both[key]}
                    onChange={(event) => setBoth({ ...both, [key]: event.target.checked })}
                  />
                  <span className="min-w-0">
                    <span className="block text-[13px] font-medium">
                      {title}{' '}
                      <span className="font-normal text-muted-foreground">
                        · {labels.length} changed {whom}
                      </span>
                    </span>
                    <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
                      {[...new Set(labels)].join(', ')}
                    </span>
                  </span>
                </label>
              ) : null,
            )}
            {failure && (
              <p role="alert" className="text-xs text-destructive">
                {failure}
              </p>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setOpen(false)} disabled={working}>
              Cancel
            </Button>
            <Button size="sm" onClick={() => void restore()} disabled={working || !chosen}>
              {working ? 'Restoring…' : 'Restore defaults'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

function SearchResults({ query, onOpen }: { query: string; onOpen: (info: SettingInfo) => void }) {
  const results = searchSettings(query)
  if (!results.length)
    return (
      <div className="flex flex-col items-center gap-2 rounded-xl border bg-card px-4 py-12 text-center">
        <SearchX className="size-5 text-muted-foreground" />
        <p className="text-sm font-medium">No settings match “{query.trim()}”</p>
        <p className="text-xs text-muted-foreground">Try a shorter or different word.</p>
      </div>
    )
  return (
    <ul
      aria-label="Matching settings"
      className="divide-y divide-border/70 overflow-hidden rounded-xl border bg-card"
    >
      {results.map((info) => (
        <li key={info.id}>
          <a
            href={hashFor({ page: 'settings', section: info.section })}
            onClick={(event) => navigateLink(event, () => onOpen(info))}
            className="flex items-center gap-4 px-4 py-3 outline-none hover:bg-muted/50 focus-visible:bg-muted/50 sm:px-5"
          >
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-medium">{info.title}</span>
              <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                {info.description}
              </span>
            </span>
            <span className="shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
              {sectionInfo[info.section].label}
            </span>
          </a>
        </li>
      ))}
    </ul>
  )
}

export default function SettingsPage({
  section,
  search,
  onSearch,
  snapshot,
}: {
  section: SettingsSection
  search: string
  onSearch: (value: string) => void
  snapshot?: TelemetrySnapshot
}) {
  const { settings: state, go } = useDashboard()
  const changes = useSettingsChanges()
  const context = useMemo(() => ({ ...changes, state, editable: state.editable }), [changes, state])
  // A setting opened from the search is scrolled to and pointed out once its
  // section is on screen.
  const [found, setFound] = useState<string | null>(null)
  useEffect(() => {
    if (!found || search.trim()) return
    const element = document.getElementById(found)
    if (!element) return
    element.classList.add('setting-found')
    // Opening a section scrolls the page to its top, so this goes after it.
    const scroll = setTimeout(() => element.scrollIntoView({ block: 'center' }))
    const timer = setTimeout(() => {
      element.classList.remove('setting-found')
      setFound(null)
    }, 1700)
    return () => {
      clearTimeout(scroll)
      clearTimeout(timer)
      element.classList.remove('setting-found')
    }
  }, [found, search, section])

  const kind = scope[section]
  const searching = !!search.trim()
  return (
    <SettingsContext.Provider value={context}>
      <div className="space-y-5">
        {state.error && (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-xl border border-amber-500/25 bg-amber-500/5 p-4 text-xs text-amber-800 dark:text-amber-300"
          >
            <AlertCircle className="size-4 shrink-0" />
            <div className="min-w-0">
              <p className="font-medium">{state.error}</p>
              <p className="mt-1 leading-relaxed">
                The configuration file applies until the saved settings are corrected or restored to
                their defaults.
              </p>
            </div>
          </div>
        )}
        {searching ? (
          <SearchResults
            query={search}
            onOpen={(info) => {
              onSearch('')
              setFound(info.id)
              go({ page: 'settings', section: info.section })
            }}
          />
        ) : (
          <>
            {kind !== 'none' && (
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <p className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                  {kind === 'device' ? (
                    <>
                      <Laptop className="size-3.5 shrink-0" />
                      Saved in this browser only.
                    </>
                  ) : kind === 'server' ? (
                    <>
                      <Server className="size-3.5 shrink-0" />
                      {isDemo
                        ? 'Applies to this demo until the page is reloaded.'
                        : 'Applies to everyone using this server. Changes are saved as you make them.'}
                    </>
                  ) : (
                    <>
                      <Server className="size-3.5 shrink-0" />
                      Changes are saved as you make them.
                    </>
                  )}
                </p>
                <RestoreDefaults />
              </div>
            )}
            {!state.editable && (kind === 'server' || kind === 'both') && (
              <div className="flex items-start gap-3 rounded-xl border bg-card/60 p-4 text-xs">
                <Lock className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0">
                  <p className="font-medium">Server settings are read-only here</p>
                  <p className="mt-1 leading-relaxed text-muted-foreground">
                    {state.collector.enabled
                      ? 'This server keeps no settings of its own, so they are changed in its configuration file.'
                      : 'Without the collector this server keeps no settings of its own, so they are changed in its configuration file.'}{' '}
                    Preferences of this device can still be changed.
                  </p>
                </div>
              </div>
            )}
            <Section id={section} snapshot={snapshot} restore={<RestoreDefaults />} />
          </>
        )}
      </div>
    </SettingsContext.Provider>
  )
}
