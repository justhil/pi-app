export const CANVAS_NAMESPACE = {
  name: 'canvas',
  description:
    'pi Desktop unified AI Spatial Canvas: each Canvas tab is a persistent 2D spatial board (.canvas.json) with pressure handwriting/grading layers and expandable cards (notes/markdown, images & before/after compare, zero-copy audio/video, Mermaid/SVG diagrams, offline HTML/React+Tailwind prototypes, ui-blocks, live ADB phone screens, and subagent delegation trees)',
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
      'Create a new spatial Canvas tab (or replace an existing tab with the same `id`). Every Canvas tab is a unified 2D spatial board persisted as `.canvas.json` where users can pan/zoom, write with pressure-sensitive pen/highlighter, lasso-select to ask AI, and expand any card `[⤢]` to fill the stage. Prefer `kind: "board"` to arrange one or more cards (`note`, `image`, `audio`, `video`, `diagram`, `html`, `ui-block`, `device-stream`, `delegation-tree`, `group`), connectors (`edges`), and vector strokes (`strokes`). Passing a single-artifact shorthand `kind` (`"html"`, `"markdown"`, `"diagram"`, `"ui-block"`, `"image"`, `"media"`, `"device-stream"`, `"delegation-tree"`) automatically opens a new spatial board tab with that artifact centered as a spacious primary card on the free board. Local audio/video/image files MUST be referenced by `filePath` (zero-copy streaming, never base64).',
    parameters: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description:
            'Stable kebab-case identifier for this Canvas tab (reusing an existing id updates that tab; use a new id to open an additional Canvas tab).',
        },
        title: {
          type: 'string',
          description: 'Short tab title shown in the Canvas switcher.',
        },
        subtitle: {
          type: 'string',
          description: 'Optional concise status or source caption.',
        },
        kind: {
          type: 'string',
          enum: [
            'board',
            'html',
            'markdown',
            'diagram',
            'ui-block',
            'image',
            'media',
            'device-stream',
            'delegation-tree',
          ],
          description:
            'Prefer "board" for spatial boards (exam sheets, multi-card comparisons, architecture + notes, industrial concept sketches). Single-item shorthands ("html", "markdown", "diagram", "ui-block", "image", "media", "device-stream", "delegation-tree") automatically create a new board tab containing a centered spacious card.',
        },
        payload: {
          type: 'object',
          description:
            'Payload for the board or shorthand card: board {layout?:"free"|"row"|"column"|"grid"|"storyboard", columns?, gap?, background?:{pattern?:"dots"|"grid"|"ruled"|"isometric"|"blank", tone?:"default"|"paper"|"slate"|"blueprint"}, expandedNodeId?:string|null, nodes:[{id, type:"note"|"image"|"audio"|"video"|"diagram"|"html"|"ui-block"|"device-stream"|"delegation-tree"|"group", x?, y?, w?, h?, groupId?, place?:{relativeTo, side:"right"|"bottom"|"left"|"top"|"inside", gap?}, title?, caption?, tone?:"neutral"|"blue"|"emerald"|"amber"|"rose"|"violet", filePath?, src?, imageMode?:"single"|"compare", compareSrc?, compareFilePath?, leftLabel?, rightLabel?, markdown?, diagramFormat?:"mermaid"|"svg", code?, htmlPayload?:{mode?:"html"|"react", html?, code?, css?, files?, tailwind?, filePath?, watch?, viewport?}, uiBlockPayload?:{component, props, raw?}, devicePayload?:{...}, delegationPayload?:{source:"live"|"snapshot", nodes?}, markers?:[{id, timeSec, endSec?, label}]}], edges?:[{id, from, to, fromSide?, toSide?, label?, style?:"solid"|"dashed", arrow?:"end"|"both"|"none", tone?}], strokes?:[{id, tool:"pen"|"highlighter"|"line"|"arrow"|"rect"|"ellipse", color, size, opacity?, author?:"ai"|"user", layer?:"grading"|"ink", points:[[x,y,pressure?]]}]}; shorthand payloads (html / markdown / diagram / ui-block / image / media / device-stream / delegation-tree) accept their respective fields directly.',
        },
        focus: {
          type: 'boolean',
          description: 'Bring this Canvas tab to focus and reveal the Canvas panel in the active session (default true).',
        },
        pin: {
          type: 'boolean',
          description: 'Keep this Canvas tab visible across session switches (default false).',
        },
      },
      required: ['id', 'title', 'kind', 'payload'],
    },
  },
  {
    name: 'canvas_update',
    label: 'Update Canvas Board',
    description:
      'Incrementally patch an existing Canvas board tab without recreating it: add/move/update/remove cards (`upsertNodes` with optional relative `place: { relativeTo, side, gap? }`, `removeNodeIds`), connectors (`upsertEdges`, `removeEdgeIds`), AI grading or drawing strokes (`upsertStrokes`, `removeStrokeIds`, `clearAuthorStrokes`), paper `background`, `autoLayout`, `focusNodeId`, or `expandedNodeId` (pass a node id to expand full-stage, or null to return to free board). For single-card shorthand tabs, `payloadPatch`, `appendMarkers`, and `clearMarkers` automatically forward onto the primary card.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Canvas tab id to update.' },
        title: { type: 'string' },
        subtitle: { type: 'string' },
        payloadPatch: {
          type: 'object',
          description:
            'Shallow or deep patch applied to the board payload (or automatically forwarded to the primary card payload when updating a single-card shorthand tab).',
        },
        mergeMode: {
          type: 'string',
          enum: ['shallow', 'deep'],
          description: 'Merge strategy for payloadPatch (default shallow; use deep for nested props).',
        },
        upsertNodes: {
          type: 'array',
          description:
            'Insert or merge board cards by id (`type`: "note"|"image"|"audio"|"video"|"diagram"|"html"|"ui-block"|"device-stream"|"delegation-tree"|"group"). Supports `place: { relativeTo, side, gap? }` for clean non-overlapping placement (e.g. placing AI grading feedback next to a question card while avoiding user `inkRegions`).',
        },
        removeNodeIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Remove card ids and any attached edges.',
        },
        upsertEdges: {
          type: 'array',
          description: 'Insert or update directed connector edges by id.',
        },
        removeEdgeIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Remove connector edge ids.',
        },
        upsertStrokes: {
          type: 'array',
          description:
            'Add or update world-space vector ink/grading strokes (e.g. red checkmarks, circles, arrows with `author: "ai"`, `layer: "grading"`).',
        },
        removeStrokeIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Remove stroke ids.',
        },
        clearAuthorStrokes: {
          type: 'string',
          enum: ['ai', 'user', 'all'],
          description: 'Clear strokes authored by "ai" (e.g. replace previous grading), "user", or "all".',
        },
        background: {
          type: 'object',
          description:
            'Switch board background `{ pattern?: "dots"|"grid"|"ruled"|"isometric"|"blank", tone?: "default"|"paper"|"slate"|"blueprint" }`.',
        },
        autoLayout: {
          type: 'string',
          enum: ['row', 'column', 'grid', 'storyboard'],
          description: 'Deterministically re-pack cards cleanly with zero overlap.',
        },
        focusNodeId: {
          type: 'string',
          description: 'Smoothly pan/zoom viewport to frame this card id (or "fit" to fit all cards and ink).',
        },
        expandedNodeId: {
          type: ['string', 'null'],
          description: 'Expand a specific card id to fill the Canvas viewport, or pass `null` to collapse back to the free board.',
        },
        appendMarkers: {
          type: 'array',
          description: 'For device-stream cards: upsert normalized overlay markers by id.',
        },
        clearMarkers: {
          type: 'boolean',
          description: 'For device-stream cards: clear existing overlay markers.',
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
      'Inspect open Canvas board tabs in the current session. Returns exact card coordinates `(x,y,w,h)`, `expandedNodeId`, edges, pairwise overlap alerts, spatial relations, `inkRegions` occupied by user handwriting (plus per-card annotation counts), media runtime state & cue markers, and user selection; set `includeScreenshot: true` to capture a crisp PNG of the rendered Canvas (cards + handwriting) for visual grading or design review.',
    parameters: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Optional Canvas tab id; omit to list all tabs visible in the current session.',
        },
        includeScreenshot: {
          type: 'boolean',
          description:
            'When true, capture a crisp PNG screenshot of the target (or active) visible Canvas and return it as an image.',
        },
        allSessions: {
          type: 'boolean',
          description: 'Include Canvas tabs belonging to other sessions (default false).',
        },
      },
    },
  },
  {
    name: 'canvas_close',
    label: 'Close Canvas Tab',
    description: 'Close one Canvas tab by id, or clear all non-pinned Canvas tabs in the current session when `all: true`.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Canvas tab id to remove.' },
        all: { type: 'boolean', description: 'Remove all non-pinned Canvas tabs in the current session.' },
      },
    },
  },
] as const

export const CANVAS_TOOL_NAMES: readonly string[] = CANVAS_TOOL_DEFS.map((d) => d.name)
