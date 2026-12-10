import type { z } from 'zod'
import { REMOTE_EVENTS, type RemoteEvent } from './events'
import { REMOTE_METHODS, type RemoteMethod } from './methods'
import type { RenderNode, Turn, TurnPatch } from './timeline'
import { emptyActivityCounts } from './timeline'
import type { UiRequest } from './ui'

/**
 * Canonical samples of every message, written to `fixtures/messages/*.json` and decoded by the
 * Kotlin client tests. Keep them realistic and cover optional fields at least once.
 */

export type MessageFixture = { name: string; schema: string; value: unknown }

const sessionKey = '/home/u/.pi/agent/sessions/--work-pi-app--/2026-10-05T14-02-11_a1b2.jsonl'

const bashNode: RenderNode = {
  template: 'bash',
  title: 'npm test -- auth',
  status: 'ok',
  fields: { command: 'npm test -- auth', exitCode: 0 },
  preview: 'Tests  3 passed (3)',
  detail: true,
  fallbackText: '运行 npm test -- auth',
}

export const sampleTurnDone: Turn = {
  id: 't-entry-41',
  anchor: 'entry-41',
  status: 'done',
  startedAt: 1791205320000,
  durationMs: 134000,
  user: { text: '按这个方案修，顺便补个测试' },
  activity: { counts: { ...emptyActivityCounts(), read: 3, edit: 2, write: 1, run: 2, think: 1 }, failed: 0, thinkingMs: 11000 },
  steps: [
    { id: 's1', kind: 'thinking', text: 'Need single-flight refresh.', ms: 11000 },
    {
      id: 's2',
      kind: 'tool',
      toolCallId: 'call_7',
      toolName: 'edit',
      category: 'edit',
      status: 'ok',
      ms: 820,
      node: {
        template: 'edit',
        title: 'src/auth/refresh.ts',
        icon: 'pencil',
        status: 'ok',
        fields: { path: 'src/auth/refresh.ts', add: 16, del: 4 },
        preview: '@@ -38,9 +40,18 @@\n-  const res = await client.post(\'/auth/refresh\')\n+  if (inflight) return inflight',
        fallbackText: '改 src/auth/refresh.ts +16 −4',
      },
    },
    { id: 's3', kind: 'prose', text: '先改刷新逻辑，再补测试。' },
    {
      id: 's4',
      kind: 'tool',
      toolCallId: 'call_9',
      toolName: 'bash',
      category: 'run',
      status: 'ok',
      node: bashNode,
    },
  ],
  answer: '修好了。刷新改成单飞：\n\n```ts\nif (inflight) return inflight\n```\n',
  files: [
    { path: 'src/auth/refresh.ts', add: 16, del: 4 },
    { path: 'test/auth/refresh.test.ts', add: 72, del: 0 },
  ],
  meta: { model: 'anthropic/sonnet-5', thinking: 'high' },
}

export const sampleTurnRunning: Turn = {
  id: 'live:turn-88',
  anchor: 'live:turn-88',
  status: 'running',
  startedAt: 1791205740000,
  user: { text: '再跑一遍完整的 typecheck 和 lint', images: 1 },
  activity: { counts: { ...emptyActivityCounts(), run: 2, read: 1 }, failed: 0, live: 's9' },
  steps: [
    {
      id: 's9',
      kind: 'tool',
      toolCallId: 'call_21',
      toolName: 'bash',
      category: 'run',
      status: 'running',
      node: { template: 'bash', title: 'npm run lint', status: 'running', fields: { command: 'npm run lint' }, fallbackText: '运行 npm run lint' },
    },
  ],
  answer: '',
  files: [],
}

