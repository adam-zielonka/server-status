import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, LoaderCircle, RefreshCw } from 'lucide-react'
import { AppShell, type Health } from '@/components/app-shell'
import { EmptyState } from '@/components/data-card'
import { MonitoringIssues } from '@/components/monitoring-issues'
import { TelemetrySourceProvider } from '@/components/telemetry-card'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { useAuth } from '@/features/auth/auth-context'
import { useApi, useMetricSourceErrors } from '@/hooks/use-api'
import { usePreferences } from '@/hooks/use-preferences'
import { useSettings } from '@/hooks/use-settings'
import { formatDate } from '@/lib/format'
import { moduleInfo, moduleStates, type ModuleStates } from '@/lib/modules'
import { monitoringIssues, withCurrentSample } from '@/lib/monitoring'
import {
  hashFor,
  pageInfo,
  routeFromHash,
  sameRoute,
  visiblePages,
  type Route,
} from '@/lib/navigation'
import { sectionInfo } from '@/lib/settings-catalog'
import type { Page, SettingsState, TelemetrySnapshot } from '@/types'
import { DashboardContext } from './context'
import { NetworkPage } from './network'
import { Overview } from './overview'
import { ProcessesPage } from './processes'
import { ServicesPage } from './services'
import { SoftwarePage } from './software'
import { StoragePage } from './storage'
import { SystemPage } from './system'
import { TasksPage } from './tasks'

const SettingsPage = lazy(() => import('@/features/settings/settings-page'))

// The settings decide what exists on this dashboard, so nothing is drawn
// before they are known.
export function Dashboard() {
  const settings = useSettings()
  const { signOut } = useAuth()
  if (settings.data) return <DashboardView settings={settings.data} />
  if (settings.error)
    return (
      <main className="grid min-h-svh place-items-center p-5">
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle role="heading" aria-level={1}>
              Could not load the dashboard
            </CardTitle>
            <CardDescription role="alert">{settings.error.message}</CardDescription>
          </CardHeader>
          <CardContent className="flex gap-2">
            <Button onClick={() => void settings.refetch()}>Try again</Button>
            <Button variant="outline" onClick={() => signOut()}>
              Sign out
            </Button>
          </CardContent>
        </Card>
      </main>
    )
  return (
    <main className="grid min-h-svh place-items-center">
      <div className="flex items-center gap-3 text-sm text-muted-foreground" role="status">
        <LoaderCircle className="size-5 animate-spin text-primary" />
        Loading your dashboard…
      </div>
    </main>
  )
}

