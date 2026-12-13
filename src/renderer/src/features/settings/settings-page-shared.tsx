import { Children, createContext, isValidElement, useContext, useId, type ReactNode } from 'react'
import { cn } from '@renderer/lib/utils'
import { Switch } from '@renderer/components/ui/switch'
import type { AppIconComponent } from '@renderer/components/icons'

export const SettingsSearchContext = createContext('')
const SettingsSectionSearchContext = createContext(false)

/** Section titles can match every row in that section. */
export function SettingsSection({
  id,
  title,
  description,
  action,
  children,
}: {
  id?: string
  title: string
  description?: string
  action?: ReactNode
  children: ReactNode
}) {
  const query = useContext(SettingsSearchContext).trim().toLocaleLowerCase()
  const sectionMatches = !!query && `${title} ${description || ''}`.toLocaleLowerCase().includes(query)
  return (
    <SettingsSectionSearchContext.Provider value={sectionMatches}>
    <section id={id} className="settings-section scroll-mt-6">
      <div className="mb-2.5 flex flex-wrap items-end justify-between gap-3 px-0.5">
        <div className="min-w-0">
          <h3 className="text-[13px] font-semibold leading-5 tracking-[-0.01em] text-foreground">{title}</h3>
          {description && <p className="mt-0.5 max-w-2xl text-[12px] leading-[1.55] text-foreground-secondary/85">{description}</p>}
        </div>
        {action}
      </div>
      <div className="settings-section-rows settings-card">{children}</div>
    </section>
    </SettingsSectionSearchContext.Provider>
  )
}

function optionText(children: ReactNode): string {
  return Children.toArray(children).map(child => {
    if (typeof child === 'string' || typeof child === 'number') return String(child)
    return isValidElement<{ children?: ReactNode }>(child) ? optionText(child.props.children) : ''
  }).join(' ')
}

export function SettingRow({
  label,
  description,
  settingKey,
  badge,
  className,
  hoverSlot,
  children,
}: {
  label: string
  description?: string
  /** Underlying settings.json key, shown small for people who edit the file directly. */
  settingKey?: string
  /** Small trailing tag after the label (e.g. "pi ≥ 0.86"). */
  badge?: ReactNode
  className?: string
  /** `data-pi-slot` of the UI part this row changes; a page can highlight it on hover. */
  hoverSlot?: string | null
  children: ReactNode
}) {
  const query = useContext(SettingsSearchContext).trim().toLocaleLowerCase()
  const sectionMatches = useContext(SettingsSectionSearchContext)
  const labelId = useId()
  const matches = !query || sectionMatches || `${label} ${description || ''} ${settingKey || ''} ${optionText(children)}`.toLocaleLowerCase().includes(query)
  if (!matches) return null
  return (
    <div data-hover-slot={hoverSlot ?? undefined} className={cn('settings-row flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between', className)}>
      <div className="min-w-0 flex-1">
        <div id={labelId} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13.5px] font-medium leading-5 text-foreground">
          <span>{label}</span>
          {badge}
        </div>
        {description && <div className="mt-0.5 max-w-xl [overflow-wrap:anywhere] text-[12px] leading-[1.55] text-foreground-secondary">{description}</div>}
      </div>
      <div role="group" aria-labelledby={labelId} className="settings-row-control min-w-0 shrink-0 sm:ml-6">{children}</div>
    </div>
  )
}

/** One choice out of a few, as a joined segmented control (used instead of a short dropdown). */
export function Seg<T extends string>({
  value,
  options,
  onChange,
  label,
  disabled,
}: {
  value: T
  options: readonly { id: T; label: ReactNode; title?: string }[]
  onChange: (next: T) => void
  label?: string
  disabled?: boolean
}) {
  return (
    <div className="settings-seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" title={o.title} disabled={disabled} aria-pressed={o.id === value} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Toggle({ on, onChange, disabled }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return <Switch checked={on} onCheckedChange={onChange} disabled={disabled} />
}

/** Empty list / nothing-yet placeholder, the same dashed card on every settings page. */
export function SettingsEmpty({
  icon: Icon,
  title,
  hint,
  action,
  className,
}: {
  icon?: AppIconComponent
  title: string
  hint?: ReactNode
  action?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('settings-empty rounded-lg border border-dashed border-border/60 px-4 py-8 text-center', className)}>
      {Icon ? <Icon className="mx-auto h-5 w-5 text-muted-foreground/45" strokeWidth={1.5} aria-hidden /> : null}
      <p className={cn('text-[13px] font-medium text-foreground', Icon && 'mt-2')}>{title}</p>
      {hint ? <p className="mx-auto mt-1 max-w-xl text-[12px] leading-[1.55] text-muted-foreground/75">{hint}</p> : null}
      {action ? <div className="mt-3 flex justify-center gap-2">{action}</div> : null}
    </div>
  )
}
