import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const source = readFileSync(join(process.cwd(), 'src/main/index.ts'), 'utf8')

describe('Main tray lifecycle contract', () => {
  it('destroys the tray only after the quit guard allows shutdown', () => {
    const readyBlock = source.slice(source.indexOf('app.whenReady()'), source.indexOf("let isQuittingGracefully"))
    assert.match(readyBlock, /ensureAppTray\(\)/)

    const beforeQuit = source.match(/app\.on\(['"]before-quit['"],\s*\(event\)\s*=>\s*\{([\s\S]*?)\n\}\)/)?.[1]
    assert.ok(beforeQuit, 'before-quit handler must exist')
    const guardPosition = beforeQuit.indexOf('if (!guardAppQuit(event)) return')
    const destroyPosition = beforeQuit.indexOf('destroyAppTray()')
    const preventPosition = beforeQuit.indexOf('event.preventDefault()')
    assert.ok(guardPosition >= 0, 'before-quit must preserve the close-decision guard')
    assert.ok(destroyPosition >= 0, 'before-quit must destroy the tray')
    assert.ok(preventPosition >= 0, 'before-quit must wait for graceful shutdown')
    assert.ok(
      guardPosition < destroyPosition,
      'cancelled or pending quit decisions must leave the tray available',
    )
    assert.ok(
      destroyPosition < preventPosition,
      'tray cleanup must run even when window-all-closed already started graceful shutdown',
    )
  })

  it('waits for one worker and board flush when quit arrives after the last window closes', async () => {
    const handlers = new Map()
    const exits = []
    let stopCalls = 0
    let referenceCloseCalls = 0
    let finishStop
    const stopping = new Promise((resolve) => { finishStop = resolve })
    let flushCalls = 0
    let finishFlush
    const flushing = new Promise((resolve) => { finishFlush = resolve })
    const app = {
      on: (event, handler) => handlers.set(event, handler),
      quit: () => handlers.get('before-quit')({ preventDefault() {} }),
      exit: (code) => exits.push(code),
    }
    const lifecycle = source.slice(source.indexOf('let isQuittingGracefully'))
    const compiled = ts.transpileModule(lifecycle, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText
    runInNewContext(compiled, {
      app,
      process: { platform: 'win32' },
      console,
      guardAppQuit: () => true,
      destroyAppTray() {},
      workerManager: { stop: () => { stopCalls += 1; return stopping } },
      canvasHub: { flushAll: () => { flushCalls += 1; return flushing } },
      sessionPreviewProcess: { stop() {} },
      workbenchReferences: { close() { referenceCloseCalls += 1 } },
      disposeCompletionNotifications() {},
      shutdownTerminals() {},
      setRunningTerminalsProbe() {},
      runningTerminalCount: () => 0,
    })

    handlers.get('window-all-closed')()
    let prevented = false
    handlers.get('before-quit')({ preventDefault() { prevented = true } })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(prevented, true, 'repeated quit must not bypass an unfinished flush')
    assert.equal(stopCalls, 1)
    assert.equal(referenceCloseCalls, 0, 'the reference index stays writable until worker flush')
    assert.deepEqual(exits, [])

    assert.equal(flushCalls, 0, 'worker edits must settle before the last board write')
    finishStop()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(flushCalls, 1)
    assert.equal(referenceCloseCalls, 0)
    assert.deepEqual(exits, [], 'quit must not interrupt an in-flight board write')
    finishFlush()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(flushCalls, 1)
    assert.equal(referenceCloseCalls, 1)
    assert.ok(exits.length > 0, 'app exits after the shared shutdown completes')
    assert.ok(exits.every((code) => code === 0))
  })
})
