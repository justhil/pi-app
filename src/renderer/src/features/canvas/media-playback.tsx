import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type {
  CanvasMediaKind,
  CanvasMediaMarker,
  CanvasNodeRuntimeMeta,
} from '@shared/canvas-types'
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  FolderOpen,
  Maximize2,
  MessageSquarePlus,
  Music,
  Play,
  Plus,
  RefreshCw,
  Scissors,
  Video,
  X,
} from '@renderer/components/icons'
import { ipcClient } from '@renderer/lib/ipc-client'
import { cn } from '@renderer/lib/utils'
import { useUIStore } from '@renderer/stores/ui-store'
import { isCanvasPopoutWindowMode } from './canvas-bridge'
import { selectCanvasSession, useCanvasStore } from './canvas-store'

// ── Global Canvas Media Playback Mutex (never play two tracks over each other) ──

type PauseCallback = () => void
let activePlayerId: string | null = null
let activePauseFn: PauseCallback | null = null

export function claimCanvasMediaPlayback(playerId: string, pauseFn: PauseCallback): void {
  if (activePlayerId && activePlayerId !== playerId && activePauseFn) {
    try {
      activePauseFn()
    } catch {
      /* ignore */
    }
  }
  activePlayerId = playerId
  activePauseFn = pauseFn
}

export function releaseCanvasMediaPlayback(playerId: string): void {
  if (activePlayerId === playerId) {
    activePlayerId = null
    activePauseFn = null
  }
}

// ── Formatting helpers ──

export function formatMediaTime(seconds: number | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '0:00'
  const total = Math.floor(seconds)
  const hrs = Math.floor(total / 3600)
  const mins = Math.floor((total % 3600) / 60)
  const secs = total % 60
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  }
  return `${mins}:${String(secs).padStart(2, '0')}`
}

export function formatMediaBytes(bytes: number | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

export function inferMediaKindFromPath(filePath: string): CanvasMediaKind | null {
  const clean = filePath.split('?')[0].toLowerCase()
  const dot = clean.lastIndexOf('.')
  if (dot < 0) return null
  const ext = clean.slice(dot)
  if (['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.flac', '.weba'].includes(ext)) return 'audio'
  if (['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.ogv'].includes(ext)) return 'video'
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif', '.svg', '.ico'].includes(ext)) return 'image'
  return null
}

// ── Compact inline SVG icons not in global icon registry ──

function PauseGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" className={className} aria-hidden>
      <rect x="3.5" y="2.5" width="3.2" height="11" rx="0.9" />
      <rect x="9.3" y="2.5" width="3.2" height="11" rx="0.9" />
    </svg>
  )
}

function VolumeGlyph({ muted, className }: { muted: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d="M2.5 6.2h2.6l3.2-2.7v9L5.1 9.8H2.5z" />
      {muted ? (
        <>
          <path d="M11 6l3 4" />
          <path d="M14 6l-3 4" />
        </>
      ) : (
        <path d="M10.8 5.4a3.5 3.5 0 0 1 0 5.2" />
      )}
    </svg>
  )
}

// ── Path -> pi-canvas-media:// URL zero-copy registration hook ──

export interface CanvasMediaRegistrationState {
  url: string
  absPath?: string
  fileName?: string
  mediaKind?: CanvasMediaKind
  mimeType?: string
  size?: number
  loading: boolean
  error?: string
  missing: boolean
  reload: () => void
}

export function useCanvasMediaUrl(opts: {
  filePath?: string
  src?: string
  trustScope?: 'user' | 'ai'
  versionTag?: number
}): CanvasMediaRegistrationState {
  const uiWorkspaceRoot = useUIStore((s) => s.currentWorkspace)
  const uiSessionFile = useUIStore(selectCanvasSession)
  const mirroredWorkspaceRoot = useCanvasStore((s) => s.mirroredWorkspaceRoot)
  const mirroredSessionFile = useCanvasStore((s) => s.mirroredSessionFile)
  const showAllSessions = useCanvasStore((s) => s.showAllSessions)
  const popout = isCanvasPopoutWindowMode()
  const workspaceRoot = popout ? mirroredWorkspaceRoot : uiWorkspaceRoot
  const sessionFile = popout ? mirroredSessionFile : uiSessionFile
  const [nonce, setNonce] = useState(0)
  const [state, setState] = useState<Omit<CanvasMediaRegistrationState, 'reload'>>(() => ({
    url: opts.src ?? '',
    loading: Boolean(opts.filePath),
    missing: false,
  }))

  const reload = useCallback(() => setNonce((n) => n + 1), [])

  useEffect(() => {
    const filePath = opts.filePath?.trim()
    if (!filePath) {
      setState({
        url: opts.src ?? '',
        loading: false,
        missing: false,
      })
      return
    }
    let cancelled = false
    setState((prev) => ({ ...prev, loading: true, error: undefined, missing: false }))
    void ipcClient
      .invoke('canvas.media.register', {
        filePath,
        workspaceRoot: workspaceRoot || null,
        sessionFile: sessionFile || null,
        allowAnySession: showAllSessions,
        trustScope: opts.trustScope ?? 'ai',
      })
      .then((res) => {
        if (cancelled) return
        if (res?.ok && typeof res.url === 'string') {
          const bust = opts.versionTag ? `&r=${opts.versionTag}` : ''
          setState({
            url: `${res.url}${bust}`,
            absPath: typeof res.absPath === 'string' ? res.absPath : undefined,
            fileName: typeof res.fileName === 'string' ? res.fileName : undefined,
            mediaKind: res.mediaKind as CanvasMediaKind | undefined,
            mimeType: typeof res.mimeType === 'string' ? res.mimeType : undefined,
            size: typeof res.size === 'number' ? res.size : undefined,
            loading: false,
            missing: false,
          })
        } else {
          const errCode = String(res?.error || 'media_register_failed')
          setState({
            url: opts.src ?? '',
            loading: false,
            missing: errCode === 'file_not_found',
            error: errCode,
          })
        }
      })
      .catch((err) => {
        if (cancelled) return
        setState({
          url: opts.src ?? '',
          loading: false,
          missing: false,
          error: err instanceof Error ? err.message : String(err),
        })
      })
    return () => {
      cancelled = true
    }
  }, [opts.filePath, opts.src, opts.trustScope, opts.versionTag, workspaceRoot, sessionFile, showAllSessions, nonce])

  return { ...state, reload }
}

