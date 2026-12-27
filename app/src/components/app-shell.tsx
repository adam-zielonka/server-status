import { useState, type ReactNode } from 'react'
import {
  Activity,
  ArrowLeft,
  ArrowUpRight,
  ChevronRight,
  CircleHelp,
  LogOut,
  Menu,
  Moon,
  RefreshCw,
  Search,
  Settings,
  Sun,
  X,
} from 'lucide-react'
import { useIsFetching, useQueryClient } from '@tanstack/react-query'
import { AppVersion } from '@/components/app-version'
import { Button } from '@/components/ui/button'
import { Dialog, DialogDescription, DialogTitle, SheetContent } from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useAuth } from '@/features/auth/auth-context'
import { useResolvedTheme } from '@/hooks/use-preferences'
import { isDemo } from '@/lib/api'
import {
  hashFor,
  navigateLink,
  pageInfo,
  sameRoute,
  type PageInfo,
  type Route,
} from '@/lib/navigation'
import { setPreference } from '@/lib/preferences'
import { sectionInfo, settingsSections, type SettingsSection } from '@/lib/settings-catalog'
import { cn } from '@/lib/utils'
import type { Page } from '@/types'

export type Health = 'healthy' | 'attention' | 'loading' | 'basic'

const healthLabel: Record<Health, string> = {
  healthy: 'All systems operational',
  attention: 'Needs attention',
  loading: 'Connecting',
  basic: 'Basic monitoring',
}

function HealthDot({ health, className }: { health: Health; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'size-2 shrink-0 rounded-full',
        health === 'healthy'
          ? 'bg-emerald-500'
          : health === 'attention'
            ? 'bg-amber-500'
            : 'bg-muted-foreground/50',
        className,
      )}
    />
  )
}

function NavLink({
  route,
  current,
  go,
  children,
  className,
}: {
  route: Route
  current: Route
  go: (route: Route) => void
  children: ReactNode
  className?: string
}) {
  const active = sameRoute(route, current)
  return (
    <a
      href={hashFor(route)}
      onClick={(event) => navigateLink(event, () => go(route))}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex min-h-9 items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50',
        active
          ? 'bg-accent text-accent-foreground'
          : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground',
        className,
      )}
    >
      {children}
    </a>
  )
}

function DashboardNav({
  route,
  go,
  pages,
  issueCounts,
  hostname,
  health,
}: {
  route: Route
  go: (route: Route) => void
  pages: PageInfo[]
  issueCounts: Partial<Record<Page, number>>
  hostname?: string
  health: Health
}) {
  return (
    <>
      <div className="px-3">
        <div className="flex items-center gap-2.5 rounded-xl border bg-card/60 px-3 py-2.5">
          <HealthDot health={health} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-semibold">{hostname || 'Your server'}</p>
            <p className="truncate text-[11px] text-muted-foreground">
              {isDemo ? 'Demo · synthetic data' : healthLabel[health]}
            </p>
          </div>
        </div>
      </div>
      <nav aria-label="Main navigation" className="mt-4 flex min-h-0 flex-1 flex-col px-3">
        <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
          {pages.map((item) => (
            <NavLink key={item.id} route={{ page: item.id }} current={route} go={go}>
              <item.icon className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              {!!issueCounts[item.id] && (
                <span
                  className="rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 tabular-nums dark:text-amber-300"
                  aria-label={`${issueCounts[item.id]} ${issueCounts[item.id] === 1 ? 'issue' : 'issues'}`}
                >
                  {issueCounts[item.id]}
                </span>
              )}
            </NavLink>
          ))}
        </div>
        <div className="pt-2">
          <NavLink route={{ page: 'settings' }} current={route} go={go}>
            <Settings className="size-4 shrink-0" />
            Settings
          </NavLink>
        </div>
      </nav>
    </>
  )
}

const sectionGroups = [...new Set(settingsSections.map((section) => section.group))]

