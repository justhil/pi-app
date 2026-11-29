// browser_* agent tools: the single definition of names, descriptions and parameters.
// The worker registers them from here; Main validates incoming calls against the same schemas.
// Names and parameters follow Playwright MCP so models trained on it need no new vocabulary.

export type JsonSchema = {
  type?: 'object' | 'string' | 'number' | 'integer' | 'boolean' | 'array'
  description?: string
  properties?: Record<string, JsonSchema>
  required?: string[]
  additionalProperties?: boolean
  items?: JsonSchema
  enum?: readonly (string | number)[]
  minimum?: number
  maximum?: number
  maxLength?: number
  minItems?: number
  maxItems?: number
}

export interface BrowserToolDef {
  name: string
  label: string
  description: string
  parameters: JsonSchema
}

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})

// Target syntax (refs and locators) is explained once in the capability prompt, not per tool.
const target: JsonSchema = { type: 'string', maxLength: 2000, description: 'Ref (e12) or locator' }
const str = (maxLength: number, description?: string): JsonSchema => ({ type: 'string', maxLength, ...(description ? { description } : {}) })

export const BROWSER_TOOL_DEFS: readonly BrowserToolDef[] = [
  {
    name: 'browser_navigate',
    label: 'Browser navigate',
    description: 'Open an http(s) URL in the current tab, or pass "back", "forward", or "reload".',
    parameters: obj({ url: str(8192) }, ['url']),
  },
  {
    name: 'browser_snapshot',
    label: 'Browser snapshot',
    description:
      'Page snapshot (YAML); [ref=eN] marks elements for other tools. Repeated lists fold to "… N more"; target reads one region in full; index reads tab N; allTabs reads all open tabs at once.',
    parameters: obj({
      target,
      query: str(500, 'Only lines matching this text or /regex/i, with their ancestors'),
      mode: { type: 'string', enum: ['aria', 'text'], description: 'text: readable text, controls inline with refs' },
      index: { type: 'integer', minimum: 0, maximum: 99, description: '0-based tab index to read' },
      allTabs: { type: 'boolean', description: 'Read all open tabs in this conversation at once' },
      probeHover: { type: 'boolean' },
      depth: { type: 'integer', minimum: 1, maximum: 50 },
      saveTo: str(120, 'File name: write the whole page (no folding or cut) to a file and return its path'),
    }),
  },
  {
    name: 'browser_click',
    label: 'Browser click',
    description: 'Click an element with real mouse input, or x/y pixels of the last screenshot.',
    parameters: obj({
      target,
      x: { type: 'number' },
      y: { type: 'number' },
      doubleClick: { type: 'boolean' },
      button: { type: 'string', enum: ['left', 'right', 'middle'] },
      modifiers: { type: 'array', maxItems: 4, items: { type: 'string', enum: ['Alt', 'Control', 'ControlOrMeta', 'Meta', 'Shift'] } },
    }),
  },
  {
    name: 'browser_hover',
    label: 'Browser hover',
    description: 'Move the mouse over an element.',
    parameters: obj({ target }, ['target']),
  },
  {
    name: 'browser_drag',
    label: 'Browser drag',
    description: 'Drag one element onto another.',
    parameters: obj({ startTarget: target, endTarget: target }, ['startTarget', 'endTarget']),
  },
  {
    name: 'browser_type',
    label: 'Browser type',
    description: 'Type into a text field or rich editor. Replaces its content unless slowly=true (appends key by key). submit presses Enter after.',
    parameters: obj({ target, text: str(20000), submit: { type: 'boolean' }, slowly: { type: 'boolean' } }, ['target', 'text']),
  },
  {
    name: 'browser_fill_form',
    label: 'Browser fill form',
    description: 'Fill several fields at once. checkbox/radio take "true"/"false"; combobox takes the option label.',
    parameters: obj(
      {
        fields: {
          type: 'array',
          minItems: 1,
          maxItems: 30,
          items: obj(
            {
              target,
              name: str(200, 'Field name shown to the user.'),
              type: { type: 'string', enum: ['textbox', 'checkbox', 'radio', 'combobox', 'slider'] },
              value: str(20000),
            },
            ['target', 'type', 'value'],
          ),
        },
      },
      ['fields'],
    ),
  },
  {
    name: 'browser_select_option',
    label: 'Browser select',
    description: 'Choose options in a <select> by value or label.',
    parameters: obj({ target, values: { type: 'array', minItems: 1, maxItems: 50, items: str(500) } }, ['target', 'values']),
  },
  {
    name: 'browser_press_key',
    label: 'Browser press key',
    description: 'Press a key or chord on the focused element, e.g. Enter, ArrowDown, Control+A.',
    parameters: obj({ key: str(40) }, ['key']),
  },
  {
    name: 'browser_mouse_wheel',
    label: 'Browser scroll',
    description: 'Scroll with the mouse wheel (positive deltaY = down), over target if given.',
    parameters: obj({ deltaY: { type: 'number', minimum: -20000, maximum: 20000 }, deltaX: { type: 'number', minimum: -20000, maximum: 20000 }, target }, ['deltaY']),
  },
  {
    name: 'browser_file_upload',
    label: 'Browser upload',
    description: 'Set files on a file input without opening a file dialog, or drop them on a drop zone (mode "drop"). Paths must be inside the workspace.',
    parameters: obj({ target, paths: { type: 'array', minItems: 1, maxItems: 10, items: str(4096) }, mode: { type: 'string', enum: ['input', 'drop'] } }, ['target', 'paths']),
  },
  {
    name: 'browser_take_screenshot',
    label: 'Browser screenshot',
    description: 'PNG of the viewport, one element (target) or the whole page (fullPage), for what a snapshot cannot show.',
    parameters: obj({
      target,
      fullPage: { type: 'boolean' },
      scope: { type: 'string', enum: ['current', 'follow'], description: 'follow: load lazy content first' },
    }),
  },
  {
    name: 'browser_emulate',
    label: 'Browser emulate device',
    description: 'Make the page look like a phone or tablet (viewport, touch, user agent), or "off" to restore.',
    parameters: obj({ device: { type: 'string', enum: ['iphone-14', 'pixel-7', 'ipad', 'desktop', 'off'] } }, ['device']),
  },
  {
    name: 'browser_tabs',
    label: 'Browser tabs',
    description: 'List, open or close tabs, or switch to another tab (select). Other tools act on the selected tab. My Chrome: borrow / return a user tab.',
    parameters: obj({ action: { type: 'string', enum: ['list', 'new', 'close', 'select', 'borrow', 'return'] }, index: { type: 'integer', minimum: 0, maximum: 99 }, url: str(8192) }, ['action']),
  },
  {
    name: 'browser_wait_for',
    label: 'Browser wait',
    description: 'Wait for text to appear, text to disappear, or a number of seconds (max 30).',
    parameters: obj({ text: str(500), textGone: str(500), time: { type: 'number', minimum: 0, maximum: 30 } }),
  },
  {
    name: 'browser_devtools',
    label: 'Browser devtools',
    description:
      'Debug the page: show "console" (errors and warnings), "requests" (recent, numbered #41), or "request" with id for its headers and response body. onlyFailed narrows console/requests to errors.',
    parameters: obj({ show: { type: 'string', enum: ['console', 'requests', 'request'] }, id: { type: 'integer', minimum: 1 }, onlyFailed: { type: 'boolean' } }, ['show']),
  },
  {
    name: 'browser_evaluate',
    label: 'Browser evaluate',
    description:
      'Run a JS function in the page. Default world "isolated": DOM only. world "main": the page\'s own JS too (app state, framework components via piComponent(el)). With target, the element is its argument. Returns JSON.',
    parameters: obj(
      {
        function: str(20000, 'e.g. "(el) => el.textContent"'),
        target,
        world: { type: 'string', enum: ['isolated', 'main'] },
        watch: { type: 'boolean', description: 'The function changes the page: report Changes like an action does.' },
        saveTo: str(120, 'File name: write a large result to a file and return only its path.'),
      },
      ['function'],
    ),
  },
  {
    name: 'browser_handle_dialog',
    label: 'Browser dialog',
    description: 'Accept or dismiss an alert/confirm/prompt that blocks the page.',
    parameters: obj({ accept: { type: 'boolean' }, promptText: str(2000) }, ['accept']),
  },
  {
    name: 'browser_pdf_save',
    label: 'Browser save PDF',
    description: 'Save the current page as PDF and return its path.',
    parameters: obj({ filename: str(200) }),
  },
  {
    name: 'browser_request_help',
    label: 'Browser ask user',
    description:
      'Hand one step to the user in the browser (sign-in, CAPTCHA, 2FA, payment confirmation, or after two failed attempts) and wait. Returns completed, cancelled, timed_out or aborted; do not repeat after cancelled/timed_out.',
    parameters: obj(
      {
        prompt: str(500, 'What the user should do'),
        target,
        until: obj({ urlContains: str(500), urlMatches: str(200, 'JS regex'), textAppears: str(200) }),
        timeoutSec: { type: 'integer', minimum: 30, maximum: 1800 },
      },
      ['prompt'],
    ),
  },
  {
    name: 'browser_site_notes',
    label: 'Browser site notes',
    description:
      'Your notes about the current site, kept across conversations. append one line after you find a non-obvious way that works (selector, needs hover, world main…). Never store credentials or personal data.',
    parameters: obj({ action: { type: 'string', enum: ['read', 'append'] }, text: str(600), host: str(253) }, ['action']),
  },
  {
    name: 'browser_download',
    label: 'Browser download',
    description: 'Click a link/button that downloads a file, wait for the download, and return its path (copied into the workspace with saveAs).',
    parameters: obj({ target, saveAs: str(500, 'Workspace-relative path') }, ['target']),
  },
  {
    name: 'browser_cdp',
    label: 'Browser DevTools command',
    description:
      'Last resort: send one raw Chrome DevTools Protocol command to the current page (e.g. "DOM.getDocument" with {"depth":-1,"pierce":true} to reach closed shadow roots). target (a ref like f2e5) sends it to that frame\'s process. Runtime.enable is refused.',
    parameters: obj({ method: str(100, 'Domain.command'), params: { type: 'object' }, target }, ['method']),
  },
  {
    name: 'browser_batch',
    label: 'Browser batch',
    description:
      'Run several browser_* steps in order in one call (fill, click, wait…). Each step reports one line; the last step reports in full. Stops at the first failure unless stopOnError is false.',
    parameters: obj(
      {
        steps: {
          type: 'array',
          minItems: 1,
          maxItems: 10,
          items: obj({ tool: str(40, 'e.g. browser_click'), args: { type: 'object' } }, ['tool']),
        },
        stopOnError: { type: 'boolean' },
      },
      ['steps'],
    ),
  },
]

