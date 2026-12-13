import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { resolve } from 'path'
import { canvasOfflineAssetsPlugin } from './src/main/canvas/offline-assets-plugin'

// Node 25+ ships a global localStorage that shadows jsdom's; switch it off for test workers.
const flags = process.allowedNodeEnvironmentFlags
const webstorageOff = flags.has('--no-webstorage') ? ['--no-webstorage'] : flags.has('--no-experimental-webstorage') ? ['--no-experimental-webstorage'] : []

export default defineConfig({
  plugins: [react(), canvasOfflineAssetsPlugin(process.cwd())],
  test: {
    environment: 'jsdom',
    globals: true,
    execArgv: webstorageOff,
    setupFiles: ['src/renderer/src/test/setup.ts'],
    include: [
      'src/renderer/src/**/*.test.{ts,tsx}',
      'src/main/**/*.test.ts',
      'src/worker/**/*.test.ts',
      'packages/shared/**/*.test.ts',
      'src/browser-runtime/**/*.test.ts',
      'src/extension-compat/**/*.test.{ts,tsx}',
    ],
    exclude: ['node_modules/**', 'out/**', 'dist/**', 'e2e/**'],
  },
  resolve: {
    alias: {
      '@renderer': resolve('src/renderer/src'),
      '@shared': resolve('packages/shared'),
      '@extension-compat': resolve('src/extension-compat'),
    },
  },
})