function SettingsNav({
  route,
  go,
  back,
  search,
  onSearch,
}: {
  route: Route
  go: (route: Route) => void
  back: Route
  search: string
  onSearch: (value: string) => void
}) {
  return (
    <>
      <div className="px-3">
        <a
          href={hashFor(back)}
          onClick={(event) => navigateLink(event, () => go(back))}
          className="flex min-h-9 items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] font-medium text-muted-foreground outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <ArrowLeft className="size-4" />
          Back to dashboard
        </a>
        <div className="relative mt-2">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <input
            type="search"
            aria-label="Search settings"
            placeholder="Search settings"
            value={search}
            onChange={(event) => onSearch(event.target.value)}
            className="h-8 w-full rounded-lg border border-input bg-background pr-7 pl-8 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30 [&::-webkit-search-cancel-button]:hidden"
          />
          {search && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => onSearch('')}
              className="absolute top-1/2 right-1.5 grid size-5 -translate-y-1/2 place-items-center rounded text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
      </div>
      <nav aria-label="Settings sections" className="mt-3 flex-1 space-y-4 overflow-y-auto px-3">
        {sectionGroups.map((group) => (
          <div key={group}>
            <p className="mb-1 px-2.5 text-[10px] font-semibold tracking-[0.12em] text-muted-foreground/80 uppercase">
              {group}
            </p>
            <div className="space-y-0.5">
              {settingsSections
                .filter((section) => section.group === group)
                .map((section) => (
                  <NavLink
                    key={section.id}
                    route={{ page: 'settings', section: section.id }}
                    // A search shows results from every section, so none is current.
                    current={search.trim() ? { page: 'overview' } : route}
                    go={(next) => {
                      onSearch('')
                      go(next)
                    }}
                    className="min-h-8 py-1.5"
                  >
                    {section.label}
                  </NavLink>
                ))}
            </div>
          </div>
        ))}
      </nav>
    </>
  )
}

