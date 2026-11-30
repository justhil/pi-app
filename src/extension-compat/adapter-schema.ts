// adapter.json schema types & loader (兼容层 v2 — 见 doc/adapter-layer-plan.md)
// 声明式适配器：一个 JSON 描述插件的匹配、配置页、工具卡、交互 UI 长相。

import type { TodoStatus } from '@shared/todo-list'

export type AdapterTier = 'native' | 'partial' | 'headless' | 'none'

export type FieldType = 'text' | 'secret' | 'select' | 'number' | 'boolean'

export interface AdapterI18nLocale {
  displayName?: string
  description?: string
  /** What to do after installing before it works (sign-in, API key, setup command). */
  setup?: string
  note?: string
  fieldLabels?: Record<string, string>
  fieldDescriptions?: Record<string, string>
  actionLabels?: Record<string, string>
  sidePanel?: { label?: string; description?: string }
  statusBar?: { title?: string }
}

export interface SectionI18nLocale {
  title?: string
}

export interface ConfigField {
  key: string
  type: FieldType
  label?: string
  description?: string
  default?: unknown
  options?: string[] // for select (static)
  /** Dynamic options for select: fetch from an endpoint using ${field} templating (env-aware view values). */
  optionsFrom?: {
    url: string
    headers?: Record<string, string>
    itemsPath: string // JSONPath into response, e.g. "data" → array of strings or {id}
    valueFrom?: string // if items are objects, which key is the value (default "id")
    labelFrom?: string // if items are objects, which key is the label (default same as value)
    timeoutMs?: number
  }
  readOnly?: boolean
}

export interface DerivedRow {
  label: string
  available?: string // template: "${apiKeySet}"
  detail?: string // template: "openai:${apiKeySet ? 'on' : 'off'}"
}

export interface ConfigSection {
  title?: string
  fields?: ConfigField[]
  derived?: DerivedRow[] // statusGrid
  i18n?: Record<string, SectionI18nLocale>
}

export type ActionType = 'httpCheck' | 'openPath' | 'reload'

export interface AdapterAction {
  id: string
  type: ActionType
  label?: string
  method?: string // httpCheck
  url?: string // template
  headers?: Record<string, string> // template values
  body?: unknown
  timeoutMs?: number
  report?: { countPath?: string; label?: string }
}

export interface AdapterConfig {
  configFile?: string // shared-file path; omitted => app-local
  fileKeyMap?: Record<string, string> // form key -> file key
  envOverride?: Record<string, string> // form key -> env var name (read priority)
  /** Form keys stored in app-local configStore instead of the shared file (desktop-only UI toggles). */
  localKeys?: string[]
  /** When set, the entire config value (or a named field) reads/writes ~/.pi/agent/settings.json under this key.
   *  Used for pi flag-backed adapter settings (e.g. fff-mode). */
  piSettingsKey?: string
  /** Top-level keys written into the shared file on every save (e.g. a format `version`). */
  fileConstants?: Record<string, unknown>
  sections?: ConfigSection[]
  actions?: AdapterAction[]
  note?: string
  /** Hint for a specialized renderer (e.g. skills-manager / mcp-diagnostics) instead of generic sections. */
  customRenderer?: string
  i18n?: Record<string, { note?: string }>
}

export type ToolCardTemplate = 'default' | 'list' | 'media' | 'tree' | 'kv' | 'hashline'

export interface ToolCardDef {
  template?: ToolCardTemplate
  /** 输出协议（如 hashline-v1），由 extension-compat/renderer 解释，不绑定包名 */
  protocol?: string
  statusField?: string // JSONPath into tool_execution_update, e.g. "$.output.text"
  icon?: string // lucide icon name
  fields?: Record<string, string> // template field -> JSONPath
  /** Derive live child session files when a tree tool only publishes run/index metadata. */
  childSession?: {
    layout: 'parent-session-run-directory'
    runIdPath: string
    resultIndexPath?: string
    progressIndexPath?: string
    childDirectoryPrefix?: string
    fileName?: string
  }
}

export interface InteractDefaults {
  title?: string
  question?: string
  options?: string[]
  cancelLabel?: string
  allowFeedback?: boolean
  timeoutSeconds?: number
}

