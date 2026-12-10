import { useCallback, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type {
  CanvasMediaItem,
  CanvasMediaKind,
  CanvasMediaMarker,
  CanvasMediaPayload,
  CanvasNodeRuntimeMeta,
  CanvasSurface,
} from '@shared/canvas-types'
import { Image as ImageIcon, Music, Plus, Trash2, Video } from '@renderer/components/icons'
import { ipcClient } from '@renderer/lib/ipc-client'
import { cn } from '@renderer/lib/utils'
import { CanvasViewport } from '../canvas-viewport'
import { quoteCanvasToComposer, useCanvasStore } from '../canvas-store'
import {
  CanvasAudioPlayer,
  CanvasVideoPlayer,
  formatMediaTime,
  inferMediaKindFromPath,
  useCanvasMediaUrl,
} from '../media-playback'

function normalizeMediaItems(payload: CanvasMediaPayload, defaultScope: 'user' | 'ai'): CanvasMediaItem[] {
  if (Array.isArray(payload.items) && payload.items.length > 0) {
    return payload.items.map((item, idx) => ({
      ...item,
      id: item.id || `media-${idx + 1}`,
      mediaKind: item.mediaKind ?? (item.filePath ? inferMediaKindFromPath(item.filePath) ?? 'audio' : 'audio'),
      trustScope: item.trustScope ?? defaultScope,
    }))
  }
  if (payload.filePath || payload.src) {
    return [
      {
        id: 'primary',
        mediaKind:
          payload.mediaKind ?? (payload.filePath ? inferMediaKindFromPath(payload.filePath) ?? 'audio' : 'audio'),
        filePath: payload.filePath,
        src: payload.src,
        title: payload.title,
        caption: payload.caption,
        markers: payload.markers,
        trustScope: payload.trustScope ?? defaultScope,
      },
    ]
  }
  return []
}

function MediaImageCard({ item, single }: { item: CanvasMediaItem; single: boolean }) {
  const { t } = useTranslation()
  const media = useCanvasMediaUrl({
    filePath: item.filePath,
    src: item.src,
    trustScope: item.trustScope ?? 'ai',
  })
  if (single) {
    return (
      <CanvasViewport className="min-h-0 flex-1 bg-[var(--bg-1)]/45">
        {media.url ? (
          <img src={media.url} alt={item.title || 'image'} draggable={false} className="max-h-[75vh] max-w-full rounded-md object-contain shadow-sm" />
        ) : (
          <div className="text-[12px] text-foreground-secondary">{media.error ? t('canvas:media.imageLoadFailed', '图片加载失败 ({{error}})', { error: media.error }) : t('canvas:media.loading', '加载中…')}</div>
        )}
      </CanvasViewport>
    )
  }
  return (
    <div className="overflow-hidden rounded-lg border border-border/50 bg-[var(--bg-1)]">
      {media.url ? (
        <img src={media.url} alt={item.title || 'image'} className="max-h-[220px] w-full object-contain" />
      ) : (
        <div className="flex h-32 items-center justify-center text-[11px] text-foreground-secondary">
          {media.error || t('canvas:media.loading', '加载中…')}
        </div>
      )}
    </div>
  )
}

export function MediaSurface({ surface }: { surface: CanvasSurface }) {
  const { t } = useTranslation()
  const payload = surface.payload as CanvasMediaPayload
  const updateSurface = useCanvasStore((s) => s.updateSurface)
  const presentSurface = useCanvasStore((s) => s.presentSurface)
  const recordInteraction = useCanvasStore((s) => s.recordInteraction)
  const defaultScope: 'user' | 'ai' = surface.source === 'user' ? 'user' : 'ai'
  const items = useMemo(() => normalizeMediaItems(payload, defaultScope), [payload, defaultScope])
  const [activeId, setActiveId] = useState<string>(items[0]?.id ?? 'primary')

  const mode = payload.mode ?? (items.length > 1 ? 'board' : 'single')
  const activeItem = items.find((i) => i.id === activeId) ?? items[0]

  const patchItemMarkers = useCallback(
    (itemId: string, updater: (prev: CanvasMediaMarker[]) => CanvasMediaMarker[]) => {
      const nextItems = items.map((it) =>
        it.id === itemId ? { ...it, markers: updater(it.markers ?? []) } : it,
      )
      updateSurface(surface.id, {
        payloadPatch: { items: nextItems },
      })
    },
    [items, surface.id, updateSurface],
  )

  const removeItem = (itemId: string) => {
    const nextItems = items.filter((it) => it.id !== itemId)
    updateSurface(surface.id, { payloadPatch: { items: nextItems } })
  }

  const pickMoreFiles = async () => {
    try {
      const res = await ipcClient.invoke('canvas.media.pick', {})
      if (!res?.ok || !Array.isArray(res.items) || res.items.length === 0) return
      const appended: CanvasMediaItem[] = res.items.map(
        (entry: { absPath?: string; fileName?: string; mediaKind?: CanvasMediaKind }, idx: number) => ({
          id: `media-${Date.now().toString(36)}-${idx}`,
          mediaKind: entry.mediaKind ?? 'audio',
          filePath: entry.absPath,
          title: entry.fileName,
          trustScope: 'user',
        }),
      )
      updateSurface(surface.id, {
        payloadPatch: {
          mode: items.length + appended.length > 1 ? 'board' : 'single',
          items: [...items, ...appended],
        },
      })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  const lastRuntimeSigRef = useRef('')
  const handleRuntime = useCallback(
    (itemId: string, meta: CanvasNodeRuntimeMeta) => {
      const next = {
        activeItemId: itemId,
        status: meta.status,
        durationSec: meta.durationSec,
        currentTimeSec: meta.currentTimeSec,
        playing: meta.playing,
        naturalWidth: meta.naturalWidth,
        naturalHeight: meta.naturalHeight,
      }
      const sig = JSON.stringify(next)
      if (sig === lastRuntimeSigRef.current) return
      lastRuntimeSigRef.current = sig
      recordInteraction(surface.id, next)
    },
    [recordInteraction, surface.id],
  )

  const quoteMedia = (
    item: CanvasMediaItem,
    info: { absPath?: string; filePath?: string; currentTimeSec: number; durationSec?: number; markers: CanvasMediaMarker[] },
  ) => {
    const pathText = info.absPath || info.filePath || ''
    const kindLabel = item.mediaKind === 'video' ? '视频' : item.mediaKind === 'image' ? '图片' : '音频'
    const timeNote =
      info.currentTimeSec > 0 ? ` @ ${formatMediaTime(info.currentTimeSec)}` : ''
    const markerLines =
      info.markers.length > 0
        ? `\n标记: ${info.markers.map((m) => `[${formatMediaTime(m.timeSec)}] ${m.label}`).join('; ')}`
        : ''
    const files = pathText
      ? [{ path: pathText, name: pathText.split(/[\\/]/).pop() || item.title || 'media', kind: item.mediaKind || 'file' }]
      : []
    quoteCanvasToComposer(
      `[画布${kindLabel} · ${item.title || surface.title}${timeNote}]${pathText ? `\n路径: ${pathText}` : ''}${markerLines}`,
      files,
    )
    toast.success(t('canvas:media.quotedToComposer', '已引用媒体路径与时间点到输入框'))
  }

  const pinVideoFrame = (item: CanvasMediaItem, frameDataUrl: string, timeSec: number) => {
    presentSurface({
      id: `frame-${item.id}-${Math.round(timeSec * 10)}`,
      title: `${item.title || surface.title} @ ${formatMediaTime(timeSec)}`,
      kind: 'image',
      source: 'user',
      sessionFile: surface.sessionFile ?? null,
      payload: {
        mode: 'single',
        src: frameDataUrl,
        caption: t('canvas:media.capturedFrom', '截取自 {{source}} ({{time}})', { source: item.filePath || item.title || surface.title, time: formatMediaTime(timeSec) }),
      },
      focus: false,
    })
  }

  return (
    <div data-canvas-surface-id={surface.id} className="flex h-full min-h-0 flex-col bg-[var(--bg-base)]">
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border/30 px-3 text-[11px] text-foreground-secondary">
        <div className="flex min-w-0 items-center gap-2">
          <span className="rounded bg-[var(--bg-2)] px-1.5 py-0.5 font-mono text-[10px] uppercase">
            {mode === 'board' ? `MEDIA · ${items.length}` : (activeItem?.mediaKind ?? 'MEDIA').toUpperCase()}
          </span>
          <span className="truncate font-medium text-foreground">{surface.title}</span>
        </div>
        <button
          type="button"
          onClick={() => void pickMoreFiles()}
          className="inline-flex h-6 items-center gap-1 rounded-md border border-border/55 bg-background px-2 text-[11px] text-foreground-secondary hover:border-border hover:text-foreground"
        >
          <Plus className="h-3 w-3" />
          <span>{t('canvas:media.addPath', '添加路径')}</span>
        </button>
      </div>

      {items.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-[12px] text-foreground-secondary">
          <span>{t('canvas:media.empty', '暂无媒体附件，可点击右上角按路径挂载语音、视频或图片')}</span>
        </div>
      ) : mode === 'single' && activeItem ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-auto">
          {activeItem.mediaKind === 'video' ? (
            <CanvasVideoPlayer
              filePath={activeItem.filePath}
              src={activeItem.src}
              poster={activeItem.poster}
              trustScope={activeItem.trustScope}
              title={activeItem.title}
              caption={activeItem.caption}
              markers={activeItem.markers}
              muted={activeItem.muted}
              loop={activeItem.loop}
              onAddMarker={(m) => patchItemMarkers(activeItem.id, (prev) => [...prev, m])}
              onRemoveMarker={(mid) => patchItemMarkers(activeItem.id, (prev) => prev.filter((x) => x.id !== mid))}
              onCaptureFrame={(url, sec) => pinVideoFrame(activeItem, url, sec)}
              onQuote={(info) => quoteMedia(activeItem, info)}
              onRuntimeChange={(meta) => handleRuntime(activeItem.id, meta)}
            />
          ) : activeItem.mediaKind === 'image' ? (
            <MediaImageCard item={activeItem} single />
          ) : (
            <div className="flex flex-1 flex-col justify-center p-4">
              <div className="mx-auto w-full max-w-xl rounded-xl border border-border/60 bg-[var(--bg-1)]/55 shadow-sm">
                <CanvasAudioPlayer
                  filePath={activeItem.filePath}
                  src={activeItem.src}
                  trustScope={activeItem.trustScope}
                  title={activeItem.title || surface.title}
                  caption={activeItem.caption}
                  markers={activeItem.markers}
                  onAddMarker={(m) => patchItemMarkers(activeItem.id, (prev) => [...prev, m])}
                  onRemoveMarker={(mid) => patchItemMarkers(activeItem.id, (prev) => prev.filter((x) => x.id !== mid))}
                  onQuote={(info) => quoteMedia(activeItem, info)}
                  onRuntimeChange={(meta) => handleRuntime(activeItem.id, meta)}
                />
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="studio-thin-scroll grid flex-1 auto-rows-max grid-cols-1 gap-3 overflow-y-auto p-3.5">
          {items.map((item) => (
            <div
              key={item.id}
              onClick={() => setActiveId(item.id)}
              className={cn(
                'overflow-hidden rounded-xl border bg-[var(--bg-base)] shadow-sm transition-colors',
                activeId === item.id ? 'border-foreground/30' : 'border-border/55',
              )}
            >
              <div className="flex items-center justify-between gap-2 border-b border-border/35 bg-[var(--bg-1)]/60 px-3 py-1.5 text-[11.5px]">
                <span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
                  {item.mediaKind === 'video' ? (
                    <Video className="h-3.5 w-3.5 shrink-0 text-foreground-secondary" />
                  ) : item.mediaKind === 'image' ? (
                    <ImageIcon className="h-3.5 w-3.5 shrink-0 text-foreground-secondary" />
                  ) : (
                    <Music className="h-3.5 w-3.5 shrink-0 text-foreground-secondary" />
                  )}
                  <span className="truncate">{item.title || item.filePath?.split(/[\\/]/).pop() || item.id}</span>
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    removeItem(item.id)
                  }}
                  title={t('canvas:media.removeFromBoard', '移出贴板（不删除原文件）')}
                  className="flex h-5 w-5 items-center justify-center rounded text-foreground-secondary hover:bg-destructive/10 hover:text-destructive"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
              {item.mediaKind === 'video' ? (
                <div className="h-[240px]">
                  <CanvasVideoPlayer
                    compact
                    filePath={item.filePath}
                    src={item.src}
                    poster={item.poster}
                    trustScope={item.trustScope}
                    title={item.title}
                    caption={item.caption}
                    markers={item.markers}
                    onAddMarker={(m) => patchItemMarkers(item.id, (prev) => [...prev, m])}
                    onRemoveMarker={(mid) => patchItemMarkers(item.id, (prev) => prev.filter((x) => x.id !== mid))}
                    onCaptureFrame={(url, sec) => pinVideoFrame(item, url, sec)}
                    onQuote={(info) => quoteMedia(item, info)}
                    onRuntimeChange={(meta) => handleRuntime(item.id, meta)}
                  />
                </div>
              ) : item.mediaKind === 'image' ? (
                <div className="p-2.5">
                  <MediaImageCard item={item} single={false} />
                </div>
              ) : (
                <CanvasAudioPlayer
                  compact
                  filePath={item.filePath}
                  src={item.src}
                  trustScope={item.trustScope}
                  title={item.title}
                  caption={item.caption}
                  markers={item.markers}
                  onAddMarker={(m) => patchItemMarkers(item.id, (prev) => [...prev, m])}
                  onRemoveMarker={(mid) => patchItemMarkers(item.id, (prev) => prev.filter((x) => x.id !== mid))}
                  onQuote={(info) => quoteMedia(item, info)}
                  onRuntimeChange={(meta) => handleRuntime(item.id, meta)}
                />
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
