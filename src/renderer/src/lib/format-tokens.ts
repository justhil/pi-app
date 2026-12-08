export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return String(Math.round(n))
}

export function estTokensFromChars(chars: number): number {
  return Math.round(chars / 4)
}

// CJK ideographs, kana, hangul and full-width forms: roughly one token per 1–1.5 characters,
// where Latin text averages about four characters per token.
const WIDE_CHAR_RE = /[぀-ヿ㐀-䶿一-鿿가-힯豈-﫿＀-￯]/g

/** Token estimate for a piece of text: ~0.75 per CJK character, ~0.25 per other character. */
export function estTokensFromText(text: string): number {
  if (!text) return 0
  const wide = text.match(WIDE_CHAR_RE)?.length ?? 0
  return wide * 0.75 + (text.length - wide) / 4
}
