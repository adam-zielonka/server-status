import { useEffect, useId, useState, type ComponentProps, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertCircle, CircleCheck, Lock, Plus, Trash2 } from 'lucide-react'
import { DataCard, Facts } from '@/components/data-card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useAuth } from '@/features/auth/auth-context'
import { ApiError, fetchEndpoint, isDemo, resetConfig, saveConfig } from '@/lib/api'
import { formatDate, formatDuration } from '@/lib/format'
import {
  errorsByPath,
  getPath,
  intervalFields,
  listSections,
  parseList,
  sameSettings,
  setPath,
  updateRow,
  type Field,
  type ListSection,
  type Row,
} from '@/lib/settings'
import { cn } from '@/lib/utils'
import type { ConfigState, Monitoring } from '@/types'

const configKey = ['config']
// Unsaved edits survive a visit to another view; signing out clears them.
const draftKey = ['config-draft']

const control =
  'h-8 w-full min-w-0 rounded-md border border-input bg-transparent px-2.5 text-xs shadow-xs outline-none transition-[color,box-shadow] placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive dark:bg-input/30'

function ListInput({
  value,
  onChange,
  ...props
}: Omit<ComponentProps<'input'>, 'value' | 'onChange'> & {
  value: string[]
  onChange: (value: string[]) => void
}) {
  // Keep what was typed (a trailing comma, for instance) for as long as it
  // still describes the current value; otherwise show the value itself.
  const joined = value.join('\n')
  const [draft, setDraft] = useState({ text: value.join(', '), joined })
  return (
    <Input
      {...props}
      value={draft.joined === joined ? draft.text : value.join(', ')}
      onChange={(event) => {
        const items = parseList(event.target.value)
        setDraft({ text: event.target.value, joined: items.join('\n') })
        onChange(items)
      }}
    />
  )
}

