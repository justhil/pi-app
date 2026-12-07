// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PromptPolishStreamEvent } from '@shared/prompt-polish-types'
import type { Segment } from './attachments'

const mocks = vi.hoisted(() => {
  let listener: ((event: PromptPolishStreamEvent) => void) | null = null
  return {
    invoke: vi.fn(),
    toastInfo: vi.fn(),
    onPromptPolishEvent: vi.fn((cb: (event: PromptPolishStreamEvent) => void) => {
      listener = cb
      return () => {
        if (listener === cb) listener = null
      }
    }),
    emit: (event: PromptPolishStreamEvent) => listener?.(event),
  }
})

vi.mock('sonner', () => ({ toast: { info: mocks.toastInfo } }))
vi.mock('@renderer/lib/i18n', () => ({
  default: { language: 'zh', t: (k: string) => k },
}))
vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: { invoke: mocks.invoke },
  onPromptPolishEvent: mocks.onPromptPolishEvent,
}))

import { usePromptPolish } from './use-prompt-polish'

describe('usePromptPolish state machine & race isolation', () => {
  beforeEach(() => {
    mocks.invoke.mockReset()
    mocks.toastInfo.mockReset()
    mocks.invoke.mockImplementation((channel: string) => {
      if (channel === 'settings.get') {
        return Promise.resolve({ settings: { promptPolish: { model: 'auto', defaultStyle: 'concise', includeContext: true } } })
      }
      return Promise.resolve({ ok: true })
    })
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('isolates cross-session races: switching draftContextKey cancels old polishId and drops late events', async () => {
    const applied: Segment[][] = []
    const segA: Segment[] = [{ type: 'text', text: '排查会话 A 的缩放问题' }]

    const { result, rerender } = renderHook(
      ({ draftContextKey, editorRevision }: { draftContextKey: string; editorRevision: number }) =>
        usePromptPolish({
          draftContextKey,
          editorRevision,
          canSendMessages: true,
          sessionModel: 'mock/scripted',
          sessionFile: '/tmp/a.jsonl',
          workspaceId: '/tmp/ws',
          stagedImages: [],
          getCurrentSegments: () => segA,
          applySegments: (s) => applied.push(s),
          focusEditor: () => {},
        }),
      { initialProps: { draftContextKey: 'session:A', editorRevision: 1 } },
    )

    await act(async () => {
      await result.current.triggerPolish()
    })

    const startCall = mocks.invoke.mock.calls.find((c) => c[0] === 'prompt.polish.start')
    expect(startCall).toBeTruthy()
    const polishIdA = startCall![1].polishId as string
    expect(result.current.status).toBe('gathering_context')

    // Switch to session B before session A's stream finishes
    rerender({ draftContextKey: 'session:B', editorRevision: 2 })
    expect(result.current.status).toBe('idle')
    expect(mocks.invoke).toHaveBeenCalledWith('prompt.polish.cancel', { polishId: polishIdA })

    // Late delta + done arriving for session A must be completely ignored
    act(() => {
      mocks.emit({ type: 'delta', polishId: polishIdA, draftContextKey: 'session:A', delta: '<polished>污染内容</polished>' })
      mocks.emit({
        type: 'done',
        polishId: polishIdA,
        draftContextKey: 'session:A',
        text: '<polished>污染内容</polished>',
        resolvedModel: 'mock/scripted',
        runner: 'worker',
      })
    })
    expect(result.current.status).toBe('idle')
    expect(result.current.previewText).toBe('')
    expect(applied).toEqual([])
  })

  it('cancels active stream immediately when user types in editor', async () => {
    const segs: Segment[] = [{ type: 'text', text: '帮我查一下登录超时' }]
    const { result } = renderHook(() =>
      usePromptPolish({
        draftContextKey: 'session:1',
        editorRevision: 1,
        canSendMessages: true,
        sessionModel: 'mock/scripted',
        sessionFile: '/tmp/1.jsonl',
        workspaceId: '/tmp/ws',
        stagedImages: [],
        getCurrentSegments: () => segs,
        applySegments: () => {},
        focusEditor: () => {},
      }),
    )

    await act(async () => {
      await result.current.triggerPolish()
    })
    const polishId = mocks.invoke.mock.calls.find((c) => c[0] === 'prompt.polish.start')![1].polishId as string

    act(() => {
      mocks.emit({ type: 'delta', polishId, draftContextKey: 'session:1', delta: '<polished>请排查' })
    })
    expect(result.current.status).toBe('streaming')

    // User edits draft directly -> must cancel polish immediately
    act(() => {
      result.current.handleUserTypedInEditor()
    })
    expect(result.current.status).toBe('idle')
    expect(mocks.invoke).toHaveBeenCalledWith('prompt.polish.cancel', { polishId })
  })

  it('supports exact roundtrip accept -> first Ctrl+Z undo -> Ctrl+Y redo with attachment chips preserved', async () => {
    let current: Segment[] = [
      { type: 'file', attachment: { path: 'src/a.ts', name: 'a.ts', kind: 'file', chipId: 'c1' } },
      { type: 'text', text: ' 帮我看下这个报错' },
    ]
    let rev = 1

    const { result, rerender } = renderHook(
      ({ editorRevision }: { editorRevision: number }) =>
        usePromptPolish({
          draftContextKey: 'session:undo',
          editorRevision,
          canSendMessages: true,
          sessionModel: 'mock/scripted',
          sessionFile: '/tmp/u.jsonl',
          workspaceId: '/tmp/ws',
          stagedImages: [],
          getCurrentSegments: () => current,
          applySegments: (next) => {
            current = next
            rev += 1
          },
          focusEditor: () => {},
        }),
      { initialProps: { editorRevision: rev } },
    )

    const originalSnapshot = JSON.parse(JSON.stringify(current))

    await act(async () => {
      await result.current.triggerPolish()
    })
    const polishId = mocks.invoke.mock.calls.find((c) => c[0] === 'prompt.polish.start')![1].polishId as string

    act(() => {
      mocks.emit({
        type: 'done',
        polishId,
        draftContextKey: 'session:undo',
        text: '<polished>请排查 [[PI_ATT_1]] 中的运行时报错并定位根因。</polished>',
        resolvedModel: 'mock/scripted',
        runner: 'preview',
      })
    })
    expect(result.current.status).toBe('review_ready')

    // Accept writes decoded segments and never auto-sends
    act(() => {
      result.current.acceptPolished()
    })
    rerender({ editorRevision: rev })

    expect(result.current.status).toBe('idle')
    expect(result.current.canUndoApplied).toBe(true)
    expect(current.filter((s) => s.type === 'file')).toEqual([originalSnapshot[0]])
    expect(current.map((s) => (s.type === 'text' ? s.text : '@a.ts')).join('')).toBe(
      '请排查 @a.ts 中的运行时报错并定位根因。',
    )

    // First Ctrl+Z intercepts and restores byte-identical original segments + chips
    const preventDefault = vi.fn()
    act(() => {
      const handled = result.current.tryInterceptUndoRedo({
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        key: 'z',
        preventDefault,
      } as unknown as React.KeyboardEvent)
      expect(handled).toBe(true)
    })
    rerender({ editorRevision: rev })

    expect(preventDefault).toHaveBeenCalled()
    expect(current).toEqual(originalSnapshot)
    expect(result.current.hasRedoApplied).toBe(true)

    // Ctrl+Y redoes polished segments
    act(() => {
      const handled = result.current.tryInterceptUndoRedo({
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        key: 'y',
        preventDefault: vi.fn(),
      } as unknown as React.KeyboardEvent)
      expect(handled).toBe(true)
    })
    rerender({ editorRevision: rev })
    expect(current.map((s) => (s.type === 'text' ? s.text : '@a.ts')).join('')).toBe(
      '请排查 @a.ts 中的运行时报错并定位根因。',
    )
  })

  it('cancels overlay on window Escape even when focus is outside RichInput (e.g. toolbar button)', async () => {
    const focusEditor = vi.fn()
    const segs: Segment[] = [{ type: 'text', text: '测试点击按钮后按 Esc 取消润色' }]
    const { result } = renderHook(() =>
      usePromptPolish({
        draftContextKey: 'session:esc',
        editorRevision: 1,
        canSendMessages: true,
        sessionModel: 'mock/scripted',
        sessionFile: '/tmp/esc.jsonl',
        workspaceId: '/tmp/ws',
        stagedImages: [],
        getCurrentSegments: () => segs,
        applySegments: () => {},
        focusEditor,
      }),
    )

    await act(async () => {
      await result.current.triggerPolish()
    })
    const polishId = mocks.invoke.mock.calls.find((c) => c[0] === 'prompt.polish.start')![1].polishId as string
    expect(result.current.isOverlayOpen).toBe(true)

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(result.current.status).toBe('idle')
    expect(mocks.invoke).toHaveBeenCalledWith('prompt.polish.cancel', { polishId })
    expect(focusEditor).toHaveBeenCalled()
  })

  it('uses updated defaultStyle from persisted settings immediately on triggerPolish without stale closure', async () => {
    let storedStyle: 'concise' | 'deep' = 'concise'
    mocks.invoke.mockImplementation((channel: string) => {
      if (channel === 'settings.get') {
        return Promise.resolve({
          settings: { promptPolish: { model: 'mock/fast-polish', defaultStyle: storedStyle, includeContext: true } },
        })
      }
      return Promise.resolve({ ok: true })
    })

    const segs: Segment[] = [{ type: 'text', text: '排查会话切换草稿串写问题' }]
    const { result } = renderHook(() =>
      usePromptPolish({
        draftContextKey: 'session:style',
        editorRevision: 1,
        canSendMessages: true,
        sessionModel: 'mock/scripted',
        sessionFile: '/tmp/style.jsonl',
        workspaceId: '/tmp/ws',
        stagedImages: [],
        getCurrentSegments: () => segs,
        applySegments: () => {},
        focusEditor: () => {},
      }),
    )

    // User changes defaultStyle in Settings after Composer already mounted.
    storedStyle = 'deep'

    await act(async () => {
      await result.current.triggerPolish()
    })

    const startCall = mocks.invoke.mock.calls.find((c) => c[0] === 'prompt.polish.start')
    expect(startCall?.[1]).toMatchObject({
      style: 'deep',
      modelOverride: 'mock/fast-polish',
    })
    expect(result.current.style).toBe('deep')
  })
})