// ── Real PCM waveform peak decoder (bounded <= 30MB, cached by URL) ──

const MAX_WAVEFORM_BYTES = 30 * 1024 * 1024
const WAVEFORM_BARS = 56
const waveformCache = new Map<string, number[]>()

function useAudioWaveform(url: string, sizeBytes?: number): number[] | null {
  const [peaks, setPeaks] = useState<number[] | null>(() => (url ? waveformCache.get(url) ?? null : null))

  useEffect(() => {
    if (!url) {
      setPeaks(null)
      return
    }
    const cached = waveformCache.get(url)
    if (cached) {
      setPeaks(cached)
      return
    }
    if (typeof window === 'undefined' || typeof AudioContext === 'undefined') return
    if (sizeBytes && sizeBytes > MAX_WAVEFORM_BYTES) return

    let cancelled = false
    const ac = new AbortController()
    void fetch(url, { signal: ac.signal })
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error('fetch_failed'))))
      .then(async (buf) => {
        if (cancelled || buf.byteLength === 0 || buf.byteLength > MAX_WAVEFORM_BYTES) return
        const ctx = new AudioContext()
        try {
          const decoded = await ctx.decodeAudioData(buf.slice(0))
          const ch = decoded.getChannelData(0)
          const step = Math.max(1, Math.floor(ch.length / WAVEFORM_BARS))
          const out: number[] = []
          let maxAmp = 0.001
          for (let i = 0; i < WAVEFORM_BARS; i++) {
            const start = i * step
            const end = Math.min(ch.length, start + step)
            let peak = 0
            // Stride sampling for fast decoding of long recordings
            const stride = Math.max(1, Math.floor((end - start) / 128))
            for (let j = start; j < end; j += stride) {
              const v = Math.abs(ch[j] ?? 0)
              if (v > peak) peak = v
            }
            if (peak > maxAmp) maxAmp = peak
            out.push(peak)
          }
          const normalized = out.map((v) => Math.max(0.08, Math.min(1, v / maxAmp)))
          if (waveformCache.size >= 48) {
            const oldest = waveformCache.keys().next().value
            if (oldest) waveformCache.delete(oldest)
          }
          waveformCache.set(url, normalized)
          if (!cancelled) setPeaks(normalized)
        } finally {
          void ctx.close().catch(() => {})
        }
      })
      .catch(() => {
        /* Gracefully fall back to sleek progress bar */
      })

    return () => {
      cancelled = true
      ac.abort()
    }
  }, [url, sizeBytes])

  return peaks
}

const SPEED_STEPS = [0.75, 1, 1.25, 1.5, 2] as const

// ── Native Zero-Copy Audio Player ──

export interface CanvasAudioPlayerProps {
  filePath?: string
  src?: string
  trustScope?: 'user' | 'ai'
  title?: string
  caption?: string
  markers?: CanvasMediaMarker[]
  compact?: boolean
  onAddMarker?: (marker: CanvasMediaMarker) => void
  onRemoveMarker?: (markerId: string) => void
  onQuote?: (info: { absPath?: string; filePath?: string; currentTimeSec: number; durationSec?: number; markers: CanvasMediaMarker[] }) => void
  onRuntimeChange?: (meta: CanvasNodeRuntimeMeta) => void
}

