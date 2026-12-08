import { resolve } from 'path'
import type { Plugin } from 'vite'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { canvasOfflineAssetsPlugin } from './src/main/canvas/offline-assets-plugin'

const PHOSPHOR_DEF_RE = /@phosphor-icons[\\/]react[\\/]dist[\\/]defs[\\/]([^\\/]+)\.es\.js$/
const PHOSPHOR_WEIGHT_ENTRY_RE =
  /^\s{2}\[\r?\n\s{4}"(bold|duotone|fill|light|regular|thin)",\r?\n[\s\S]*?\r?\n\s{2}\]/gm
const KATEX_MIN_CSS_RE = /[\\/]katex[\\/]dist[\\/]katex\.min\.css(?:\?.*)?$/
const KATEX_JS_RE = /[\\/]katex[\\/]dist[\\/]katex\.m?js(?:\?.*)?$/
/** A `\uD800`–`\uDFFF` escape in JS source: a lone UTF-16 surrogate once parsed. */
const SURROGATE_ESCAPE_RE = /\\u(D[89A-F][0-9A-F]{2})/gi

/**
 * KaTeX's lexer builds its token regex from strings holding lone surrogates (`"[\uD800-\uDBFF]"`).
 * The bundler cannot print a lone surrogate, so the built chunk ends up with U+FFFD in their place:
 * the class turns into roughly "any character" and every control word lexes as `\` plus one letter
 * (`\int` renders as a red `\i` and `nt`). Escaping one level deeper keeps the strings plain ASCII
 * (`"[\\uD800-\\uDBFF]"`); RegExp reads `\uD800` in a pattern as the same code unit, so the lexer
 * is unchanged. `scripts/tests/renderer-bundle-surrogates.test.mjs` guards the built output.
 */
function katexSurrogateEscapePlugin(): Plugin {
  return {
    name: 'pi-katex-surrogate-escape',
    enforce: 'pre',
    transform(code, id) {
      if (!KATEX_JS_RE.test(id) || !SURROGATE_ESCAPE_RE.test(code)) return null
      SURROGATE_ESCAPE_RE.lastIndex = 0
      return { code: code.replace(SURROGATE_ESCAPE_RE, '\\\\u$1'), map: null }
    },
  }
}

/**
 * Keeps renderer assets lean:
 * 1. Phosphor ships 6 SVG weights per icon, while the app only uses `regular` (`Square` also uses `fill`).
 * 2. KaTeX CSS lists `.woff2`, `.woff`, and `.ttf`; Chromium in Electron always picks `.woff2`.
 */
function rendererBundleDietPlugin(): Plugin {
  return {
    name: 'pi-renderer-bundle-diet',
    enforce: 'pre',
    transform(code, id) {
      const phosphorMatch = PHOSPHOR_DEF_RE.exec(id)
      if (phosphorMatch) {
        const keep = phosphorMatch[1] === 'Square' ? new Set(['regular', 'fill']) : new Set(['regular'])
        const entries = [...code.matchAll(PHOSPHOR_WEIGHT_ENTRY_RE)]
          .filter((m) => keep.has(m[1]))
          .map((m) => m[0])
        if (entries.length === 0) return null
        return {
          code: code.replace(/new Map\(\[[\s\S]*?\]\);/, `new Map([\n${entries.join(',\n')}\n]);`),
          map: null,
        }
      }
      if (KATEX_MIN_CSS_RE.test(id)) {
        return {
          code: code.replace(
            /,url\([^)]+\.woff\)\s*format\("woff"\),url\([^)]+\.ttf\)\s*format\("truetype"\)/g,
            '',
          ),
          map: null,
        }
      }
      return null
    },
  }
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ['@earendil-works/pi-ai'] }), canvasOfflineAssetsPlugin(__dirname)],
    resolve: {
      alias: {
        '@shared': resolve('packages/shared'),
      },
    },
    build: {
      rollupOptions: {
        external: [
          'electron',
          '@earendil-works/pi-ai',
          '@earendil-works/pi-coding-agent',
        ],
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          worker: resolve(__dirname, 'src/worker/index.ts'),
          preview: resolve(__dirname, 'src/preview/index.ts'),
          'preview-wsl': resolve(__dirname, 'src/preview/wsl.ts'),
        },
        output: {
          entryFileNames: (chunk) => {
            return chunk.name === 'worker' || chunk.name === 'preview' || chunk.name === 'preview-wsl'
              ? '[name].mjs'
              : '[name].js'
          },
          format: 'es',
        },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve('packages/shared'),
      },
    },
    build: {
      rollupOptions: {
        external: ['electron'],
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
          notification: resolve(__dirname, 'src/preload/notification.ts'),
        },
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs',
        },
      },
    },
  },
  renderer: {
    root: 'src/renderer',
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src'),
        '@shared': resolve('packages/shared'),
        '@extension-compat': resolve('src/extension-compat'),
        katex: resolve(__dirname, 'node_modules/katex'),
      },
    },
    plugins: [rendererBundleDietPlugin(), katexSurrogateEscapePlugin(), react()],
    build: {
      modulePreload: {
        resolveDependencies(filename, deps) {
          if (filename.startsWith('assets/index-')) {
            return deps.filter((dep) => !dep.startsWith('assets/shiki-'))
          }
          return deps
        },
      },
      rollupOptions: {
        input: resolve(__dirname, 'src/renderer/index.html'),
        output: {
          manualChunks(id) {
            // Grammars and themes stay in their own chunks so shiki-highlighter's per-language
            // dynamic imports load on demand instead of pulling every grammar at once.
            if (/(?:@shikijs|shiki\/dist)\/(?:langs|themes)\//.test(id)) return undefined
            if (id.includes('node_modules/shiki') || id.includes('@shikijs')) return 'shiki'
            if (id.includes('node_modules/react-dom')) return 'react-dom'
            if (id.includes('node_modules/react/')) return 'react'
          },
        },
      },
    },
  },
})