const patches: TurnPatch[] = [
  { op: 'turn.upsert', seq: 1, turn: sampleTurnRunning },
  {
    op: 'step.upsert',
    seq: 2,
    turnId: 'live:turn-88',
    step: { id: 's10', kind: 'thinking', text: 'lint passed' },
    counts: { ...emptyActivityCounts(), run: 2, read: 1, think: 1 },
    failed: 0,
    live: 's10',
  },
  { op: 'text.append', seq: 3, seqTo: 4, turnId: 'live:turn-88', ref: 'answer', delta: '全部通过。' },
  { op: 'turn.promote', seq: 5, turnId: 'live:turn-88', step: { id: 's11', kind: 'prose', text: '全部通过。' } },
  {
    op: 'turn.settle',
    seq: 6,
    turnId: 'live:turn-88',
    status: 'failed',
    durationMs: 42000,
    files: [],
    error: { kind: 'error', text: 'lint exited with 1' },
  },
  {
    op: 'session.state',
    seq: 7,
    state: { running: false, model: 'anthropic/sonnet-5', thinking: 'high', availableThinking: ['off', 'low', 'high'], queue: { steering: [], followUp: ['更新 CHANGELOG'] }, todo: { title: '待办', items: [{ id: '1', text: '写测试', status: 'in_progress', priority: 'high' }, { id: '2', text: '提交', status: 'pending' }] } },
  },
]

const uiRequests: UiRequest[] = [
  { id: 'u1', sessionKey, method: 'select', title: '选择环境', options: ['dev', 'prod'], timeout: 60000 },
  { id: 'u2', sessionKey, method: 'confirm', title: '删除文件？', message: '将删除 3 个文件' },
  { id: 'u3', sessionKey, method: 'input', title: '分支名', placeholder: 'feat/…' },
  { id: 'u4', sessionKey, method: 'editor', title: '提交说明', prefill: 'fix: …' },
  { id: 'u5', sessionKey, method: 'notify', message: '已同步', notifyType: 'info' },
  {
    id: 'u6',
    sessionKey,
    method: 'custom',
    kind: 'ask_user_question',
    toolCallId: 'call_3',
    questions: [
      {
        question: '旧导出要一起删掉吗？',
        header: '迁移',
        multiSelect: false,
        options: [{ label: '删除', description: '统一从 shared 导入' }, { label: '保留一个版本', hasPreview: true, preview: 'export * from …' }],
      },
    ],
  },
  {
    id: 'u7',
    sessionKey,
    method: 'custom',
    kind: 'image_review',
    image: 'data:image/png;base64,iVBORw0KGgo=',
    title: '确认截图',
    question: '这样可以吗？',
    context: '设置页',
    options: ['可以', '重做'],
    allowFeedback: true,
  },
]

type Samples = { [M in RemoteMethod]: { params: z.infer<(typeof REMOTE_METHODS)[M]['params']>; result: z.infer<(typeof REMOTE_METHODS)[M]['result']> } }