/** Tools a batch step cannot be: nesting, waiting on the user, or binary results. */
export const BROWSER_BATCH_EXCLUDED: readonly string[] = ['browser_batch', 'browser_request_help', 'browser_take_screenshot', 'browser_pdf_save']

/**
 * The schema the model sees: limits that only Main enforces (lengths, item counts,
 * additionalProperties) are dropped — they cost tokens on every request and the model
 * never needs them. Main validates calls against the full schema.
 */
export function leanSchema(schema: JsonSchema): JsonSchema {
  const { maxLength: _ml, maxItems: _mx, minItems: _mn, additionalProperties: _ap, properties, items, ...rest } = schema
  const out: JsonSchema = { ...rest }
  if (properties) out.properties = Object.fromEntries(Object.entries(properties).map(([k, v]) => [k, leanSchema(v)]))
  if (items) out.items = leanSchema(items)
  if (out.required && out.required.length === 0) delete out.required
  return out
}

export const BROWSER_TOOL_NAMES: readonly string[] = BROWSER_TOOL_DEFS.map((d) => d.name)

/**
 * Declared to the model whenever browser control is on. The other browser_* tools are deferred:
 * `tool_search` loads them when the model needs them, so each request carries 10 definitions
 * instead of 24. (Runtimes without tool_search declare all of them.)
 */
