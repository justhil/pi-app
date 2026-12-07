import { describe, expect, it, vi } from 'vitest'
import {
  PromptPolishRunError,
  resolvePolishModel,
  runPromptPolish,
  type PolishModelLike,
  type PolishModelRuntimeLike,
  type PolishStreamEventLike,
} from './prompt-polish-runner'

function createFakeRuntime(opts: {
  available?: PolishModelLike[]
  streamEvents?: PolishStreamEventLike[]
  onStream?: (model: PolishModelLike, context: unknown, options: unknown) => void
  delayMs?: number
}): PolishModelRuntimeLike {
  const models = opts.available ?? []
  return {
    getAvailableSnapshot: () => models,
    getModel: (p, id) => models.find((m) => m.provider === p && m.id === id),
    hasConfiguredAuth: () => true,
    streamSimple(model, context, options) {
      opts.onStream?.(model as PolishModelLike, context, options)
      return {
        async *[Symbol.asyncIterator]() {
          for (const ev of opts.streamEvents ?? []) {
            if (opts.delayMs) {
              await new Promise<void>((resolve, reject) => {
                const t = setTimeout(resolve, opts.delayMs)
                options?.signal?.addEventListener('abort', () => {
                  clearTimeout(t)
                  reject(new Error('Aborted'))
                })
              })
            }
            if (options?.signal?.aborted) return
            yield ev
          }
        },
      }
    },
  }
}

describe('prompt-polish-runner', () => {
  const mHeavy: PolishModelLike = { provider: 'anthropic', id: 'claude-opus-4', name: 'Claude Opus' }
  const mFast: PolishModelLike = { provider: 'anthropic', id: 'claude-haiku-4-5', name: 'Claude Haiku' }
  const mMock: PolishModelLike = { provider: 'mock', id: 'scripted', name: 'Scripted' }

  it('resolves model in priority order: explicit override > session model > pi default > fast heuristic', async () => {
    const rt = createFakeRuntime({ available: [mHeavy, mFast, mMock] })

    await expect(
      resolvePolishModel(rt, { modelOverride: 'anthropic/claude-haiku-4-5', sessionModel: 'anthropic/claude-opus-4' }),
    ).resolves.toEqual(mFast)

    await expect(
      resolvePolishModel(rt, { modelOverride: 'auto', sessionModel: 'anthropic/claude-opus-4' }),
    ).resolves.toEqual(mHeavy)

    await expect(
      resolvePolishModel(rt, { modelOverride: 'auto', sessionModel: null, defaultModelKey: 'mock/scripted' }),
    ).resolves.toEqual(mMock)

    await expect(
      resolvePolishModel(rt, { modelOverride: 'auto', sessionModel: null, defaultModelKey: null }),
    ).resolves.toEqual(mFast)
  })

  it('fails fast with structured error codes when explicit model or any credentials are missing', async () => {
    const rt = createFakeRuntime({ available: [mFast] })
    await expect(
      resolvePolishModel(rt, { modelOverride: 'openai/non-existent' }),
    ).rejects.toMatchObject({ code: 'POLISH_MODEL_NOT_FOUND' })

    const emptyRt = createFakeRuntime({ available: [] })
    await expect(resolvePolishModel(emptyRt, { modelOverride: 'auto' })).rejects.toMatchObject({
      code: 'POLISH_NO_AVAILABLE_MODEL',
    })
  })

  it('streams deltas without extended thinking and supports AbortSignal cancellation', async () => {
    let capturedOptions: Record<string, unknown> | undefined
    const rt = createFakeRuntime({
      available: [mMock],
      onStream: (_m, _ctx, opts) => {
        capturedOptions = opts as Record<string, unknown>
      },
      streamEvents: [
        { type: 'text_delta', delta: '<polished>第一段' },
        { type: 'text_delta', delta: '第二段</polished>' },
        { type: 'done' },
      ],
    })

    const deltas: string[] = []
    const onStart = vi.fn()
    const res = await runPromptPolish(
      rt,
      {
        encodedDraft: '修下这个 bug',
        anchorLegend: [],
        stagedImageNames: [],
        language: 'zh',
        style: 'concise',
        sessionModel: 'mock/scripted',
      },
      { onStart, onDelta: (d) => deltas.push(d) },
    )

    expect(onStart).toHaveBeenCalledWith('mock/scripted')
    expect(deltas).toEqual(['<polished>第一段', '第二段</polished>'])
    expect(res).toEqual({ text: '<polished>第一段第二段</polished>', resolvedModel: 'mock/scripted' })
    expect(capturedOptions?.reasoning).toBeUndefined()
    expect(capturedOptions?.temperature).toBe(0.2)

    // Reasoning models get generous maxTokens headroom so internal thinking cannot starve text output
    const mReasoning: PolishModelLike = {
      provider: 'CloseAI',
      id: 'gemini-4-neon',
      reasoning: true,
      maxTokens: 65536,
    }
    let reasoningOpts: Record<string, unknown> | undefined
    const reasoningRt = createFakeRuntime({
      available: [mReasoning],
      onStream: (_m, _ctx, opts) => {
        reasoningOpts = opts as Record<string, unknown>
      },
      streamEvents: [
        { type: 'text_delta', delta: '<analysis>1-4</analysis><polished>ok</polished>' },
        { type: 'done' },
      ],
    })
    await runPromptPolish(
      reasoningRt,
      {
        encodedDraft: '你渲染一下pcb内部的元器件也渲染出来',
        anchorLegend: [],
        stagedImageNames: [],
        language: 'zh',
        style: 'deep',
        sessionModel: 'CloseAI/gemini-4-neon',
      },
      { onDelta: () => {} },
    )
    expect(Number(reasoningOpts?.maxTokens)).toBeGreaterThanOrEqual(6144)

    // Abort mid-stream
    const slowRt = createFakeRuntime({
      available: [mMock],
      delayMs: 200,
      streamEvents: [{ type: 'text_delta', delta: 'late' }],
    })
    const ac = new AbortController()
    setTimeout(() => ac.abort(), 20)
    await expect(
      runPromptPolish(
        slowRt,
        {
          encodedDraft: 'check slow',
          anchorLegend: [],
          stagedImageNames: [],
          language: 'en',
          style: 'concise',
        },
        { onDelta: () => {} },
        ac.signal,
      ),
    ).rejects.toBeInstanceOf(PromptPolishRunError)
  })
})
