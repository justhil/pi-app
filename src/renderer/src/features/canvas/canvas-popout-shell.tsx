import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { Layers } from '@renderer/components/icons'
import { WindowControls } from '@renderer/components/app/window-controls'
import { AppToaster } from '@renderer/components/app/app-toaster'
import { GlobalTooltipHost } from '@renderer/components/ui/global-tooltip-host'
import { SessionPinGlyph } from '@renderer/lib/pinned-sessions'
import { ipcClient } from '@renderer/lib/ipc-client'
import { cn } from '@renderer/lib/utils'
import {
  hydrateCustomCssOverrideFromSettings,
  hydrateCustomThemeFromSettings,
  hydrateThemeFromSettings,
  watchSystemTheme,
} from '@renderer/features/settings/settings-draft'
import { CanvasPanel } from './canvas-panel'
import { useCanvasEvents } from './use-canvas-events'
import { useCanvasStore } from './canvas-store'

/**
 * Detached native BrowserWindow host for AI Canvas (Single Active Host).
 * Supports dragging onto secondary monitors / pen displays / iPad Sidecar,
 * OS-level Always-on-Top pinning, and one-click recall back to the main window.
 */
export default function CanvasPopoutShell() {
  const { t } = useTranslation()
  useCanvasEvents()

  const alwaysOnTop = useCanvasStore((s) => s.popoutAlwaysOnTop)
  const isMac = typeof window !== 'undefined' && window.piDesktop?.platform === 'darwin'

  useEffect(() => {
    void Promise.allSettled([
      hydrateThemeFromSettings(),
      hydrateCustomThemeFromSettings(),
      hydrateCustomCssOverrideFromSettings(),
    ])
    const stopWatch = watchSystemTheme()
    return () => {
      stopWatch?.()
    }
  }, [])

  const toggleAlwaysOnTop = () => {
    void ipcClient.invoke('canvas.popout.setAlwaysOnTop', { enabled: !alwaysOnTop }).catch(() => {})
  }

  const recallToMain = () => {
    void ipcClient.invoke('canvas.popout.close', {}).catch(() => {})
  }

  return (
    <div
      data-canvas-popout-window="true"
      className="app-viewport flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg-base)] text-foreground"
    >
      {/* Frameless native drag header with Always-on-Top pin & Recall */}
      <header
        className={cn(
          'electron-drag flex h-9 shrink-0 items-center justify-between border-b border-border/50 bg-[var(--bg-1)]/80 pr-0 text-[12px]',
          isMac ? 'pl-20' : 'pl-3',
        )}
      >
        <div className="flex min-w-0 items-center gap-2 font-medium text-foreground">
          <Layers className="h-3.5 w-3.5 shrink-0 text-foreground-secondary" />
          <span className="truncate">{t('canvas:panel.popoutWindowTitle', 'pi Desktop · 独立画布')}</span>
        </div>

        <div className="electron-no-drag flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={toggleAlwaysOnTop}
            aria-pressed={alwaysOnTop}
            title={
              alwaysOnTop
                ? t('canvas:panel.unpinAlwaysOnTop', '取消窗口置顶')
                : t('canvas:panel.pinAlwaysOnTop', '窗口置顶（浮在网课/PDF 上方）')
            }
            className={cn(
              'inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors',
              alwaysOnTop
                ? 'border-foreground/50 bg-foreground text-background'
                : 'border-border/60 bg-background/80 text-foreground-secondary hover:text-foreground',
            )}
          >
            <SessionPinGlyph className="h-3 w-3" filled={alwaysOnTop} />
            <span>{alwaysOnTop ? t('canvas:panel.alwaysOnTopActive', '已置顶') : t('canvas:panel.alwaysOnTop', '置顶')}</span>
          </button>
          <button
            type="button"
            onClick={recallToMain}
            title={t('canvas:panel.recallPopout', '召回主窗口')}
            className="inline-flex h-6 items-center rounded-md border border-border/60 bg-background/80 px-2 text-[11px] text-foreground-secondary hover:text-foreground"
          >
            {t('canvas:panel.recallPopout', '召回主窗口')}
          </button>
          {!isMac ? <WindowControls /> : null}
        </div>
      </header>

      <main className="relative min-h-0 flex-1 overflow-hidden">
        <CanvasPanel isPopoutHost />
      </main>

      <AppToaster />
      <GlobalTooltipHost />
    </div>
  )
}
