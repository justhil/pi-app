/**
 * Executable CLI runner for the 18-case Context-Aware Prompt Polish evaluation benchmark.
 *
 * Usage:
 *   npx tsx scripts/eval/prompt-polish-eval.ts                         # offline deterministic check
 *   npx tsx scripts/eval/prompt-polish-eval.ts --live                  # live run against Pi ModelRuntime
 *   npx tsx scripts/eval/prompt-polish-eval.ts --live --model p/m      # live run against a specific model
 */
import { join } from 'node:path'
import { encodePolishDraft } from '../../packages/shared/prompt-polish-codec'
import {
  PROMPT_POLISH_EVAL_CASES,
  evaluatePolishCandidate,
  type EvalCaseResult,
} from '../../packages/shared/prompt-polish-eval-suite'

async function runCli() {
  const isLive = process.argv.includes('--live') || process.env.POLISH_EVAL_LIVE === '1'
  const modelArgIdx = process.argv.indexOf('--model')
  const modelOverride = modelArgIdx >= 0 ? process.argv[modelArgIdx + 1] : 'auto'

  let liveRuntime: import('../../src/main/prompt-polish-runner').PolishModelRuntimeLike | null = null
  let runPromptPolishFn: typeof import('../../src/main/prompt-polish-runner').runPromptPolish | null = null

  if (isLive) {
    const sdk = await import('@earendil-works/pi-coding-agent')
    const agentDir = sdk.getAgentDir()
    liveRuntime = (await sdk.ModelRuntime.create({
      authPath: join(agentDir, 'auth.json'),
      modelsPath: join(agentDir, 'models.json'),
      allowModelNetwork: false,
      refreshOnCreate: false,
    })) as unknown as import('../../src/main/prompt-polish-runner').PolishModelRuntimeLike
    const runnerMod = await import('../../src/main/prompt-polish-runner')
    runPromptPolishFn = runnerMod.runPromptPolish
  }

  const results: EvalCaseResult[] = []
  for (const tc of PROMPT_POLISH_EVAL_CASES) {
    let candidate = tc.referenceOutput
    if (isLive && liveRuntime && runPromptPolishFn) {
      const plan = encodePolishDraft(tc.segments)
      const res = await runPromptPolishFn(
        liveRuntime,
        {
          encodedDraft: plan.encodedText,
          anchorLegend: plan.anchorLegend,
          stagedImageNames: tc.stagedImages ?? [],
          language: tc.expectedLang,
          style: tc.style,
          modelOverride,
          recentMessages: tc.recentMessages,
          workspaceFacts: tc.workspaceFacts,
          includeContext: true,
          proseChars: plan.proseChars,
        },
        { onDelta: () => {} },
      )
      candidate = res.text
    }
    results.push(evaluatePolishCandidate(tc, candidate))
  }

  const passedCount = results.filter((r) => r.passed).length
  console.log(
    `[prompt-polish-eval] mode=${isLive ? 'live' : 'offline'} total=${results.length} passed=${passedCount} failed=${results.length - passedCount}`,
  )
  for (const r of results) {
    console.log(
      `  ${r.passed ? 'PASS' : 'FAIL'} [${r.category}] ${r.id} ratio=${r.expansionRatio}x${r.failures.length ? ` failures=${r.failures.join('; ')}` : ''}`,
    )
  }
  if (passedCount !== results.length) {
    process.exitCode = 1
  }
}

void runCli()