function FieldControl({
  field,
  id,
  value,
  error,
  onChange,
}: {
  field: Field
  id: string
  value: unknown
  error?: string
  onChange: (value: unknown) => void
}) {
  const hint = typeof field.hint === 'function' ? field.hint(value) : field.hint
  const described = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ')
  const shared = {
    id,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': described || undefined,
  }
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1 block text-[11px] font-medium text-muted-foreground">
        {field.label}
      </label>
      {field.type === 'select' ? (
        <select
          {...shared}
          className={control}
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => onChange(event.target.value)}
        >
          {field.options?.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : field.type === 'list' ? (
        <ListInput
          {...shared}
          className={control}
          placeholder={field.placeholder}
          value={Array.isArray(value) ? (value as string[]) : []}
          onChange={onChange}
        />
      ) : field.type === 'number' ? (
        <Input
          {...shared}
          className={control}
          type="number"
          inputMode="decimal"
          min={0}
          step={field.step || '1'}
          placeholder={field.placeholder}
          value={typeof value === 'number' ? value : ''}
          onChange={(event) => {
            const number = event.target.valueAsNumber
            onChange(Number.isFinite(number) ? number : null)
          }}
        />
      ) : (
        <Input
          {...shared}
          className={control}
          placeholder={field.placeholder}
          autoComplete="off"
          spellCheck={false}
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {hint && (
        <p id={`${id}-hint`} className="mt-1 text-[10px] text-muted-foreground">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="mt-1 text-[10px] text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

function CPUCapacity({
  id,
  value,
  error,
  onChange,
}: {
  id: string
  value: number | null | undefined
  error?: string
  onChange: (value: number | null) => void
}) {
  // A blank number while typing stays custom; only the selector returns to automatic.
  const [custom, setCustom] = useState(typeof value === 'number')
  const manual = custom || typeof value === 'number'
  const described = [`${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ')
  return (
    <div className="min-w-0">
      <label
        htmlFor={`${id}-mode`}
        className="mb-1 block text-[11px] font-medium text-muted-foreground"
      >
        CPU capacity
      </label>
      <div className="flex gap-2">
        <select
          id={`${id}-mode`}
          className={cn(control, manual && 'w-28 shrink-0')}
          aria-describedby={manual ? undefined : described}
          value={manual ? 'custom' : 'auto'}
          onChange={(event) => {
            const next = event.target.value === 'custom'
            setCustom(next)
            onChange(next ? 1 : null)
          }}
        >
          <option value="auto">Automatic</option>
          <option value="custom">Custom</option>
        </select>
        {manual && (
          <Input
            id={id}
            aria-label="CPU capacity in logical CPUs"
            aria-invalid={error ? true : undefined}
            aria-describedby={described}
            className={control}
            type="number"
            inputMode="decimal"
            min={0}
            step="any"
            value={typeof value === 'number' ? value : ''}
            onChange={(event) => {
              const number = event.target.valueAsNumber
              onChange(Number.isFinite(number) ? number : null)
            }}
          />
        )}
      </div>
      <p id={`${id}-hint`} className="mt-1 text-[10px] text-muted-foreground">
        {manual ? 'Logical CPUs equal to 100%' : "From the container's CPU limits"}
      </p>
      {error && (
        <p id={`${id}-error`} className="mt-1 text-[10px] text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

function Toggle({
  label,
  description,
  checked,
  onChange,
}: {
  label: string
  description: string
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  const id = useId()
  return (
    <div className="flex items-start gap-3">
      <input
        id={id}
        type="checkbox"
        className="mt-0.5 size-4 shrink-0 accent-primary disabled:opacity-50"
        aria-describedby={`${id}-description`}
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <div className="min-w-0">
        <label htmlFor={id} className="text-xs font-medium">
          {label}
        </label>
        <p id={`${id}-description`} className="mt-0.5 text-[11px] text-muted-foreground">
          {description}
        </p>
      </div>
    </div>
  )
}

function ListEditor({
  section,
  monitoring,
  errors,
  onChange,
  children,
}: {
  section: ListSection
  monitoring: Monitoring
  errors: Record<string, string>
  onChange: (next: Monitoring) => void
  children?: ReactNode
}) {
  const id = useId()
  const rows = (getPath(monitoring, section.id) as Row[] | undefined) || []
  const path = `monitoring.${section.id}`
  const update = (next: Row[]) => onChange(setPath(monitoring, section.id, next))
  return (
    <DataCard
      title={section.title}
      description={section.description}
      action={
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="text-xs"
          onClick={() => update([...rows, section.create()])}
        >
          <Plus className="size-3.5" />
          Add {section.item}
        </Button>
      }
    >
      <div className="space-y-3">
        {children}
        {errors[path] && <p className="text-xs text-destructive">{errors[path]}</p>}
        {rows.length ? (
          rows.map((row, index) => {
            const name = typeof row.name === 'string' && row.name ? row.name : `${index + 1}`
            return (
              <fieldset key={index} className="min-w-0 rounded-lg border p-3">
                <legend className="sr-only">
                  {section.item} {name}
                </legend>
                <div className="flex items-start gap-2">
                  <div className="grid min-w-0 flex-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                    {section.fields
                      .filter((field) => !field.show || field.show(row))
                      .map((field) => (
                        <FieldControl
                          key={field.key}
                          field={field}
                          id={`${id}-${index}-${field.key}`}
                          value={row[field.key]}
                          error={errors[`${path}[${index}].${field.key}`]}
                          onChange={(value) =>
                            update(
                              rows.map((item, i) =>
                                i === index
                                  ? updateRow(section.fields, item, field.key, value)
                                  : item,
                              ),
                            )
                          }
                        />
                      ))}
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="mt-4 shrink-0 text-muted-foreground hover:text-destructive"
                    aria-label={`Remove ${section.item} ${name}`}
                    onClick={() => update(rows.filter((_, i) => i !== index))}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
                {errors[`${path}[${index}]`] && (
                  <p className="mt-2 text-[11px] text-destructive">{errors[`${path}[${index}]`]}</p>
                )}
              </fieldset>
            )
          })
        ) : (
          <p className="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
            Nothing configured. Add a {section.item} to start monitoring it.
          </p>
        )}
      </div>
    </DataCard>
  )
}

function Notice({
  tone,
  children,
  role,
}: {
  tone: 'warning' | 'success'
  children: ReactNode
  role: 'alert' | 'status'
}) {
  const Icon = tone === 'success' ? CircleCheck : AlertCircle
  return (
    <div
      role={role}
      className={cn(
        'flex items-start gap-3 rounded-lg border p-4 text-xs',
        tone === 'success'
          ? 'border-emerald-500/20 bg-emerald-500/5 text-emerald-800 dark:text-emerald-300'
          : 'border-amber-500/20 bg-amber-500/5 text-amber-800 dark:text-amber-300',
      )}
    >
      <Icon className="size-4 shrink-0" />
      <div className="min-w-0 flex-1 leading-relaxed">{children}</div>
    </div>
  )
}

function SettingsForm({ state }: { state: ConfigState }) {
  const { session, signOut } = useAuth()
  const queryClient = useQueryClient()
  const [draft, setDraftState] = useState<Monitoring>(
    () => queryClient.getQueryData<Monitoring>(draftKey) || state.monitoring,
  )
  const [saved, setSaved] = useState(false)
  const [confirmRestore, setConfirmRestore] = useState(false)
  const dirty = !sameSettings(draft, state.monitoring)
  const setDraft = (next: Monitoring) => {
    setDraftState(next)
    setSaved(false)
    queryClient.setQueryData(draftKey, next)
  }
  const applied = (next: ConfigState) => {
    queryClient.setQueryData(configKey, next)
    queryClient.removeQueries({ queryKey: draftKey })
    setDraftState(next.monitoring)
    setConfirmRestore(false)
    // Port checks use the saved settings immediately.
    void queryClient.invalidateQueries({ queryKey: ['metrics', 'services'] })
  }
  const failed = (error: Error) => {
    if (error instanceof ApiError && error.status === 401) signOut(error.message)
    // Another session may have changed whether or what can be edited.
    if (error instanceof ApiError && error.status === 409)
      void queryClient.invalidateQueries({ queryKey: configKey })
  }
  const save = useMutation({
    mutationFn: () => saveConfig(draft, session?.token || ''),
    onSuccess: (next) => {
      applied(next)
      setSaved(true)
    },
    onError: failed,
  })
  const restore = useMutation({
    mutationFn: () => resetConfig(session?.token || ''),
    onSuccess: (next) => {
      applied(next)
      setSaved(false)
    },
    onError: failed,
  })
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  const failure = save.error || restore.error
  const details =
    failure instanceof ApiError && failure.status === 400 && failure.details.length
      ? failure.details
      : []
  const errors = save.error ? errorsByPath(details) : {}
  const busy = save.isPending || restore.isPending
  const sections = listSections(Object.keys(state.collector.commands).sort())
  const generalId = useId()
  return (
    <form
      noValidate
      className="space-y-5"
      aria-label="Monitoring settings"
      onSubmit={(event) => {
        event.preventDefault()
        if (dirty && !busy) save.mutate()
      }}
    >
      <DataCard
        title="Monitoring settings"
        description="The panel changes what is monitored. Sign-in, the listener and the programs the collector may run are managed only in the root-owned configuration file."
        action={
          state.source === 'panel' && state.editable && !confirmRestore ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="text-xs"
              disabled={busy}
              onClick={() => setConfirmRestore(true)}
            >
              Restore file configuration
            </Button>
          ) : undefined
        }
      >
        <div className="space-y-3">
          <p className="text-xs">
            <span className="font-medium">
              {state.source === 'panel'
                ? 'Using settings saved in this panel'
                : 'Using the configuration file'}
            </span>
            <span className="text-muted-foreground">
              {state.source === 'panel' && state.updated_at
                ? ` · saved ${formatDate(state.updated_at)}`
                : state.source === 'file'
                  ? ' · saving here keeps the file unchanged and overrides its monitoring section'
                  : ''}
            </span>
          </p>
          {isDemo && (
            <p className="text-xs text-muted-foreground">
              Demo: changes stay in this browser tab and do not alter the example data.
            </p>
          )}
          {!state.editable && (
            <Notice tone="warning" role="status">
              <p className="font-medium">Settings are read-only on this server</p>
              <p className="mt-1">
                The server has no writable settings directory. Edit the configuration file, or
                enable panel settings as described in the installation guide.
              </p>
            </Notice>
          )}
          {state.error && (
            <Notice tone="warning" role="alert">
              <p className="font-medium">Saved panel settings are invalid and ignored</p>
              <p className="mt-1">
                {state.error} The configuration file applies until you save valid settings.
              </p>
            </Notice>
          )}
          {confirmRestore && (
            <Notice tone="warning" role="alert">
              <p className="font-medium">Discard the settings saved in this panel?</p>
              <p className="mt-1">
                Monitoring returns to the configuration file. This cannot be undone.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  className="text-xs"
                  disabled={busy}
                  onClick={() => restore.mutate()}
                >
                  Restore
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="text-xs"
                  disabled={busy}
                  onClick={() => setConfirmRestore(false)}
                >
                  Cancel
                </Button>
              </div>
            </Notice>
          )}
          {saved && !dirty && (
            <Notice tone="success" role="status">
              Settings saved. Port checks use them now; the collector applies the rest on its next
              run, within about a minute.
            </Notice>
          )}
          {failure && (
            <Notice tone="warning" role="alert">
              <p className="font-medium">
                {details.length
                  ? 'Some settings were not accepted. Nothing was saved.'
                  : failure instanceof ApiError && failure.status === 409
                    ? 'Settings cannot be changed from the panel on this server.'
                    : failure.message}
              </p>
              {details.length > 0 && (
                <ul className="mt-2 list-disc space-y-1 pl-4">
                  {details.map((message) => (
                    <li key={message} className="break-words">
                      {message}
                    </li>
                  ))}
                </ul>
              )}
            </Notice>
          )}
        </div>
      </DataCard>

      <fieldset disabled={!state.editable || busy} className="min-w-0 space-y-5">
        <legend className="sr-only">Monitoring settings</legend>
        <DataCard
          title="Collection"
          description="Optional sources and how often the slower checks run. Resource samples follow the collector timer."
        >
          <div className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <Toggle
                label="Tailscale"
                description="Node state, key expiry and shared routes."
                checked={draft.tailscale}
                onChange={(tailscale) => setDraft({ ...draft, tailscale })}
              />
              <Toggle
                label="APT package updates"
                description="Upgradable packages from the local package index."
                checked={draft.software.apt}
                onChange={(apt) => setDraft(setPath(draft, 'software.apt', apt))}
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {intervalFields.map((field) => (
                <FieldControl
                  key={field.key}
                  field={field}
                  id={`${generalId}-${field.key}`}
                  value={draft.intervals[field.key as keyof Monitoring['intervals']]}
                  error={errors[`monitoring.intervals.${field.key}`]}
                  onChange={(value) => setDraft(setPath(draft, `intervals.${field.key}`, value))}
                />
              ))}
              <CPUCapacity
                id={`${generalId}-cpu`}
                value={draft.cpu_capacity_cores}
                error={errors['monitoring.cpu_capacity_cores']}
                onChange={(cpu_capacity_cores) => setDraft({ ...draft, cpu_capacity_cores })}
              />
            </div>
          </div>
        </DataCard>
        {sections.map((section) => (
          <ListEditor
            key={section.id}
            section={section}
            monitoring={draft}
            errors={errors}
            onChange={setDraft}
          >
            {section.id === 'tunnels' && (
              <Toggle
                label="Discover running connectors"
                description="Adds cloudflared processes started with a loopback --metrics address. Entries below take precedence for the same port."
                checked={draft.discover_tunnels}
                onChange={(discover_tunnels) => setDraft({ ...draft, discover_tunnels })}
              />
            )}
            {section.id === 'ports.services' && (
              <FieldControl
                field={{
                  key: 'hosts',
                  label: 'Hosts',
                  type: 'list',
                  placeholder: '127.0.0.1',
                  hint: 'Addresses or host names to check each port on, separated by commas',
                }}
                id={`${generalId}-hosts`}
                value={draft.ports.hosts}
                error={errors['monitoring.ports.hosts']}
                onChange={(value) => setDraft(setPath(draft, 'ports.hosts', value))}
              />
            )}
          </ListEditor>
        ))}
      </fieldset>

      <DataCard
        title="Managed in the configuration file"
        description="Shown for reference. Change these as root in the server's configuration file."
        action={<Lock className="size-4 text-muted-foreground" />}
      >
        <Facts
          rows={[
            ['Listen address', state.server.listen || 'Unavailable'],
            ['Session lifetime', formatDuration(state.server.session_ttl_seconds)],
            ['Users', state.server.users.join(', ') || 'None'],
            ['Collector', state.collector.enabled ? 'Enabled' : 'Not configured'],
            ['Data directory', state.collector.data_dir || 'Not configured'],
            ['Sample interval', formatDuration(state.collector.sample_interval_seconds)],
            ['GitHub CLI configuration', state.collector.github_config_dir || 'Default'],
            [
              'Registered commands',
              <ul key="commands" className="space-y-1 font-mono text-[11px] font-normal">
                {Object.entries(state.collector.commands)
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([name, path]) => (
                    <li key={name} className="break-all">
                      {name} → {path}
                    </li>
                  ))}
              </ul>,
            ],
          ]}
        />
      </DataCard>

      {dirty && state.editable && (
        <div
          role="region"
          aria-label="Unsaved changes"
          className="sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card/95 px-4 py-3 shadow-md backdrop-blur"
        >
          <p className="text-xs font-medium">You have unsaved changes</p>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="text-xs"
              disabled={busy}
              onClick={() => {
                save.reset()
                queryClient.removeQueries({ queryKey: draftKey })
                setDraftState(state.monitoring)
              }}
            >
              Discard changes
            </Button>
            <Button type="submit" size="sm" className="text-xs" disabled={busy}>
              {save.isPending ? 'Saving…' : 'Save settings'}
            </Button>
          </div>
        </div>
      )}
    </form>
  )
}

export default function SettingsPage() {
  const { session, signOut } = useAuth()
  const config = useQuery({
    queryKey: configKey,
    queryFn: ({ signal }) => fetchEndpoint('config', session?.token || '', signal),
    enabled: Boolean(session),
    // Never refetch behind an open form; saving and restoring update the cache.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: (count, error) => !(error instanceof ApiError && error.status === 401) && count < 1,
  })
  useEffect(() => {
    if (config.error instanceof ApiError && config.error.status === 401)
      signOut(config.error.message)
  }, [config.error, signOut])
  if (!config.data)
    return (
      <DataCard
        title="Monitoring settings"
        description="Choose what this server monitors."
        loading={config.isPending}
        error={config.error}
        retry={() => void config.refetch()}
      >
        {null}
      </DataCard>
    )
  return <SettingsForm state={config.data} />
}
