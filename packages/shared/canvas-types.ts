import { sessionFilesEqual } from './session-file-key.ts'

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

export type CanvasBoardNodeType =
  | 'review-view'
  | 'audio'
  | 'video'
  | 'image'
  | 'note'
  | 'diagram'
  | 'html'
  | 'ui-block'
  | 'device-stream'
  | 'delegation-tree'
  | 'group'
export type CanvasBoardEdgeSide = 'auto' | 'top' | 'right' | 'bottom' | 'left'
export type CanvasBoardTone = 'neutral' | 'blue' | 'emerald' | 'amber' | 'rose' | 'violet'
export type CanvasBoardLayout = 'free' | 'row' | 'column' | 'grid' | 'storyboard'

/** Background pattern & paper surface for spatial boards (default: 'dots' + 'default' theme). */
export type CanvasBoardBackgroundPattern = 'dots' | 'grid' | 'ruled' | 'isometric' | 'blank'
export type CanvasBoardPaperTone = 'default' | 'paper' | 'slate' | 'blueprint'

export interface CanvasBoardBackground {
  pattern?: CanvasBoardBackgroundPattern
  tone?: CanvasBoardPaperTone
}

export type CanvasBoardPagePreset = 'a4-portrait' | 'a4-landscape' | 'tablet-16x10' | 'tablet-4x3' | 'free'

export interface CanvasBoardPageFrame {
  id: string
  index: number
  title?: string
  preset?: CanvasBoardPagePreset
  x: number
  y: number
  w: number
  h: number
  /** Persistent board asset path (e.g. `.pi-canvas/assets/...` for PDF page or exam photo). */
  backgroundFilePath?: string
  linkedState?: 'missing' | 'unverified' | 'changed'
  /** Smart dark-mode paper inversion (inverts white paper/black ink while preserving color diagrams). */
  invertInDark?: boolean
}

/** Compact sampled point: [worldX, worldY, pressure(0..1), tiltX?, tiltY?]. */
export type CanvasInkPoint =
  | [number, number, number]
  | [number, number, number, number, number]

export type CanvasInkTool = 'pen' | 'highlighter' | 'line' | 'arrow' | 'rect' | 'ellipse'
export type CanvasInkBrush = 'gel' | 'fountain' | 'speed' | 'taper' | 'fineliner' | 'dashed' | 'laser'
export type CanvasInkAuthor = 'user' | 'ai'
export type CanvasInkLayer = 'ink' | 'grading'

export interface CanvasInkStroke {
  id: string
  tool: CanvasInkTool
  /** Orthogonal brush physics/style preset (defaults to 'gel' for pen; 'dashed' works on shapes too). */
  brush?: CanvasInkBrush
  /** Stroke color (CSS color or 'ink' meaning adaptive foreground). */
  color: string
  /** Base stroke diameter in world px. */
  size: number
  /** Opacity 0..1 (highlighter defaults ~0.35 with multiply blend). */
  opacity?: number
  /** Author attribution so user ink and AI grading can be toggled/cleared independently. */
  author?: CanvasInkAuthor
  layer?: CanvasInkLayer
  /** True when captured from real stylus pressure (skip velocity pressure simulation). */
  hasRealPressure?: boolean
  /** True when committed as a pre-fitted or straight polyline (skip corner low-pass smoothing). */
  straight?: boolean
  /** True when drawn with Raw Native Input mode (bypass all curve smoothing and spline resampling). */
  rawInput?: boolean
  /** World-space points: for pen/highlighter freehand polyline; for shapes [start, end]. */
  points: CanvasInkPoint[]
  /** Cached bounding box in world coordinates for fast hit-testing and AI spatial reporting. */
  bbox?: { minX: number; minY: number; maxX: number; maxY: number }
  createdAt?: number
}

