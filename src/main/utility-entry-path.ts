import { app } from 'electron'
import { basename, dirname, join } from 'node:path'

export function resolveOutDir(appPath = app.getAppPath()): string {
  return basename(appPath) === 'main' && basename(dirname(appPath)) === 'out'
    ? dirname(appPath)
    : join(appPath, 'out')
}

export function resolveUtilityEntry(
  entryName: 'worker.mjs' | 'preview.mjs' | 'preview-wsl.mjs',
  appPath = app.getAppPath(),
): string {
  return join(resolveOutDir(appPath), 'main', entryName)
}

export function resolvePreloadEntry(
  entryName: 'index.cjs' | 'notification.cjs',
  appPath = app.getAppPath(),
): string {
  return join(resolveOutDir(appPath), 'preload', entryName)
}

export function resolveRendererEntry(
  entryName = 'index.html',
  appPath = app.getAppPath(),
): string {
  return join(resolveOutDir(appPath), 'renderer', entryName)
}
