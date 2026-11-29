export const CANVAS_EVENT_CHANNEL = 'ipc:canvas-event'

export type CanvasSurfaceKind =
  | 'device-stream'
  | 'delegation-tree'
  | 'ui-block'
  | 'html'
  | 'diagram'
  | 'markdown'
  | 'image'
  | 'media'
  | 'board'

export type CanvasMediaKind = 'audio' | 'video' | 'image'

export interface CanvasMediaMarker {
  id: string
  timeSec: number
  endSec?: number
  label: string
  color?: string
}

export interface CanvasMediaItem {
  id: string
  mediaKind?: CanvasMediaKind
  filePath?: string
  src?: string
  title?: string
  caption?: string
  poster?: string
  startSec?: number
  endSec?: number
  loop?: boolean
  muted?: boolean
  markers?: CanvasMediaMarker[]
  trustScope?: 'user' | 'ai'
}

export interface CanvasMediaPayload {
  mode?: 'single' | 'board'
  /** Shorthand single-item fields (normalized into `items[0]` when `items` is omitted). */
  mediaKind?: CanvasMediaKind
  filePath?: string
  src?: string
  title?: string
  caption?: string
  markers?: CanvasMediaMarker[]
  trustScope?: 'user' | 'ai'
  items?: CanvasMediaItem[]
}

export type CanvasBoardNodeType = 'audio' | 'video' | 'image' | 'note' | 'group'
export type CanvasBoardEdgeSide = 'auto' | 'top' | 'right' | 'bottom' | 'left'
export type CanvasBoardTone = 'neutral' | 'blue' | 'emerald' | 'amber' | 'rose' | 'violet'
export type CanvasBoardLayout = 'free' | 'row' | 'column' | 'grid' | 'storyboard'

export interface CanvasBoardPlace {
  relativeTo: string
  side: 'right' | 'bottom' | 'left' | 'top' | 'inside'
  gap?: number
}

export interface CanvasBoardNode {
  id: string
  type: CanvasBoardNodeType
  x?: number
  y?: number
  w?: number
  h?: number
  zIndex?: number
  groupId?: string
  place?: CanvasBoardPlace
  title?: string
  caption?: string
  tone?: CanvasBoardTone
  locked?: boolean
  /** Path-referenced local media (never copied). */
  filePath?: string
  src?: string
  trustScope?: 'user' | 'ai'
  /** For `image` nodes */
  alt?: string
  fit?: 'contain' | 'cover'
  /** For `audio` / `video` nodes */
  poster?: string
  startSec?: number
  endSec?: number
  loop?: boolean
  muted?: boolean
  markers?: CanvasMediaMarker[]
  /** For `note` nodes */
  markdown?: string
  noteStyle?: 'card' | 'sticky' | 'label'
}

export interface CanvasBoardEdge {
  id: string
  from: string
  to: string
  fromSide?: CanvasBoardEdgeSide
  toSide?: CanvasBoardEdgeSide
  label?: string
  style?: 'solid' | 'dashed'
  arrow?: 'end' | 'both' | 'none'
  tone?: CanvasBoardTone
}

export interface CanvasBoardPayload {
  layout?: CanvasBoardLayout
  columns?: number
  gap?: number
  nodes: CanvasBoardNode[]
  edges?: CanvasBoardEdge[]
  focusNodeId?: string
  focusNonce?: number
}

export interface CanvasNodeRuntimeMeta {
  status: 'loading' | 'ready' | 'missing' | 'error'
  error?: string
  absPath?: string
  mimeType?: string
  sizeBytes?: number
  durationSec?: number
  currentTimeSec?: number
  playing?: boolean
  naturalWidth?: number
  naturalHeight?: number
}

export interface CanvasBoardViewportState {
  panX: number
  panY: number
  zoom: number
  stageWidth: number
  stageHeight: number
}

export interface CanvasBoardOverlap {
  a: string
  b: string
  overlapPx2: number
}

export interface CanvasBoardSpatialReport {
  layout: CanvasBoardLayout
  nodeCount: number
  edgeCount: number
  bounds: { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number } | null
  viewport: CanvasBoardViewportState | null
  overlaps: CanvasBoardOverlap[]
  relations: string[]
  outOfViewportNodeIds: string[]
  brokenMediaNodeIds: string[]
  selectedNodeIds: string[]
  activePlayingNodeId: string | null
  nodes: Array<{
    id: string
    type: CanvasBoardNodeType
    title?: string
    caption?: string
    groupId?: string
    x: number
    y: number
    w: number
    h: number
    center: { x: number; y: number }
    filePath?: string
    markers?: CanvasMediaMarker[]
    runtime?: CanvasNodeRuntimeMeta
  }>
  edges: Array<{
    id: string
    from: string
    to: string
    label?: string
  }>
}

export interface CanvasOverlayMarker {
  id: string
  kind: 'tap' | 'box' | 'label'
  /** Normalized 0..1 coordinates relative to surface width/height, or pixel coords when unit === 'px'. */
  x: number
  y: number
  w?: number
  h?: number
  unit?: 'ratio' | 'px'
  label?: string
  color?: string
  at?: number
}

