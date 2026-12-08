import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const assetsDir = join(root, 'out/renderer/assets')

/**
 * The bundler cannot print a lone UTF-16 surrogate: a `"\uD800"` escape in a dependency comes out
 * as U+FFFD followed by the rest of the escape's hex digits ("�d800"). In KaTeX's lexer that turned
 * a surrogate-pair class into "almost any character", so every `\command` rendered as a red `\x`.
 */
const BROKEN_ESCAPE_RE = /�[0-9a-fA-F]{3}/

describe('renderer bundle keeps surrogate escapes intact', () => {
  it('escapes KaTeX lexer surrogates before bundling', () => {
    const config = readFileSync(join(root, 'electron.vite.config.ts'), 'utf8')
    assert.match(config, /katexSurrogateEscapePlugin\(\)/, 'renderer plugins must include katexSurrogateEscapePlugin')
  })

  it('has no U+FFFD where a \\uD800-\\uDFFF escape used to be (after build)', () => {
    if (!existsSync(assetsDir)) return
    const broken = readdirSync(assetsDir)
      .filter((name) => name.endsWith('.js'))
      .filter((name) => BROKEN_ESCAPE_RE.test(readFileSync(join(assetsDir, name), 'utf8')))
    assert.deepEqual(broken, [], `lone-surrogate escapes were mangled in: ${broken.join(', ')}`)
  })

  it('KaTeX token regex lexes a whole control word (after build)', () => {
    if (!existsSync(assetsDir)) return
    const chunk = readdirSync(assetsDir).find((name) => /^katex-.*\.js$/.test(name))
    if (!chunk) return
    const src = readFileSync(join(assetsDir, chunk), 'utf8')
    const m = /tokenRegexString\s*=\s*("(?:[^"\\]|\\.)*")/.exec(src)
    if (!m) return
    // The printed literal may hold raw tabs / newlines, which JSON rejects; escape them first.
    const literal = m[1].replace(/[\u0000-\u001f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
    const tokenRegex = new RegExp(JSON.parse(literal), 'g')
    tokenRegex.lastIndex = 0
    const first = tokenRegex.exec('\\int_0^1')
    assert.equal(first?.[0], '\\int', 'the lexer must read \\int as one control word')
  })
})
