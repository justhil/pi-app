import { useEffect, useMemo, useState } from 'react'
import type { CanvasBoardBackground } from '@shared/canvas-types'
import { themeContrastRatio } from '@renderer/lib/theme/derive-theme'

export function useBoardTheme(background?: CanvasBoardBackground) {
  // Live multi-theme & custom OKLab theme observer (reacts immediately to light/dark switch & custom theme CSS injection)
  const [themeEpoch, setThemeEpoch] = useState(0)
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
    let raf: number | null = null
    const bump = () => {
      if (raf !== null) return
      raf = window.requestAnimationFrame(() => {
        raf = null
        setThemeEpoch((n) => n + 1)
      })
    }
    const rootObs = new MutationObserver(bump)
    rootObs.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] })
    const headObs = new MutationObserver(bump)
    if (document.head) {
      headObs.observe(document.head, { childList: true, subtree: true, characterData: true })
    }
    return () => {
      rootObs.disconnect()
      headObs.disconnect()
      if (raf !== null) window.cancelAnimationFrame(raf)
    }
  }, [])

  const themeTokens = useMemo(() => {
    void themeEpoch
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      return { textPrimary: '#18181b', bgBase: '#ffffff', isDarkApp: false }
    }
    const root = document.documentElement
    const cs = getComputedStyle(root)
    const rawBg = cs.getPropertyValue('--bg-base').trim() || cs.backgroundColor || ''
    const rawText = cs.getPropertyValue('--text-primary').trim() || cs.color || ''

    const toHex = (c: string) => {
      const hex = /^#([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(c)
      if (hex) return hex[1].length === 3 ? '#' + hex[1].replace(/./g, '$&$&') : c
      const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(c)
      return rgb && '#' + rgb.slice(1).map(n => Math.round(Number(n)).toString(16).padStart(2, '0')).join('')
    }
    const bg = toHex(rawBg)
    const value = bg ? Number.parseInt(bg.slice(1), 16) : 0
    // Keep the original dark-surface classification for explicitly colored strokes.
    const isDarkApp = bg
      ? (0.2126 * (value >> 16) + 0.7152 * ((value >> 8) & 255) + 0.0722 * (value & 255)) / 255 < 0.42
      : root.classList.contains('dark')
    const fallback = isDarkApp ? '#f1f5f9' : '#18181b'
    const fg = toHex(rawText)
    let safeText = rawText || fallback
    if (bg && (!rawText || (fg && themeContrastRatio(fg, bg) < 4.5))) {
      safeText = fallback
      if (themeContrastRatio(fallback, bg) < 4.5) {
        safeText = themeContrastRatio('#000000', bg) > themeContrastRatio('#ffffff', bg) ? '#000000' : '#ffffff'
      }
    }
    return {
      textPrimary: safeText,
      bgBase: rawBg || (isDarkApp ? '#14161a' : '#ffffff'),
      isDarkApp,
    }
  }, [themeEpoch])

  const isDarkSurface = useMemo(() => {
    const tone = background?.tone ?? 'default'
    if (tone === 'slate' || tone === 'blueprint') return true
    if (tone === 'paper') return false
    return themeTokens.isDarkApp
  }, [background?.tone, themeTokens.isDarkApp])

  // Resolve adaptive foreground color for 'ink' strokes & stage text with guaranteed high contrast in every theme
  const resolvedForeground = useMemo(() => {
    const tone = background?.tone ?? 'default'
    if (tone === 'slate') return '#f1f5f9'
    if (tone === 'blueprint') return '#e0f2fe'
    if (tone === 'paper') return '#1c1917'
    return themeTokens.textPrimary
  }, [background?.tone, themeTokens.textPrimary])
  return { themeTokens, isDarkSurface, resolvedForeground }
}
