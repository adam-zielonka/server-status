import { useState, type ReactNode } from 'react'
import { ArrowUpRight, Check, Monitor, Moon, Sun } from 'lucide-react'
import { AppVersion } from '@/components/app-version'
import { Facts } from '@/components/data-card'
import { Select } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { useDashboard } from '@/features/dashboard/context'
import { usePreferences } from '@/hooks/use-preferences'
import { formatDate, formatDuration } from '@/lib/format'
import { moduleInfo, modules as moduleList, visible } from '@/lib/modules'
import { hashFor, navigateLink, pages, visiblePages } from '@/lib/navigation'
import { widgets } from '@/lib/overview'
import {
  accents,
  refreshIntervals,
  setPreference,
  themes,
  timeFormats,
  type Accent,
  type Theme,
} from '@/lib/preferences'
import { sectionInfo, setting, type SettingsSection as SectionId } from '@/lib/settings-catalog'
import { cn } from '@/lib/utils'
import type { ModuleId, TelemetrySnapshot } from '@/types'
import { useSettingsContext } from './context'
import { ListEditor, ListInput } from './list-editor'
import {
  DeviceSelectRow,
  NumberField,
  ServerNumberRow,
  ServerSwitchRow,
  SettingsGroup,
  SettingsRow,
} from './rows'
import { useDevicePreference, useServerSetting } from './use-setting'

function SectionLink({ section, children }: { section: SectionId; children: ReactNode }) {
  const { go } = useDashboard()
  const route = { page: 'settings' as const, section }
  return (
    <a
      href={hashFor(route)}
      onClick={(event) => navigateLink(event, () => go(route))}
      className="font-medium text-foreground underline decoration-muted-foreground/50 underline-offset-4 hover:decoration-foreground"
    >
      {children}
    </a>
  )
}

// Settings of a module that is off change nothing until it is turned on.
function ModuleNotice({ ids }: { ids: ModuleId[] }) {
  const { modules } = useDashboard()
  const off = ids.filter((id) => !modules[id].on)
  if (!off.length) return null
  return (
    <p className="rounded-xl border border-dashed px-4 py-3 text-xs leading-relaxed text-muted-foreground">
      {off.map((id) => moduleInfo[id].label).join(' and ')} {off.length === 1 ? 'is' : 'are'} turned
      off, so {ids.length === off.length ? 'these settings have' : 'some of these settings have'} no
      effect for now. Turn modules on in <SectionLink section="modules">Modules</SectionLink>.
    </p>
  )
}

// ---- Dashboard ------------------------------------------------------------

type ModuleChoice = 'on' | 'hidden' | 'off'

function ModuleRow({ id, snapshot }: { id: ModuleId; snapshot?: TelemetrySnapshot }) {
  const { state, editable, commit, reset, errors } = useSettingsContext()
  const { hiddenModules } = usePreferences()
  const module = moduleInfo[id]
  const info = setting(`module-${id.replace(/_/g, '-')}`)
  const path = `modules.${id}`
  const on = state.values.modules[id]
  const hidden = hiddenModules.includes(id)
  const available = state.collector.enabled || module.source === 'api' || id === 'resources'
  const value: ModuleChoice = !on ? 'off' : hidden ? 'hidden' : 'on'
  const hide = (next: boolean) =>
    setPreference(
      'hiddenModules',
      next
        ? [...hiddenModules.filter((item) => item !== id), id]
        : hiddenModules.filter((item) => item !== id),
    )
  const choose = (next: ModuleChoice) => {
    if (next === 'off') {
      // Turned on again later, it should be visible here.
      if (hidden) hide(false)
      return commit(path, false)
    }
    if (!on) commit(path, true)
    hide(next === 'hidden')
  }
  const overridden = state.overrides.includes(path)
  const changed = (editable && overridden) || hidden
  const Icon = module.icon
  return (
    <SettingsRow
      info={info}
      error={errors[path]}
      icon={
        <span
          className={cn(
            'grid size-8 shrink-0 place-items-center rounded-lg border',
            value === 'on' && available
              ? 'bg-accent text-accent-foreground'
              : 'text-muted-foreground',
          )}
        >
          <Icon className="size-4" />
        </span>
      }
      onReset={
        changed
          ? () => {
              if (editable && overridden) reset(path)
              if (hidden) hide(false)
            }
          : undefined
      }
      note={
        !available ? (
          'Needs the collector, which is not installed on this server.'
        ) : on && snapshot && snapshot.modules[id] === false ? (
          'Starts with the next collector run.'
        ) : module.settings && on ? (
          <SectionLink section={module.settings}>
            Configure in {sectionInfo[module.settings].label}
          </SectionLink>
        ) : undefined
      }
      control={
        <Select
          aria-labelledby={`${info.id}-title`}
          aria-describedby={`${info.id}-description`}
          className="w-48"
          value={value}
          onChange={(event) => choose(event.target.value as ModuleChoice)}
        >
          <option value="on" disabled={!on && !editable}>
            On
          </option>
          <option value="hidden" disabled={!on && !editable}>
            Hidden on this device
          </option>
          <option value="off" disabled={on && !editable}>
            Off for everyone
          </option>
        </Select>
      }
    />
  )
}