export interface InteractDef {
  trigger: { tool?: string; argsMatch?: Record<string, unknown> }
  schema: 'questions' | 'clarify' | 'review'
  /** Map dialog field → tool-arg JSONPath (e.g. "image": "$.image"). */
  fields?: Record<string, string>
  /** Default UI strings/options for review/clarify dialogs when tool args omit them. */
  defaults?: InteractDefaults
}

export type StatusBarProtocol = 'background-jobs-v1' | 'status-pill-v1'

export interface AdapterStatusBarClickAction {
  type: 'none' | 'slash' | 'open-panel' | 'config-page'
  command?: string
  panelId?: string
}

export interface AdapterStatusBarLogFileRule {
  /** Exact parent directory name (single path segment, no slashes or '..'). */
  dirName: string
  /** Regular expression matching allowed log file names inside dirName. */
  filePattern: string
}

export interface AdapterStatusBarDef {
  protocol: StatusBarProtocol
  /** ctx.ui.setStatus(key, text) keys claimed by this adapter. */
  statusKeys?: string[]
  /** Tool names whose toolResult.details feed background-jobs-v1. */
  tools?: string[]
  /** custom_message customType names indicating background job settlement. */
  exitMessageTypes?: string[]
  /** Extension tool names invoked by the desktop host for live inspect/kill actions. */
  actions?: {
    inspectTool?: string
    killTool?: string
  }
  /** Read-only disk log boundary for background-jobs-v1 tail/terminal streaming. */
  logFile?: AdapterStatusBarLogFileRule
  /** Optional field mappings for background-jobs-v1 payloads. */
  fields?: Partial<
    Record<
      | 'id'
      | 'command'
      | 'cwd'
      | 'status'
      | 'exitCode'
      | 'createdAt'
      | 'updatedAt'
      | 'outputPath'
      | 'lineCount'
      | 'tail'
      | 'timeoutSeconds'
      | 'error',
      string
    >
  >
  icon?: string
  title?: string
  clickAction?: AdapterStatusBarClickAction
}

export interface AdapterSlash {
  [command: string]: 'notify' | 'config-page' | 'execute' | 'open-panel'
}

/** 声明右栏 Tab：设置页自动出现开关；slash open-panel 可打开。 */
export interface AdapterWidgetDef {
  keys?: string[]
  tools?: string[]
  placement: 'aboveComposer'
  protocol: 'todo-list-v1'
  icon?: string
  title?: string
  fields?: {
    items?: string
    id?: string
    text?: string
    status?: string
    done?: string
    priority?: string
  }
  /** Read a widget that only renders text lines (TUI factory / string list) as todo rows. */
  textLines?: AdapterWidgetTextLines
}

export interface AdapterWidgetTextLines {
  /** Regexes; a line matching one (after `strip`) is not a todo — headings, "+N more". */
  skip?: string[]
  /** Regex removed from the start of every line, e.g. tree branches "├─ ". */
  strip?: string
  /** Leading marker → status (e.g. "✓": "completed"); the marker is dropped from the text. */
  status?: Record<string, TodoStatus>
  /** Regex matched at the line start whose first group is the todo id; dropped from the text. */
  id?: string
}

export interface AdapterSidePanel {
  /** main/side-panel-registry.ts 中的状态提供者 */
  stateProvider?: string
  source?: { type: 'json'; path: string; itemsPath?: string; fields?: Record<string, string> }
  /** 渲染器键：workspace-tasks、generic-json 等（见 side-panel-registry） */
  panelComponent: string
  /** Tab / prefs 键；默认 adapter:{id} */
  panelId?: string
  label?: string
  description?: string
  /** lucide 图标名 */
  icon?: string
  defaultEnabled?: boolean
}

export interface AdapterMatch {
  names?: string[]
  tools?: string[]
  commands?: string[]
}

export interface AdapterInstallDef {
  /** Pi package install spec (`npm:<pkg>` or `git:<repo>`). */
  source: string
  /** Optional package homepage or repository URL. */
  homepage?: string
}