export function AppShell({
  route,
  go,
  pages,
  back,
  hostname,
  health,
  updatedAt,
  children,
  issueCounts = {},
  search,
  onSearch,
  action,
}: {
  route: Route
  go: (route: Route) => void
  // The pages offered in the navigation: those with something to show.
  pages: PageInfo[]
  // Where "Back to dashboard" leads from the settings.
  back: Route
  hostname?: string
  health: Health
  updatedAt?: string
  children: ReactNode
  issueCounts?: Partial<Record<Page, number>>
  search: string
  onSearch: (value: string) => void
  // Shown beside the page heading.
  action?: ReactNode
}) {
  const { session, signOut } = useAuth()
  const queryClient = useQueryClient()
  const fetching = useIsFetching({ queryKey: ['metrics'] }) > 0
  const [menu, setMenu] = useState(false)
  const inSettings = route.page === 'settings'
  const page = pageInfo[route.page]
  const section: SettingsSection | undefined = inSettings ? route.section : undefined
  const searching = inSettings && !!search.trim()
  const title = inSettings
    ? searching
      ? 'Search results'
      : sectionInfo[section!].label
    : route.page === 'overview'
      ? 'Server overview'
      : page.label
  const description = inSettings
    ? searching
      ? `Settings matching “${search.trim()}”.`
      : sectionInfo[section!].description
    : page.description

  const dark = useResolvedTheme() === 'dark'

  const navigate = (next: Route) => {
    setMenu(false)
    go(next)
  }
  const sidebar = (
    <>
      <div className="flex h-14 shrink-0 items-center gap-2.5 px-5">
        <div className="grid size-7 place-items-center rounded-lg bg-primary text-primary-foreground">
          <Activity className="size-4" />
        </div>
        <span className="text-sm font-semibold tracking-tight">Server Status</span>
        {isDemo && (
          <span className="rounded-md border px-1.5 py-0.5 text-[9px] font-semibold tracking-wide text-muted-foreground">
            DEMO
          </span>
        )}
      </div>
      {inSettings ? (
        <SettingsNav route={route} go={navigate} back={back} search={search} onSearch={onSearch} />
      ) : (
        <DashboardNav
          route={route}
          go={navigate}
          pages={pages}
          issueCounts={issueCounts}
          hostname={hostname}
          health={health}
        />
      )}
      <div className="mt-2 flex shrink-0 items-center gap-2.5 border-t px-4 py-3">
        <div className="grid size-7 shrink-0 place-items-center rounded-full bg-secondary text-[11px] font-semibold uppercase">
          {session?.user.slice(0, 2) || 'SS'}
        </div>
        <p className="min-w-0 flex-1 truncate text-[13px] font-medium">
          {session?.user || 'Operator'}
        </p>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="size-7 text-muted-foreground"
              aria-label="Sign out"
              onClick={() => signOut()}
            >
              <LogOut className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Sign out</TooltipContent>
        </Tooltip>
      </div>
    </>
  )

  return (
    <div className="min-h-svh lg:pl-60">
      <a
        href="#main-content"
        // Following the link would replace the page's address with its own.
        onClick={(event) => {
          event.preventDefault()
          document.getElementById('main-content')?.focus()
        }}
        className="sr-only fixed top-4 left-4 z-50 rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground focus:not-sr-only"
      >
        Skip to content
      </a>
      <aside
        className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r bg-sidebar lg:flex"
        aria-label="Sidebar"
      >
        {sidebar}
      </aside>
      <Dialog open={menu} onOpenChange={setMenu}>
        <SheetContent aria-describedby={undefined} className="lg:hidden">
          <DialogTitle className="sr-only">Menu</DialogTitle>
          <DialogDescription className="sr-only">
            Pages of the dashboard and its settings.
          </DialogDescription>
          {sidebar}
        </SheetContent>
      </Dialog>
      <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b bg-background/90 px-3 backdrop-blur sm:px-6">
        <div className="flex min-w-0 items-center gap-2 text-[13px]">
          <Button
            variant="ghost"
            size="icon"
            className="size-9 lg:hidden"
            aria-label="Open menu"
            aria-expanded={menu}
            onClick={() => setMenu(true)}
          >
            <Menu className="size-5" />
          </Button>
          {inSettings && (
            <>
              <span className="hidden text-muted-foreground sm:inline">Settings</span>
              <ChevronRight className="hidden size-3.5 text-muted-foreground sm:inline" />
            </>
          )}
          <span className="truncate font-medium">
            {inSettings ? (searching ? 'Search' : sectionInfo[section!].label) : page.label}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {updatedAt && !inSettings && (
            <span className="mr-2 hidden text-[11px] text-muted-foreground sm:inline">
              Updated {updatedAt}
            </span>
          )}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                aria-label="Refresh all metrics"
                variant="ghost"
                size="icon"
                className="size-9"
                onClick={() => void queryClient.invalidateQueries({ queryKey: ['metrics'] })}
                disabled={fetching}
              >
                <RefreshCw className={cn('size-4', fetching && 'animate-spin')} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Refresh all metrics</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-9"
                onClick={() => setPreference('theme', dark ? 'light' : 'dark')}
                aria-label={dark ? 'Use light theme' : 'Use dark theme'}
              >
                {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{dark ? 'Use light theme' : 'Use dark theme'}</TooltipContent>
          </Tooltip>
        </div>
      </header>
      <main
        id="main-content"
        tabIndex={-1}
        className={cn(
          'mx-auto scroll-mt-16 px-4 pt-6 pb-10 outline-none sm:px-6 sm:pt-8',
          inSettings ? 'max-w-3xl' : 'max-w-[1500px]',
        )}
      >
        <div className="mb-6 flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
          <div className="min-w-0">
            <h1
              id="page-heading"
              tabIndex={-1}
              className="text-xl font-semibold tracking-tight outline-none sm:text-2xl"
            >
              {title}
            </h1>
            <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-muted-foreground">
              {description}
            </p>
          </div>
          {action ??
            (!inSettings && (
              <span className="inline-flex items-center gap-2 rounded-full border bg-card px-3 py-1 text-xs font-medium">
                <HealthDot health={health} />
                {healthLabel[health]}
              </span>
            ))}
        </div>
        {children}
        <footer className="mt-10 flex flex-wrap items-center justify-between gap-2 border-t pt-4 text-[11px] text-muted-foreground">
          <AppVersion />
          <a
            href="https://github.com/adam-zielonka/server-status"
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1 hover:text-foreground"
          >
            <CircleHelp className="size-3" />
            Documentation
            <ArrowUpRight className="size-3" />
          </a>
        </footer>
      </main>
    </div>
  )
}