export interface CanvasInkRegionSummary {
  id: string
  author: CanvasInkAuthor
  strokeCount: number
  bounds: { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number }
  nearNodeIds: string[]
}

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
  /** Local-only status when viewing a retained link that can no longer be verified. */
  linkedState?: 'missing' | 'unverified' | 'changed'
  src?: string
  trustScope?: 'user' | 'ai'
  /** For `image` nodes (supports single image and before/after compare slider) */
  alt?: string
  fit?: 'contain' | 'cover'
  imageMode?: 'single' | 'compare'
  compareSrc?: string
  compareFilePath?: string
  leftLabel?: string
  rightLabel?: string
  watch?: boolean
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
  /** For `diagram` nodes (Mermaid or SVG rendered directly on the spatial board) */
  diagramFormat?: 'mermaid' | 'svg'
  code?: string
  /** Local read-only snapshot. Never embed resource bytes or file names here. */
  review?: import('./canvas-review').ReviewRef
  reviewPose?: import('./canvas-review').ReviewPose
  /** For `html` nodes (offline HTML or React JSX/TSX + Tailwind interactive prototype card) */
  htmlPayload?: CanvasHtmlPayload
  /** For `ui-block` nodes (declarative widget / chart card) */
  uiBlockPayload?: CanvasUiBlockPayload
  /** For `device-stream` nodes (live Android ADB screen card) */
  devicePayload?: CanvasDevicePayload
  /** For `delegation-tree` nodes (live subagent topology card) */
  delegationPayload?: CanvasDelegationPayload
  /** Card-attached vector ink strokes in normalized 0..1000 card coordinates (preserved across expand/collapse & card drag). */
  strokes?: CanvasInkStroke[]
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
  /** Private even after deleting the last viewport: previous revisions still exist in replay/history. */
  localReview?: boolean
  layout?: CanvasBoardLayout
  columns?: number
  gap?: number
  nodes: CanvasBoardNode[]
  edges?: CanvasBoardEdge[]
  /** World-space vector ink strokes & shapes (user handwriting + AI grading annotations). */
  strokes?: CanvasInkStroke[]
  /** Optional structured page frames for paginated problem solving, exam sheets, and multi-page PDF imports. */
  pages?: CanvasBoardPageFrame[]
  /** When true, hides AI grading annotations (`layer === 'grading' || author === 'ai'`) for clean problem redo. */
  hideGradingLayer?: boolean
  /** Manual background pattern / paper surface preset (defaults to existing dot grid). */
  background?: CanvasBoardBackground
  /** Linked visible `.canvas.json` file path on disk (auto-saved & watched). */
  filePath?: string
  /** Optional node id currently expanded to fill the board viewport (`null` = free spatial board view). */
  expandedNodeId?: string | null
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
  strokeCount?: number
  userStrokeCount?: number
  aiStrokeCount?: number
  canvasFilePath?: string
  bounds: { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number } | null
  viewport: CanvasBoardViewportState | null
  overlaps: CanvasBoardOverlap[]
  relations: string[]
  outOfViewportNodeIds: string[]
  brokenMediaNodeIds: string[]
  selectedNodeIds: string[]
  activePlayingNodeId: string | null
  inkRegions?: CanvasInkRegionSummary[]
  pages?: CanvasBoardPageFrame[]
  hideGradingLayer?: boolean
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

/** Desktop-only confirmation stamp. Never written into the board document or remote wire data. */
export interface CanvasHubRevision {
  epoch: string
  instance: number
  seq: number
  state: 'saving' | 'saved' | 'error'
}

