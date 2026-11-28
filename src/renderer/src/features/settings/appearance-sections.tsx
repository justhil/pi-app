import { NumberInput } from '@renderer/components/ui/number-input'
import { useState, type DragEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, GripVertical, RotateCcw } from '@renderer/components/icons'
import { Switch } from '@renderer/components/ui/switch'
import { cn } from '@renderer/lib/utils'
import type { TimelineUserMessageStyle } from '@shared/timeline-settings'
import {
  COMPOSER_ACCESSORY_MODES,
  COMPOSER_BRANCH_MODES,
  COMPOSER_CONTEXT_POSITIONS,
  COMPOSER_CONTEXT_STYLES,
  COMPOSER_PRESETS,
  COMPOSER_TOOLBAR_ITEMS,
  COMPOSER_WORKTREE_MODES,
  DEFAULT_UI_CUSTOMIZATION,
  MID_TURN_PROSE_STYLES,
  SHELL_ACTIVITY_RAIL_STYLES,
  SHELL_CANVAS_HEADER_MODES,
  SHELL_RIGHT_TAB_STYLES,
  type ComposerToolbarItemId,
  type UiCustomization,
} from '@shared/ui-customization'
import { SettingRow, SettingsSection } from './settings-page-shared'
import { btnCompact } from './settings-controls'
import {
  SHELL_LAYOUT_PRESETS,
  SLOT_BY_TOOLBAR_ITEM,
  ToolbarItemIcon,
  isShellPresetActive,
  isToolbarItemHidden,
  reorderToolbarItems,
  toolbarItemModeSpec,
} from './workbench-customizer-controls'

type UiProps = { ui: UiCustomization; onUiChange: (patch: Partial<UiCustomization>) => void }