export const BROWSER_CORE_TOOLS: readonly string[] = [
  'browser_navigate',
  'browser_snapshot',
  'browser_click',
  'browser_type',
  'browser_press_key',
  'browser_mouse_wheel',
  'browser_select_option',
  'browser_wait_for',
  'browser_tabs',
  'browser_take_screenshot',
]

/** The browser tools that load on demand, in definition order. */
export const BROWSER_DEFERRED_TOOLS: readonly string[] = BROWSER_TOOL_DEFS.map((d) => d.name).filter((n) => !BROWSER_CORE_TOOLS.includes(n))

/** Groups the browser tools for tool_search ranking ("browser" finds all of them). */
export const BROWSER_NAMESPACE = {
  name: 'browser',
  description: 'pi Desktop built-in browser: tabs, scrolling, keys, forms, waits, screenshots, uploads, dialogs, console, network, PDF',
}

const typeOf = (v: unknown) => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v)

/**
 * Minimal JSON Schema check for the subset used above. Returns problems as "path: message";
 * empty when valid. Main runs it even though pi validated already (defence in depth).
 */
export function checkArgs(schema: JsonSchema, value: unknown, path = ''): string[] {
  const at = path || 'args'
  const problems: string[] = []
  switch (schema.type) {
    case 'object': {
      if (typeOf(value) !== 'object') return [`${at}: expected an object`]
      const rec = value as Record<string, unknown>
      for (const key of schema.required ?? []) if (rec[key] === undefined) problems.push(`${path ? `${path}.` : ''}${key}: required`)
      for (const [key, v] of Object.entries(rec)) {
        const sub = schema.properties?.[key]
        if (!sub) {
          if (schema.additionalProperties === false) problems.push(`${path ? `${path}.` : ''}${key}: unknown parameter`)
          continue
        }
        if (v !== undefined) problems.push(...checkArgs(sub, v, path ? `${path}.${key}` : key))
      }
      return problems
    }
    case 'array': {
      if (!Array.isArray(value)) return [`${at}: expected an array`]
      if (schema.minItems !== undefined && value.length < schema.minItems) problems.push(`${at}: needs at least ${schema.minItems} item(s)`)
      if (schema.maxItems !== undefined && value.length > schema.maxItems) problems.push(`${at}: at most ${schema.maxItems} items`)
      if (schema.items) value.forEach((v, i) => problems.push(...checkArgs(schema.items!, v, `${at}[${i}]`)))
      return problems
    }
    case 'string':
      if (typeof value !== 'string') return [`${at}: expected a string`]
      if (schema.maxLength !== undefined && value.length > schema.maxLength) problems.push(`${at}: longer than ${schema.maxLength}`)
      break
    case 'integer':
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return [`${at}: expected a number`]
      if (schema.type === 'integer' && !Number.isInteger(value)) problems.push(`${at}: expected an integer`)
      if (schema.minimum !== undefined && value < schema.minimum) problems.push(`${at}: below ${schema.minimum}`)
      if (schema.maximum !== undefined && value > schema.maximum) problems.push(`${at}: above ${schema.maximum}`)
      break
    case 'boolean':
      if (typeof value !== 'boolean') return [`${at}: expected true or false`]
      break
  }
  if (schema.enum && !schema.enum.includes(value as string | number)) problems.push(`${at}: one of ${schema.enum.join(', ')}`)
  return problems
}