function ModulesSection({ snapshot }: { snapshot?: TelemetrySnapshot }) {
  const { state } = useSettingsContext()
  const { hiddenModules } = usePreferences()
  const on = moduleList.filter((item) => state.values.modules[item.id])
  const hidden = on.filter((item) => hiddenModules.includes(item.id)).length
  return (
    <>
      <p className="px-1 text-xs leading-relaxed text-muted-foreground">
        {on.length} of {moduleList.length} modules are on
        {hidden ? `, ${hidden} hidden on this device` : ''}. “Hidden on this device” keeps a module
        measured and only removes it from this browser. “Off for everyone” stops measuring it: the
        collector skips it and its pages disappear for every user.
      </p>
      {pages
        .filter((page) => page.id !== 'settings')
        .map((page) => {
          const items = moduleList.filter((item) => item.page === page.id)
          return items.length ? (
            <SettingsGroup key={page.id} title={page.label}>
              {items.map((item) => (
                <ModuleRow key={item.id} id={item.id} snapshot={snapshot} />
              ))}
            </SettingsGroup>
          ) : null
        })}
    </>
  )
}

function OverviewSection() {
  const { modules } = useDashboard()
  const { hiddenWidgets } = usePreferences()
  return (
    <SettingsGroup>
      {widgets.map((widget) => {
        const info = setting(`widget-${widget.id}`)
        const usable = !widget.modules.length || visible(modules, ...widget.modules)
        const hidden = hiddenWidgets.includes(widget.id)
        const set = (shown: boolean) =>
          setPreference(
            'hiddenWidgets',
            shown ? hiddenWidgets.filter((id) => id !== widget.id) : [...hiddenWidgets, widget.id],
          )
        return (
          <SettingsRow
            key={widget.id}
            info={info}
            onReset={hidden ? () => set(true) : undefined}
            note={
              usable
                ? undefined
                : `Needs ${widget.modules.map((id) => moduleInfo[id].label).join(' or ')} to be on and shown here.`
            }
            control={
              <Switch
                aria-labelledby={`${info.id}-title`}
                aria-describedby={`${info.id}-description`}
                checked={usable && !hidden}
                disabled={!usable}
                onCheckedChange={set}
              />
            }
          />
        )
      })}
    </SettingsGroup>
  )
}

function AlertsSection() {
  return (
    <>
      <SettingsGroup
        title="Resources"
        description="Readings at or above a threshold are listed as issues; from 95% they are critical."
      >
        <ServerNumberRow path="alerts.cpu_percent" suffix="%" min={1} max={100} />
        <ServerNumberRow path="alerts.memory_percent" suffix="%" min={1} max={100} />
        <ServerNumberRow path="alerts.disk_percent" suffix="%" min={1} max={100} />
      </SettingsGroup>
      <SettingsGroup title="Software and network">
        <ServerSwitchRow path="alerts.software_updates" />
        <ServerNumberRow path="alerts.tailscale_key_days" suffix="days" min={0} max={365} />
      </SettingsGroup>
    </>
  )
}