/** One choice out of a few, as a joined segmented control. */
export function Seg<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T
  options: readonly { id: T; label: ReactNode; title?: string }[]
  onChange: (next: T) => void
  label?: string
}) {
  return (
    <div className="settings-seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" title={o.title} aria-pressed={o.id === value} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** Slider with its value on the right; double-click resets. */
function Range({
  value,
  min,
  max,
  step,
  format,
  label,
  onChange,
  onReset,
}: {
  value: number
  min: number
  max: number
  step: number
  format: (n: number) => string
  label: string
  onChange: (n: number) => void
  onReset: () => void
}) {
  return (
    <div className="settings-range">
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onDoubleClick={onReset}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span>{format(value)}</span>
    </div>
  )
}

function SwitchRow({
  label,
  description,
  checked,
  onChange,
  slot,
  disabled,
}: {
  label: string
  description?: string
  checked: boolean
  onChange: (next: boolean) => void
  slot?: string
  disabled?: boolean
}) {
  return (
    <SettingRow label={label} description={description} hoverSlot={slot} className={cn(disabled && 'opacity-50')}>
      <Switch checked={checked} disabled={disabled} aria-label={label} onCheckedChange={onChange} />
    </SettingRow>
  )
}

const W = 'settings:appearance.workbench'

export function AppearanceLayoutSections({ ui, onUiChange }: UiProps) {
  const { t } = useTranslation()
  const activePreset = SHELL_LAYOUT_PRESETS.find((p) => isShellPresetActive(ui, p.patch))
  return (
    <>
      <SettingsSection
        title={t(`${W}.shellSectionTitle`)}
        description={t(`${W}.shellSectionDesc`)}
        action={
          <button type="button" className={btnCompact} onClick={() => onUiChange(SHELL_LAYOUT_PRESETS[0].patch)}>
            <RotateCcw className="h-3 w-3" />
            {t(`${W}.resetDefault`)}
          </button>
        }
      >
        <SettingRow
          label={t(`${W}.shellPresetsTitle`)}
          description={activePreset ? t(`${W}.shellPresets.${activePreset.id}Hint`) : t('settings:appearance.layoutCustom')}
        >
          <Seg
            label={t(`${W}.shellPresetsTitle`)}
            value={activePreset?.id ?? ('' as string)}
            onChange={(id) => {
              const p = SHELL_LAYOUT_PRESETS.find((x) => x.id === id)
              if (p) onUiChange(p.patch)
            }}
            options={SHELL_LAYOUT_PRESETS.map((p) => ({
              id: p.id as string,
              label: t(`${W}.shellPresets.${p.id}`),
              title: t(`${W}.shellPresets.${p.id}Hint`),
            }))}
          />
        </SettingRow>
      </SettingsSection>

      <SettingsSection title={t(`${W}.shellGroupChrome`)}>
        <SwitchRow
          slot="left-activity-rail"
          label={t(`${W}.shellActivityRailVisible`)}
          description={t(`${W}.shellActivityRailVisibleDesc`)}
          checked={ui.shellActivityRailVisible}
          onChange={(shellActivityRailVisible) => onUiChange({ shellActivityRailVisible })}
        />
        {ui.shellActivityRailVisible ? (
          <SettingRow label={t(`${W}.shellActivityRailStyleLabel`)} hoverSlot="left-activity-rail">
            <Seg
              value={ui.shellActivityRailStyle}
              onChange={(shellActivityRailStyle) => onUiChange({ shellActivityRailStyle })}
              options={SHELL_ACTIVITY_RAIL_STYLES.map((id) => ({ id, label: t(`${W}.shellActivityRailStyles.${id}`) }))}
            />
          </SettingRow>
        ) : null}
        <SwitchRow
          slot="shell-top-bar"
          label={t(`${W}.shellTopBarCompact`)}
          description={t(`${W}.shellTopBarCompactDesc`)}
          checked={ui.shellTopBarCompact}
          onChange={(shellTopBarCompact) => onUiChange({ shellTopBarCompact })}
        />
        <SwitchRow
          slot="shell-status-bar"
          label={t(`${W}.shellStatusBarVisible`)}
          description={t(`${W}.shellStatusBarVisibleDesc`)}
          checked={ui.shellStatusBarVisible}
          onChange={(shellStatusBarVisible) => onUiChange({ shellStatusBarVisible })}
        />
        {ui.shellStatusBarVisible ? (
          <SwitchRow
            slot="shell-status-bar"
            label={t(`${W}.shellStatusBarCompact`)}
            description={t(`${W}.shellStatusBarCompactDesc`)}
            checked={ui.shellStatusBarCompact}
            onChange={(shellStatusBarCompact) => onUiChange({ shellStatusBarCompact })}
          />
        ) : null}
        <SettingRow label={t(`${W}.shellCornerRadius`)}>
          <Range
            label={t(`${W}.shellCornerRadius`)}
            value={ui.shellCornerRadius}
            min={0}
            max={20}
            step={2}
            format={(n) => `${n}px`}
            onChange={(shellCornerRadius) => onUiChange({ shellCornerRadius })}
            onReset={() => onUiChange({ shellCornerRadius: DEFAULT_UI_CUSTOMIZATION.shellCornerRadius })}
          />
        </SettingRow>
        <SwitchRow
          label={t(`${W}.shellShowHairlines`)}
          description={t(`${W}.shellShowHairlinesDesc`)}
          checked={ui.shellShowHairlines}
          onChange={(shellShowHairlines) => onUiChange({ shellShowHairlines })}
        />
      </SettingsSection>

      <SettingsSection title={t(`${W}.shellGroupHeaderSidebar`)}>
        <SwitchRow
          slot="main-chat-header"
          label={t(`${W}.shellChatHeaderVisible`)}
          description={t(`${W}.shellChatHeaderVisibleDesc`)}
          checked={ui.shellChatHeaderVisible}
          onChange={(shellChatHeaderVisible) => onUiChange({ shellChatHeaderVisible })}
        />
        {ui.shellChatHeaderVisible ? (
          <>
            <SwitchRow
              slot="chat-header-title"
              label={t(`${W}.shellChatHeaderShowTitle`)}
              checked={ui.shellChatHeaderShowTitle}
              onChange={(shellChatHeaderShowTitle) => onUiChange({ shellChatHeaderShowTitle })}
            />
            <SwitchRow
              slot="chat-header-branch"
              label={t(`${W}.shellChatHeaderShowBranch`)}
              checked={ui.shellChatHeaderShowBranch}
              onChange={(shellChatHeaderShowBranch) => onUiChange({ shellChatHeaderShowBranch })}
            />
            <SwitchRow
              slot="header-diff-toggle"
              label={t(`${W}.shellChatHeaderShowDiff`)}
              checked={ui.shellChatHeaderShowDiff}
              onChange={(shellChatHeaderShowDiff) => onUiChange({ shellChatHeaderShowDiff })}
            />
          </>
        ) : null}
        <SwitchRow
          slot="sidebar-header"
          label={t(`${W}.shellSidebarShowBrand`)}
          description={t(`${W}.shellSidebarShowBrandDesc`)}
          checked={ui.shellSidebarShowBrand}
          onChange={(shellSidebarShowBrand) => onUiChange({ shellSidebarShowBrand })}
        />
        <SwitchRow
          slot="sidebar-new-chat"
          label={t(`${W}.shellSidebarShowNewChat`)}
          checked={ui.shellSidebarShowNewChat}
          onChange={(shellSidebarShowNewChat) => onUiChange({ shellSidebarShowNewChat })}
        />
      </SettingsSection>

      <SettingsSection title={t(`${W}.shellGroupRightPanels`)}>
        <SettingRow label={t(`${W}.shellRightTabStyleLabel`)} hoverSlot="right-dock-tabs">
          <Seg
            value={ui.shellRightTabStyle}
            onChange={(shellRightTabStyle) => onUiChange({ shellRightTabStyle })}
            options={SHELL_RIGHT_TAB_STYLES.map((id) => ({ id, label: t(`${W}.shellRightTabStyles.${id}`) }))}
          />
        </SettingRow>
        <SettingRow label={t(`${W}.shellCanvasHeaderLabel`)} hoverSlot="ai-canvas-tabs">
          <Seg
            value={ui.shellCanvasHeaderMode}
            onChange={(shellCanvasHeaderMode) => onUiChange({ shellCanvasHeaderMode })}
            options={SHELL_CANVAS_HEADER_MODES.map((id) => ({ id, label: t(`${W}.shellCanvasHeaderModes.${id}`) }))}
          />
        </SettingRow>
        <SwitchRow
          slot="right-dock-launchpad"
          label={t(`${W}.shellLaunchpadShowSearch`)}
          description={t(`${W}.shellLaunchpadShowSearchDesc`)}
          checked={ui.shellLaunchpadShowSearch}
          onChange={(shellLaunchpadShowSearch) => onUiChange({ shellLaunchpadShowSearch })}
        />
        <SwitchRow
          slot="right-dock-launchpad"
          label={t(`${W}.shellLaunchpadCompact`)}
          description={t(`${W}.shellLaunchpadCompactDesc`)}
          checked={ui.shellLaunchpadCompact}
          onChange={(shellLaunchpadCompact) => onUiChange({ shellLaunchpadCompact })}
        />
      </SettingsSection>
    </>
  )
}

function ToolbarOrder({ ui, onUiChange }: UiProps) {
  const { t } = useTranslation()
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  const [overIndex, setOverIndex] = useState<number | null>(null)
  const order = ui.composerToolbarOrder
  const move = (from: number, to: number) => {
    if (to < 0 || to >= order.length) return
    onUiChange({ composerToolbarOrder: reorderToolbarItems(order, from, to) })
  }
  const onDrop = (e: DragEvent<HTMLDivElement>, target: number) => {
    e.preventDefault()
    const src = dragIndex ?? Number(e.dataTransfer.getData('text/plain'))
    if (Number.isFinite(src) && src !== target) move(src, target)
    setDragIndex(null)
    setOverIndex(null)
  }
  const shortName = (id: ComposerToolbarItemId) =>
    t(`${W}.toolbarItems.${id}`).split('（')[0].split('(')[0].trim()

  return (
    <>
      {/* What the bar looks like with the current order and modes. */}
      <div aria-hidden className="flex min-h-[38px] items-center gap-1.5 text-[11px]">
        {order.map((id) =>
          id === 'spacer' ? (
            <div key="spacer" className="min-w-2 flex-1 border-b border-dotted border-border/70" />
          ) : isToolbarItemHidden(id, ui) ? null : (
            <span key={id} className="inline-flex items-center gap-1 rounded-md border border-border/65 bg-background px-1.5 py-0.5 text-foreground-secondary">
              <ToolbarItemIcon id={id} />
              {!(id === 'purge' && ui.composerPurgeMode === 'icon') ? <span className="max-w-[90px] truncate">{shortName(id)}</span> : null}
            </span>
          ),
        )}
      </div>
      {order.map((id, index) => {
        const spec = toolbarItemModeSpec(id, ui, t)
        const name = t(`${W}.toolbarItems.${id}`)
        return (
          <div
            key={id}
            data-toolbar-item={id}
            data-hover-slot={SLOT_BY_TOOLBAR_ITEM[id] ?? undefined}
            draggable
            onDragStart={(e) => {
              setDragIndex(index)
              e.dataTransfer.effectAllowed = 'move'
              e.dataTransfer.setData('text/plain', String(index))
            }}
            onDragOver={(e) => {
              e.preventDefault()
              if (overIndex !== index) setOverIndex(index)
            }}
            onDragLeave={() => setOverIndex((cur) => (cur === index ? null : cur))}
            onDrop={(e) => onDrop(e, index)}
            onDragEnd={() => {
              setDragIndex(null)
              setOverIndex(null)
            }}
            className={cn(
              'settings-row group/tb flex items-center gap-2.5',
              dragIndex === index && 'opacity-40',
              overIndex === index && dragIndex !== index && 'shadow-[inset_0_2px_0_var(--brand)]',
              spec && isToolbarItemHidden(id, ui) && 'text-foreground-secondary',
            )}
          >
            <GripVertical className="h-3.5 w-3.5 shrink-0 cursor-grab text-foreground-tertiary active:cursor-grabbing" />
            <ToolbarItemIcon id={id} />
            <span className={cn('min-w-0 flex-1 truncate text-[13px]', id === 'spacer' ? 'text-[var(--brand)]' : 'font-medium text-foreground')}>{name}</span>
            <span className="flex shrink-0 opacity-0 transition-opacity focus-within:opacity-100 group-hover/tb:opacity-100">
              <button
                type="button"
                disabled={index === 0}
                aria-label={`${t(`${W}.moveUp`)}: ${id}`}
                title={t(`${W}.moveUp`)}
                onClick={() => move(index, index - 1)}
                className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-25"
              >
                <ArrowUp className="h-3 w-3" />
              </button>
              <button
                type="button"
                disabled={index === order.length - 1}
                aria-label={`${t(`${W}.moveDown`)}: ${id}`}
                title={t(`${W}.moveDown`)}
                onClick={() => move(index, index + 1)}
                className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-25"
              >
                <ArrowDown className="h-3 w-3" />
              </button>
            </span>
            {spec ? (
              <Seg label={name} value={spec.value} options={spec.options} onChange={(v) => onUiChange(spec.patch(v))} />
            ) : null}
          </div>
        )
      })}
    </>
  )
}

export function AppearanceComposerSections({ ui, onUiChange }: UiProps) {
  const { t } = useTranslation()
  const isDefaultOrder = ui.composerToolbarOrder.join(',') === COMPOSER_TOOLBAR_ITEMS.join(',')
  const showContext = ui.composerContextPosition !== 'hidden'
  return (
    <>
      <SettingsSection title={t(`${W}.composerSectionTitle`)} description={t(`${W}.composerSectionDesc`)}>
        <SettingRow
          label={t(`${W}.composerPresetLabel`)}
          description={t(`${W}.composerPresets.${ui.composerPreset}Hint`)}
          hoverSlot="composer-shell"
        >
          <Seg
            value={ui.composerPreset}
            onChange={(composerPreset) => onUiChange({ composerPreset })}
            options={COMPOSER_PRESETS.map((id) => ({ id, label: t(`${W}.composerPresets.${id}`), title: t(`${W}.composerPresets.${id}Hint`) }))}
          />
        </SettingRow>
        <SettingRow label={t(`${W}.composerMaxHeight`)} hoverSlot="composer-input">
          <Range
            label={t(`${W}.composerMaxHeight`)}
            value={ui.composerMaxHeight}
            min={80}
            max={320}
            step={8}
            format={(n) => `${n}px`}
            onChange={(composerMaxHeight) => onUiChange({ composerMaxHeight })}
            onReset={() => onUiChange({ composerMaxHeight: DEFAULT_UI_CUSTOMIZATION.composerMaxHeight })}
          />
        </SettingRow>
        <SettingRow label={t(`${W}.composerAccessoryLabel`)} hoverSlot="composer-accessory">
          <Seg
            value={ui.composerAccessoryMode}
            onChange={(composerAccessoryMode) => onUiChange({ composerAccessoryMode })}
            options={COMPOSER_ACCESSORY_MODES.map((id) => ({ id, label: t(`${W}.composerAccessory.${id}`) }))}
          />
        </SettingRow>
        <SwitchRow
          slot="composer-voice-wrap"
          label={t(`${W}.composerVoiceLabel`)}
          description={t(`${W}.composerVoiceDesc`)}
          checked={ui.composerVoiceVisible}
          onChange={(composerVoiceVisible) => onUiChange({ composerVoiceVisible })}
        />
        <SwitchRow
          slot="composer-metrics"
          label={t(`${W}.composerTpsLabel`)}
          checked={ui.composerShowTps}
          onChange={(composerShowTps) => onUiChange({ composerShowTps })}
        />
      </SettingsSection>

      <SettingsSection
        title={t(`${W}.toolbarOrderTitle`)}
        description={t(`${W}.toolbarOrderHint`)}
        action={
          !isDefaultOrder ? (
            <button type="button" className={btnCompact} onClick={() => onUiChange({ composerToolbarOrder: [...COMPOSER_TOOLBAR_ITEMS] })}>
              <RotateCcw className="h-3 w-3" />
              {t(`${W}.resetToolbarOrder`)}
            </button>
          ) : undefined
        }
      >
        <ToolbarOrder ui={ui} onUiChange={onUiChange} />
      </SettingsSection>

      <SettingsSection title={t(`${W}.contextStripTitle`)} description={t(`${W}.contextStripDesc`)}>
        <SettingRow label={t(`${W}.contextPositionLabel`)} hoverSlot="composer-context-strip">
          <Seg
            value={ui.composerContextPosition}
            onChange={(composerContextPosition) => onUiChange({ composerContextPosition })}
            options={COMPOSER_CONTEXT_POSITIONS.map((id) => ({ id, label: t(`${W}.contextPositions.${id}`) }))}
          />
        </SettingRow>
        {showContext && ui.composerContextPosition !== 'statusbar' ? (
          <SettingRow label={t(`${W}.contextStyleLabel`)} hoverSlot="composer-context-strip">
            <Seg
              value={ui.composerContextStyle}
              onChange={(composerContextStyle) => onUiChange({ composerContextStyle })}
              options={COMPOSER_CONTEXT_STYLES.map((id) => ({ id, label: t(`${W}.contextStyles.${id}`) }))}
            />
          </SettingRow>
        ) : null}
        {showContext ? (
          <>
            <SettingRow label={t(`${W}.contextWorktreeLabel`)} hoverSlot="composer-worktree-btn">
              <Seg
                value={ui.composerWorktreeMode}
                onChange={(composerWorktreeMode) => onUiChange({ composerWorktreeMode })}
                options={COMPOSER_WORKTREE_MODES.map((id) => ({ id, label: t(`${W}.contextWorktreeModes.${id}`) }))}
              />
            </SettingRow>
            <SettingRow label={t(`${W}.contextBranchLabel`)} hoverSlot="composer-branch-btn">
              <Seg
                value={ui.composerBranchMode}
                onChange={(composerBranchMode) => onUiChange({ composerBranchMode })}
                options={COMPOSER_BRANCH_MODES.map((id) => ({ id, label: t(`${W}.contextBranchModes.${id}`) }))}
              />
            </SettingRow>
            <SwitchRow
              slot="composer-context-strip"
              label={t(`${W}.contextSwapLabel`)}
              checked={ui.composerContextSwapped}
              onChange={(composerContextSwapped) => onUiChange({ composerContextSwapped })}
            />
          </>
        ) : null}
      </SettingsSection>
    </>
  )
}

export function AppearanceTimelineSection({
  ui,
  onUiChange,
  userMessageStyle,
  onUserMessageStyleChange,
  visibleTurns,
  onVisibleTurnsChange,
  maxAutoExpandedTools,
  onMaxAutoExpandedToolsChange,
}: UiProps & {
  userMessageStyle: TimelineUserMessageStyle
  onUserMessageStyleChange: (style: TimelineUserMessageStyle) => void
  visibleTurns: number
  onVisibleTurnsChange: (n: number) => void
  maxAutoExpandedTools: number
  onMaxAutoExpandedToolsChange: (n: number) => void
}) {
  const { t } = useTranslation()
  const fullWidth = ui.chatColumnMax === 0
  const numberCls =
    'h-8 w-20 rounded-md border border-input bg-background px-2 text-right font-mono text-[12px] tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
  return (
    <SettingsSection title={t('settings:appearance.timeline')}>
      <SettingRow
        label={t('settings:appearance.timelineUserMessageStyle')}
        description={t('settings:appearance.timelineUserMessageStyleDesc')}
        hoverSlot="timeline-user-bubble"
      >
        <Seg
          value={userMessageStyle}
          onChange={onUserMessageStyleChange}
          options={[
            { id: 'bubble', label: t('settings:appearance.timelineUserMessageBubble') },
            { id: 'prompt-card', label: t('settings:appearance.timelineUserMessagePromptCard') },
          ]}
        />
      </SettingRow>
      <SettingRow label={t(`${W}.midProseTitle`)} description={t(`${W}.midProseDesc`)} hoverSlot="timeline-mid-prose">
        <Seg
          value={ui.midTurnProseStyle}
          onChange={(midTurnProseStyle) => onUiChange({ midTurnProseStyle })}
          options={MID_TURN_PROSE_STYLES.map((id) => ({ id, label: t(`${W}.midProse.${id}`) }))}
        />
      </SettingRow>
      <SettingRow label={t(`${W}.readingFontSize`)} hoverSlot="timeline-column">
        <Range
          label={t(`${W}.readingFontSize`)}
          value={ui.chatFontSize}
          min={12.5}
          max={17}
          step={0.5}
          format={(n) => `${n}px`}
          onChange={(chatFontSize) => onUiChange({ chatFontSize })}
          onReset={() => onUiChange({ chatFontSize: DEFAULT_UI_CUSTOMIZATION.chatFontSize })}
        />
      </SettingRow>
      <SettingRow label={t(`${W}.readingLineHeight`)} hoverSlot="timeline-column">
        <Range
          label={t(`${W}.readingLineHeight`)}
          value={ui.chatLineHeight}
          min={1.45}
          max={1.9}
          step={0.02}
          format={(n) => n.toFixed(2)}
          onChange={(chatLineHeight) => onUiChange({ chatLineHeight })}
          onReset={() => onUiChange({ chatLineHeight: DEFAULT_UI_CUSTOMIZATION.chatLineHeight })}
        />
      </SettingRow>
      <SettingRow label={t(`${W}.readingColumnWidth`)} hoverSlot="timeline-column">
        <div className="flex flex-wrap items-center justify-end gap-3">
          {!fullWidth ? (
            <Range
              label={t(`${W}.readingColumnWidth`)}
              value={ui.chatColumnMax}
              min={640}
              max={1280}
              step={20}
              format={(n) => `${n}px`}
              onChange={(chatColumnMax) => onUiChange({ chatColumnMax })}
              onReset={() => onUiChange({ chatColumnMax: DEFAULT_UI_CUSTOMIZATION.chatColumnMax })}
            />
          ) : null}
          <Seg
            value={fullWidth ? 'full' : 'limit'}
            onChange={(v) => onUiChange({ chatColumnMax: v === 'full' ? 0 : DEFAULT_UI_CUSTOMIZATION.chatColumnMax })}
            options={[
              { id: 'limit', label: t('settings:appearance.columnLimited') },
              { id: 'full', label: t(`${W}.fullWidth`) },
            ]}
          />
        </div>
      </SettingRow>
      <SettingRow label={t('settings:appearance.timelineVisibleTurns')} description={t('settings:appearance.timelineVisibleTurnsDesc')}>
        <NumberInput
          min={1}
          max={200}
          step={1}
          value={visibleTurns}
          aria-label={t('settings:appearance.timelineVisibleTurns')}
          onChange={(e) => {
            const n = Number(e.target.value)
            if (Number.isFinite(n)) onVisibleTurnsChange(n)
          }}
          className={numberCls}
        />
      </SettingRow>
      <SettingRow
        label={t('settings:appearance.timelineToolAutoExpandMax')}
        description={t('settings:appearance.timelineToolAutoExpandMaxDesc')}
      >
        <NumberInput
          min={0}
          max={50}
          step={1}
          value={maxAutoExpandedTools}
          aria-label={t('settings:appearance.timelineToolAutoExpandMax')}
          onChange={(e) => {
            const n = Number(e.target.value)
            if (Number.isFinite(n)) onMaxAutoExpandedToolsChange(n)
          }}
          className={numberCls}
        />
      </SettingRow>
    </SettingsSection>
  )
}