export type CanvasDeviceStreamMode = 'adb-screencap' | 'mjpeg' | 'ws-frames' | 'manual' | 'screencap'

export interface CanvasDevicePayload {
  deviceName: string
  serial: string
  platform: 'android' | 'ios' | 'desktop'
  resolution: { width: number; height: number }
  orientation?: 'portrait' | 'landscape'
  streamMode: CanvasDeviceStreamMode
  streamUrl?: string
  frameDataUrl?: string
  autoStream?: boolean
  intervalMs?: number
  controlMode?: 'control' | 'annotate'
  fps?: number
  battery?: number
  activeApp?: string
  status: 'connected' | 'connecting' | 'paused' | 'disconnected' | 'error'
  error?: string
  interactive?: boolean
  markers?: CanvasOverlayMarker[]
  lastAction?: string
}

export type CanvasDelegationNodeState = 'pending' | 'running' | 'completed' | 'failed' | 'detached' | 'unknown'

export interface CanvasDelegationNode {
  id: string
  parentId?: string | null
  agent: string
  role?: string
  kind?: 'session' | 'batch' | 'chain-step' | 'agent'
  stepIndex?: number
  task: string
  state: CanvasDelegationNodeState
  toolCount?: number
  tokens?: number
  durationMs?: number
  startedAt?: number
  activeTool?: string
  model?: string
  outputPreview?: string
  sessionFile?: string
  error?: string
}

export interface CanvasDelegationPayload {
  source: 'live' | 'snapshot'
  title?: string
  summary?: string
  nodes?: CanvasDelegationNode[]
}

export interface CanvasUiBlockPayload {
  component: string
  props: Record<string, unknown>
  /** Optional full raw pi-ui JSON envelope (enables Live Panel state/computed/children inside Canvas). */
  raw?: string
  caption?: string
}

export interface CanvasHtmlPayload {
  /** 'html' (default) or 'react' (JSX/TSX + Tailwind offline compilation). Auto-detected when omitted. */
  mode?: 'html' | 'react'
  html?: string
  /** Alias for `html` when presenting JSX/TSX React components. */
  code?: string
  css?: string
  /** Optional multi-file virtual modules for React prototypes (e.g. { './Card.tsx': '...' }). */
  files?: Record<string, string>
  /** Compile real Tailwind CSS utilities offline for HTML & React prototypes (default true). */
  tailwind?: boolean
  title?: string
  filePath?: string
  watch?: boolean
  viewport?: 'auto' | 'mobile' | 'tablet' | 'desktop'
  allowScripts?: boolean
}

export interface CanvasDiagramPayload {
  format: 'mermaid' | 'svg'
  code?: string
  filePath?: string
  watch?: boolean
  caption?: string
}

export interface CanvasMarkdownPayload {
  markdown?: string
  filePath?: string
  watch?: boolean
}

export interface CanvasImageItem {
  id?: string
  src?: string
  filePath?: string
  label?: string
  caption?: string
}

export interface CanvasImagePayload {
  mode?: 'single' | 'compare' | 'gallery'
  src?: string
  filePath?: string
  alt?: string
  caption?: string
  watch?: boolean
  compareSrc?: string
  compareFilePath?: string
  leftLabel?: string
  rightLabel?: string
  images?: CanvasImageItem[]
}

export type CanvasSurfacePayload =
  | CanvasDevicePayload
  | CanvasDelegationPayload
  | CanvasUiBlockPayload
  | CanvasHtmlPayload
  | CanvasDiagramPayload
  | CanvasMarkdownPayload
  | CanvasImagePayload
  | CanvasMediaPayload
  | CanvasBoardPayload

export interface CanvasSurface {
  id: string
  title: string
  subtitle?: string
  kind: CanvasSurfaceKind
  payload: CanvasSurfacePayload
  source: 'ai' | 'user'
  pinned?: boolean
  sessionFile?: string | null
  badge?: string
  createdAt: number
  updatedAt: number
  interactionState?: Record<string, unknown>
}

export interface AdbDeviceInfo {
  serial: string
  state: string
  model?: string
  product?: string
  device?: string
  transportId?: string
  resolution?: { width: number; height: number }
  battery?: number
  activeApp?: string
}

export interface CanvasToolCallEvent {
  type: 'canvas-tool-call'
  callId: string
  tool: string
  args: Record<string, unknown>
  sessionFile?: string | null
  cwd?: string | null
}

export interface CanvasAdbFrameEvent {
  type: 'canvas-adb-frame'
  serial: string
  frameDataUrl: string
  width?: number
  height?: number
  fps?: number
  at: number
}

export interface CanvasAdbStatusEvent {
  type: 'canvas-adb-status'
  serial: string
  status: 'connected' | 'connecting' | 'paused' | 'disconnected' | 'error'
  error?: string
  device?: Partial<AdbDeviceInfo>
}

export interface CanvasFileChangedEvent {
  type: 'canvas-file-changed'
  watchId: string
  filePath: string
  content?: string
  dataUrl?: string
  mtimeMs?: number
  error?: string
}

export type CanvasEvent =
  | CanvasToolCallEvent
  | CanvasAdbFrameEvent
  | CanvasAdbStatusEvent
  | CanvasFileChangedEvent
