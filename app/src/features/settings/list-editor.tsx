import { useId, useState, type ComponentProps } from 'react'
import { Pencil, Plus, Trash2 } from 'lucide-react'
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
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { ApiError } from '@/lib/api'
import {
  errorsByPath,
  getPath,
  listSections,
  parseList,
  updateRow,
  type Field,
  type ListSection,
  type Row,
} from '@/lib/settings'
import { serverSetting } from '@/lib/settings-catalog'
import { useSettingsContext } from './context'
import { ResetButton } from './rows'

export function ListInput({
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
  const control = 'h-8 text-xs md:text-xs'
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1.5 block text-xs font-medium">
        {field.label}
      </label>
      {field.type === 'select' ? (
        <Select
          {...shared}
          className="w-full"
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => onChange(event.target.value)}
        >
          {field.options?.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      ) : field.type === 'list' ? (
        <ListInput
          {...shared}
          className={control}
          placeholder={field.placeholder}
          autoComplete="off"
          spellCheck={false}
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
        <p id={`${id}-hint`} className="mt-1 text-[11px] text-muted-foreground">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} role="alert" className="mt-1 text-[11px] text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

// Adds or changes one entry. Nothing is saved until the form is submitted, and
// the server's verdict on each field is shown next to it.
function EntryDialog({
  section,
  rows,
  index,
  onClose,
}: {
  section: ListSection
  rows: Row[]
  // The entry being changed, or rows.length for a new one.
  index: number
  onClose: () => void
}) {
  const id = useId()
  const { change } = useSettingsContext()
  // Decided once: the list grows the moment a new entry is submitted.
  const [adding] = useState(index >= rows.length)
  const [row, setRow] = useState<Row>(() => (adding ? section.create() : { ...rows[index] }))
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [failure, setFailure] = useState('')
  const [saving, setSaving] = useState(false)
  const path = `monitoring.${section.id}`
  const submit = async () => {
    setSaving(true)
    setFailure('')
    try {
      const next = adding ? [...rows, row] : rows.map((item, i) => (i === index ? row : item))
      await change({ set: { [section.id]: next } })
      onClose()
    } catch (error) {
      const details = error instanceof ApiError ? error.details : []
      const byPath = errorsByPath(details)
      const mine = Object.fromEntries(
        section.fields
          .map((field) => [field.key, byPath[`${path}[${index}].${field.key}`]])
          .filter(([, message]) => message),
      ) as Record<string, string>
      setErrors(mine)
      // A problem that belongs to no field of this entry is still shown.
      const other =
        byPath[`${path}[${index}]`] ||
        byPath[path] ||
        (Object.keys(mine).length
          ? ''
          : details[0] || (error instanceof Error ? error.message : 'Could not save.'))
      setFailure(other)
    } finally {
      setSaving(false)
    }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent>
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <DialogHeader>
            <DialogTitle>{adding ? `Add ${section.item}` : `Edit ${section.item}`}</DialogTitle>
            <DialogDescription>{section.description}</DialogDescription>
          </DialogHeader>
          <DialogBody className="grid gap-4 sm:grid-cols-2">
            {section.fields
              .filter((field) => !field.show || field.show(row))
              .map((field) => (
                <FieldControl
                  key={field.key}
                  field={field}
                  id={`${id}-${field.key}`}
                  value={row[field.key]}
                  error={errors[field.key]}
                  onChange={(value) => {
                    setRow(updateRow(section.fields, row, field.key, value))
                    if (errors[field.key]) setErrors(({ [field.key]: _cleared, ...rest }) => rest)
                  }}
                />
              ))}
            {failure && (
              <p role="alert" className="text-xs text-destructive sm:col-span-2">
                {failure}
              </p>
            )}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={saving}>
              {saving ? 'Saving…' : adding ? `Add ${section.item}` : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

// One list of the monitoring settings: its entries with a way to add, change
// and remove them. Every change is saved at once.
export function ListEditor({ path }: { path: string }) {
  const { state, editable, commit, reset, errors } = useSettingsContext()
  const info = serverSetting(path)
  const section = listSections(Object.keys(state.collector.commands).sort()).find(
    (item) => item.id === path,
  )!
  const rows = (getPath(state.values, path) as Row[] | undefined) || []
  const [editing, setEditing] = useState<number | null>(null)
  const [removing, setRemoving] = useState<number | null>(null)
  const changed = editable && state.overrides.includes(path)
  return (
    <section id={info.id} aria-labelledby={`${info.id}-title`} className="scroll-mt-20">
      <div className="mb-2 flex flex-wrap items-end justify-between gap-x-3 gap-y-2 px-1">
        <div className="min-w-0 flex-1 basis-56">
          <div className="flex items-center gap-1.5">
            <h2 id={`${info.id}-title`} className="text-[13px] font-semibold tracking-tight">
              {info.title}
            </h2>
            {changed && <ResetButton label={info.title} onClick={() => reset(path)} />}
          </div>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{info.description}</p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="text-xs"
          disabled={!editable}
          onClick={() => setEditing(rows.length)}
        >
          <Plus className="size-3.5" />
          Add {section.item}
        </Button>
      </div>
      {errors[path] && (
        <p role="alert" className="mb-2 px-1 text-xs text-destructive">
          {errors[path]}
        </p>
      )}
      <div className="overflow-hidden rounded-xl border bg-card">
        {rows.length ? (
          <ul className="divide-y divide-border/70">
            {rows.map((row, index) => {
              const name = typeof row.name === 'string' && row.name ? row.name : `${index + 1}`
              const summary = section.summary(row)
              return (
                <li key={index} className="flex items-center gap-3 px-4 py-2.5 sm:px-5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium">{name}</p>
                    {summary && (
                      <p className="truncate font-mono text-[11px] text-muted-foreground">
                        {summary}
                      </p>
                    )}
                  </div>
                  {removing === index ? (
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        type="button"
                        variant="destructive"
                        size="xs"
                        onClick={() => {
                          setRemoving(null)
                          commit(
                            path,
                            rows.filter((_, i) => i !== index),
                          )
                        }}
                      >
                        Remove
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => setRemoving(null)}
                      >
                        Keep
                      </Button>
                    </div>
                  ) : (
                    <div className="flex shrink-0 items-center gap-0.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8 text-muted-foreground"
                        aria-label={`Edit ${section.item} ${name}`}
                        disabled={!editable}
                        onClick={() => setEditing(index)}
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8 text-muted-foreground"
                        aria-label={`Remove ${section.item} ${name}`}
                        disabled={!editable}
                        onClick={() => setRemoving(index)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        ) : (
          <p className="px-5 py-6 text-center text-xs text-muted-foreground">
            Nothing here yet. Add a {section.item} to start watching it.
          </p>
        )}
      </div>
      {editing !== null && (
        <EntryDialog
          section={section}
          rows={rows}
          index={editing}
          onClose={() => setEditing(null)}
        />
      )}
    </section>
  )
}