export function CanvasAudioPlayer({
  filePath,
  src,
  trustScope = 'ai',
  title,
  caption,
  markers = [],
  compact = false,
  onAddMarker,
  onRemoveMarker,
  onQuote,
  onRuntimeChange,
}: CanvasAudioPlayerProps) {
  const { t } = useTranslation()
  const playerId = useId()
  const audioRef = useRef<HTMLAudioElement>(null)
  const media = useCanvasMediaUrl({ filePath, src, trustScope })
  const peaks = useAudioWaveform(media.url, media.size)

  const [playing, setPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [speedIdx, setSpeedIdx] = useState(1)
  const [muted, setMuted] = useState(false)
  const [playbackError, setPlaybackError] = useState<string | null>(null)
  const [copiedPath, setCopiedPath] = useState(false)
  const [markerDraft, setMarkerDraft] = useState<string | null>(null)

  const speed = SPEED_STEPS[speedIdx] ?? 1
  const progress = duration > 0 ? Math.min(1, Math.max(0, currentTime / duration)) : 0
  const displayPath = media.absPath || filePath || ''

  const onRuntimeChangeRef = useRef(onRuntimeChange)
  onRuntimeChangeRef.current = onRuntimeChange
  const lastRuntimeSigRef = useRef('')

  useEffect(() => {
    const status: CanvasNodeRuntimeMeta['status'] = media.loading
      ? 'loading'
      : media.missing
        ? 'missing'
        : media.error || playbackError
          ? 'error'
          : 'ready'
    const meta: CanvasNodeRuntimeMeta = {
      status,
      error: playbackError ?? media.error,
      absPath: media.absPath,
      mimeType: media.mimeType,
      sizeBytes: media.size,
      durationSec: duration > 0 ? Number(duration.toFixed(2)) : undefined,
      currentTimeSec: Number(currentTime.toFixed(1)),
      playing,
    }
    const sig = JSON.stringify(meta)
    if (sig === lastRuntimeSigRef.current) return
    lastRuntimeSigRef.current = sig
    onRuntimeChangeRef.current?.(meta)
  }, [media.loading, media.missing, media.error, media.absPath, media.mimeType, media.size, playbackError, duration, currentTime, playing])

  useEffect(() => () => releaseCanvasMediaPlayback(playerId), [playerId])

  const togglePlay = () => {
    const el = audioRef.current
    if (!el || !media.url) return
    if (el.paused) {
      claimCanvasMediaPlayback(playerId, () => {
        audioRef.current?.pause()
      })
      void el.play().catch((err) => {
        setPlaybackError(err instanceof Error ? err.message : 'playback_failed')
      })
    } else {
      el.pause()
    }
  }

  const seekTo = (sec: number) => {
    const el = audioRef.current
    if (!el || !Number.isFinite(sec)) return
    const next = Math.max(0, duration > 0 ? Math.min(duration, sec) : sec)
    el.currentTime = next
    setCurrentTime(next)
  }

  const cycleSpeed = () => {
    const nextIdx = (speedIdx + 1) % SPEED_STEPS.length
    setSpeedIdx(nextIdx)
    if (audioRef.current) audioRef.current.playbackRate = SPEED_STEPS[nextIdx]
  }

  const toggleMute = () => {
    const next = !muted
    setMuted(next)
    if (audioRef.current) audioRef.current.muted = next
  }

  const commitMarker = () => {
    if (!onAddMarker) return
    const label = (markerDraft ?? '').trim() || t('canvas:media.markerAt', '标记 @ {{time}}', { time: formatMediaTime(currentTime) })
    onAddMarker({
      id: `m-${Date.now().toString(36)}`,
      timeSec: Number(currentTime.toFixed(1)),
      label,
    })
    setMarkerDraft(null)
  }

  const copyPath = () => {
    if (!displayPath) return
    void navigator.clipboard.writeText(displayPath).then(() => {
      setCopiedPath(true)
      window.setTimeout(() => setCopiedPath(false), 1200)
    })
  }

  const revealInFolder = () => {
    if (!displayPath) return
    void ipcClient.invoke('shell.showItemInFolder', { path: displayPath })
  }

  const openExternal = () => {
    if (!displayPath) return
    void ipcClient.invoke('shell.openPath', { path: displayPath })
  }

  if (media.missing || media.error) {
    return (
      <div className="flex flex-col gap-2 rounded-lg border border-destructive/30 bg-destructive/[0.04] p-3 text-[11.5px]">
        <div className="flex items-center gap-1.5 font-medium text-destructive">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>{media.missing ? t('canvas:media.audioMissing', '音频源文件已移动或删除') : t('canvas:media.audioLoadFailed', '无法加载音频 ({{error}})', { error: media.error })}</span>
        </div>
        {displayPath ? <div className="truncate font-mono text-[10.5px] text-foreground-secondary">{displayPath}</div> : null}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={media.reload}
            className="inline-flex h-6 items-center gap-1 rounded border border-border bg-background px-2 text-[11px] hover:bg-[var(--bg-hover)]"
          >
            <RefreshCw className="h-3 w-3" />
            <span>{t('canvas:media.retry', '重试')}</span>
          </button>
          {displayPath ? (
            <button
              type="button"
              onClick={openExternal}
              className="inline-flex h-6 items-center gap-1 rounded border border-border bg-background px-2 text-[11px] hover:bg-[var(--bg-hover)]"
            >
              <ExternalLink className="h-3 w-3" />
              <span>{t('canvas:media.openWithSystem', '系统打开')}</span>
            </button>
          ) : null}
        </div>
      </div>
    )
  }

  return (
    <div
      className={cn('flex flex-col gap-2', compact ? 'p-2.5' : 'p-3.5')}
      onPointerDown={(e) => {
        if (e.button === 0 && !e.ctrlKey) e.stopPropagation()
      }}
    >
      <audio
        ref={audioRef}
        src={media.url || undefined}
        preload="metadata"
        onLoadedMetadata={(e) => {
          setDuration(e.currentTarget.duration || 0)
          setPlaybackError(null)
        }}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => {
          setPlaying(false)
          releaseCanvasMediaPlayback(playerId)
        }}
        onEnded={() => {
          setPlaying(false)
          releaseCanvasMediaPlayback(playerId)
        }}
        onError={() => setPlaybackError('unsupported_audio_codec')}
      />

      {/* Top row: play button + waveform/scrub + time */}
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          onClick={togglePlay}
          disabled={!media.url}
          aria-label={playing ? t('canvas:media.pauseAudio', '暂停音频') : t('canvas:media.playAudio', '播放音频')}
          className={cn(
            'flex shrink-0 items-center justify-center rounded-full bg-foreground text-background transition-transform hover:opacity-90 active:scale-95 disabled:opacity-35',
            compact ? 'h-8 w-8' : 'h-9 w-9',
          )}
        >
          {playing ? <PauseGlyph className="h-3.5 w-3.5" /> : <Play className="ml-0.5 h-3.5 w-3.5" />}
        </button>

        <div className="min-w-0 flex-1">
          {!compact && (title || media.fileName) ? (
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5 truncate text-[12.5px] font-medium text-foreground">
                <Music className="h-3.5 w-3.5 shrink-0 text-foreground-secondary" />
                <span className="truncate">{title || media.fileName}</span>
              </span>
              {media.size ? (
                <span className="shrink-0 font-mono text-[10px] text-foreground-secondary/70">
                  {formatMediaBytes(media.size)}
                </span>
              ) : null}
            </div>
          ) : null}

          {/* Interactive waveform or sleek scrub bar */}
          <div
            role="slider"
            tabIndex={0}
            aria-label={t('canvas:media.audioProgress', '音频播放进度')}
            aria-valuemin={0}
            aria-valuemax={Math.round(duration)}
            aria-valuenow={Math.round(currentTime)}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect()
              if (rect.width <= 0 || duration <= 0) return
              const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
              seekTo(ratio * duration)
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight') seekTo(currentTime + 5)
              else if (e.key === 'ArrowLeft') seekTo(currentTime - 5)
              else if (e.key === ' ') {
                e.preventDefault()
                togglePlay()
              }
            }}
            className="relative flex h-8 cursor-pointer select-none items-center gap-[2px] rounded-md px-0.5"
          >
            {peaks ? (
              peaks.map((amp, idx) => {
                const ratio = (idx + 0.5) / peaks.length
                const active = ratio <= progress
                return (
                  <span
                    key={idx}
                    style={{ height: `${Math.round(amp * 100)}%` }}
                    className={cn(
                      'flex-1 rounded-full transition-colors',
                      active ? 'bg-foreground' : 'bg-foreground/20',
                    )}
                  />
                )
              })
            ) : (
              <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-foreground/12">
                <div
                  className="h-full rounded-full bg-foreground transition-[width] duration-75"
                  style={{ width: `${(progress * 100).toFixed(2)}%` }}
                />
              </div>
            )}
            {/* Cue marker ticks */}
            {duration > 0
              ? markers.map((m) => {
                  const pct = Math.min(100, Math.max(0, (m.timeSec / duration) * 100))
                  return (
                    <span
                      key={m.id}
                      title={`${formatMediaTime(m.timeSec)} · ${m.label}`}
                      style={{ left: `${pct}%` }}
                      className="pointer-events-none absolute top-0 h-full w-[2px] -translate-x-1/2 rounded-full bg-amber-500"
                    />
                  )
                })
              : null}
          </div>
        </div>
      </div>

      {/* Controls & metadata row */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10.5px] text-foreground-secondary">
        <div className="flex items-center gap-1">
          <span className="font-mono tabular-nums text-foreground">
            {formatMediaTime(currentTime)}
          </span>
          <span className="opacity-45">/</span>
          <span className="font-mono tabular-nums opacity-75">{formatMediaTime(duration)}</span>
          <button
            type="button"
            onClick={cycleSpeed}
            title={t('canvas:media.changeSpeed', '切换倍速')}
            className="ml-1 rounded border border-border/55 bg-[var(--bg-1)] px-1.5 py-0.5 font-mono text-[10px] hover:border-border hover:text-foreground"
          >
            {speed}×
          </button>
          <button
            type="button"
            onClick={toggleMute}
            title={muted ? t('canvas:media.unmute', '取消静音') : t('canvas:media.mute', '静音')}
            className="flex h-5 w-5 items-center justify-center rounded hover:bg-foreground/[0.06] hover:text-foreground"
          >
            <VolumeGlyph muted={muted} className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-0.5">
          {onAddMarker ? (
            <button
              type="button"
              onClick={() => setMarkerDraft(markerDraft === null ? '' : null)}
              title={t('canvas:media.addMarkerHint', '在当前时间打点备注')}
              className="inline-flex h-5 items-center gap-0.5 rounded px-1.5 text-[10.5px] hover:bg-foreground/[0.06] hover:text-foreground"
            >
              <Plus className="h-2.5 w-2.5" />
              <span>{t('canvas:media.addMarker', '打点')}</span>
            </button>
          ) : null}
          {displayPath ? (
            <>
              <button
                type="button"
                onClick={copyPath}
                title={t('canvas:media.copyPath', '复制路径: {{path}}', { path: displayPath })}
                className="flex h-5 w-5 items-center justify-center rounded hover:bg-foreground/[0.06] hover:text-foreground"
              >
                {copiedPath ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
              </button>
              <button
                type="button"
                onClick={revealInFolder}
                title={t('canvas:media.showInFolder', '在文件管理器中显示')}
                className="flex h-5 w-5 items-center justify-center rounded hover:bg-foreground/[0.06] hover:text-foreground"
              >
                <FolderOpen className="h-3 w-3" />
              </button>
            </>
          ) : null}
          {onQuote ? (
            <button
              type="button"
              onClick={() =>
                onQuote({
                  absPath: media.absPath,
                  filePath,
                  currentTimeSec: currentTime,
                  durationSec: duration || undefined,
                  markers,
                })
              }
              title={t('canvas:media.quoteAudioHint', '引用路径与当前时间到对话')}
              className="inline-flex h-5 items-center gap-0.5 rounded border border-border/55 bg-background px-1.5 text-[10.5px] font-medium text-foreground-secondary hover:border-border hover:text-foreground"
            >
              <MessageSquarePlus className="h-2.5 w-2.5" />
              <span>{t('canvas:media.quote', '引用')}</span>
            </button>
          ) : null}
        </div>
      </div>

      {playbackError ? (
        <div className="flex items-center justify-between gap-2 rounded bg-amber-500/10 px-2 py-1 text-[10.5px] text-amber-700 dark:text-amber-300">
          <span>{t('canvas:media.audioCodecUnsupported', '浏览器不支持该音频编码，可用系统播放器打开')}</span>
          {displayPath ? (
            <button type="button" onClick={openExternal} className="underline">
              {t('canvas:media.openWithSystem', '系统打开')}
            </button>
          ) : null}
        </div>
      ) : null}

      {markerDraft !== null ? (
        <div className="flex items-center gap-1.5">
          <span className="font-mono text-[10.5px] text-amber-600 dark:text-amber-400">
            {formatMediaTime(currentTime)}
          </span>
          <input
            type="text"
            autoFocus
            value={markerDraft}
            onChange={(e) => setMarkerDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitMarker()
              else if (e.key === 'Escape') setMarkerDraft(null)
            }}
            placeholder={t('canvas:media.markerPlaceholder', '输入此时间点备注…')}
            className="h-6 min-w-0 flex-1 rounded border border-border bg-background px-2 text-[11px] text-foreground outline-none focus:border-foreground/40"
          />
          <button
            type="button"
            onClick={commitMarker}
            className="h-6 rounded bg-foreground px-2 text-[10.5px] font-medium text-background"
          >
            {t('canvas:media.save', '保存')}
          </button>
        </div>
      ) : null}

      {markers.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {markers.map((m) => (
            <span
              key={m.id}
              className="inline-flex max-w-full items-center gap-1 rounded border border-amber-500/30 bg-amber-500/[0.08] px-1.5 py-0.5 text-[10.5px]"
            >
              <button
                type="button"
                onClick={() => seekTo(m.timeSec)}
                className="flex min-w-0 items-center gap-1 text-left hover:underline"
              >
                <span className="font-mono font-medium text-amber-700 dark:text-amber-300">
                  {formatMediaTime(m.timeSec)}
                </span>
                <span className="truncate text-foreground-secondary">{m.label}</span>
              </button>
              {onRemoveMarker ? (
                <button
                  type="button"
                  onClick={() => onRemoveMarker(m.id)}
                  aria-label={t('canvas:media.deleteMarker', '删除标记')}
                  className="text-foreground-secondary/60 hover:text-destructive"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}

      {caption ? <p className="text-[11px] leading-relaxed text-foreground-secondary/85">{caption}</p> : null}
      {!compact && displayPath ? (
        <div className="truncate font-mono text-[10px] text-foreground-secondary/60" title={displayPath}>
          {displayPath}
        </div>
      ) : null}
    </div>
  )
}

// ── Native Zero-Copy Video Player ──

export interface CanvasVideoPlayerProps {
  filePath?: string
  src?: string
  poster?: string
  trustScope?: 'user' | 'ai'
  title?: string
  caption?: string
  markers?: CanvasMediaMarker[]
  compact?: boolean
  muted?: boolean
  loop?: boolean
  onAddMarker?: (marker: CanvasMediaMarker) => void
  onRemoveMarker?: (markerId: string) => void
  onCaptureFrame?: (frameDataUrl: string, timeSec: number) => void
  onQuote?: (info: { absPath?: string; filePath?: string; currentTimeSec: number; durationSec?: number; width?: number; height?: number; markers: CanvasMediaMarker[] }) => void
  onRuntimeChange?: (meta: CanvasNodeRuntimeMeta) => void
}

export function CanvasVideoPlayer({
  filePath,
  src,
  poster,
  trustScope = 'ai',
  title,
  caption,
  markers = [],
  compact = false,
  muted: initialMuted = false,
  loop = false,
  onAddMarker,
  onRemoveMarker,
  onCaptureFrame,
  onQuote,
  onRuntimeChange,
}: CanvasVideoPlayerProps) {
  const { t } = useTranslation()
  const playerId = useId()
  const containerRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const media = useCanvasMediaUrl({ filePath, src, trustScope })

  const [playing, setPlaying] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null)
  const [speedIdx, setSpeedIdx] = useState(1)
  const [muted, setMuted] = useState(initialMuted)
  const [playbackError, setPlaybackError] = useState<string | null>(null)
  const [copiedPath, setCopiedPath] = useState(false)
  const [markerDraft, setMarkerDraft] = useState<string | null>(null)

  const speed = SPEED_STEPS[speedIdx] ?? 1
  const progress = duration > 0 ? Math.min(1, Math.max(0, currentTime / duration)) : 0
  const displayPath = media.absPath || filePath || ''

  const onRuntimeChangeRef = useRef(onRuntimeChange)
  onRuntimeChangeRef.current = onRuntimeChange
  const lastRuntimeSigRef = useRef('')

  useEffect(() => {
    const status: CanvasNodeRuntimeMeta['status'] = media.loading
      ? 'loading'
      : media.missing
        ? 'missing'
        : media.error || playbackError
          ? 'error'
          : 'ready'
    const meta: CanvasNodeRuntimeMeta = {
      status,
      error: playbackError ?? media.error,
      absPath: media.absPath,
      mimeType: media.mimeType,
      sizeBytes: media.size,
      durationSec: duration > 0 ? Number(duration.toFixed(2)) : undefined,
      currentTimeSec: Number(currentTime.toFixed(1)),
      playing,
      naturalWidth: naturalSize?.w,
      naturalHeight: naturalSize?.h,
    }
    const sig = JSON.stringify(meta)
    if (sig === lastRuntimeSigRef.current) return
    lastRuntimeSigRef.current = sig
    onRuntimeChangeRef.current?.(meta)
  }, [media.loading, media.missing, media.error, media.absPath, media.mimeType, media.size, playbackError, duration, currentTime, playing, naturalSize])

  useEffect(() => () => releaseCanvasMediaPlayback(playerId), [playerId])

  const togglePlay = () => {
    const el = videoRef.current
    if (!el || !media.url) return
    if (el.paused) {
      claimCanvasMediaPlayback(playerId, () => {
        videoRef.current?.pause()
      })
      void el.play().catch((err) => setPlaybackError(err instanceof Error ? err.message : 'playback_failed'))
    } else {
      el.pause()
    }
  }

  const seekTo = (sec: number) => {
    const el = videoRef.current
    if (!el || !Number.isFinite(sec)) return
    const next = Math.max(0, duration > 0 ? Math.min(duration, sec) : sec)
    el.currentTime = next
    setCurrentTime(next)
  }

  const stepFrame = (deltaFrames: number) => {
    const el = videoRef.current
    if (!el) return
    el.pause()
    seekTo(currentTime + deltaFrames / 30)
  }

  const cycleSpeed = () => {
    const nextIdx = (speedIdx + 1) % SPEED_STEPS.length
    setSpeedIdx(nextIdx)
    if (videoRef.current) videoRef.current.playbackRate = SPEED_STEPS[nextIdx]
  }

  const toggleMute = () => {
    const next = !muted
    setMuted(next)
    if (videoRef.current) videoRef.current.muted = next
  }

  const captureFrame = () => {
    const el = videoRef.current
    if (!el || el.videoWidth <= 0 || el.videoHeight <= 0) {
      toast.error(t('canvas:media.frameNotReady', '视频尚未加载完成，无法截取当前帧'))
      return
    }
    try {
      const canvas = document.createElement('canvas')
      canvas.width = el.videoWidth
      canvas.height = el.videoHeight
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.drawImage(el, 0, 0, canvas.width, canvas.height)
      const dataUrl = canvas.toDataURL('image/png')
      onCaptureFrame?.(dataUrl, el.currentTime)
      toast.success(t('canvas:media.frameCaptured', '已截取 {{time}} 帧', { time: formatMediaTime(el.currentTime) }))
    } catch (err) {
      toast.error(t('canvas:media.frameFailed', '截帧失败：{{error}}', { error: err instanceof Error ? err.message : String(err) }))
    }
  }

  const commitMarker = () => {
    if (!onAddMarker) return
    const label = (markerDraft ?? '').trim() || t('canvas:media.frameAt', '画面 @ {{time}}', { time: formatMediaTime(currentTime) })
    onAddMarker({
      id: `m-${Date.now().toString(36)}`,
      timeSec: Number(currentTime.toFixed(1)),
      label,
    })
    setMarkerDraft(null)
  }

  const openExternal = () => {
    if (!displayPath) return
    void ipcClient.invoke('shell.openPath', { path: displayPath })
  }

  useEffect(() => {
    const onFsChange = () => {
      const fsEl = document.fullscreenElement
      setIsFullscreen(Boolean(fsEl && (fsEl === containerRef.current || fsEl === videoRef.current)))
    }
    document.addEventListener('fullscreenchange', onFsChange)
    return () => document.removeEventListener('fullscreenchange', onFsChange)
  }, [])

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => {})
      return
    }
    const target = containerRef.current ?? videoRef.current
    void target?.requestFullscreen?.().catch(() => {})
  }, [])

  if (media.missing || media.error) {
    return (
      <div className="flex h-full flex-col justify-center gap-2 rounded-lg border border-destructive/30 bg-destructive/[0.04] p-3 text-[11.5px]">
        <div className="flex items-center gap-1.5 font-medium text-destructive">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>{media.missing ? t('canvas:media.videoMissing', '视频源文件已移动或删除') : t('canvas:media.videoLoadFailed', '无法加载视频 ({{error}})', { error: media.error })}</span>
        </div>
        {displayPath ? <div className="truncate font-mono text-[10.5px] text-foreground-secondary">{displayPath}</div> : null}
        <div className="flex items-center gap-1.5">
          <button type="button" onClick={media.reload} className="inline-flex h-6 items-center gap-1 rounded border border-border bg-background px-2 text-[11px]">
            <RefreshCw className="h-3 w-3" />
            <span>{t('canvas:media.retry', '重试')}</span>
          </button>
          {displayPath ? (
            <button type="button" onClick={openExternal} className="inline-flex h-6 items-center gap-1 rounded border border-border bg-background px-2 text-[11px]">
              <ExternalLink className="h-3 w-3" />
              <span>{t('canvas:media.systemPlayer', '系统播放器')}</span>
            </button>
          ) : null}
        </div>
      </div>
    )
  }

  return (
    <div
      ref={containerRef}
      className="relative flex h-full min-h-0 flex-col bg-[var(--bg-base)]"
      onPointerDown={(e) => {
        if (e.button === 0 && !e.ctrlKey) e.stopPropagation()
      }}
    >
      {isFullscreen ? (
        <button
          type="button"
          onClick={toggleFullscreen}
          aria-label={t('canvas:media.exitFullscreen', '退出全屏播放')}
          className="absolute right-4 top-4 z-30 inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/30 bg-black/75 px-3 text-[12px] font-medium text-white shadow-lg backdrop-blur-md transition-colors hover:bg-black/90"
        >
          <X className="h-3.5 w-3.5" />
          <span>{t('canvas:media.exitFullscreenShort', '退出全屏')}</span>
        </button>
      ) : null}
      {/* Video stage */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black/90">
        <video
          ref={videoRef}
          src={media.url || undefined}
          poster={poster}
          muted={muted}
          loop={loop}
          playsInline
          preload="metadata"
          onClick={togglePlay}
          onLoadedMetadata={(e) => {
            setDuration(e.currentTarget.duration || 0)
            if (e.currentTarget.videoWidth > 0) {
              setNaturalSize({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight })
            }
            setPlaybackError(null)
          }}
          onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
          onPlay={() => setPlaying(true)}
          onPause={() => {
            setPlaying(false)
            releaseCanvasMediaPlayback(playerId)
          }}
          onEnded={() => {
            setPlaying(false)
            releaseCanvasMediaPlayback(playerId)
          }}
          onError={() => setPlaybackError('unsupported_video_codec')}
          className="h-full w-full cursor-pointer object-contain"
        />
        {playbackError ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/80 p-4 text-center text-[11.5px] text-white/90">
            <Video className="h-6 w-6 opacity-75" />
            <span>{t('canvas:media.videoCodecUnsupported', '当前编码不受 Chromium 内置解码支持')}</span>
            {displayPath ? (
              <button
                type="button"
                onClick={openExternal}
                className="inline-flex items-center gap-1 rounded-md border border-white/25 bg-white/10 px-2.5 py-1 text-[11px] hover:bg-white/20"
              >
                <ExternalLink className="h-3 w-3" />
                <span>{t('canvas:media.openDefaultPlayer', '用系统默认播放器打开')}</span>
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Scrub + compact studio control bar */}
      <div className={cn('shrink-0 border-t border-border/45 bg-[var(--bg-base)]', compact ? 'px-2.5 py-1.5' : 'px-3 py-2')}>
        <div
          role="slider"
          tabIndex={0}
          aria-label={t('canvas:media.videoProgress', '视频播放进度')}
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(currentTime)}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect()
            if (rect.width <= 0 || duration <= 0) return
            const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
            seekTo(ratio * duration)
          }}
          className="relative mb-1.5 flex h-3 cursor-pointer items-center"
        >
          <div className="relative h-1 w-full overflow-hidden rounded-full bg-foreground/15">
            <div
              className="h-full rounded-full bg-foreground transition-[width] duration-75"
              style={{ width: `${(progress * 100).toFixed(2)}%` }}
            />
          </div>
          {duration > 0
            ? markers.map((m) => (
                <span
                  key={m.id}
                  title={`${formatMediaTime(m.timeSec)} · ${m.label}`}
                  style={{ left: `${Math.min(100, Math.max(0, (m.timeSec / duration) * 100))}%` }}
                  className="pointer-events-none absolute top-0.5 h-2 w-1 -translate-x-1/2 rounded-full bg-amber-500"
                />
              ))
            : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-1 text-[10.5px] text-foreground-secondary">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={togglePlay}
              aria-label={playing ? t('canvas:media.pauseVideo', '暂停视频') : t('canvas:media.playVideo', '播放视频')}
              className="flex h-6 w-6 items-center justify-center rounded-md bg-foreground text-background hover:opacity-90"
            >
              {playing ? <PauseGlyph className="h-3 w-3" /> : <Play className="ml-0.5 h-3 w-3" />}
            </button>
            <span className="font-mono tabular-nums text-foreground">{formatMediaTime(currentTime)}</span>
            <span className="opacity-45">/</span>
            <span className="font-mono tabular-nums opacity-75">{formatMediaTime(duration)}</span>
            {!compact ? (
              <>
                <button
                  type="button"
                  onClick={() => stepFrame(-1)}
                  title={t('canvas:media.prevFrame', '上一帧')}
                  className="ml-1 rounded border border-border/55 px-1 py-0.5 font-mono text-[9.5px] hover:bg-[var(--bg-hover)] hover:text-foreground"
                >
                  -1f
                </button>
                <button
                  type="button"
                  onClick={() => stepFrame(1)}
                  title={t('canvas:media.nextFrame', '下一帧')}
                  className="rounded border border-border/55 px-1 py-0.5 font-mono text-[9.5px] hover:bg-[var(--bg-hover)] hover:text-foreground"
                >
                  +1f
                </button>
              </>
            ) : null}
            <button
              type="button"
              onClick={cycleSpeed}
              title={t('canvas:media.speed', '倍速')}
              className="rounded border border-border/55 bg-[var(--bg-1)] px-1 py-0.5 font-mono text-[10px] hover:text-foreground"
            >
              {speed}×
            </button>
            <button
              type="button"
              onClick={toggleMute}
              title={muted ? t('canvas:media.unmute', '取消静音') : t('canvas:media.mute', '静音')}
              className="flex h-5 w-5 items-center justify-center rounded hover:bg-foreground/[0.06] hover:text-foreground"
            >
              <VolumeGlyph muted={muted} className="h-3.5 w-3.5" />
            </button>
            {naturalSize && !compact ? (
              <span className="ml-1 font-mono text-[10px] opacity-65">
                {naturalSize.w}×{naturalSize.h}
              </span>
            ) : null}
          </div>

          <div className="flex items-center gap-0.5">
            {onCaptureFrame ? (
              <button
                type="button"
                onClick={captureFrame}
                title={t('canvas:media.captureFrameHint', '截取当前画面帧')}
                className="inline-flex h-5 items-center gap-0.5 rounded px-1.5 text-[10.5px] hover:bg-foreground/[0.06] hover:text-foreground"
              >
                <Scissors className="h-2.5 w-2.5" />
                <span>{t('canvas:media.captureFrame', '截帧')}</span>
              </button>
            ) : null}
            {onAddMarker ? (
              <button
                type="button"
                onClick={() => setMarkerDraft(markerDraft === null ? '' : null)}
                title={t('canvas:media.markerNote', '打点备注')}
                className="inline-flex h-5 items-center gap-0.5 rounded px-1.5 text-[10.5px] hover:bg-foreground/[0.06] hover:text-foreground"
              >
                <Plus className="h-2.5 w-2.5" />
                <span>{t('canvas:media.addMarker', '打点')}</span>
              </button>
            ) : null}
            {displayPath ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(displayPath).then(() => {
                      setCopiedPath(true)
                      window.setTimeout(() => setCopiedPath(false), 1200)
                    })
                  }}
                  title={t('canvas:media.copyPath', '复制路径: {{path}}', { path: displayPath })}
                  className="flex h-5 w-5 items-center justify-center rounded hover:bg-foreground/[0.06] hover:text-foreground"
                >
                  {copiedPath ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                </button>
                <button
                  type="button"
                  onClick={() => void ipcClient.invoke('shell.showItemInFolder', { path: displayPath })}
                  title={t('canvas:media.openFolder', '打开所在文件夹')}
                  className="flex h-5 w-5 items-center justify-center rounded hover:bg-foreground/[0.06] hover:text-foreground"
                >
                  <FolderOpen className="h-3 w-3" />
                </button>
              </>
            ) : null}
            <button
              type="button"
              onClick={toggleFullscreen}
              title={isFullscreen ? t('canvas:media.exitFullscreen', '退出全屏播放') : t('canvas:media.fullscreen', '全屏播放')}
              aria-label={isFullscreen ? t('canvas:media.exitFullscreen', '退出全屏播放') : t('canvas:media.fullscreen', '全屏播放')}
              className="flex h-5 w-5 items-center justify-center rounded hover:bg-foreground/[0.06] hover:text-foreground"
            >
              {isFullscreen ? <X className="h-3 w-3" /> : <Maximize2 className="h-2.5 w-2.5" />}
            </button>
            {onQuote ? (
              <button
                type="button"
                onClick={() =>
                  onQuote({
                    absPath: media.absPath,
                    filePath,
                    currentTimeSec: currentTime,
                    durationSec: duration || undefined,
                    width: naturalSize?.w,
                    height: naturalSize?.h,
                    markers,
                  })
                }
                title={t('canvas:media.quoteVideoHint', '引用路径与当前时间戳到对话')}
                className="inline-flex h-5 items-center gap-0.5 rounded border border-border/55 bg-background px-1.5 text-[10.5px] font-medium text-foreground-secondary hover:border-border hover:text-foreground"
              >
                <MessageSquarePlus className="h-2.5 w-2.5" />
                <span>{t('canvas:media.quote', '引用')}</span>
              </button>
            ) : null}
          </div>
        </div>

        {markerDraft !== null ? (
          <div className="mt-1.5 flex items-center gap-1.5">
            <span className="font-mono text-[10.5px] text-amber-600 dark:text-amber-400">
              {formatMediaTime(currentTime)}
            </span>
            <input
              type="text"
              autoFocus
              value={markerDraft}
              onChange={(e) => setMarkerDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitMarker()
                else if (e.key === 'Escape') setMarkerDraft(null)
              }}
              placeholder={t('canvas:media.frameMarkerPlaceholder', '输入此画面时间点备注…')}
              className="h-6 min-w-0 flex-1 rounded border border-border bg-background px-2 text-[11px] text-foreground outline-none"
            />
            <button
              type="button"
              onClick={commitMarker}
              className="h-6 rounded bg-foreground px-2 text-[10.5px] font-medium text-background"
            >
              {t('canvas:media.save', '保存')}
            </button>
          </div>
        ) : null}

        {markers.length > 0 ? (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {markers.map((m) => (
              <span
                key={m.id}
                className="inline-flex max-w-full items-center gap-1 rounded border border-amber-500/30 bg-amber-500/[0.08] px-1.5 py-0.5 text-[10.5px]"
              >
                <button
                  type="button"
                  onClick={() => seekTo(m.timeSec)}
                  className="flex min-w-0 items-center gap-1 text-left hover:underline"
                >
                  <span className="font-mono font-medium text-amber-700 dark:text-amber-300">
                    {formatMediaTime(m.timeSec)}
                  </span>
                  <span className="truncate text-foreground-secondary">{m.label}</span>
                </button>
                {onRemoveMarker ? (
                  <button
                    type="button"
                    onClick={() => onRemoveMarker(m.id)}
                    aria-label={t('canvas:media.deleteMarker', '删除标记')}
                    className="text-foreground-secondary/60 hover:text-destructive"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                ) : null}
              </span>
            ))}
          </div>
        ) : null}

        {caption ? <p className="mt-1 text-[11px] text-foreground-secondary/85">{caption}</p> : null}
        {!compact && title && displayPath ? (
          <div className="mt-1 truncate font-mono text-[10px] text-foreground-secondary/60" title={displayPath}>
            {displayPath}
          </div>
        ) : null}
      </div>
    </div>
  )
}

export function useMediaLabelMeta(filePath?: string): { name: string; kind: CanvasMediaKind } {
  return useMemo(() => {
    const clean = (filePath ?? '').trim()
    const name = clean.split(/[\\/]/).pop() || 'media'
    const kind = inferMediaKindFromPath(clean) ?? 'audio'
    return { name, kind }
  }, [filePath])
}
