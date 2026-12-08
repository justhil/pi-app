import { describe, expect, it } from 'vitest'
import { estTokensFromText } from './format-tokens'

describe('estTokensFromText', () => {
  it('counts Latin text at about four characters per token', () => {
    expect(estTokensFromText('abcdefgh')).toBe(2)
  })

  it('counts CJK text at about 0.75 tokens per character', () => {
    expect(estTokensFromText('定积分等于三分之一')).toBeCloseTo(9 * 0.75)
  })

  it('mixes both and treats empty text as zero', () => {
    expect(estTokensFromText('求 f(x)')).toBeCloseTo(0.75 + 5 / 4)
    expect(estTokensFromText('')).toBe(0)
  })
})