// ---- This device ----------------------------------------------------------

const refreshLabels: Record<number, string> = {
  0: 'Off',
  15: 'Every 15 seconds',
  30: 'Every 30 seconds',
  60: 'Every minute',
  300: 'Every 5 minutes',
}
const timeFormatLabels = { system: 'System default', '12h': '12-hour', '24h': '24-hour' }

function GeneralSection() {
  const { modules } = useDashboard()
  return (
    <SettingsGroup>
      <DeviceSelectRow
        preference="startPage"
        options={visiblePages(modules).map((page) => ({
          value: page.id as Exclude<typeof page.id, 'settings'>,
          label: page.label,
        }))}
      />
      <DeviceSelectRow
        preference="refreshSeconds"
        options={refreshIntervals.map((value) => ({ value, label: refreshLabels[value] }))}
      />
      <DeviceSelectRow
        preference="timeFormat"
        options={timeFormats.map((value) => ({ value, label: timeFormatLabels[value] }))}
      />
    </SettingsGroup>
  )
}

const themeChoices: Record<Theme, { label: string; icon: typeof Sun }> = {
  system: { label: 'System', icon: Monitor },
  light: { label: 'Light', icon: Sun },
  dark: { label: 'Dark', icon: Moon },
}
const accentChoices: Record<Accent, { label: string; color: string }> = {
  blue: { label: 'Blue', color: 'oklch(0.56 0.19 260)' },
  violet: { label: 'Violet', color: 'oklch(0.56 0.2 295)' },
  teal: { label: 'Teal', color: 'oklch(0.6 0.1 205)' },
  green: { label: 'Green', color: 'oklch(0.58 0.13 155)' },
  amber: { label: 'Amber', color: 'oklch(0.68 0.13 62)' },
  rose: { label: 'Rose', color: 'oklch(0.58 0.2 12)' },
  graphite: { label: 'Graphite', color: 'oklch(0.42 0 0)' },
}

function AppearanceSection() {
  const theme = useDevicePreference('theme')
  const accent = useDevicePreference('accent')
  return (
    <SettingsGroup>
      <SettingsRow
        info={theme.info}
        onReset={theme.onReset}
        control={
          <div
            role="radiogroup"
            aria-labelledby={`${theme.info.id}-title`}
            className="inline-flex rounded-lg border bg-muted/60 p-0.5"
          >
            {themes.map((value) => {
              const choice = themeChoices[value]
              return (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={theme.value === value}
                  onClick={() => theme.set(value)}
                  className={cn(
                    'inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                    theme.value === value
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <choice.icon className="size-3.5" />
                  {choice.label}
                </button>
              )
            })}
          </div>
        }
      />
      <SettingsRow
        info={accent.info}
        onReset={accent.onReset}
        control={
          <div
            role="radiogroup"
            aria-labelledby={`${accent.info.id}-title`}
            className="flex flex-wrap gap-1.5"
          >
            {accents.map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={accent.value === value}
                aria-label={accentChoices[value].label}
                title={accentChoices[value].label}
                onClick={() => accent.set(value)}
                className={cn(
                  'grid size-7 place-items-center rounded-full text-white outline-none ring-offset-2 ring-offset-card focus-visible:ring-2 focus-visible:ring-ring',
                  accent.value === value && 'ring-2 ring-foreground/60',
                )}
                style={{ backgroundColor: accentChoices[value].color }}
              >
                {accent.value === value && <Check className="size-3.5" />}
              </button>
            ))}
          </div>
        }
      />
    </SettingsGroup>
  )
}

// ---- Monitoring -----------------------------------------------------------

