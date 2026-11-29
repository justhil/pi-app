export const CANVAS_NAMESPACE = {
  name: 'canvas',
  description:
    'pi Desktop right-side AI Canvas: project spatial multimodal boards (audio/video/image/note/group + edges with zero-copy path streaming), native media players, ui-blocks, delegation trees, ADB screens, diagrams, markdown, and offline HTML/React sandboxes',
}

export interface CanvasToolDef {
  name: string
  label: string
  description: string
  parameters: Record<string, unknown>
}

export const CANVAS_TOOL_DEFS: readonly CanvasToolDef[] = [
  {
    name: 'canvas_present',
    label: 'Present on Canvas',
    description:
      'Project or replace an interactive surface on the pi Desktop right-side AI Canvas (board, media, ui-block, delegation-tree, device-stream, image, html, diagram, or markdown). Local audio/video/image files are referenced strictly by filePath (zero copy) with native streaming playback.',
    parameters: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Stable kebab-case identifier for this surface (reusing an id updates it in place).',
        },
        title: {
          type: 'string',
          description: 'Short tab title shown in the Canvas header.',
        },
        subtitle: {
          type: 'string',
          description: 'Optional concise status or source caption.',
        },
        kind: {
          type: 'string',
          enum: ['board', 'media', 'ui-block', 'delegation-tree', 'device-stream', 'image', 'html', 'diagram', 'markdown'],
          description: 'Surface renderer type. Use "board" for spatial multi-item AI outputs (audio+video+image+note+group+edges), "media" for a single audio/video player.',
        },
        payload: {
          type: 'object',
          description:
            'Kind-specific payload: board {layout?:"free"|"row"|"column"|"grid"|"storyboard", columns?, gap?, nodes:[{id, type:"audio"|"video"|"image"|"note"|"group", x?, y?, w?, h?, groupId?, place?:{relativeTo, side:"right"|"bottom"|"left"|"top"|"inside", gap?}, title?, caption?, tone?, filePath?, src?, markdown?, markers?:[{id, timeSec, endSec?, label}]}], edges?:[{id, from, to, fromSide?, toSide?, label?, style?:"solid"|"dashed", arrow?:"end"|"both"|"none", tone?}]}; media {mode?:"single"|"board", filePath?, mediaKind?:"audio"|"video"|"image", title?, caption?, markers?, items?:[...]}; ui-block {component, props, raw?}; delegation-tree {source:"live"|"snapshot", nodes?}; device-stream {...}; image {mode?, src?, filePath?, compareFilePath?, images?, watch?}; html {mode?:"html"|"react", html?, code?, css?, files?, tailwind?, filePath?, watch?, viewport?}; diagram {format:"mermaid"|"svg", code?, filePath?, watch?}; markdown {markdown?, filePath?, watch?}.',
        },
        focus: {
          type: 'boolean',
          description: 'Bring this surface to focus and reveal the Canvas stage in the active session (default true).',
        },
        pin: {
          type: 'boolean',
          description: 'Keep this surface visible across session switches (useful for live device screens or reference boards).',
        },
      },
      required: ['id', 'title', 'kind', 'payload'],
    },
  },
  {
    name: 'canvas_update',
    label: 'Update Canvas Surface',
    description:
      'Incrementally patch an existing Canvas surface without recreating it. On "board" surfaces, supports upsertNodes (with optional relative `place`), removeNodeIds, upsertEdges, removeEdgeIds, autoLayout, and focusNodeId.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Surface id to update.' },
        title: { type: 'string' },
        subtitle: { type: 'string' },
        payloadPatch: {
          type: 'object',
          description: 'Patch applied onto the surface payload.',
        },
        mergeMode: {
          type: 'string',
          enum: ['shallow', 'deep'],
          description: 'Merge strategy for payloadPatch (default shallow; use deep for nested props).',
        },
        upsertNodes: {
          type: 'array',
          description: 'For board surfaces: insert or merge nodes by id; supports `place: { relativeTo, side, gap? }` for automatic non-overlapping placement.',
        },
        removeNodeIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'For board surfaces: remove node ids and any attached edges.',
        },
        upsertEdges: {
          type: 'array',
          description: 'For board surfaces: insert or update directed connector edges by id.',
        },
        removeEdgeIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'For board surfaces: remove edge ids.',
        },
        autoLayout: {
          type: 'string',
          enum: ['row', 'column', 'grid', 'storyboard'],
          description: 'For board surfaces: deterministically re-pack nodes cleanly with zero overlap.',
        },
        focusNodeId: {
          type: 'string',
          description: 'For board surfaces: smoothly pan/zoom viewport to frame this node id (or "fit" to fit all nodes).',
        },
        appendMarkers: {
          type: 'array',
          description: 'For device-stream surfaces: upsert overlay markers by id without resending all markers.',
        },
        clearMarkers: {
          type: 'boolean',
          description: 'For device-stream surfaces: clear existing markers before applying patch/appendMarkers.',
        },
        focus: { type: 'boolean' },
      },
      required: ['id'],
    },
  },
  {
    name: 'canvas_read',
    label: 'Read Canvas State',
    description:
      'Inspect open surfaces in the current session. For "board" surfaces, returns exact node coordinates (x,y,w,h), edges, pairwise overlap collisions, relative spatial relations, media duration/resolution/playback state, cue markers, and user selection; set includeScreenshot:true to visually inspect the rendered canvas.',
    parameters: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Optional surface id; omit to list surfaces visible in the current session.',
        },
        includeScreenshot: {
          type: 'boolean',
          description: 'When true, capture a compressed screenshot of the target (or active) visible surface and return it as an image for visual verification.',
        },
        allSessions: {
          type: 'boolean',
          description: 'Include surfaces belonging to other sessions (default false).',
        },
      },
    },
  },
  {
    name: 'canvas_close',
    label: 'Close Canvas Surface',
    description: 'Close one surface by id, or clear all non-pinned surfaces in the current session when all is true.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Surface id to remove.' },
        all: { type: 'boolean', description: 'Remove all non-pinned surfaces in the current session.' },
      },
    },
  },
] as const

export const CANVAS_TOOL_NAMES: readonly string[] = CANVAS_TOOL_DEFS.map((d) => d.name)