export interface CanvasSurface {
  hub?: CanvasHubRevision
  /** Local catalog identity, never part of a shared board document or a remote patch. */
  library?: {
    itemId: string
    version: number
    workspaceRoot?: string | null
    previousBoardId?: string
    /** Present only on a delivery requested by a local refresh action. */
    refresh?: boolean
  }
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

export function isLocalReviewSurface(surface?: Partial<Pick<CanvasSurface, 'kind' | 'payload'>> | null): boolean {
  if (surface?.kind !== 'board') return false
  const board = surface.payload as CanvasBoardPayload | undefined
  return !!board?.localReview || !!board?.nodes?.some(n => n.type === 'review-view')
}

/** Pinning and "all sessions" do not widen access to a local review. */
export function isSurfaceVisibleInSession(
  surface: Pick<CanvasSurface, 'pinned' | 'sessionFile'> & Partial<Pick<CanvasSurface, 'kind' | 'payload'>>,
  sessionFile: string | null | undefined,
  showAllSessions = false,
): boolean {
  if ((showAllSessions || surface.pinned) && !isLocalReviewSurface(surface)) return true
  if (!surface.sessionFile) return !sessionFile
  return sessionFilesEqual(surface.sessionFile, sessionFile)
}

/** Desktop clears only what it displays. Agents and remote peers can clear shared boards only. */
export const CANVAS_CLEAR_SCOPES = ['session', 'visible', 'shared'] as const
export type CanvasClearScope = typeof CANVAS_CLEAR_SCOPES[number]
export function canClearSurface(surface: CanvasSurface, sessionFile: string | null | undefined, scope: CanvasClearScope): boolean {
  if (surface.pinned || (scope === 'shared' && isLocalReviewSurface(surface))) return false
  return isSurfaceVisibleInSession(surface, sessionFile, scope === 'visible' || sessionFile === undefined)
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

/** Serialized on-disk `.canvas.json` document format (human-readable, Git-friendly, AI-readable). */
export interface CanvasBoardDocumentV1 {
  version: 1
  id: string
  title: string
  subtitle?: string
  updatedAt: number
  payload: CanvasBoardPayload
}

export interface CanvasPopoutStateEvent {
  type: 'canvas-popout-state'
  open: boolean
  alwaysOnTop: boolean
}

export interface CanvasPopoutSyncEvent {
  type: 'canvas-popout-sync'
  source: 'main' | 'popout'
  view?: import('./canvas-library').CanvasWindowView
  /** Omitted on metadata-only updates during a streaming turn. */
  surfaces?: CanvasSurface[]
  activeSurfaceId?: string | null
  showAllSessions: boolean
  workspaceRoot?: string | null
  sessionFile?: string | null
  aiRunState?: {
    running: boolean
    lastReplyPreview?: string
    updatedAt?: number
  }
}

export interface CanvasQuoteLocation {
  review?: import('./canvas-review').ReviewLocation
  surfaceId: string
  title: string
  region?: { minX: number; minY: number; maxX: number; maxY: number }
  nodeIds?: string[]
  strokeIds?: string[]
  expandedNodeId?: string
  updatedAt: number
}

export interface CanvasPopoutSubmitPromptEvent {
  location?: CanvasQuoteLocation
  workspaceRoot?: string | null
  sessionFile?: string | null
  type: 'canvas-popout-submit-prompt'
  text: string
  imageBase64?: string
  imageMimeType?: 'image/png' | 'image/jpeg' | 'image/webp'
  imageName?: string
  sendImmediately: boolean
}

export interface CanvasPopoutAbortRunEvent {
  type: 'canvas-popout-abort-run'
}

export type CanvasPatchActor = 'ai' | 'desktop' | 'popout' | 'mobile'

export interface CanvasPatchOp {
  opId?: string
  actor?: CanvasPatchActor
  title?: string
  subtitle?: string
  pinned?: boolean
  upsertNodes?: CanvasBoardNode[]
  removeNodeIds?: string[]
  upsertEdges?: CanvasBoardEdge[]
  removeEdgeIds?: string[]
  upsertStrokes?: CanvasInkStroke[]
  removeStrokeIds?: string[]
  clearAuthorStrokes?: 'ai' | 'user' | 'all'
  replaceStrokes?: CanvasInkStroke[]
  upsertPages?: CanvasBoardPageFrame[]
  removePageIds?: string[]
  background?: CanvasBoardBackground
  hideGradingLayer?: boolean
  filePath?: string
  expandedNodeId?: string | null
  autoLayout?: Exclude<CanvasBoardLayout, 'free'>
  focusNodeId?: string
  payloadPatch?: Record<string, unknown>
  mergeMode?: 'shallow' | 'deep'
  appendMarkers?: CanvasOverlayMarker[]
  clearMarkers?: boolean
  focus?: boolean
}

export interface CanvasSequencedPatch {
  seq: number
  boardId: string
  updatedAt: number
  patch: CanvasPatchOp
}

export interface CanvasEphemeralStrokeFrame {
  boardId: string
  actorId: string
  strokeId: string
  tool: CanvasInkTool
  brush?: CanvasInkBrush
  color: string
  size: number
  opacity?: number
  author?: CanvasInkAuthor
  layer?: CanvasInkLayer
  straight?: boolean
  points: CanvasInkPoint[]
  ended?: boolean
  at: number
}

export interface CanvasHubStateSyncEvent {
  type: 'canvas-hub-state'
  epoch: string
  seq: number
  surfaces: CanvasSurface[]
  activeSurfaceId: string | null
  activePeersByBoard?: Record<string, number>
}

export interface CanvasHubSaveEvent extends CanvasHubRevision {
  type: 'canvas-hub-save'
  boardId: string
  filePath?: string
}

/** Authoritative single append. Other operations always include the full surface. */
export interface CanvasHubInkEvent extends CanvasHubRevision {
  type: 'canvas-hub-ink'
  boardId: string
  baseSeq: number
  opId: string
  stroke: CanvasInkStroke
  updatedAt: number
  activePeerCount: number
  filePath?: string
}

export interface CanvasHubPatchBroadcastEvent {
  /** Present only when the committed stroke prefix is unchanged by identity. */
  appendBase?: number
  type: 'canvas-hub-patch'
  epoch: string
  seq: number
  boardId: string
  patch: CanvasPatchOp
  surface: CanvasSurface
  activePeerCount: number
}

export interface CanvasHubSurfaceRemovedEvent {
  type: 'canvas-hub-removed'
  epoch: string
  seq: number
  removedIds: string[]
  activeSurfaceId: string | null
}

export interface CanvasHubEphemeralEvent {
  type: 'canvas-hub-ephemeral'
  frame: CanvasEphemeralStrokeFrame
}

export interface CanvasHubCaptureRequestEvent {
  type: 'canvas-hub-capture-request'
  requestId: string
  boardId: string
  sessionFile?: string | null
}

/** One-shot notification for a visible local card. Never a board field or a remote event. */
export interface CanvasWindowOffer {
  type: 'canvas-window-offer'
  boardId: string
  nodeId: string
  source: string
  id: string
}

export type CanvasEvent =
  | { type: 'canvas-library-changed'; generation: number; sessionFile?: string | null }
  | { type: 'canvas-prepare-transition'; requestId: string; boardIds: string[]; recall?: boolean }
  | { type: 'canvas-transition-finished'; requestId: string }
  | CanvasWindowOffer
  | CanvasToolCallEvent
  | CanvasAdbFrameEvent
  | CanvasAdbStatusEvent
  | CanvasFileChangedEvent
  | CanvasPopoutStateEvent
  | CanvasPopoutSyncEvent
  | CanvasPopoutSubmitPromptEvent
  | CanvasPopoutAbortRunEvent
  | CanvasHubStateSyncEvent
  | { type: 'canvas-hub-presence'; activePeersByBoard: Record<string, number> }
  | CanvasHubPatchBroadcastEvent
  | CanvasHubSaveEvent
  | CanvasHubInkEvent
  | CanvasHubSurfaceRemovedEvent
  | CanvasHubEphemeralEvent
  | CanvasHubCaptureRequestEvent