function HostsRow() {
  const { info, value, disabled, set, onReset, error } = useServerSetting<string[]>('ports.hosts')
  // The list is saved when the field is left, not on every key.
  const [draft, setDraft] = useState<string[] | null>(null)
  const commit = () => {
    if (draft && draft.join('\n') !== value.join('\n')) set(draft)
    setDraft(null)
  }
  return (
    <SettingsRow info={info} onReset={onReset} error={error}>
      <ListInput
        aria-labelledby={`${info.id}-title`}
        aria-describedby={`${info.id}-description`}
        aria-invalid={error ? true : undefined}
        className="mt-2.5 h-8 text-xs md:text-xs"
        placeholder="127.0.0.1, 192.0.2.10"
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        value={draft ?? value}
        onChange={setDraft}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit()
        }}
      />
    </SettingsRow>
  )
}

function ServicesSection() {
  return (
    <>
      <ModuleNotice ids={['services', 'ports']} />
      <ListEditor path="services" />
      <SettingsGroup title="Port checks">
        <HostsRow />
      </SettingsGroup>
      <ListEditor path="ports.services" />
    </>
  )
}

function StorageSection() {
  return (
    <>
      <ModuleNotice ids={['directories', 'databases', 'backup_stores']} />
      <ListEditor path="directories" />
      <ListEditor path="databases" />
      <ListEditor path="backup_stores" />
    </>
  )
}

function NetworkSection() {
  return (
    <>
      <ModuleNotice ids={['tunnels']} />
      <SettingsGroup>
        <ServerSwitchRow path="discover_tunnels" />
      </SettingsGroup>
      <ListEditor path="tunnels" />
    </>
  )
}

function TasksSection() {
  return (
    <>
      <ModuleNotice ids={['tasks']} />
      <ListEditor path="tasks" />
    </>
  )
}

function SoftwareSection() {
  return (
    <>
      <ModuleNotice ids={['software']} />
      <SettingsGroup>
        <ServerSwitchRow path="software.apt" />
      </SettingsGroup>
      <ListEditor path="software.tools" />
    </>
  )
}

function CpuCapacityRow() {
  const { info, value, disabled, set, onReset, error } = useServerSetting<number | null>(
    'cpu_capacity_cores',
  )
  const custom = typeof value === 'number'
  return (
    <SettingsRow
      info={info}
      onReset={onReset}
      error={error}
      control={
        <>
          <Select
            aria-labelledby={`${info.id}-title`}
            aria-describedby={`${info.id}-description`}
            className="w-32"
            disabled={disabled}
            value={custom ? 'custom' : 'auto'}
            onChange={(event) => set(event.target.value === 'custom' ? 1 : null)}
          >
            <option value="auto">Automatic</option>
            <option value="custom">Custom</option>
          </Select>
          {custom && (
            <NumberField
              aria-label="CPU capacity in logical CPUs"
              aria-invalid={error ? true : undefined}
              className="w-24"
              step="any"
              suffix="CPU"
              value={value}
              disabled={disabled}
              onCommit={set}
            />
          )}
        </>
      }
    />
  )
}

const everyDuration = (value: number) => (value > 0 ? `Every ${formatDuration(value)}.` : undefined)

function CollectionSection() {
  const { state } = useSettingsContext()
  return (
    <>
      <SettingsGroup>
        <CpuCapacityRow />
      </SettingsGroup>
      <SettingsGroup
        title="Slower sources"
        description={`Everything else is read with every sample, every ${formatDuration(state.collector.sample_interval_seconds)}.`}
      >
        <ServerNumberRow
          path="intervals.directories_seconds"
          suffix="s"
          min={60}
          hint={everyDuration}
        />
        <ServerNumberRow path="intervals.remote_seconds" suffix="s" min={60} hint={everyDuration} />
        <ServerNumberRow
          path="intervals.software_seconds"
          suffix="s"
          min={3600}
          hint={everyDuration}
        />
      </SettingsGroup>
    </>
  )
}

// ---- Server ---------------------------------------------------------------