function DashboardView({ settings }: { settings: SettingsState }) {
  const preferences = usePreferences()
  const modules = useMemo(
    () =>
      moduleStates(settings.values.modules, preferences.hiddenModules, settings.collector.enabled),
    [settings.values.modules, preferences.hiddenModules, settings.collector.enabled],
  )
  const pages = useMemo(() => visiblePages(modules), [modules])
  const [route, setRoute] = useState<Route>(
    () =>
      routeFromHash() || {
        page: pages.some((page) => page.id === preferences.startPage)
          ? preferences.startPage
          : 'overview',
      },
  )
  // Where the settings return to.
  const [lastPage, setLastPage] = useState<Page>(() =>
    route.page === 'settings' ? 'overview' : route.page,
  )
  const [search, setSearch] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const system = useApi('system')
  const telemetry = useApi('telemetry')
  const sourceErrors = useMetricSourceErrors()
  const page = route.page
  const shown = page === 'settings' || pages.some((item) => item.id === page)
  // Only the views that chart or aggregate the recorded series ask for it.
  const needsHistory =
    (page === 'overview' &&
      modules.resources.visible &&
      !preferences.hiddenWidgets.includes('history')) ||
    (page === 'storage' && modules.directories.visible)
  const history = useApi('history', telemetry.data?.enabled === true && needsHistory, 60)

  useEffect(() => {
    const onHash = () => {
      const next = routeFromHash()
      if (!next) return
      setRoute((current) => (sameRoute(current, next) ? current : next))
      if (next.page !== 'settings') setLastPage(next.page)
    }
    const timer = setInterval(() => setNow(Date.now()), 30000)
    window.addEventListener('hashchange', onHash)
    window.addEventListener('popstate', onHash)
    return () => {
      clearInterval(timer)
      window.removeEventListener('hashchange', onHash)
      window.removeEventListener('popstate', onHash)
    }
  }, [])

  const previous = useRef(route)
  useEffect(() => {
    const label =
      route.page === 'settings'
        ? `${sectionInfo[route.section!].label} · Settings`
        : pageInfo[route.page].label
    document.title = `${label} · Server Status`
    if (!sameRoute(previous.current, route)) {
      document.getElementById('page-heading')?.focus({ preventScroll: true })
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
      previous.current = route
    }
  }, [route])

  const go = useCallback(
    (next: Route) => {
      if (next.page !== 'settings') {
        setLastPage(next.page)
        setSearch('')
      }
      if (sameRoute(next, route)) return
      if (!routeFromHash()) window.history.replaceState(null, '', hashFor(route))
      window.history.pushState(null, '', hashFor(next))
      setRoute(next.page === 'settings' ? routeFromHash(hashFor(next))! : next)
    },
    [route],
  )

  const snapshot = useMemo<TelemetrySnapshot | undefined>(
    () =>
      telemetry.data?.enabled
        ? {
            ...telemetry.data,
            history: withCurrentSample(history.data, telemetry.data.resources),
          }
        : undefined,
    [telemetry.data, history.data],
  )
  // An issue of a module that is not shown here is not this device's concern.
  const issues = useMemo(
    () =>
      (snapshot ? monitoringIssues(snapshot, now, settings.values.alerts) : [])
        .filter((issue) => !issue.module || modules[issue.module].visible)
        .map((issue) =>
          issue.page === 'settings' || pages.some((item) => item.id === issue.page)
            ? issue
            : { ...issue, page: 'overview' as Page },
        ),
    [snapshot, now, settings.values.alerts, modules, pages],
  )
  const issueCounts: Partial<Record<Page, number>> = {}
  for (const issue of issues)
    if (issue.page !== 'overview' && issue.page !== 'settings')
      issueCounts[issue.page] = (issueCounts[issue.page] || 0) + 1
  const error = telemetry.error || system.error || (needsHistory ? history.error : null)
  const loading = telemetry.isPending || system.isPending
  const health: Health =
    error || sourceErrors || issues.length
      ? 'attention'
      : loading
        ? 'loading'
        : snapshot
          ? 'healthy'
          : 'basic'
  const context = useMemo(() => ({ modules, settings, go }), [modules, settings, go])

  return (
    <DashboardContext.Provider value={context}>
      <TelemetrySourceProvider
        value={{
          available: !!snapshot,
          pending: telemetry.isPending,
          error: telemetry.error,
          retry: () => void telemetry.refetch(),
        }}
      >
        <AppShell
          route={route}
          go={go}
          pages={pages}
          back={{ page: pages.some((item) => item.id === lastPage) ? lastPage : 'overview' }}
          hostname={system.data?.system.hostname}
          health={health}
          issueCounts={issueCounts}
          updatedAt={snapshot ? formatDate(snapshot.collected_at) : undefined}
          search={search}
          onSearch={setSearch}
        >
          {page === 'settings' ? (
            <Suspense fallback={<Skeleton className="h-[360px] w-full rounded-xl" />}>
              <SettingsPage
                section={route.section!}
                search={search}
                onSearch={setSearch}
                snapshot={snapshot}
              />
            </Suspense>
          ) : (
            <>
              {error && (
                <div
                  role="alert"
                  className="mb-5 flex items-start gap-3 rounded-xl border border-amber-500/25 bg-amber-500/5 p-4 text-xs text-amber-800 dark:text-amber-300"
                >
                  <AlertCircle className="size-4 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">Some monitoring data is unavailable</p>
                    <p className="mt-1 leading-relaxed">
                      {error.message} Existing readings may be out of date.
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="xs"
                    aria-label="Retry monitoring"
                    onClick={() => {
                      void telemetry.refetch()
                      void system.refetch()
                      if (history.error) void history.refetch()
                    }}
                  >
                    <RefreshCw className="size-3" />
                    Retry
                  </Button>
                </div>
              )}
              {!shown ? (
                <PageTurnedOff page={page} modules={modules} go={go} />
              ) : (
                <>
                  {page !== 'overview' && (
                    <MonitoringIssues
                      issues={issues.filter((issue) => issue.page === page)}
                      onPageChange={(next) => go({ page: next })}
                      current={page}
                      className="mb-5"
                    />
                  )}
                  {page === 'overview' && (
                    <Overview
                      system={system.data}
                      snapshot={snapshot}
                      issues={issues}
                      now={now}
                      loading={loading}
                    />
                  )}
                  {page === 'services' && <ServicesPage snapshot={snapshot} now={now} />}
                  {page === 'processes' && <ProcessesPage snapshot={snapshot} />}
                  {page === 'storage' && <StoragePage snapshot={snapshot} now={now} />}
                  {page === 'network' && <NetworkPage snapshot={snapshot} now={now} />}
                  {page === 'system' && (
                    <SystemPage
                      system={system.data}
                      snapshot={snapshot}
                      loading={system.isPending}
                      error={system.error}
                    />
                  )}
                  {page === 'software' && <SoftwarePage snapshot={snapshot} now={now} />}
                  {page === 'tasks' && <TasksPage snapshot={snapshot} now={now} />}
                </>
              )}
            </>
          )}
        </AppShell>
      </TelemetrySourceProvider>
    </DashboardContext.Provider>
  )
}

// A link or bookmark can lead to a page whose modules are all turned off.
function PageTurnedOff({
  page,
  modules,
  go,
}: {
  page: Exclude<Page, 'settings'>
  modules: ModuleStates
  go: (route: Route) => void
}) {
  const info = pageInfo[page]
  const off = info.modules.filter((id) => !modules[id].visible)
  const needsCollector = off.every((id) => modules[id].on && !modules[id].available)
  return (
    <div className="rounded-xl border bg-card pb-8">
      <EmptyState
        title={`${info.label} is turned off`}
        description={
          needsCollector
            ? 'This page needs the collector, which is not installed on this server.'
            : `Turn on ${off.map((id) => moduleInfo[id].label).join(', ')} in the settings to use this page.`
        }
      />
      {!needsCollector && (
        <div className="flex justify-center">
          <Button
            variant="outline"
            size="sm"
            onClick={() => go({ page: 'settings', section: 'modules' })}
          >
            Open module settings
          </Button>
        </div>
      )}
    </div>
  )
}