export interface AdapterJson {
  $schema?: string
  schemaVersion?: 1
  kind?: 'plugin' | 'desktop'
  id: string
  displayName?: string
  description?: string
  /** Shown on install cards: what the user must do before the plugin works. */
  setup?: string
  match: AdapterMatch
  tier: AdapterTier
  config?: AdapterConfig
  /** Verified Pi CLI install source (`pi install <source>`); omitted adapters stay hidden from one-click install. */
  install?: AdapterInstallDef
  toolCard?: ToolCardDef
  interact?: InteractDef
  slash?: AdapterSlash
  /** open-panel commands that open a core panel (e.g. `{ "/context": "context" }`) instead of the adapter's own. */
  slashPanels?: Record<string, string>
  widget?: AdapterWidgetDef
  statusBar?: AdapterStatusBarDef
  sidePanel?: AdapterSidePanel
  /** 不依赖 npm 安装即可生效（如 trellis 靠项目 .trellis/ 目录） */
  alwaysVisible?: boolean
  i18n?: Record<string, AdapterI18nLocale>
}

export interface AdapterLoadError {
  adapterId: string
  source: 'builtin' | 'override' | 'probe'
  message: string
}

export interface AdapterCatalog {
  revision?: string
  scope?: string
  adapters: AdapterJson[]
  errors: AdapterLoadError[]
  sources: Record<string, 'builtin' | 'override' | 'probe'>
}

// ── i18n resolver (renderer-safe, no fs deps) ──

export interface ResolvedAdapterText {
  displayName?: string
  description?: string
  setup?: string
  note?: string
  sections: Array<{ title?: string; fields: ConfigField[] }>
  actions: Array<{ id: string; label?: string }>
  sidePanel: { label?: string; description?: string }
  statusBar: { title?: string }
}

export function resolveAdapterText(a: AdapterJson, language: string): ResolvedAdapterText {
  const lang = language.slice(0, 2).toLowerCase()
  const exact = a.i18n?.[language]
  const base = a.i18n?.[lang]
  const enFallback = lang !== 'zh' ? a.i18n?.en : undefined
  return {
    displayName: exact?.displayName ?? base?.displayName ?? enFallback?.displayName ?? a.displayName,
    description: exact?.description ?? base?.description ?? enFallback?.description ?? a.description,
    setup: exact?.setup ?? base?.setup ?? enFallback?.setup ?? a.setup,
    note:
      a.config?.i18n?.[language]?.note ??
      a.config?.i18n?.[lang]?.note ??
      exact?.note ??
      base?.note ??
      (lang !== 'zh' ? (a.config?.i18n?.en?.note ?? enFallback?.note) : undefined) ??
      a.config?.note,
    sections: (a.config?.sections ?? []).map((s) => ({
      title:
        s.i18n?.[language]?.title ??
        s.i18n?.[lang]?.title ??
        (lang !== 'zh' ? s.i18n?.en?.title : undefined) ??
        s.title,
      fields: (s.fields ?? []).map((f) => ({
        ...f,
        label: exact?.fieldLabels?.[f.key] ?? base?.fieldLabels?.[f.key] ?? enFallback?.fieldLabels?.[f.key] ?? f.label,
        description:
          exact?.fieldDescriptions?.[f.key] ??
          base?.fieldDescriptions?.[f.key] ??
          enFallback?.fieldDescriptions?.[f.key] ??
          f.description,
      })),
    })),
    actions: (a.config?.actions ?? []).map((act) => ({
      id: act.id,
      label: exact?.actionLabels?.[act.id] ?? base?.actionLabels?.[act.id] ?? enFallback?.actionLabels?.[act.id] ?? act.label,
    })),
    sidePanel: {
      label: exact?.sidePanel?.label ?? base?.sidePanel?.label ?? enFallback?.sidePanel?.label ?? a.sidePanel?.label,
      description:
        exact?.sidePanel?.description ??
        base?.sidePanel?.description ??
        enFallback?.sidePanel?.description ??
        a.sidePanel?.description,
    },
    statusBar: {
      title:
        exact?.statusBar?.title ??
        base?.statusBar?.title ??
        enFallback?.statusBar?.title ??
        a.statusBar?.title,
    },
  }
}