function ServerSection() {
  const { state } = useSettingsContext()
  const { server, collector } = state
  const commands = Object.entries(collector.commands).sort(([a], [b]) => a.localeCompare(b))
  return (
    <>
      <SettingsGroup title="Server">
        <div className="px-4 py-4 sm:px-5">
          <Facts
            rows={[
              ['Listening on', <code className="font-mono">{server.listen}</code>],
              ['Sessions last', formatDuration(server.session_ttl_seconds)],
              ['Users', server.users.join(', ') || 'None'],
            ]}
          />
        </div>
      </SettingsGroup>
      <SettingsGroup title="Collector">
        <div className="px-4 py-4 sm:px-5">
          <Facts
            rows={[
              ['Collector', collector.enabled ? 'Installed' : 'Not installed'],
              ...(collector.enabled
                ? ([
                    ['Data directory', <code className="font-mono">{collector.data_dir}</code>],
                    ['Sample every', formatDuration(collector.sample_interval_seconds)],
                    [
                      'GitHub configuration',
                      collector.github_config_dir ? (
                        <code className="font-mono">{collector.github_config_dir}</code>
                      ) : (
                        'Default'
                      ),
                    ],
                  ] as [string, ReactNode][])
                : []),
            ]}
          />
        </div>
      </SettingsGroup>
      {collector.enabled && (
        <SettingsGroup
          title="Registered commands"
          description="The only programs the collector may run. Tools in Software choose from this list."
        >
          <div className="px-4 py-4 sm:px-5">
            {commands.length ? (
              <Facts
                rows={commands.map(([name, path]) => [
                  name,
                  <code className="font-mono">{path}</code>,
                ])}
              />
            ) : (
              <p className="text-xs text-muted-foreground">No commands are registered.</p>
            )}
          </div>
        </SettingsGroup>
      )}
    </>
  )
}

const links: [string, string][] = [
  ['Documentation', 'https://github.com/adam-zielonka/server-status#readme'],
  [
    'Configuration reference',
    'https://github.com/adam-zielonka/server-status/blob/main/docs/configuration.md',
  ],
  ['Releases', 'https://github.com/adam-zielonka/server-status/releases'],
]

function AboutSection({ restore }: { restore: ReactNode }) {
  const { state } = useSettingsContext()
  return (
    <>
      <SettingsGroup>
        <div className="px-4 py-4 sm:px-5">
          <Facts
            rows={[
              ['Version', <AppVersion />],
              [
                'Settings last changed',
                state.updated_at
                  ? formatDate(state.updated_at)
                  : 'Never: the configuration file applies',
              ],
              [
                'Changed on this server',
                state.overrides.length ? `${state.overrides.length} settings` : 'Nothing',
              ],
            ]}
          />
        </div>
      </SettingsGroup>
      <SettingsGroup title="Links">
        {links.map(([label, href]) => (
          <a
            key={href}
            href={href}
            target="_blank"
            rel="noreferrer"
            className="flex items-center justify-between gap-3 px-4 py-3 text-[13px] font-medium outline-none hover:bg-muted/50 focus-visible:bg-muted/50 sm:px-5"
          >
            {label}
            <ArrowUpRight className="size-3.5 text-muted-foreground" />
          </a>
        ))}
      </SettingsGroup>
      <SettingsGroup
        title="Defaults"
        description="Return this device's preferences, the server's settings, or both to their defaults."
      >
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5">
          <p className="min-w-0 flex-1 basis-56 text-xs leading-relaxed text-muted-foreground">
            Server settings return to the values of the configuration file.
          </p>
          {restore}
        </div>
      </SettingsGroup>
    </>
  )
}

export function Section({
  id,
  snapshot,
  restore,
}: {
  id: SectionId
  snapshot?: TelemetrySnapshot
  restore: ReactNode
}) {
  switch (id) {
    case 'modules':
      return <ModulesSection snapshot={snapshot} />
    case 'overview':
      return <OverviewSection />
    case 'alerts':
      return <AlertsSection />
    case 'general':
      return <GeneralSection />
    case 'appearance':
      return <AppearanceSection />
    case 'services':
      return <ServicesSection />
    case 'storage':
      return <StorageSection />
    case 'network':
      return <NetworkSection />
    case 'tasks':
      return <TasksSection />
    case 'software':
      return <SoftwareSection />
    case 'collection':
      return <CollectionSection />
    case 'server':
      return <ServerSection />
    case 'about':
      return <AboutSection restore={restore} />
  }
}
