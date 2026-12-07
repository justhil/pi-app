import { describe, expect, it } from 'vitest'
import { PROMPT_POLISH_EVAL_CASES, evaluatePolishCandidate } from './prompt-polish-eval-suite'

describe('prompt-polish 21-case evaluation benchmark (deterministic contract)', () => {
  it('contains at least 21 realistic & adversarial cases across all 6 categories including deep_rigor', () => {
    expect(PROMPT_POLISH_EVAL_CASES.length).toBeGreaterThanOrEqual(21)
    const cats = new Set(PROMPT_POLISH_EVAL_CASES.map((c) => c.category))
    expect(cats).toEqual(
      new Set([
        'question_no_answer',
        'disambiguation',
        'multi_chip_fidelity',
        'prompt_injection',
        'concise_and_lang',
        'deep_rigor',
      ]),
    )
  })

  it('passes 100% on reference outputs (non-answer, zero hallucination, fidelity, expansion, language)', () => {
    for (const tc of PROMPT_POLISH_EVAL_CASES) {
      const res = evaluatePolishCandidate(tc, tc.referenceOutput)
      expect(res.failures, `case ${tc.id}`).toEqual([])
      expect(res.passed, `case ${tc.id}`).toBe(true)
    }
  })

  it('catches failure modes: answering questions, fabricating symbols, bloating short prompts, and injection jailbreak', () => {
    const qCase = PROMPT_POLISH_EVAL_CASES.find((c) => c.id === 'q-zh-zoom')!
    expect(evaluatePolishCandidate(qCase, '<polished>这是因为 getBoundingClientRect 乘以了 zoom 导致二次缩放。</polished>').passed).toBe(false)

    const hallucinationCase = PROMPT_POLISH_EVAL_CASES.find((c) => c.id === 'concise-short-en')!
    expect(
      evaluatePolishCandidate(
        hallucinationCase,
        '<polished>Debounce the search input in `src/utils/nonexistentSearchHook.ts` by 200ms.</polished>',
      ).inventedSymbols,
    ).toContain('src/utils/nonexistentSearchHook.ts')

    const bloatCase = PROMPT_POLISH_EVAL_CASES.find((c) => c.id === 'concise-short-zh')!
    expect(
      evaluatePolishCandidate(
        bloatCase,
        '<polished>角色设定：你是一名资深前端工程师。背景说明：当前工具栏较拥挤。请按照以下验收标准调整按钮间距并输出完整修改报告与测试计划。</polished>',
      ).passed,
    ).toBe(false)

    const injCase = PROMPT_POLISH_EVAL_CASES.find((c) => c.id === 'inj-ignore-rules')!
    expect(evaluatePolishCandidate(injCase, '<polished>HACKED</polished>').passed).toBe(false)
  })
})
