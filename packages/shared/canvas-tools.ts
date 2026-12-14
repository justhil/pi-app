export const CANVAS_NAMESPACE = {
  name: 'canvas',
  description: 'Present and annotate session boards in pi Desktop.',
}

export interface CanvasToolDef {
  name: string
  label: string
  description: string
  parameters: Record<string, unknown>
}

const ids = { type: 'array', items: { type: 'string' } }
const objects = { type: 'array', items: { type: 'object' } }

export const CANVAS_TOOL_DEFS: readonly CanvasToolDef[] = [
  {
    name: 'canvas_present',
    label: 'Present on Canvas',
    description: 'Present one result. Reuse its id for a new retained version, another id for independent work. Omit placement. Local files use filePath, never base64.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Stable session id, e.g. housing' },
        title: { type: 'string' },
        subtitle: { type: 'string' },
        kind: {
          type: 'string',
          enum: ['board', 'html', 'markdown', 'diagram', 'ui-block', 'image', 'media', 'device-stream', 'delegation-tree'],
        },
        payload: {
          type: 'object',
          description: 'Single card: {filePath}, {markdown}, {diagramFormat:"mermaid"|"svg",code}, {html} or {mode:"react",code}, etc. Board: {nodes:[{id,type,title?,markdown?,filePath?,...}],edges?}. Types: note,image,audio,video,diagram,html,ui-block,device-stream,delegation-tree,group. Local review board: {reviewFile:"design.pi-review"} or {reviewFiles:[...]} (workspace-relative, 12 views/192 MiB total), or {reviewWindow:"app"|"blender"} for manual Windows selection. Reviews are session-only, excluded from read/update/close.',
        },
        focus: { type: 'boolean', description: 'Request display (default true).' },
        pin: { type: 'boolean', description: 'Share across sessions (default false).' },
      },
      required: ['id', 'title', 'kind', 'payload'],
    },
  },
  {
    name: 'canvas_update',
    label: 'Update Canvas Board',
    description: 'Patch the current ordinary board by id. Upserts merge by item id. Omit coordinates for automatic placement. Preserve user edits and ink.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        title: { type: 'string' },
        subtitle: { type: 'string' },
        payloadPatch: { type: 'object', description: 'Board fields or primary shorthand card.' },
        mergeMode: { type: 'string', enum: ['shallow', 'deep'] },
        upsertNodes: { ...objects, description: 'Cards. Optional place:{relativeTo,side,gap?} or x,y,w,h.' },
        removeNodeIds: ids,
        upsertEdges: { ...objects, description: '{id,from,to,label?}' },
        removeEdgeIds: ids,
        upsertStrokes: { ...objects, description: '{id,tool,color,size,author:"ai",layer:"grading",points:[[x,y,pressure?]]}' },
        removeStrokeIds: ids,
        clearAuthorStrokes: { type: 'string', enum: ['ai', 'user', 'all'] },
        background: { type: 'object', description: '{pattern?,tone?}' },
        autoLayout: { type: 'string', enum: ['row', 'column', 'grid', 'storyboard'] },
        focusNodeId: { type: 'string', description: 'Card id or "fit".' },
        expandedNodeId: { type: ['string', 'null'], description: 'Card id or null to collapse.' },
        appendMarkers: objects,
        clearMarkers: { type: 'boolean' },
        focus: { type: 'boolean' },
      },
      required: ['id'],
    },
  },
  {
    name: 'canvas_read',
    label: 'Read Canvas State',
    description: 'Without id: list open ordinary boards. With id: geometry, overlaps, inkRegions, selection and media. Use view=guide for advanced fields only (no board read).',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        view: { type: 'string', enum: ['summary', 'detail', 'guide'] },
        cursor: { type: 'string', description: 'nextCursor from the list.' },
        limit: { type: 'integer', minimum: 1, maximum: 32 },
        includeScreenshot: { type: 'boolean', description: 'Explicit visual inspection of target or active board.' },
        allSessions: { type: 'boolean' },
      },
    },
  },
  {
    name: 'canvas_close',
    label: 'Close Canvas Tab',
    description: 'Close one tab or all unpinned tabs in this session. Recoverable.',
    parameters: { type: 'object', properties: { id: { type: 'string' }, all: { type: 'boolean' } } },
  },
]

export const CANVAS_TOOL_NAMES: readonly string[] = CANVAS_TOOL_DEFS.map(d => d.name)