const methodSamples: Samples = {
  'host.hello': {
    params: { app: { name: 'pi-remote', version: '0.1.0', platform: 'android-35' }, caps: { templates: ['bash', 'edit', 'default'], piUi: ['chart', 'gantt'], uiKinds: ['select', 'ask_user_question'] } },
    result: {
      hostId: 'h_9f2c',
      hostName: 'justhil-desktop',
      version: '0.7.0',
      epoch: 'e_3b1f',
      deviceId: 'd_77aa',
      role: 'operator',
      features: ['capabilities', 'cacheWarming'],
      assets: [{ name: 'mermaid.min.js', sha256: 'ab'.repeat(32), size: 2_900_000 }],
      endpoints: ['ws://192.168.1.23:47900', 'ws://10.0.0.5:47900'],
    },
  },
  'project.list': {
    params: {},
    result: {
      projects: [
        { id: '/work/pi-app', name: 'pi-app', branch: 'main', repo: '/work/pi-app' },
        { id: '/home/me/.config/pi-desktop/sandbox-workspaces/02c9a317', name: '帮我看下这个报错', temporary: true },
      ],
      allowAllProjects: true,
    },
  },
  'host.browseDir': {
    params: { path: '/work' },
    result: {
      path: '/work',
      parent: '/',
      roots: ['/', '/home/me'],
      entries: [
        { name: 'pi-app', path: '/work/pi-app', git: true },
        { name: 'notes', path: '/work/notes' },
      ],
      truncated: false,
    },
  },
  'session.watchList': {
    params: { projectId: '/work/pi-app' },
    result: {
      sessions: [
        {
          sessionKey,
          projectId: '/work/pi-app',
          title: '修复登录页 token 刷新',
          status: 'running',
          updatedAt: 1791205782000,
          live: 'npm run lint',
          liveCategory: 'run',
          startedAt: 1791205740000,
          counts: { ...emptyActivityCounts(), read: 4, edit: 3, run: 3 },
          filesChanged: 3,
        },
        { sessionKey: sessionKey + '2', projectId: '/work/pi-app', title: '迁移', status: 'needsInput', updatedAt: 1791205600000, preview: '旧导出要一起删掉吗？' },
      ],
    },
  },
  'session.unwatchList': { params: {}, result: {} },
  'session.open': {
    params: { sessionKey, cursor: { epoch: 'e_3b1f', seq: 120 } },
    result: {
      sessionKey,
      title: '修复登录页 token 刷新',
      epoch: 'e_3b1f',
      seq: 126,
      kind: 'snapshot',
      resync: 'gap',
      turns: [sampleTurnDone, sampleTurnRunning],
      hasOlder: true,
      state: { running: true, model: 'anthropic/sonnet-5', thinking: 'high' },
      pendingUi: [uiRequests[0]],
    },
  },
  'session.close': { params: { sessionKey }, result: {} },
  'turn.page': { params: { sessionKey, before: 'entry-41', limit: 20 }, result: { turns: [sampleTurnDone], hasOlder: false } },
  'turn.toolDetail': {
    params: { sessionKey, toolCallId: 'call_9' },
    result: { node: bashNode, output: 'full output' },
  },
  'turn.send': {
    params: {
      sessionKey,
      text: '顺便更新 CHANGELOG',
      mode: 'followUp',
      clientMessageId: 'm_01JABCDEF',
      agentPurge: { enabled: true, personaId: 'konata', mode: 'replace' },
    },
    result: { accepted: true, duplicate: false },
  },
  'turn.abort': { params: { sessionKey }, result: { aborted: true, restored: ['顺便更新 CHANGELOG'] } },
  'session.branches': {
    params: { sessionKey },
    result: {
      branches: [
        { leafId: 'entry-52', title: '改成单飞刷新，补一个测试', turns: 3, current: true, updatedAt: 1791200100000, reply: '修好了，刷新改成单飞' },
        { leafId: 'entry-47', title: '先加个重试试试', turns: 3, current: false, updatedAt: 1791200050000, divergedAt: '先加个重试试试' },
      ],
    },
  },
  'session.switchBranch': { params: { sessionKey, leafId: 'entry-47' }, result: {} },
  'session.fork': { params: { sessionKey, anchor: 'entry-41' }, result: { sessionKey: '/work/pi-app/.pi/sessions/fork.jsonl', editorText: '登录页偶尔会报 401，帮我查一下原因' } },
  'review.diff': {
    params: { sessionKey, scope: 'git', path: 'src/auth.ts' },
    result: {
      isRepo: true,
      branch: 'main',
      files: [
        { path: 'src/auth.ts', add: 2, del: 1, status: 'modified' },
        { path: 'assets/logo.png', add: 0, del: 0, status: 'binary' },
      ],
      file: {
        path: 'src/auth.ts',
        lines: [
          { k: 'ctx', o: 10, n: 10, s: '  const now = Date.now()' },
          { k: 'del', o: 11, s: '  if (token.exp < now) return renew(token)' },
          { k: 'add', n: 11, s: '  if (token.exp - 30_000 < now) return renew(token)' },
          { k: 'gap', s: 'export function logout() {' },
        ],
        truncated: false,
      },
    },
  },
  'turn.rewind': { params: { sessionKey, anchor: 'entry-41' }, result: { editorText: '登录页偶尔会报 401，帮我查一下原因' } },
  'turn.dequeue': { params: { sessionKey }, result: { restored: ['顺便更新 CHANGELOG'] } },
  'session.create': { params: { projectId: '/work/pi-app', capabilities: ['pi-ui'] }, result: { sessionKey } },
  'session.rename': { params: { sessionKey, title: '修复登录页 401 并发刷新' }, result: { title: '修复登录页 401 并发刷新' } },
  'session.delete': { params: { sessionKey }, result: { deleted: true } },
  'model.list': {
    params: { sessionKey },
    result: { models: [{ id: 'local/qwen-coder', name: 'Qwen Coder', provider: 'local', group: 'custom' }, { id: 'anthropic/sonnet-5', name: 'Sonnet 5', provider: 'anthropic', group: 'login' }], current: 'anthropic/sonnet-5', thinking: 'high', availableThinking: ['off', 'low', 'medium', 'high'] },
  },
  'model.set': { params: { sessionKey, modelId: 'anthropic/sonnet-5' }, result: { model: 'anthropic/sonnet-5' } },
  'attachment.upload': {
    params: { name: 'IMG_0412.jpg', mime: 'image/jpeg', data: '/9j/4AAQSkZJRg==' },
    result: { path: '/home/me/.config/pi-desktop/clipboard-images/pi-clipboard-3f2a-IMG_0412.jpg', name: 'IMG_0412.jpg', size: 10 },
  },
  'attachment.get': {
    params: { path: '/home/me/.config/pi-desktop/clipboard-images/pi-clipboard-3f2a-IMG_0412.jpg' },
    result: { mime: 'image/jpeg', data: '/9j/4AAQSkZJRg==' },
  },
  'thinking.set': { params: { sessionKey, level: 'medium' }, result: { level: 'medium' } },
  'session.stats': {
    params: { sessionKey },
    result: { context: { tokens: 32100, window: 200000, messages: 48, breakdown: [{ role: 'system', tokens: 4200 }, { role: 'user', tokens: 2100 }, { role: 'assistant', tokens: 9800 }, { role: 'tool', tokens: 16000 }] }, usage: { input: 14200, output: 5100, cacheRead: 210000, cacheWrite: 32000, cost: 0.4127, calls: 12 } },
  },
  'command.list': {
    params: { sessionKey },
    result: {
      commands: [
        { name: '/review', description: 'Review the current diff', category: 'prompt' },
        { name: '/skill:pdf', description: 'Read and fill PDF forms', category: 'skill' },
        { name: '/todos', category: 'extension' },
      ],
    },
  },
  'file.list': {
    params: { sessionKey, path: 'src' },
    result: {
      entries: [
        { name: 'main', path: 'src/main', dir: true, mtime: 1760000000000 },
        { name: 'index.ts', path: 'src/index.ts', dir: false, size: 2048, mtime: 1760000000000 },
      ],
      truncated: false,
    },
  },
  'file.search': {
    params: { sessionKey, query: 'auth' },
    result: { entries: [{ name: 'auth.ts', path: 'src/auth.ts', dir: false }] },
  },
  'file.read': {
    params: { sessionKey, path: 'src/auth.ts' },
    result: { path: 'src/auth.ts', content: 'export function verifyToken(token: string): boolean {\n  return token.length > 0\n}\n', size: 82, truncated: false },
  },
  'usage.summary': {
    params: { days: 30 },
    result: {
      days: 30,
      calls: 148,
      sessions: 19,
      input: 420000,
      output: 98500,
      cacheRead: 3850000,
      cacheWrite: 310000,
      cost: 12.64,
      cacheHitRate: 0.84,
      avgTtftMs: 1420,
      genTps: 68.4,
      byModel: [{ model: 'anthropic/sonnet-5', calls: 112, input: 320000, output: 74000, cacheRead: 3100000, cost: 9.85 }],
      byDay: [{ day: '2026-10-08', calls: 24, tokens: 612000, cost: 2.15 }],
    },
  },
  'capability.list': {
    params: { sessionKey },
    result: {
      capabilities: [
        { id: 'pi-ui', available: true, promptTokens: 2410, tools: 0, enabled: true },
        { id: 'browser', available: false, reason: 'browser-panel-off', promptTokens: 3100, tools: 24, coreTools: 6, enabled: false },
      ],
    },
  },
  'capability.set': { params: { sessionKey, id: 'pi-ui', on: true }, result: { enabled: ['pi-ui'] } },
  'purge.get': {
    params: { sessionKey },
    result: {
      defaultPersonaId: 'konata',
      defaultMode: 'replace',
      personas: [{ id: 'konata', name: '泉此方 · 慵懒宅系工程师', description: '去八股、直接干脆' }],
      session: { locked: 'on', personaId: 'konata', personaName: '泉此方 · 慵懒宅系工程师', mode: 'replace' },
    },
  },
  'purge.set': {
    params: { sessionKey, enabled: true, personaId: 'konata', mode: 'replace' },
    result: {
      defaultPersonaId: 'konata',
      defaultMode: 'replace',
      personas: [{ id: 'konata', name: '泉此方 · 慵懒宅系工程师', description: '去八股、直接干脆' }],
      session: { locked: 'on', personaId: 'konata', personaName: '泉此方 · 慵懒宅系工程师', mode: 'replace' },
    },
  },
  'settings.cacheWarming.get': { params: {}, result: { mode: 'streaming' } },
  'settings.cacheWarming.set': { params: { mode: 'idle' }, result: { mode: 'idle' } },
  'ui.respond': { params: { id: 'u6', result: { cancelled: false, answers: [] } }, result: { accepted: true } },
  'ui.cancel': { params: { id: 'u1' }, result: { accepted: false } },
  'canvas.list': {
    params: { sessionKey, allSessions: false },
    result: {
      epoch: 'cv_7a9b1c2d',
      seq: 12,
      activeBoardId: 'calc-sheet',
      boards: [
        {
          id: 'calc-sheet',
          title: '微积分演算板',
          subtitle: '定积分与分部积分',
          source: 'user',
          pinned: false,
          nodeCount: 2,
          strokeCount: 8,
          pageCount: 1,
          activePeerCount: 2,
          updatedAt: 1760000012000,
          filePath: '.pi-canvas/calc-sheet.canvas.json',
        },
      ],
    },
  },
  'canvas.open': {
    params: { sessionKey, boardId: 'calc-sheet', cursor: { epoch: 'cv_7a9b1c2d', seq: 10 } },
    result: {
      boardId: 'calc-sheet',
      epoch: 'cv_7a9b1c2d',
      seq: 12,
      kind: 'snapshot',
      board: {
        id: 'calc-sheet',
        title: '微积分演算板',
        subtitle: '定积分与分部积分',
        source: 'user',
        pinned: false,
        layout: 'free',
        nodes: [
          {
            id: 'q1',
            type: 'note',
            x: 48,
            y: 48,
            w: 420,
            h: 220,
            title: '练习题 1',
            tone: 'neutral',
            markdown: '求 $\\int_0^1 x e^x dx$',
            noteStyle: 'card',
          },
          {
            id: 'fig1',
            type: 'image',
            x: 500,
            y: 48,
            w: 380,
            h: 260,
            title: '题图',
            filePath: '.pi-canvas/assets/a1b2c3d4e5f60718-exam-1.png',
            imageMode: 'single',
          },
        ],
        edges: [
          {
            id: 'e1',
            from: 'q1',
            to: 'fig1',
            label: '对应图形',
            style: 'solid',
            arrow: 'end',
            tone: 'blue',
          },
        ],
        strokes: [
          {
            id: 'st-user-1',
            tool: 'pen',
            brush: 'fountain',
            color: 'ink',
            size: 3.5,
            opacity: 0.95,
            author: 'user',
            layer: 'ink',
            hasRealPressure: true,
            straight: false,
            points: [
              [64.5, 310.2, 0.42],
              [128.4, 312.6, 0.68],
              [196.8, 311.4, 0.54],
            ],
            bbox: { minX: 61.5, minY: 307.2, maxX: 199.8, maxY: 315.6 },
            createdAt: 1760000010000,
          },
        ],
        pages: [
          {
            id: 'page-1',
            index: 0,
            title: '第 1 页',
            preset: 'a4-portrait',
            x: 48,
            y: 48,
            w: 840,
            h: 1188,
            backgroundFilePath: '.pi-canvas/assets/a1b2c3d4e5f60718-page-1.png',
            invertInDark: true,
          },
        ],
        background: { pattern: 'grid', tone: 'paper' },
        hideGradingLayer: false,
        filePath: '.pi-canvas/calc-sheet.canvas.json',
        updatedAt: 1760000012000,
      },
      activePeerCount: 2,
    },
  },
  'canvas.unwatch': {
    params: { boardId: 'calc-sheet' },
    result: {},
  },
  'canvas.create': {
    params: {
      sessionKey,
      boardId: 'sketch-arch',
      title: '架构草图',
      pinned: false,
      background: { pattern: 'dots', tone: 'default' },
    },
    result: {
      epoch: 'cv_7a9b1c2d',
      seq: 13,
      board: {
        id: 'sketch-arch',
        title: '架构草图',
        source: 'user',
        pinned: false,
        layout: 'free',
        nodes: [],
        edges: [],
        strokes: [],
        background: { pattern: 'dots', tone: 'default' },
        updatedAt: 1760000013000,
      },
    },
  },
  'canvas.patch': {
    params: {
      sessionKey,
      boardId: 'calc-sheet',
      patch: {
        opId: 'mob-op-42',
        actor: 'mobile',
        upsertStrokes: [
          {
            id: 'st-user-2',
            tool: 'pen',
            color: 'ink',
            size: 3.2,
            author: 'user',
            layer: 'ink',
            hasRealPressure: true,
            points: [
              [80.4, 360.2, 0.51],
              [144.8, 362.6, 0.73],
            ],
          },
        ],
      },
    },
    result: {
      epoch: 'cv_7a9b1c2d',
      seq: 14,
      updatedAt: 1760000014000,
    },
  },
  'canvas.close': {
    params: { sessionKey, boardId: 'sketch-arch' },
    result: { removed: ['sketch-arch'] },
  },
  'canvas.asset.upload': {
    params: {
      sessionKey,
      name: 'exam-page-1.png',
      mime: 'image/png',
      data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    },
    result: {
      assetPath: '.pi-canvas/assets/a1b2c3d4e5f60718-exam-page-1.png',
      sha256: 'a1b2c3d4e5f607189900aabbccddeeff00112233445566778899aabbccddeeff',
      size: 68,
      mime: 'image/png',
    },
  },
  'canvas.asset.get': {
    params: {
      sessionKey,
      path: '.pi-canvas/assets/a1b2c3d4e5f60718-exam-page-1.png',
    },
    result: {
      mime: 'image/png',
      data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    },
  },
  'canvas.ephemeral': {
    params: {
      boardId: 'calc-sheet',
      actorId: 'd_77aa',
      strokeId: 'st-live-1',
      tool: 'pen',
      color: 'ink',
      size: 3.5,
      opacity: 0.95,
      author: 'user',
      layer: 'ink',
      points: [
        [92.4, 410.6, 0.48],
        [118.2, 412.8, 0.64],
      ],
      at: 1760000015000,
    },
    result: { accepted: true },
  },
  'canvas.capture.respond': {
    params: {
      requestId: 'cap_01ab23cd',
      mime: 'image/png',
      data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    },
    result: { accepted: true },
  },
  'link.configure': {
    params: { tier: 2, rttMs: 148, patchFlushMs: 120 },
    result: { tier: 2, patchFlushMs: 120 },
  },
  'transfer.uploadChunk': {
    params: {
      transferId: 'tx_a1b2c3d4e5f6',
      target: 'canvasAsset',
      sessionKey,
      name: 'exam-page-1.webp',
      mime: 'image/webp',
      totalBytes: 68,
      offset: 0,
      data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      final: true,
    },
    result: {
      receivedBytes: 68,
      done: true,
      path: '.pi-canvas/assets/a1b2c3d4e5f60718-exam-page-1.webp',
      sha256: 'a1b2c3d4e5f607189900aabbccddeeff00112233445566778899aabbccddeeff',
      mime: 'image/webp',
    },
  },
  'transfer.downloadChunk': {
    params: {
      target: 'canvasAsset',
      sessionKey,
      path: '.pi-canvas/assets/a1b2c3d4e5f60718-exam-page-1.webp',
      offset: 0,
      maxBytes: 65536,
    },
    result: {
      totalBytes: 68,
      offset: 0,
      data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      mime: 'image/webp',
      eof: true,
    },
  },
}

