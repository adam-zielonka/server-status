import { useId, useState, type ReactNode } from 'react'
import { RotateCcw } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { PreferenceKey, Preferences } from '@/lib/preferences'
import type { SettingInfo } from '@/lib/settings-catalog'
import { cn } from '@/lib/utils'
import { useDevicePreference, useServerSetting } from './use-setting'

// A titled card of settings; its rows are separated by hairlines.
export function SettingsGroup({
  title,
  description,
  action,
  children,
  id,
}: {
  title?: string
  description?: ReactNode
  action?: ReactNode
  children: ReactNode
  id?: string
}) {
  const headingId = useId()
  return (
    <section aria-labelledby={title ? headingId : undefined} id={id} className="scroll-mt-20">
      {(title || action) && (
        <div className="mb-2 flex flex-wrap items-end justify-between gap-x-3 gap-y-2 px-1">
          <div className="min-w-0">
            {title && (
              <h2 id={headingId} className="text-[13px] font-semibold tracking-tight">
                {title}
              </h2>
            )}
            {description && (
              <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{description}</p>
            )}
          </div>
          {action}
        </div>
      )}
      <div className="divide-y divide-border/70 overflow-hidden rounded-xl border bg-card">
        {children}
      </div>
    </section>
  )
}

export function ResetButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={`Reset ${label} to default`}
          onClick={onClick}
          className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <RotateCcw className="size-3" />
        </button>
      </TooltipTrigger>
      <TooltipContent>Reset to default</TooltipContent>
    </Tooltip>
  )
}

// One setting: what it is on the left, its control on the right. A changed
// setting offers to return to its default.
export function SettingsRow({
  info,
  icon,
  control,
  onReset,
  error,
  note,
  children,
}: {
  info: Pick<SettingInfo, 'id' | 'title' | 'description'>
  icon?: ReactNode
  control?: ReactNode
  onReset?: () => void
  error?: string
  // A remark about the setting's current state.
  note?: ReactNode
  // Wide content below the title, for lists.
  children?: ReactNode
}) {
  return (
    <div id={info.id} className="scroll-mt-20 px-4 py-3.5 sm:px-5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
        {icon}
        <div className="min-w-0 flex-1 basis-56">
          <div className="flex items-center gap-1.5">
            <h3 className="text-[13px] font-medium" id={`${info.id}-title`}>
              {info.title}
            </h3>
            {onReset && <ResetButton label={info.title} onClick={onReset} />}
          </div>
          <p
            id={`${info.id}-description`}
            className="mt-0.5 text-xs leading-relaxed text-muted-foreground"
          >
            {info.description}
          </p>
          {note && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{note}</p>}
          {error && (
            <p role="alert" className="mt-1 text-xs text-destructive">
              {error}
            </p>
          )}
        </div>
        {control && <div className="flex shrink-0 items-center gap-2">{control}</div>}
      </div>
      {children}
    </div>
  )
}

const labelled = (info: Pick<SettingInfo, 'id'>) => ({
  'aria-labelledby': `${info.id}-title`,
  'aria-describedby': `${info.id}-description`,
})

// ---- This device ----------------------------------------------------------

export function DeviceSelectRow<K extends PreferenceKey>({
  preference,
  options,
}: {
  preference: K
  options: { value: Preferences[K] & (string | number); label: string }[]
}) {
  const { info, value, set, onReset } = useDevicePreference(preference)
  return (
    <SettingsRow
      info={info}
      onReset={onReset}
      control={
        <Select
          {...labelled(info)}
          className="w-44"
          value={String(value)}
          onChange={(event) =>
            set(
              options.find((option) => String(option.value) === event.target.value)!
                .value as Preferences[K],
            )
          }
        >
          {options.map((option) => (
            <option key={String(option.value)} value={String(option.value)}>
              {option.label}
            </option>
          ))}
        </Select>
      }
    />
  )
}

// ---- This server ----------------------------------------------------------

export function ServerSwitchRow({ path, note }: { path: string; note?: ReactNode }) {
  const { info, value, disabled, set, onReset, error } = useServerSetting<boolean>(path)
  return (
    <SettingsRow
      info={info}
      onReset={onReset}
      error={error}
      note={note}
      control={
        <Switch {...labelled(info)} checked={value} disabled={disabled} onCheckedChange={set} />
      }
    />
  )
}

// A number is saved when the field is left or Enter is pressed, so a value
// half typed is never sent.
export function NumberField({
  value,
  onCommit,
  suffix,
  disabled,
  min = 0,
  max,
  step = '1',
  className,
  ...props
}: {
  value: number | null
  onCommit: (value: number) => void
  suffix?: string
  disabled?: boolean
  min?: number
  max?: number
  step?: string
  className?: string
  'aria-labelledby'?: string
  'aria-describedby'?: string
  'aria-label'?: string
  'aria-invalid'?: boolean
}) {
  // What is being typed counts only for the value it started from: a value
  // changed elsewhere (a reset, another operator) replaces it.
  const [typed, setTyped] = useState<{ text: string; from: number | null } | null>(null)
  const draft = typed && typed.from === value ? typed.text : null
  const setDraft = (text: string | null) => setTyped(text === null ? null : { text, from: value })
  const commit = () => {
    if (draft === null) return
    const next = Number(draft)
    // The draft ends here either way: if the server rejects the value, the
    // field shows the one still in force.
    setTyped(null)
    if (draft.trim() !== '' && Number.isFinite(next) && next !== value) onCommit(next)
  }
  return (
    <span className={cn('relative inline-flex', className)}>
      <Input
        {...props}
        type="number"
        inputMode="decimal"
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        className={cn('h-8 w-full text-right text-xs md:text-xs', suffix && 'pr-9')}
        value={draft ?? (value === null ? '' : String(value))}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit()
          if (event.key === 'Escape') setDraft(null)
        }}
      />
      {suffix && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-[11px] text-muted-foreground"
        >
          {suffix}
        </span>
      )}
    </span>
  )
}

export function ServerNumberRow({
  path,
  suffix,
  min,
  max,
  hint,
}: {
  path: string
  suffix?: string
  min?: number
  max?: number
  hint?: (value: number) => string | undefined
}) {
  const { info, value, disabled, set, onReset, error } = useServerSetting<number>(path)
  return (
    <SettingsRow
      info={info}
      onReset={onReset}
      error={error}
      note={hint?.(value)}
      control={
        <NumberField
          {...labelled(info)}
          aria-invalid={error ? true : undefined}
          className="w-28"
          value={value}
          suffix={suffix}
          min={min}
          max={max}
          disabled={disabled}
          onCommit={set}
        />
      }
    />
  )
}
