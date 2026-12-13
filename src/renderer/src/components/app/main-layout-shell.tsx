import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { cn } from '@renderer/lib/utils'
import { isStageRightPanelId } from '@shared/right-panels'
import { useUIStore } from '@renderer/stores/ui-store'
import { resolveOpenTabIds, resolveVisibleDockPanels, useRightDockStore } from '@renderer/stores/right-dock-store'
import { PanelResizeEdge } from '@renderer/components/app/panel-resize-edge'
import { RightPanelCollapsedRail } from '@renderer/components/app/right-panel-collapsed-rail'
import { isRightPanelHidden } from '@renderer/lib/right-panel-visibility'

const RIGHT_COLLAPSED_RAIL_PX = 40
const MIN_CENTER_GAP = 480
const MIN_STAGE = 440
const MIN_SIDEBAR_PX = 200
const SIDEBAR_DRAG_COLLAPSE_PX = 64
const SIDEBAR_DRAG_REOPEN_PX = 100
const MIN_RIGHT_PANEL_PX = 280

export function MainLayoutShell({
  left,
  center,
  right,
  bottom,
  bottomOpen = false,
  bottomHeight = 0,
}: {
  left: ReactNode
  center: ReactNode
  right: ReactNode
  bottom?: ReactNode
  bottomOpen?: boolean
  bottomHeight?: number
}) {
  const leftCollapsed = useUIStore((s) => s.sidebarCollapsed)
  const leftWidth = useUIStore((s) => s.sidebarWidth)
  const rightCollapsedPref = useUIStore((s) => s.rightPanelCollapsed)
  const rightExpandedOnNarrow = useUIStore((s) => s.rightPanelExpandedOnNarrow)
  const rightWidth = useUIStore((s) => s.rightPanelWidth)
  const rightBrowserWidth = useUIStore((s) => s.rightPanelBrowserWidth)
  const railIcons = useUIStore((s) => s.rightPanelRailIcons) && right != null
  const activePanel = useUIStore((s) => s.activePanel)
  const rightPanelCatalog = useUIStore((s) => s.rightPanelCatalog)
  const rightPanelOrder = useUIStore((s) => s.rightPanelOrder)
  const filesPreviewChatExpand = useUIStore((s) => s.filesPreviewChatExpand)
  const browserChatExpand = useUIStore((s) => s.browserChatExpand)
  const canvasChatExpand = useUIStore((s) => s.canvasChatExpand)

  const openTabIds = useRightDockStore((s) => s.openTabIds)
  const bottomTabIds = useRightDockStore((s) => s.bottomTabIds)
  const dockTopActive = useRightDockStore((s) => s.topActive)
  const dockBottomActive = useRightDockStore((s) => s.bottomActive)

  const compactSplit = useRightDockStore(s => s.compactSplit)
  const { browserShowingInDock, stageShowingInDock } = useMemo(() => {
    const baseOrder = rightPanelOrder.length ? rightPanelOrder : rightPanelCatalog.map((c) => c.id)
    const catalogIds = rightPanelCatalog.map((c) => c.id)
    const availableIds = [...baseOrder, ...catalogIds.filter((id) => !baseOrder.includes(id))]
    const openIds = resolveOpenTabIds(availableIds, openTabIds)
    const { topActive, bottomActive } = resolveVisibleDockPanels(openIds, activePanel, {
      bottomTabIds,
      compactSplit,
      topActive: dockTopActive,
      bottomActive: dockBottomActive,
    })
    return {
      browserShowingInDock: topActive === 'browser' || bottomActive === 'browser',
      stageShowingInDock: isStageRightPanelId(topActive) || isStageRightPanelId(bottomActive),
    }
  }, [compactSplit, rightPanelOrder, rightPanelCatalog, openTabIds, activePanel, rightCollapsedPref, bottomTabIds, dockTopActive, dockBottomActive])

  const [{ width: windowWidth, zoom }, setWindowMetrics] = useState(() => ({
    width: window.innerWidth, zoom: Number(document.documentElement.style.zoom) || 1,
  }))
  const [shellWidth, setShellWidth] = useState(0)
  // Use the grid content box: the activity rail and CSS zoom have already been accounted for.
  const layoutWidth = shellWidth || windowWidth / zoom
  const rightCollapsed = right == null || isRightPanelHidden({ collapsed: rightCollapsedPref, expandedOnNarrow: rightExpandedOnNarrow, windowWidth })
  const minRight = stageShowingInDock ? MIN_STAGE : MIN_RIGHT_PANEL_PX
  const focusOnly = !rightCollapsed && layoutWidth < minRight + MIN_CENTER_GAP
  const filesChatPreview = !rightCollapsed && (focusOnly || filesPreviewChatExpand || browserChatExpand || canvasChatExpand)
  const railPx = rightCollapsed && railIcons ? RIGHT_COLLAPSED_RAIL_PX : 0
  const spaceForLeft = layoutWidth - MIN_CENTER_GAP - (rightCollapsed ? railPx : minRight)
  const leftHidden = leftCollapsed || spaceForLeft < MIN_SIDEBAR_PX
  const effectiveLeft = leftHidden ? 0 : Math.min(leftWidth, spaceForLeft, Math.round(layoutWidth * 0.4))
  const space = layoutWidth - effectiveLeft
  const preferred = stageShowingInDock ? rightBrowserWidth : rightWidth
  const defaultStage = stageShowingInDock && rightBrowserWidth === 600 && leftHidden
  const rightCol = rightCollapsed ? railPx : Math.max(minRight, Math.min(preferred, space - (defaultStage ? 500 : MIN_CENTER_GAP)))
  const gridCols = filesChatPreview
    ? `${effectiveLeft}px 0px minmax(0, 1fr)`
    : `${effectiveLeft}px minmax(0, 1fr) ${rightCol}px`

  useLayoutEffect(() => {
    useRightDockStore.setState({ focusOnly })
  }, [focusOnly])
  const [leftDragging, setLeftDragging] = useState(false)
  const [rightDragging, setRightDragging] = useState(false)
  const shellRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = shellRef.current!
    const measure = () => {
      setWindowMetrics({ width: window.innerWidth, zoom: Number(document.documentElement.style.zoom) || 1 })
      setShellWidth(el.clientWidth)
    }
    measure()
    const observer = new ResizeObserver(([entry]) => { if (entry) setShellWidth(Math.floor(entry.contentRect.width)) })
    observer.observe(el)
    window.addEventListener('resize', measure)
    return () => { observer.disconnect(); window.removeEventListener('resize', measure) }
  }, [])
  const leftDragRef = useRef(false)
  const leftDragStartWidthRef = useRef(leftWidth)
  const leftDragCollapsedRef = useRef(false)
  const rightDragRef = useRef(false)
  const setLeftWidth = useUIStore((s) => s.setSidebarWidth)
  const setLeftCollapsed = useUIStore((s) => s.setSidebarCollapsed)
  const setRightWidth = useUIStore((s) => s.setRightPanelWidth)
  const setRightBrowserWidth = useUIStore((s) => s.setRightPanelBrowserWidth)

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!leftDragRef.current && !rightDragRef.current) return
      const zoom = Number(document.documentElement.style.zoom) || 1
      const shellRect = shellRef.current?.getBoundingClientRect()
      const leftOrigin = shellRect ? shellRect.left : 0
      const rightEdge = shellRect ? shellRect.right : window.innerWidth
      const availableW = (shellRect && shellRect.width > 0 ? shellRect.width : window.innerWidth) / zoom
      if (leftDragRef.current) {
        const rawLeftW = (e.clientX - leftOrigin) / zoom
        if (!leftDragCollapsedRef.current && rawLeftW < SIDEBAR_DRAG_COLLAPSE_PX) {
          leftDragCollapsedRef.current = true
          setLeftCollapsed(true)
        } else if (leftDragCollapsedRef.current && rawLeftW >= SIDEBAR_DRAG_REOPEN_PX) {
          leftDragCollapsedRef.current = false
          setLeftCollapsed(false)
          setLeftWidth(rawLeftW)
        } else if (!leftDragCollapsedRef.current) {
          setLeftWidth(rawLeftW)
        }
      }
      if (rightDragRef.current) {
        const maxRight = availableW - effectiveLeft - MIN_CENTER_GAP
        const nextW = Math.max(minRight, Math.min((rightEdge - e.clientX) / zoom, maxRight))
        if (stageShowingInDock) setRightBrowserWidth(nextW)
        else setRightWidth(nextW)
      }
    }
    const onUp = (event: MouseEvent | FocusEvent) => {
      if (event instanceof MouseEvent && event.button !== 0) return
      if (leftDragRef.current || rightDragRef.current) {
        if (leftDragRef.current && leftDragCollapsedRef.current) {
          setLeftWidth(leftDragStartWidthRef.current)
        }
        leftDragRef.current = false
        leftDragCollapsedRef.current = false
        rightDragRef.current = false
        setLeftDragging(false)
        setRightDragging(false)
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
      }
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    window.addEventListener('blur', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      window.removeEventListener('blur', onUp)
    }
  }, [setLeftWidth, setLeftCollapsed, setRightWidth, setRightBrowserWidth, effectiveLeft, minRight, stageShowingInDock])




  const startLeftDrag = (e: React.MouseEvent) => {
    e.preventDefault()
    leftDragStartWidthRef.current = useUIStore.getState().sidebarWidth
    leftDragCollapsedRef.current = false
    leftDragRef.current = true
    setLeftDragging(true)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }

  const startRightDrag = (e: React.MouseEvent) => {
    e.preventDefault()
    rightDragRef.current = true
    setRightDragging(true)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }

  return (
    <div
      ref={shellRef}
      data-auto-collapsed={leftHidden && !leftCollapsed || undefined}
      data-focus-only={focusOnly || undefined}
      data-browser-resizing={browserShowingInDock && (rightDragging || leftDragging) ? 'true' : undefined}
      className={cn(
        'shell-three-col min-h-0 flex-1',
        filesChatPreview && 'shell-files-chat-preview',
        leftDragging && 'shell-left-dragging',
        rightDragging && 'shell-right-dragging',
        rightCollapsed && !filesChatPreview && (railIcons ? 'shell-right-rail-only' : 'shell-right-hidden-clean'),
      )}
      style={{
        gridTemplateColumns: gridCols,
        ...(bottom ? { gridTemplateRows: `minmax(0, 1fr) ${bottomOpen ? Math.round(bottomHeight) : 0}px` } : {}),
      }}
    >
      <div
        className={cn(
          'shell-track-left relative flex min-w-0 flex-row items-stretch overflow-hidden',
          leftHidden && 'shell-track-collapsed',
        )}
        style={{ background: 'var(--surface-sidebar)', ...(bottom ? { gridRow: '1 / span 2' } : {}) }}
        aria-hidden={leftHidden}
        {...(leftHidden ? { inert: '' } : {})}
      >
        <div
          className={cn(
            'shell-track-inner h-full min-h-0 min-w-0 flex-1',
            leftHidden && 'pointer-events-none',
          )}
        >
          {left}
        </div>
        {!leftHidden && (
          <PanelResizeEdge side="left" dragging={leftDragging} onMouseDown={startLeftDrag} />
        )}
      </div>

      <div
        className={cn(
          'shell-track-center min-w-0',
          filesChatPreview && 'pointer-events-none',
        )}
        style={filesChatPreview ? { visibility: 'hidden' as const } : undefined}
        aria-hidden={filesChatPreview}
      >
        {center}
      </div>

      <div
        className={cn(
          'shell-track-right relative flex min-w-0 flex-row items-stretch overflow-visible',
          rightCollapsed && 'shell-track-right-rail',
        )}
        style={{ background: rightCollapsed ? 'var(--surface-sidebar)' : 'var(--bg-base)' }}
      >
        {!rightCollapsed && !filesChatPreview ? (
          <PanelResizeEdge side="right" dragging={rightDragging} onMouseDown={startRightDrag} />
        ) : null}
        {rightCollapsed && !filesChatPreview ? (
          railIcons ? <RightPanelCollapsedRail /> : null
        ) : (
          <div className="shell-track-inner flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {right}
          </div>
        )}
      </div>

      {bottom ? (
        <div
          className={cn('shell-track-bottom min-h-0 min-w-0 overflow-hidden', !bottomOpen && 'invisible')}
          style={{ gridColumn: '2 / span 2', gridRow: 2 }}
        >
          {bottom}
        </div>
      ) : null}
    </div>
  )
}