type EventSamples = { [E in RemoteEvent]: z.infer<(typeof REMOTE_EVENTS)[E]>[] }

const eventSamples: EventSamples = {
  'sessions.update': [{ sessions: methodSamples['session.watchList'].result.sessions, removed: ['/gone.jsonl'] }],
  'turn.patch': [{ sessionKey, patches }],
  'ui.request': uiRequests,
  'ui.dismiss': [{ id: 'u6', sessionKey, by: 'desktop' }],
  'settings.changed': [{ key: 'capabilities', sessionKey }, { key: 'cacheWarming' }, { key: 'purge', sessionKey }, { key: 'projects' }],
  'host.notice': [{ level: 'warning', text: '桌面即将退出' }],
  'canvas.listChanged': [{ epoch: 'cv_7a9b1c2d', seq: 15, sessionKey, removedIds: ['old-board'] }],
  'canvas.patch': [
    {
      epoch: 'cv_7a9b1c2d',
      seq: 16,
      boardId: 'calc-sheet',
      updatedAt: 1760000016000,
      activePeerCount: 2,
      patch: {
        opId: 'ai-grade-1',
        actor: 'ai',
        upsertStrokes: [
          {
            id: 'ai-check-1',
            tool: 'pen',
            color: '#e11d48',
            size: 4.2,
            author: 'ai',
            layer: 'grading',
            points: [
              [210.4, 308.6, 0.65],
              [224.8, 322.4, 0.78],
              [256.2, 286.5, 0.52],
            ],
          },
        ],
      },
    },
  ],
  'canvas.ephemeral': [
    {
      boardId: 'calc-sheet',
      actorId: 'desktop',
      strokeId: 'st-desk-live',
      tool: 'highlighter',
      color: '#facc15',
      size: 20.5,
      opacity: 0.34,
      points: [
        [60.2, 110.4, 0.55],
        [180.6, 110.8, 0.55],
      ],
      at: 1760000017000,
    },
  ],
  'canvas.captureRequest': [{ requestId: 'cap_01ab23cd', boardId: 'calc-sheet' }],
}

export function messageFixtures(): MessageFixture[] {
  const out: MessageFixture[] = []
  for (const [m, s] of Object.entries(methodSamples)) {
    out.push({ name: `method.${m}.params`, schema: `${m}/params`, value: s.params })
    out.push({ name: `method.${m}.result`, schema: `${m}/result`, value: s.result })
  }
  for (const [e, list] of Object.entries(eventSamples)) {
    list.forEach((value, i) => out.push({ name: `event.${e}.${i}`, schema: `${e}/event`, value }))
  }
  return out
}
