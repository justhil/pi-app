package dev.pi.remote.app.ui.canvas

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.view.InputDevice
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import dev.pi.remote.R
import dev.pi.remote.app.data.AttachmentPrep
import dev.pi.remote.app.data.RemoteCanvasEvent
import dev.pi.remote.app.data.RemoteRepository
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.Banner
import dev.pi.remote.app.ui.ConnectionBanner
import dev.pi.remote.app.ui.Dot
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.PrimaryButton
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.QuietSwitch
import dev.pi.remote.app.ui.Segmented
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.canvas.CanvasBoardReducer
import dev.pi.remote.canvas.CanvasStrokeEngine
import dev.pi.remote.net.HostConnection
import dev.pi.remote.net.LinkTier
import dev.pi.remote.protocol.CanvasBoardBg
import dev.pi.remote.protocol.CanvasBoardSnapshot
import dev.pi.remote.protocol.CanvasEphemeralFrame
import dev.pi.remote.protocol.CanvasNodeWire
import dev.pi.remote.protocol.CanvasPageFrame
import dev.pi.remote.protocol.CanvasPatchBody
import dev.pi.remote.protocol.CanvasStroke
import dev.pi.remote.protocol.CanvasStrokeBBox
import dev.pi.remote.protocol.CanvasSummary
import dev.pi.remote.protocol.Cursor
import java.util.UUID
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Unified board transaction entry supporting Undo/Redo across strokes, cards (`note`/`image`/`diagram`), and PDF pages.
 */
private data class BoardHistoryEdit(
    val addedStrokes: List<CanvasStroke> = emptyList(),
    val removedStrokes: List<CanvasStroke> = emptyList(),
    val addedNodes: List<CanvasNodeWire> = emptyList(),
    val removedNodes: List<CanvasNodeWire> = emptyList(),
    val addedPages: List<CanvasPageFrame> = emptyList(),
    val removedPages: List<CanvasPageFrame> = emptyList(),
) {
    val isNoOp: Boolean
        get() = addedStrokes.isEmpty() && removedStrokes.isEmpty() &&
            addedNodes.isEmpty() && removedNodes.isEmpty() &&
            addedPages.isEmpty() && removedPages.isEmpty()

    fun toForwardPatch(): CanvasPatchBody {
        val addedStrokeIdSet = addedStrokes.map { it.id }.toSet()
        val addedNodeIdSet = addedNodes.map { it.id }.toSet()
        val addedPageIdSet = addedPages.map { it.id }.toSet()
        return CanvasPatchBody(
            upsertStrokes = addedStrokes.takeIf { it.isNotEmpty() },
            removeStrokeIds = removedStrokes.map { it.id }.filter { it !in addedStrokeIdSet }.takeIf { it.isNotEmpty() },
            upsertNodes = addedNodes.takeIf { it.isNotEmpty() },
            removeNodeIds = removedNodes.map { it.id }.filter { it !in addedNodeIdSet }.takeIf { it.isNotEmpty() },
            upsertPages = addedPages.takeIf { it.isNotEmpty() },
            removePageIds = removedPages.map { it.id }.filter { it !in addedPageIdSet }.takeIf { it.isNotEmpty() },
        )
    }

    fun invert(): BoardHistoryEdit = BoardHistoryEdit(
        addedStrokes = removedStrokes,
        removedStrokes = addedStrokes,
        addedNodes = removedNodes,
        removedNodes = addedNodes,
        addedPages = removedPages,
        removedPages = addedPages,
    )
}

private data class AiAskRequest(
    val region: CanvasStrokeBBox?,
    val page: CanvasPageFrame?,
    val focusNodeIds: List<String> = emptyList(),
)

private val INK_COLOR_PRESETS = listOf(
    "ink" to Color(0xFF18181B),
    "#2563EB" to Color(0xFF2563EB),
    "#E11D48" to Color(0xFFE11D48),
    "#16A34A" to Color(0xFF16A34A),
    "#D97706" to Color(0xFFD97706),
    "#9333EA" to Color(0xFF9333EA),
)

private val HIGHLIGHTER_COLOR_PRESETS = listOf(
    "#FACC15" to Color(0xFFFACC15),
    "#4ADE80" to Color(0xFF4ADE80),
    "#38BDF8" to Color(0xFF38BDF8),
    "#FB7185" to Color(0xFFFB7185),
    "#C084FC" to Color(0xFFC084FC),
)

private val NOTE_TONE_PRESETS = listOf(
    "neutral" to "默认",
    "blue" to "蓝",
    "emerald" to "绿",
    "amber" to "黄",
    "rose" to "红",
)

private val MOBILE_PEN_BRUSHES = listOf(
    "gel" to "压感",
    "fountain" to "斜尖",
    "speed" to "走珠",
    "taper" to "毛笔",
    "fineliner" to "针管",
    "dashed" to "虚线",
)

private val PEN_WIDTH_PRESETS = listOf(2.4f, 3.8f, 6.2f)
private val HIGHLIGHTER_WIDTH_PRESETS = listOf(14f, 22f, 32f)
private val ERASER_RADIUS_PRESETS = listOf(10f, 22f, 38f, 56f)

@Composable
fun CanvasScreen(
    repo: RemoteRepository,
    sessionKey: String,
    initialBoardId: String? = null,
    onBack: () -> Unit,
    onOpenStylusSettings: () -> Unit = {},
) {
    val context = LocalContext.current
    val hostView = androidx.compose.ui.platform.LocalView.current
    val stylusBridge = LocalStylusBridge.current
    val scope = rememberCoroutineScope()
    val connection by repo.connection.collectAsState()
    val linkQuality by repo.linkQuality.collectAsState()
    val allCanvasOutbox by repo.canvasOutbox.collectAsState()
    // Scope AI streaming state via `distinctUntilChanged()` so 60fps chat tokens NEVER recompose the Canvas!
    val aiRunning by remember(sessionKey) {
        repo.timelines.map { m ->
            val tl = m[sessionKey]
            tl?.state?.running == true || tl?.turns?.lastOrNull()?.running == true
        }.distinctUntilChanged()
    }.collectAsState(initial = false)
    val ready = connection is HostConnection.State.Ready
    val canWrite = repo.canWrite

    // Frame-0 Synchronous Memory Peek: mount `NativeInkStage` + `eagerInit()` on the VERY FIRST Compose frame (0ms wait!)
    val frame0Boot = remember(sessionKey) {
        val memBoards = repo.peekLocalCanvasBoardsSync(sessionKey)
        val pendingOps = repo.canvasOutbox.value.filter { it.sessionKey == sessionKey }
        val replayed = memBoards.map { snap ->
            var cur = snap
            for (op in pendingOps) {
                if (op.boardId == cur.id) cur = CanvasBoardReducer.applyPatch(cur, op.patch, op.createdAt)
            }
            cur
        }
        val chosen = replayed.firstOrNull { it.id == initialBoardId } ?: replayed.firstOrNull()
        if (chosen != null) {
            Triple(replayed, chosen, false)
        } else if (repo.canWrite) {
            val instantDraft = CanvasBoardSnapshot(
                id = "board-${UUID.randomUUID().toString().take(8)}",
                title = "画板",
                source = "user",
                pinned = false,
                layout = "free",
                nodes = emptyList(),
                edges = emptyList(),
                strokes = emptyList(),
                pages = null,
                background = CanvasBoardBg(pattern = "dots", tone = "default"),
                updatedAt = System.currentTimeMillis(),
            )
            Triple(emptyList<CanvasBoardSnapshot>(), instantDraft, true)
        } else {
            Triple(emptyList<CanvasBoardSnapshot>(), null, false)
        }
    }

    var boards by remember(sessionKey) {
        mutableStateOf(
            frame0Boot.first.map { b ->
                CanvasSummary(
                    id = b.id,
                    title = b.title,
                    subtitle = b.subtitle,
                    source = b.source,
                    pinned = b.pinned,
                    nodeCount = b.nodes.size,
                    strokeCount = b.strokes.size,
                    pageCount = b.pages?.size ?: 0,
                    activePeerCount = 1,
                    updatedAt = b.updatedAt,
                    filePath = b.filePath,
                )
            },
        )
    }
    var activeBoardId by remember(sessionKey) { mutableStateOf(frame0Boot.second?.id ?: initialBoardId) }
    var activeBoard by remember(sessionKey) { mutableStateOf<CanvasBoardSnapshot?>(frame0Boot.second) }
    var isAutoLocalDraft by remember(sessionKey) { mutableStateOf(frame0Boot.third) }
    var isUserGestureActive by remember { mutableStateOf(false) }
    var deferredServerSnapshot by remember(sessionKey) { mutableStateOf<CanvasBoardSnapshot?>(null) }
    var cursor by remember(sessionKey) { mutableStateOf<Cursor?>(null) }
    var activePeerCount by remember { mutableIntStateOf(1) }
    var loading by remember { mutableStateOf(false) }
    var busyStatus by remember { mutableStateOf<String?>(null) }
    var toastBanner by remember { mutableStateOf<String?>(null) }
    var stylusHudLabel by remember { mutableStateOf<String?>(null) }

    // Viewport state held as `MutableState` and deferred to Draw-phase readers -> 0 recompositions during 144Hz pan/zoom!
    val viewportState = remember { mutableStateOf(CanvasViewport()) }
    var stageSize by remember { mutableStateOf(IntSize.Zero) }
    var fittedBoardId by remember { mutableStateOf<String?>(null) }
    var selection by remember(activeBoardId) { mutableStateOf<CanvasBoardReducer.LassoSelection?>(null) }
    var activeTool by rememberSaveable { mutableStateOf(MobileCanvasTool.PEN) }
    var lastInkToolBeforeEraser by rememberSaveable { mutableStateOf(MobileCanvasTool.PEN) }
    var lastShapeTool by rememberSaveable { mutableStateOf(MobileCanvasTool.RECT) }
    var inkBrush by rememberSaveable { mutableStateOf("gel") }
    val brushWidths = remember {
        mutableStateMapOf(
            "gel" to 3.8f,
            "fountain" to 5.6f,
            "speed" to 4.2f,
            "taper" to 5.2f,
            "fineliner" to 2.4f,
            "dashed" to 2.6f,
        )
    }
    val prefDefaultStab = stylusBridge?.prefs?.defaultStabilizeLevel?.collectAsState()?.value ?: 0
    val prefDefaultRaw = stylusBridge?.prefs?.defaultRawInput?.collectAsState()?.value ?: false
    var stabilizeLevel by rememberSaveable { mutableIntStateOf(prefDefaultStab) }
    var rawInputMode by rememberSaveable { mutableStateOf(prefDefaultRaw) }
    var highlighterStraight by rememberSaveable { mutableStateOf(false) }
    var shapeDashed by rememberSaveable { mutableStateOf(false) }
    var eraserMode by rememberSaveable { mutableStateOf("stroke") }
    var eraserRadius by rememberSaveable { mutableStateOf(22f) }
    var allowEraseAi by rememberSaveable { mutableStateOf(false) }
    var scribbleErase by rememberSaveable { mutableStateOf(false) }
    var showSubDock by rememberSaveable { mutableStateOf(true) }
    var dockCollapsed by rememberSaveable { mutableStateOf(false) }
    var dockHasCustomPos by rememberSaveable { mutableStateOf(false) }
    var dockRx by rememberSaveable { mutableFloatStateOf(0.5f) }
    var dockRy by rememberSaveable { mutableFloatStateOf(0.92f) }
    var dockSize by remember { mutableStateOf(IntSize.Zero) }
    var canvasAskPending by remember { mutableStateOf(false) }

    LaunchedEffect(aiRunning) {
        if (!aiRunning && canvasAskPending) {
            canvasAskPending = false
        }
    }
    var inkColorHex by rememberSaveable { mutableStateOf("ink") }
    var highlighterColorHex by rememberSaveable { mutableStateOf("#FACC15") }
    var highlighterSize by rememberSaveable { mutableStateOf(22f) }
    // Auto-detect paired/connected stylus (e.g. Lenovo Tab Pen Pro / Pencil) at open, and also auto-switch
    // immediately on first stylus hover (`OnGenericMotionListener`) or touch (`TOOL_TYPE_STYLUS`).
    val hasConnectedStylusAccessory = remember {
        runCatching {
            val penNameRe = Regex("\\b(pen|stylus|pencil)\\b", RegexOption.IGNORE_CASE)
            InputDevice.getDeviceIds().any { id ->
                val dev = InputDevice.getDevice(id) ?: return@any false
                if (dev.isVirtual) return@any false
                val hasStylusSource = (dev.sources and InputDevice.SOURCE_STYLUS) == InputDevice.SOURCE_STYLUS
                (dev.isExternal && (hasStylusSource || penNameRe.containsMatchIn(dev.name))) ||
                    penNameRe.containsMatchIn(dev.name)
            }
        }.getOrDefault(false)
    }
    var stylusDetected by rememberSaveable { mutableStateOf(hasConnectedStylusAccessory) }
    val prefPenFingerMode = stylusBridge?.prefs?.penFingerMode?.collectAsState()?.value ?: 0
    val prefTwoFingerUndo = stylusBridge?.prefs?.twoFingerUndo?.collectAsState()?.value ?: true
    val prefHoldShapeSnap = stylusBridge?.prefs?.holdShapeSnap?.collectAsState()?.value ?: true
    val penOnlyDraw = when (prefPenFingerMode) {
        1 -> true
        2 -> false
        else -> stylusDetected
    }
    var showGradingLayer by remember { mutableStateOf(true) }

    LaunchedEffect(stylusHudLabel) {
        if (stylusHudLabel != null) {
            kotlinx.coroutines.delay(950)
            stylusHudLabel = null
        }
    }

    // Sheets & Modals
    var boardPickerOpen by remember { mutableStateOf(false) }
    var insertSheetOpen by remember { mutableStateOf(false) }
    var shapePickerOpen by remember { mutableStateOf(false) }
    var editingBoardTitle by remember { mutableStateOf("") }
    var editingNoteTarget by remember { mutableStateOf<CanvasNodeWire?>(null) }
    var creatingNewNote by remember { mutableStateOf(false) }
    var inspectingNode by remember { mutableStateOf<CanvasNodeWire?>(null) }
    var aiSubmitTarget by remember { mutableStateOf<AiAskRequest?>(null) }
    var customAiPrompt by remember { mutableStateOf("") }

    // Full transaction Undo / Redo stacks & local-first opId deduplication ring per board
    val undoStack = remember(activeBoardId) { mutableStateListOf<BoardHistoryEdit>() }
    val redoStack = remember(activeBoardId) { mutableStateListOf<BoardHistoryEdit>() }
    val localSentOpIds = remember(activeBoardId) { LinkedHashSet<String>() }

    fun rememberLocalOpId(opId: String) {
        localSentOpIds.add(opId)
        while (localSentOpIds.size > 256) {
            val first = localSentOpIds.iterator().next()
            localSentOpIds.remove(first)
        }
    }

    val assetBitmaps = remember(sessionKey) { mutableStateMapOf<String, Bitmap>() }
    val remoteEphemeral = remember(activeBoardId) { mutableStateMapOf<String, CanvasEphemeralFrame>() }

    LaunchedEffect(toastBanner) {
        if (toastBanner != null) {
            kotlinx.coroutines.delay(2400)
            toastBanner = null
        }
    }

    fun fitWorldBoxToViewport(box: CanvasStrokeBBox, preferTopAlign: Boolean = false) {
        if (stageSize.width <= 0 || stageSize.height <= 0) return
        val bw = (box.maxX - box.minX).coerceAtLeast(180.0).toFloat()
        val bh = (box.maxY - box.minY).coerceAtLeast(180.0).toFloat()
        val availW = (stageSize.width - 48f).coerceAtLeast(160f)
        val availH = (stageSize.height - 180f).coerceAtLeast(160f)
        val z = min(availW / bw, if (preferTopAlign) availW / bw else availH / bh).coerceIn(0.28f, 1.5f)
        val px = (stageSize.width - bw * z) / 2f - box.minX.toFloat() * z
        val py = if (preferTopAlign) {
            42f - box.minY.toFloat() * z
        } else {
            (stageSize.height - 80f - bh * z) / 2f - box.minY.toFloat() * z
        }
        viewportState.value = CanvasViewport(panX = px, panY = py, zoom = z)
    }

    fun fitBoardToViewport(b: CanvasBoardSnapshot) {
        if (stageSize.width <= 0 || stageSize.height <= 0) return
        val hasContent = !b.pages.isNullOrEmpty() || b.nodes.isNotEmpty() || b.strokes.isNotEmpty()
        if (!hasContent) {
            viewportState.value = CanvasViewport(panX = 24f, panY = 24f, zoom = 1f)
            return
        }
        val firstPage = b.pages?.minByOrNull { it.index }
        if (firstPage != null && b.nodes.isEmpty()) {
            fitWorldBoxToViewport(
                CanvasStrokeBBox(
                    firstPage.x.toDouble(),
                    firstPage.y.toDouble(),
                    (firstPage.x + firstPage.w).toDouble(),
                    (firstPage.y + firstPage.h).toDouble(),
                ),
                preferTopAlign = true,
            )
        } else {
            fitWorldBoxToViewport(InkInterop.computeBoardWorldBounds(b, showGradingLayer))
        }
    }

    fun resetZoomTo100() {
        val curVp = viewportState.value
        if (stageSize.width <= 0 || stageSize.height <= 0) {
            viewportState.value = curVp.copy(zoom = 1f)
            return
        }
        val cx = stageSize.width / 2f
        val cy = (stageSize.height - 80f) / 2f
        val (wx, wy) = curVp.screenToWorld(cx, cy)
        viewportState.value = CanvasViewport(
            panX = cx - wx.toFloat(),
            panY = cy - wy.toFloat(),
            zoom = 1f,
        )
    }

    fun currentViewportCenterWorld(): Pair<Int, Int> {
        val sx = if (stageSize.width > 0) stageSize.width / 2f else 420f
        val sy = if (stageSize.height > 0) (stageSize.height - 96f) / 2f else 360f
        val (wx, wy) = viewportState.value.screenToWorld(sx, sy)
        return wx.roundToInt() to wy.roundToInt()
    }

    fun boardToSummary(b: CanvasBoardSnapshot): CanvasSummary = CanvasSummary(
        id = b.id,
        title = b.title,
        subtitle = b.subtitle,
        source = b.source,
        pinned = b.pinned,
        nodeCount = b.nodes.size,
        strokeCount = b.strokes.size,
        pageCount = b.pages?.size ?: 0,
        activePeerCount = if (b.id == activeBoardId) activePeerCount else 1,
        updatedAt = b.updatedAt,
        filePath = b.filePath,
    )

    fun makeBlankLocalBoard(title: String = "画板"): CanvasBoardSnapshot = CanvasBoardSnapshot(
        id = "board-${UUID.randomUUID().toString().take(8)}",
        title = title,
        source = "user",
        pinned = false,
        layout = "free",
        nodes = emptyList(),
        edges = emptyList(),
        strokes = emptyList(),
        pages = null,
        background = CanvasBoardBg(pattern = "dots", tone = "default"),
        updatedAt = System.currentTimeMillis(),
    )

    fun ensureAutoDraftPromoted(cur: CanvasBoardSnapshot) {
        if (!isAutoLocalDraft) return
        isAutoLocalDraft = false
        val summary = boardToSummary(cur)
        if (boards.none { it.id == cur.id }) {
            boards = listOf(summary) + boards
        }
        repo.enqueueCanvasCreate(sessionKey, cur)
    }

    // Cold-Disk Async Hydration (only upgrades Frame-0 blank draft if user hasn't started writing yet!)
    LaunchedEffect(sessionKey) {
        val localBoards = repo.loadLocalCanvasBoards(sessionKey)
        if (localBoards.isEmpty()) return@LaunchedEffect
        val pendingForSession = repo.canvasOutbox.value.filter { it.sessionKey == sessionKey }
        val hydratedBoards = localBoards.map { snap ->
            var cur = snap
            for (op in pendingForSession) {
                if (op.boardId == cur.id) {
                    cur = CanvasBoardReducer.applyPatch(cur, op.patch, op.createdAt)
                }
            }
            cur
        }
        boards = hydratedBoards.map(::boardToSummary)
        val cur = activeBoard
        val untouchedDraft = isAutoLocalDraft && cur != null &&
            cur.strokes.isEmpty() && cur.nodes.isEmpty() && cur.pages.isNullOrEmpty() && !isUserGestureActive
        if (cur == null || untouchedDraft) {
            val chosen = hydratedBoards.firstOrNull { it.id == initialBoardId } ?: hydratedBoards.first()
            activeBoardId = chosen.id
            activeBoard = chosen
            editingBoardTitle = chosen.title
            showGradingLayer = chosen.hideGradingLayer != true
            isAutoLocalDraft = false
        }
    }

    // Apply any deferred background server snapshot cleanly the instant the user lifts their pen/finger!
    LaunchedEffect(isUserGestureActive) {
        if (!isUserGestureActive) {
            val pendingSnap = deferredServerSnapshot ?: return@LaunchedEffect
            deferredServerSnapshot = null
            val cur = activeBoard
            if (cur == null || (isAutoLocalDraft && cur.strokes.isEmpty() && cur.nodes.isEmpty())) {
                activeBoardId = pendingSnap.id
                activeBoard = pendingSnap
                editingBoardTitle = pendingSnap.title
                showGradingLayer = pendingSnap.hideGradingLayer != true
                isAutoLocalDraft = false
                repo.saveLocalCanvasBoard(sessionKey, pendingSnap)
                if (fittedBoardId != pendingSnap.id) {
                    fittedBoardId = pendingSnap.id
                    fitBoardToViewport(pendingSnap)
                }
            } else if (cur.id == pendingSnap.id) {
                var merged = pendingSnap
                for (op in repo.canvasOutbox.value) {
                    if (op.sessionKey == sessionKey && op.boardId == pendingSnap.id) {
                        merged = CanvasBoardReducer.applyPatch(merged, op.patch, op.createdAt)
                    }
                }
                activeBoard = merged
                repo.saveLocalCanvasBoard(sessionKey, merged)
            }
        }
    }

    // Debounced background local disk persistence whenever the active board changes (never drops strokes on crash/reconnect)
    LaunchedEffect(activeBoard?.id, activeBoard?.updatedAt) {
        val b = activeBoard ?: return@LaunchedEffect
        if (isAutoLocalDraft && b.strokes.isEmpty() && b.nodes.isEmpty() && b.pages.isNullOrEmpty()) return@LaunchedEffect
        kotlinx.coroutines.delay(350)
        repo.saveLocalCanvasBoard(sessionKey, b)
    }

    suspend fun openAndHydrateBoard(boardId: String, useCursor: Boolean = false) {
        val hasLocalUnsent = repo.canvasOutbox.value.any { it.sessionKey == sessionKey && it.boardId == boardId }
        val cur = if (useCursor) cursor else null
        repo.canvasOpen(sessionKey, boardId, cur)
            .onSuccess { res ->
                cursor = Cursor(res.epoch, res.seq)
                activePeerCount = res.activePeerCount
                activeBoardId = boardId
                isAutoLocalDraft = false
                val snap = res.board
                if (res.kind == "snapshot" && snap != null) {
                    if (isUserGestureActive) {
                        // NEVER interrupt an in-progress pen stroke or jump viewport mid-writing! Defer until pen lifts.
                        deferredServerSnapshot = snap
                        return@onSuccess
                    }
                    // Re-apply any un-flushed local outbox edits on top of the server snapshot so local ink NEVER disappears!
                    var merged: CanvasBoardSnapshot = snap
                    if (hasLocalUnsent) {
                        for (op in repo.canvasOutbox.value) {
                            if (op.sessionKey == sessionKey && op.boardId == boardId) {
                                merged = CanvasBoardReducer.applyPatch(merged, op.patch, op.createdAt)
                            }
                        }
                    }
                    activeBoard = merged
                    editingBoardTitle = merged.title
                    showGradingLayer = merged.hideGradingLayer != true
                    repo.saveLocalCanvasBoard(sessionKey, merged)
                    if (fittedBoardId != boardId) {
                        fittedBoardId = boardId
                        fitBoardToViewport(merged)
                    }
                } else if (res.kind == "replay") {
                    var current = activeBoard
                    if (current != null) {
                        for (sp in res.patches.orEmpty()) {
                            if (sp.patch.opId != null && sp.patch.opId in localSentOpIds) continue
                            current = CanvasBoardReducer.applyPatch(current!!, sp.patch, sp.updatedAt)
                        }
                        activeBoard = current
                        current?.let { repo.saveLocalCanvasBoard(sessionKey, it) }
                    }
                }
            }
            .onFailure { e ->
                // Local-first: if opening from server fails while offline, keep showing cached local board silently
                if (activeBoard == null) {
                    val localFallback = repo.loadLocalCanvasBoards(sessionKey).firstOrNull { it.id == boardId }
                    if (localFallback != null) {
                        activeBoardId = localFallback.id
                        activeBoard = localFallback
                        editingBoardTitle = localFallback.title
                        isAutoLocalDraft = false
                    } else {
                        toastBanner = e.message ?: "打开画板失败"
                    }
                }
            }
    }

    suspend fun refreshBoards(autoOpen: Boolean = true) {
        if (!ready) return
        val curActive = activeBoard
        val hasLocalUnsentForActive = curActive != null &&
            repo.canvasOutbox.value.any { it.sessionKey == sessionKey && it.boardId == curActive.id }
        repo.canvasList(sessionKey)
            .onSuccess { res ->
                // Merge server boards with any locally-created offline boards still waiting in outbox
                val mergedList = ArrayList<CanvasSummary>(res.boards.size + 2)
                mergedList.addAll(res.boards)
                if (curActive != null && !isAutoLocalDraft && mergedList.none { it.id == curActive.id } && hasLocalUnsentForActive) {
                    mergedList.add(0, boardToSummary(curActive))
                }
                boards = mergedList

                // If user is already actively drawing on a local board with unsynced ops, NEVER yank them away!
                if (hasLocalUnsentForActive && curActive != null) {
                    return@onSuccess
                }

                val targetId = when {
                    !isAutoLocalDraft && activeBoardId != null && res.boards.any { it.id == activeBoardId } -> activeBoardId
                    initialBoardId != null && res.boards.any { it.id == initialBoardId } -> initialBoardId
                    res.activeBoardId != null && res.boards.any { it.id == res.activeBoardId } -> res.activeBoardId
                    else -> res.boards.firstOrNull()?.id
                }
                if (autoOpen && targetId != null) {
                    val isUntouchedDraft = isAutoLocalDraft && curActive != null &&
                        curActive.strokes.isEmpty() && curActive.nodes.isEmpty() && curActive.pages.isNullOrEmpty()
                    if (curActive == null || isUntouchedDraft || targetId == curActive.id) {
                        openAndHydrateBoard(targetId, useCursor = targetId == curActive?.id)
                    }
                } else if (targetId == null && curActive == null && canWrite) {
                    val draft = makeBlankLocalBoard("画板")
                    activeBoardId = draft.id
                    activeBoard = draft
                    editingBoardTitle = draft.title
                    isAutoLocalDraft = true
                }
            }
        loading = false
    }

    LaunchedEffect(sessionKey, ready) {
        if (ready) refreshBoards(autoOpen = true)
    }

    LaunchedEffect(stageSize.width, activeBoard?.id) {
        val b = activeBoard ?: return@LaunchedEffect
        if (stageSize.width > 0 && fittedBoardId != "${b.id}:sized") {
            fittedBoardId = "${b.id}:sized"
            fitBoardToViewport(b)
        }
    }

    LaunchedEffect(activeBoard?.pages, activeBoard?.nodes, ready) {
        if (!ready) return@LaunchedEffect
        val b = activeBoard ?: return@LaunchedEffect
        val paths = LinkedHashSet<String>()
        b.pages?.mapNotNullTo(paths) { it.backgroundFilePath?.takeIf { p -> p.isNotBlank() } }
        b.nodes.forEach { n ->
            n.filePath?.takeIf { it.isNotBlank() }?.let(paths::add)
            n.compareFilePath?.takeIf { it.isNotBlank() }?.let(paths::add)
        }
        for (p in paths) {
            if (assetBitmaps.containsKey(p)) continue
            launch(Dispatchers.IO) {
                val bytes = repo.canvasGetAssetBytes(sessionKey, p) ?: return@launch
                val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return@launch
                withContext(Dispatchers.Main) {
                    assetBitmaps[p] = decoded
                }
            }
        }
    }

    LaunchedEffect(sessionKey) {
        repo.canvasEvents.collect { ev ->
            when (ev) {
                RemoteCanvasEvent.Reconnected -> refreshBoards(autoOpen = true)
                is RemoteCanvasEvent.ListChanged -> {
                    val removed = ev.event.removedIds.orEmpty().toSet()
                    if (activeBoardId in removed) {
                        activeBoard = null
                        activeBoardId = null
                        cursor = null
                        selection = null
                    }
                    refreshBoards(autoOpen = activeBoard == null)
                }
                is RemoteCanvasEvent.PatchAcked -> {
                    if (ev.boardId == activeBoardId) {
                        val cur = cursor
                        if (cur == null || (cur.epoch == ev.epoch && ev.seq > cur.seq)) {
                            cursor = Cursor(ev.epoch, ev.seq)
                        }
                    }
                }
                is RemoteCanvasEvent.Patch -> {
                    val p = ev.event
                    if (p.boardId == activeBoardId) {
                        cursor = Cursor(p.epoch, p.seq)
                        activePeerCount = p.activePeerCount
                        if (p.patch.opId != null && p.patch.opId in localSentOpIds && p.board == null) {
                            return@collect
                        }
                        val next = p.board ?: activeBoard?.let { CanvasBoardReducer.applyPatch(it, p.patch, p.updatedAt) }
                        if (next != null) {
                            activeBoard = next
                            editingBoardTitle = next.title
                            if (p.patch.hideGradingLayer != null) {
                                showGradingLayer = p.patch.hideGradingLayer != true
                            }
                            val committedIds = next.strokes.map { it.id }.toSet()
                            val staleEphem = remoteEphemeral.keys.filter { it in committedIds }
                            staleEphem.forEach { remoteEphemeral.remove(it) }
                        }
                    }
                }
                is RemoteCanvasEvent.Ephemeral -> {
                    val fr = ev.frame
                    if (fr.boardId == activeBoardId) {
                        if (fr.ended == true || fr.points.isEmpty()) {
                            remoteEphemeral.remove(fr.strokeId)
                        } else {
                            remoteEphemeral[fr.strokeId] = fr
                        }
                    }
                }
                is RemoteCanvasEvent.CaptureRequest -> {
                    val req = ev.event
                    val b = activeBoard
                    if (b != null && req.boardId == b.id) {
                        val bitmapsCopy = HashMap(assetBitmaps)
                        val tier = linkQuality.tier
                        launch(Dispatchers.Default) {
                            val webp = runCatching {
                                InkInterop.renderBoardRegionToPng(
                                    board = b,
                                    assetBitmaps = bitmapsCopy,
                                    maxEdgePx = tier.imageMaxEdgePx,
                                    useWebp = true,
                                    quality = tier.imageQuality,
                                )
                            }.getOrNull()
                            repo.canvasCaptureRespond(req.requestId, webp, mime = "image/webp")
                        }
                    }
                }
            }
        }
    }

    DisposableEffect(sessionKey) {
        onDispose { repo.canvasUnwatch() }
    }

    // ── Patch & Full-Object Transaction Undo/Redo ──

    fun dispatchPatch(patch: CanvasPatchBody, applyOptimistically: Boolean = true) {
        val bid = activeBoardId ?: return
        val cur = activeBoard ?: return
        ensureAutoDraftPromoted(cur)
        val opId = patch.opId ?: "mob-${UUID.randomUUID().toString().take(10)}"
        rememberLocalOpId(opId)
        val opPatch = patch.copy(opId = opId, actor = patch.actor ?: "mobile")
        if (applyOptimistically) {
            val next = CanvasBoardReducer.applyPatch(cur, opPatch, System.currentTimeMillis())
            activeBoard = next
            if (opPatch.title != null) editingBoardTitle = next.title
            boards = boards.map { if (it.id == next.id) boardToSummary(next) else it }
        }
        repo.enqueueCanvasPatch(sessionKey, bid, opPatch)
    }

    fun recordHistoryAndPatch(edit: BoardHistoryEdit) {
        if (edit.isNoOp) return
        undoStack.add(edit)
        if (undoStack.size > 40) undoStack.removeAt(0)
        redoStack.clear()
        dispatchPatch(edit.toForwardPatch())
    }

    fun commitLocalStrokeFirst(stroke: CanvasStroke, simplifyInBackground: Boolean, drawScale: Double) {
        val bid = activeBoardId ?: return
        val cur = activeBoard ?: return
        ensureAutoDraftPromoted(cur)
        val opId = "mob-${UUID.randomUUID().toString().take(10)}"
        rememberLocalOpId(opId)
        val next = cur.copy(strokes = cur.strokes + stroke, updatedAt = System.currentTimeMillis())
        activeBoard = next
        boards = boards.map { if (it.id == next.id) boardToSummary(next) else it }
        undoStack.add(BoardHistoryEdit(addedStrokes = listOf(stroke)))
        if (undoStack.size > 40) undoStack.removeAt(0)
        redoStack.clear()

        scope.launch(Dispatchers.Default) {
            val wireForSync = if (simplifyInBackground) InkInterop.simplifyWireForSync(stroke, drawScale) else stroke
            repo.enqueueCanvasPatch(
                sessionKey = sessionKey,
                boardId = bid,
                patch = CanvasPatchBody(
                    opId = opId,
                    actor = "mobile",
                    upsertStrokes = listOf(wireForSync),
                ),
            )
        }
    }

    fun performUndo() {
        if (!canWrite || undoStack.isEmpty()) return
        val edit = undoStack.removeAt(undoStack.lastIndex)
        redoStack.add(edit)
        selection = null
        dispatchPatch(edit.invert().toForwardPatch())
    }

    fun performRedo() {
        if (!canWrite || redoStack.isEmpty()) return
        val edit = redoStack.removeAt(redoStack.lastIndex)
        undoStack.add(edit)
        selection = null
        dispatchPatch(edit.toForwardPatch())
    }

    fun deleteSelectedObjects(sel: CanvasBoardReducer.LassoSelection) {
        val cur = activeBoard ?: return
        if (!canWrite || !sel.hasObjects) return
        selection = null
        recordHistoryAndPatch(
            BoardHistoryEdit(
                removedStrokes = cur.strokes.filter { it.id in sel.strokeIds },
                removedNodes = cur.nodes.filter { it.id in sel.nodeIds },
                removedPages = cur.pages.orEmpty().filter { it.id in sel.pageIds },
            ),
        )
    }

    fun duplicateSelectedObjects(sel: CanvasBoardReducer.LassoSelection) {
        val cur = activeBoard ?: return
        if (!canWrite || !sel.hasObjects) return
        val (diff, newSel) = CanvasBoardReducer.duplicateSelection(
            board = cur,
            selection = sel,
            offset = 28.0 / viewportState.value.zoom.coerceAtLeast(0.4f),
            idSeed = UUID.randomUUID().toString().take(5),
        )
        recordHistoryAndPatch(
            BoardHistoryEdit(
                addedStrokes = diff.afterStrokes,
                addedNodes = diff.afterNodes,
                addedPages = diff.afterPages,
            ),
        )
        selection = newSel
    }

    fun clearUserStrokes() {
        val cur = activeBoard ?: return
        if (!canWrite) return
        val userStrokes = cur.strokes.filter { it.author != "ai" && it.layer != "grading" }
        if (userStrokes.isEmpty()) return
        selection = null
        recordHistoryAndPatch(BoardHistoryEdit(removedStrokes = userStrokes))
        toastBanner = "已清除手写（可双指轻点撤销）"
    }

    fun clearCurrentBoard() {
        val cur = activeBoard ?: return
        if (!canWrite) return
        if (cur.strokes.isEmpty() && cur.nodes.isEmpty() && cur.pages.isNullOrEmpty()) return
        selection = null
        recordHistoryAndPatch(
            BoardHistoryEdit(
                removedStrokes = cur.strokes,
                removedNodes = cur.nodes,
                removedPages = cur.pages.orEmpty(),
            ),
        )
        toastBanner = "已清空画板（可双指轻点撤销）"
    }

    // ── Lenovo Tab Pen Pro & Standard Stylus Hardware Button / Capacitive Touch Gesture Executor ──
    fun executeStylusAction(action: StylusButtonAction) {
        if (!canWrite || action == StylusButtonAction.NONE) return
        val bridge = stylusBridge
        val fireHaptic = {
            if (bridge != null && bridge.prefs.hapticsEnabled.value) {
                bridge.haptics.pulseImpact(4 /* BRUSH_CHANGE */, bridge.prefs.hapticLevel.value, 1, hostView)
            }
        }
        when (action) {
            StylusButtonAction.TOGGLE_ERASER -> {
                showSubDock = false
                if (activeTool == MobileCanvasTool.ERASER) {
                    val back = lastInkToolBeforeEraser.takeIf { it != MobileCanvasTool.ERASER } ?: MobileCanvasTool.PEN
                    activeTool = back
                    val bName = if (back == MobileCanvasTool.HIGHLIGHTER) "荧光笔" else MOBILE_PEN_BRUSHES.firstOrNull { it.first == inkBrush }?.second ?: "画笔"
                    stylusHudLabel = "已切回 · $bName"
                } else {
                    if (activeTool.isFreehandInk) lastInkToolBeforeEraser = activeTool
                    selection = null
                    activeTool = MobileCanvasTool.ERASER
                    val eName = if (eraserMode == "area") "局部橡皮" else "笔画橡皮"
                    stylusHudLabel = "已切换 · $eName"
                }
                fireHaptic()
            }
            StylusButtonAction.CYCLE_BRUSH -> {
                selection = null
                activeTool = MobileCanvasTool.PEN
                val idx = MOBILE_PEN_BRUSHES.indexOfFirst { it.first == inkBrush }
                val next = MOBILE_PEN_BRUSHES[(idx + 1).coerceAtLeast(0) % MOBILE_PEN_BRUSHES.size]
                inkBrush = next.first
                stylusHudLabel = "笔刷 · ${next.second}"
                fireHaptic()
            }
            StylusButtonAction.TOGGLE_HIGHLIGHTER -> {
                selection = null
                showSubDock = false
                activeTool = if (activeTool == MobileCanvasTool.HIGHLIGHTER) MobileCanvasTool.PEN else MobileCanvasTool.HIGHLIGHTER
                stylusHudLabel = if (activeTool == MobileCanvasTool.HIGHLIGHTER) "已切换 · 荧光笔" else "已切回 · 画笔"
                fireHaptic()
            }
            StylusButtonAction.UNDO -> {
                performUndo()
                stylusHudLabel = "撤销"
                fireHaptic()
            }
            StylusButtonAction.REDO -> {
                performRedo()
                stylusHudLabel = "重做"
                fireHaptic()
            }
            StylusButtonAction.LASSO -> {
                showSubDock = false
                activeTool = if (activeTool == MobileCanvasTool.LASSO) lastInkToolBeforeEraser else MobileCanvasTool.LASSO
                stylusHudLabel = if (activeTool == MobileCanvasTool.LASSO) "已切换 · 套索圈选" else "已切回 · 画笔"
                fireHaptic()
            }
            StylusButtonAction.LASER -> {
                showSubDock = false
                activeTool = if (activeTool == MobileCanvasTool.LASER) lastInkToolBeforeEraser else MobileCanvasTool.LASER
                stylusHudLabel = if (activeTool == MobileCanvasTool.LASER) "已切换 · 激光教鞭" else "已切回 · 画笔"
                fireHaptic()
            }
            StylusButtonAction.NONE -> {}
        }
    }

    fun executeStylusSlide(up: Boolean) {
        if (!canWrite) return
        val bridge = stylusBridge ?: return
        when (bridge.prefs.slideAction.value) {
            StylusSlideAction.ADJUST_SIZE -> {
                val delta = if (up) 1f else -1f
                when (activeTool) {
                    MobileCanvasTool.ERASER -> {
                        if (eraserMode != "area") eraserMode = "area"
                        eraserRadius = (eraserRadius + delta * 4f).coerceIn(8f, 64f)
                        stylusHudLabel = "局部橡皮 · ${eraserRadius.roundToInt()}"
                    }
                    MobileCanvasTool.HIGHLIGHTER -> {
                        highlighterSize = (highlighterSize + delta * 3f).coerceIn(10f, 40f)
                        stylusHudLabel = "荧光笔粗细 · ${highlighterSize.roundToInt()}"
                    }
                    else -> {
                        val curW = brushWidths[inkBrush] ?: 3.8f
                        val nextW = (curW + delta * 0.8f).coerceIn(1.4f, 14f)
                        brushWidths[inkBrush] = nextW
                        stylusHudLabel = "笔刷粗细 · ${"%.1f".format(nextW)}"
                    }
                }
                if (bridge.prefs.hapticsEnabled.value) {
                    bridge.haptics.pulseImpact(1, bridge.prefs.hapticLevel.value, 1, hostView)
                }
            }
            StylusSlideAction.UNDO_REDO -> {
                if (up) {
                    performRedo()
                    stylusHudLabel = "重做"
                } else {
                    performUndo()
                    stylusHudLabel = "撤销"
                }
                if (bridge.prefs.hapticsEnabled.value) {
                    bridge.haptics.pulseImpact(1, bridge.prefs.hapticLevel.value, 1, hostView)
                }
            }
            StylusSlideAction.CYCLE_BRUSH -> {
                activeTool = MobileCanvasTool.PEN
                val idx = MOBILE_PEN_BRUSHES.indexOfFirst { it.first == inkBrush }.coerceAtLeast(0)
                val step = if (up) -1 else 1
                val next = MOBILE_PEN_BRUSHES[(idx + step + MOBILE_PEN_BRUSHES.size) % MOBILE_PEN_BRUSHES.size]
                inkBrush = next.first
                stylusHudLabel = "笔刷 · ${next.second}"
                if (bridge.prefs.hapticsEnabled.value) {
                    bridge.haptics.pulseImpact(4, bridge.prefs.hapticLevel.value, 1, hostView)
                }
            }
            StylusSlideAction.NONE -> {}
        }
    }

    LaunchedEffect(stylusBridge) {
        val bridge = stylusBridge ?: return@LaunchedEffect
        bridge.gestures.collect { g ->
            when (g) {
                is StylusHardwareGesture.DoubleTap -> executeStylusAction(bridge.prefs.doubleTapAction.value)
                is StylusHardwareGesture.SingleClick -> executeStylusAction(bridge.prefs.singleClickAction.value)
                is StylusHardwareGesture.TripleClick -> executeStylusAction(bridge.prefs.tripleClickAction.value)
                is StylusHardwareGesture.LongPress -> executeStylusAction(bridge.prefs.longPressAction.value)
                is StylusHardwareGesture.SlideUp -> executeStylusSlide(up = true)
                is StylusHardwareGesture.SlideDown -> executeStylusSlide(up = false)
                is StylusHardwareGesture.TailEraserFirst -> {
                    if (activeTool != MobileCanvasTool.ERASER) {
                        if (activeTool.isFreehandInk) lastInkToolBeforeEraser = activeTool
                        activeTool = MobileCanvasTool.ERASER
                        showSubDock = false
                        stylusHudLabel = "笔尾橡皮"
                    }
                }
                is StylusHardwareGesture.RawKeyObserved -> {}
            }
        }
    }

    // ── Board Creation, Note Card & Photo / PDF Import Workflows ──

    fun createBlankBoard(title: String = "画板 ${boards.size + 1}") {
        if (!canWrite) return
        val local = makeBlankLocalBoard(title)
        isAutoLocalDraft = false
        activeBoardId = local.id
        activeBoard = local
        editingBoardTitle = local.title
        selection = null
        fittedBoardId = "${local.id}:sized"
        viewportState.value = CanvasViewport(panX = 24f, panY = 24f, zoom = 1f)
        boards = listOf(boardToSummary(local)) + boards
        repo.enqueueCanvasCreate(sessionKey, local)
    }

    fun upsertNoteCard(existing: CanvasNodeWire?, title: String, markdown: String, tone: String) {
        if (!canWrite) return
        val cleanTitle = title.trim().ifEmpty { "便签" }
        val cleanBody = markdown.trim()
        if (existing != null) {
            val updated = existing.copy(title = cleanTitle, markdown = cleanBody, tone = tone)
            recordHistoryAndPatch(
                BoardHistoryEdit(
                    addedNodes = listOf(updated),
                    removedNodes = listOf(existing),
                ),
            )
            selection = CanvasBoardReducer.LassoSelection(
                strokeIds = emptySet(),
                nodeIds = setOf(updated.id),
                bounds = CanvasStrokeBBox(updated.x.toDouble(), updated.y.toDouble(), (updated.x + updated.w).toDouble(), (updated.y + updated.h).toDouble()),
            )
        } else {
            val (cx, cy) = currentViewportCenterWorld()
            val w = 340
            val h = (110 + cleanBody.lines().size * 22).coerceIn(140, 420)
            val created = CanvasNodeWire(
                id = "note-${UUID.randomUUID().toString().take(8)}",
                type = "note",
                x = cx - w / 2,
                y = cy - h / 2,
                w = w,
                h = h,
                title = cleanTitle,
                tone = tone,
                markdown = cleanBody,
            )
            recordHistoryAndPatch(BoardHistoryEdit(addedNodes = listOf(created)))
            activeTool = MobileCanvasTool.SELECT
            selection = CanvasBoardReducer.LassoSelection(
                strokeIds = emptySet(),
                nodeIds = setOf(created.id),
                bounds = CanvasStrokeBBox(created.x.toDouble(), created.y.toDouble(), (created.x + created.w).toDouble(), (created.y + created.h).toDouble()),
            )
        }
    }

    fun handleImportedPhotoUri(uri: Uri) {
        busyStatus = "导入图片…"
        scope.launch {
            val cur = activeBoard
            val (cx, cy) = if (cur != null) currentViewportCenterWorld() else (360 to 300)
            PdfPageImporter.importPhotoAsCardNode(
                context = context,
                uri = uri,
                sessionKey = sessionKey,
                repo = repo,
                centerX = cx,
                centerY = cy,
            ).onSuccess { imported ->
                val node = imported.node
                val nodeBounds = CanvasStrokeBBox(node.x.toDouble(), node.y.toDouble(), (node.x + node.w).toDouble(), (node.y + node.h).toDouble())
                if (cur == null) {
                    repo.canvasCreate(
                        sessionKey = sessionKey,
                        title = imported.title,
                        background = CanvasBoardBg(pattern = "dots", tone = "default"),
                        nodes = listOf(node),
                    ).onSuccess { res ->
                        cursor = Cursor(res.epoch, res.seq)
                        activeBoardId = res.board.id
                        activeBoard = res.board
                        editingBoardTitle = res.board.title
                        fittedBoardId = null
                        fitBoardToViewport(res.board)
                        selection = CanvasBoardReducer.LassoSelection(emptySet(), setOf(node.id), nodeBounds)
                        refreshBoards(autoOpen = false)
                    }
                } else {
                    recordHistoryAndPatch(BoardHistoryEdit(addedNodes = listOf(node)))
                    selection = CanvasBoardReducer.LassoSelection(emptySet(), setOf(node.id), nodeBounds)
                }
            }.onFailure { e ->
                toastBanner = e.message ?: "导入图片失败"
            }
            busyStatus = null
        }
    }

    fun handleImportedPdfUri(uri: Uri) {
        busyStatus = "导入 PDF…"
        scope.launch {
            val cur = activeBoard
            val startIdx = cur?.pages?.size ?: 0
            val startY = cur?.pages?.maxOfOrNull { it.y + it.h + 72 } ?: 48
            PdfPageImporter.importPdfPages(
                context = context,
                uri = uri,
                sessionKey = sessionKey,
                repo = repo,
                startIndex = startIdx,
                startY = if (cur == null) 48 else startY,
                onProgress = { idx, total ->
                    busyStatus = "PDF $idx/$total…"
                },
            ).onSuccess { imported ->
                if (cur == null) {
                    repo.canvasCreate(
                        sessionKey = sessionKey,
                        title = imported.title,
                        background = CanvasBoardBg(pattern = "dots", tone = "default"),
                        pages = imported.pages,
                    ).onSuccess { res ->
                        cursor = Cursor(res.epoch, res.seq)
                        activeBoardId = res.board.id
                        activeBoard = res.board
                        editingBoardTitle = res.board.title
                        fittedBoardId = null
                        fitBoardToViewport(res.board)
                        refreshBoards(autoOpen = false)
                    }
                } else {
                    recordHistoryAndPatch(BoardHistoryEdit(addedPages = imported.pages))
                    imported.pages.firstOrNull()?.let { p ->
                        fitWorldBoxToViewport(
                            CanvasStrokeBBox(p.x.toDouble(), p.y.toDouble(), (p.x + p.w).toDouble(), (p.y + p.h).toDouble()),
                            preferTopAlign = true,
                        )
                    }
                }
            }.onFailure { e ->
                toastBanner = e.message ?: "导入 PDF 失败"
            }
            busyStatus = null
        }
    }

    var cameraUri by rememberSaveable { mutableStateOf<String?>(null) }
    val takePicture = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        val uri = cameraUri?.let(Uri::parse)
        cameraUri = null
        if (ok && uri != null) handleImportedPhotoUri(uri)
    }
    fun launchCameraCapture() {
        val uri = AttachmentPrep.newCameraUri(context)
        cameraUri = uri.toString()
        takePicture.launch(uri)
    }
    val cameraPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) launchCameraCapture() else toastBanner = context.getString(R.string.camera_denied)
    }
    val pickPhoto = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) handleImportedPhotoUri(uri)
    }
    val pickPdf = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) handleImportedPdfUri(uri)
    }

    fun triggerCameraSheet() {
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            launchCameraCapture()
        } else {
            cameraPermission.launch(Manifest.permission.CAMERA)
        }
    }

    // ── AI Submission Workflow ──

    val sentToastText = stringResource(R.string.canvas_sent_toast)
    fun submitRegionOrBoardToAi(
        req: AiAskRequest,
        instruction: String,
    ) {
        val b = activeBoard ?: return
        val bitmapsSnapshot = HashMap(assetBitmaps)
        val tier = linkQuality.tier
        busyStatus = context.getString(R.string.sending)
        scope.launch {
            val webpBytes = withContext(Dispatchers.Default) {
                runCatching {
                    InkInterop.renderBoardRegionToPng(
                        board = b,
                        assetBitmaps = bitmapsSnapshot,
                        region = req.region,
                        includeAiLayer = showGradingLayer,
                        maxEdgePx = tier.imageMaxEdgePx,
                        useWebp = true,
                        quality = tier.imageQuality,
                    )
                }.getOrNull()
            }
            val fullPrompt = CanvasBoardReducer.buildAiBoardContextPrompt(
                board = b,
                region = req.region,
                focusNodeIds = req.focusNodeIds,
                page = req.page,
                instruction = instruction,
            )
            val outcome = repo.sendCanvasSnapshotToAi(
                sessionKey = sessionKey,
                promptText = fullPrompt,
                pngBytes = webpBytes,
                imageName = "${b.id}-snapshot.webp",
                imageMime = "image/webp",
            )
            busyStatus = null
            if (outcome !is dev.pi.remote.app.data.SendOutcome.Queued) {
                canvasAskPending = true
            }
            toastBanner = if (outcome is dev.pi.remote.app.data.SendOutcome.Queued) {
                "离线暂存，重连后发送"
            } else {
                sentToastText
            }
        }
    }

    fun presetInstruction(mode: String): String = when (mode) {
        "hint" -> "查看当前题目与我的推导进度，给出下一步思路提示，不要直接给最终答案；必要时用 canvas_update 在空白处添加简短提示便签。"
        "sketch", "ui" -> "根据画板上的界面线框草图实现对应代码，并用 canvas_update 在草图右侧放置可预览的 html 或 ui-block 卡片。"
        "diagram" -> "将画板上的手绘流程或结构草图整理为 Mermaid 或 SVG 图表卡片，用 canvas_update 放在草图右侧。"
        else -> "逐行检查画板上的手写推导：正确步骤用红笔打勾（upsertStrokes, author=\"ai\", layer=\"grading\", color=\"#e11d48\"），错误步骤圈出并在空白处（避开 inkRegions）添加解析便签。"
    }

    // ── Screen Layout ──

    Column(Modifier.fillMaxSize().background(Pi.c.bg)) {
        // Top Header Bar
        Row(
            modifier = Modifier.fillMaxWidth().height(52.dp).padding(horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconAction(PiIcons.ChevronLeft, stringResource(R.string.back), onBack)

            Row(
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(9.dp))
                    .clickable {
                        editingBoardTitle = activeBoard?.title.orEmpty()
                        boardPickerOpen = true
                    }
                    .padding(horizontal = 8.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = activeBoard?.title ?: stringResource(R.string.canvas_title),
                    style = Pi.t.bodyMedium.copy(color = Pi.c.fg),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                PiIcon(PiIcons.ChevronDown, Pi.c.fg3, 14.dp)
                if (activePeerCount >= 2) {
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .background(Pi.c.surface)
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Dot(Pi.c.ok, 5.dp)
                        Text(stringResource(R.string.canvas_peers_live, activePeerCount), style = Pi.t.small.copy(color = Pi.c.fg2))
                    }
                }
                val boardOutboxCount = allCanvasOutbox.count { it.sessionKey == sessionKey && it.boardId == activeBoardId }
                val linkBadge = when {
                    !ready && boardOutboxCount > 0 -> Pi.c.warn to "暂存 $boardOutboxCount"
                    boardOutboxCount > 0 && linkQuality.tier.level >= 2 -> Pi.c.fg3 to "${linkQuality.rttMs}ms · 待发 $boardOutboxCount"
                    ready && linkQuality.tier == LinkTier.SURVIVAL -> Pi.c.warn to "${linkQuality.rttMs}ms · 弱网"
                    ready && linkQuality.tier == LinkTier.CONSTRAINED -> Pi.c.fg3 to "${linkQuality.rttMs}ms · 省流"
                    else -> null
                }
                linkBadge?.let { (tint, label) ->
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .background(Pi.c.surface)
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Dot(tint, 5.dp)
                        Text(label, style = Pi.t.small.copy(color = tint), maxLines = 1)
                    }
                }
            }

            if (busyStatus != null || (canvasAskPending && aiRunning)) {
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .background(Pi.c.surface)
                        .clickable { if (aiRunning) onBack() }
                        .padding(horizontal = 8.dp, vertical = 5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    Spinner(Pi.c.blue, 12.dp)
                    Text(busyStatus ?: "处理中…", style = Pi.t.small.copy(color = Pi.c.blue), maxLines = 1)
                }
                Spacer(Modifier.width(4.dp))
            }

            if (activeBoard != null) {
                IconAction(
                    icon = PiIcons.Undo,
                    description = "撤销",
                    onClick = ::performUndo,
                    enabled = canWrite && undoStack.isNotEmpty(),
                    size = 18.dp,
                )
                IconAction(
                    icon = PiIcons.Redo,
                    description = "重做",
                    onClick = ::performRedo,
                    enabled = canWrite && redoStack.isNotEmpty(),
                    size = 18.dp,
                )
                IconAction(
                    icon = PiIcons.Sliders,
                    description = "手写笔与书写设置",
                    onClick = onOpenStylusSettings,
                    tint = if (stylusDetected) Pi.c.blue else Pi.c.fg2,
                    size = 17.dp,
                )
                val hasAiMarks = activeBoard?.strokes?.any { it.author == "ai" || it.layer == "grading" } == true
                if (hasAiMarks || !showGradingLayer) {
                    IconAction(
                        icon = if (showGradingLayer) PiIcons.Eye else PiIcons.EyeOff,
                        description = stringResource(if (showGradingLayer) R.string.canvas_grading_visible else R.string.canvas_grading_hidden),
                        tint = if (!showGradingLayer) Pi.c.warn else Pi.c.bad,
                        size = 18.dp,
                        onClick = {
                            val nextShow = !showGradingLayer
                            showGradingLayer = nextShow
                            if (canWrite) dispatchPatch(CanvasPatchBody(hideGradingLayer = !nextShow))
                        },
                    )
                }
                Row(
                    modifier = Modifier
                        .padding(end = 6.dp)
                        .clip(RoundedCornerShape(9.dp))
                        .background(Pi.c.fg)
                        .clickable(enabled = canWrite) {
                            val curSel = selection
                            aiSubmitTarget = AiAskRequest(
                                region = curSel?.bounds,
                                page = curSel?.singlePageId?.let { pid -> activeBoard?.pages?.firstOrNull { it.id == pid } },
                                focusNodeIds = curSel?.nodeIds?.toList().orEmpty(),
                            )
                        }
                        .padding(horizontal = 10.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    PiIcon(PiIcons.Question, Pi.c.bg, 14.dp)
                    Text(stringResource(R.string.canvas_submit_ai), style = Pi.t.meta.copy(color = Pi.c.bg))
                }
            }
        }
        Hairline()
        ConnectionBanner(connection, repo::retry)

        if (!repo.supportsCanvas && ready) {
            Banner(stringResource(R.string.canvas_host_unsupported))
        }
        toastBanner?.let { msg ->
            Banner(msg)
        }

        // Main Canvas Stage or Empty View
        Box(Modifier.weight(1f).fillMaxWidth()) {
            val board = activeBoard
            if (board == null) {
                EmptyCanvasOnboarding(
                    loading = loading,
                    canWrite = canWrite,
                    onCreateBlank = { createBlankBoard() },
                    onSnapCamera = ::triggerCameraSheet,
                    onPickPhoto = { pickPhoto.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
                    onPickPdf = { pickPdf.launch(arrayOf("application/pdf")) },
                )
            } else {
                val penSize = brushWidths[inkBrush] ?: 3.8f
                val currentWidth = if (activeTool == MobileCanvasTool.HIGHLIGHTER) highlighterSize else penSize
                val currentColor = if (activeTool == MobileCanvasTool.HIGHLIGHTER) highlighterColorHex else inkColorHex
                val stabilizePreset = CanvasStrokeEngine.StabilizePreset.fromLevel(stabilizeLevel)
                NativeInkStage(
                    board = board,
                    viewportState = viewportState,
                    onViewportChange = { viewportState.value = it },
                    activeTool = activeTool,
                    selection = selection,
                    onSelectionChange = { selection = it },
                    inkBrush = inkBrush,
                    stabilizePreset = stabilizePreset,
                    rawInputMode = rawInputMode,
                    highlighterStraight = highlighterStraight,
                    shapeDashed = shapeDashed,
                    eraserMode = eraserMode,
                    eraserRadius = eraserRadius,
                    allowEraseAi = allowEraseAi,
                    scribbleErase = scribbleErase,
                    twoFingerUndoEnabled = prefTwoFingerUndo,
                    holdShapeSnapEnabled = prefHoldShapeSnap,
                    stylusBridge = stylusBridge,
                    onActiveGestureChanged = { isUserGestureActive = it },
                    inkColorHex = currentColor,
                    strokeSize = currentWidth,
                    penOnlyDraw = penOnlyDraw,
                    allowAutoStylusSwitch = prefPenFingerMode == 0,
                    onStylusDetected = {
                        if (!stylusDetected) {
                            stylusDetected = true
                            if (prefPenFingerMode == 0) {
                                stylusHudLabel = "已识别手写笔 · 笔落墨 / 手指平移"
                            }
                        }
                    },
                    showGradingLayer = showGradingLayer,
                    canWrite = canWrite,
                    assetBitmaps = assetBitmaps,
                    remoteEphemeral = remoteEphemeral,
                    activePeerCount = activePeerCount,
                    ephemeralIntervalMs = linkQuality.tier.ephemeralIntervalMs,
                    onCommitStroke = { stroke, simplifyInBg, drawScale ->
                        commitLocalStrokeFirst(stroke, simplifyInBg, drawScale)
                    },
                    onEraseStrokeIds = { ids ->
                        val removedStrokes = board.strokes.filter { it.id in ids }
                        if (removedStrokes.isNotEmpty()) {
                            recordHistoryAndPatch(BoardHistoryEdit(removedStrokes = removedStrokes))
                        }
                    },
                    onPartialEraseCommit = { addedFragments, removedOriginals ->
                        if (addedFragments.isNotEmpty() || removedOriginals.isNotEmpty()) {
                            recordHistoryAndPatch(BoardHistoryEdit(addedStrokes = addedFragments, removedStrokes = removedOriginals))
                        }
                    },
                    onTransformSelection = { diff ->
                        recordHistoryAndPatch(
                            BoardHistoryEdit(
                                addedStrokes = diff.afterStrokes,
                                removedStrokes = diff.beforeStrokes,
                                addedNodes = diff.afterNodes,
                                removedNodes = diff.beforeNodes,
                                addedPages = diff.afterPages,
                                removedPages = diff.beforePages,
                            ),
                        )
                    },
                    onDuplicateSelection = ::duplicateSelectedObjects,
                    onDeleteSelection = ::deleteSelectedObjects,
                    onInspectOrEditNode = { node ->
                        if (node.type == "note" && canWrite) {
                            creatingNewNote = false
                            editingNoteTarget = node
                        } else if (node.type != "image") {
                            inspectingNode = node
                        }
                    },
                    onFitWorldBox = { box -> fitWorldBoxToViewport(box) },
                    onUndo = ::performUndo,
                    onRedo = ::performRedo,
                    onPublishEphemeral = repo::canvasEphemeralFireAndForget,
                    onSubmitRegionToAi = { region, page, focusNodeIds, mode ->
                        val req = AiAskRequest(region = region, page = page, focusNodeIds = focusNodeIds)
                        if (mode == "sheet") {
                            aiSubmitTarget = req
                        } else {
                            submitRegionOrBoardToAi(req, presetInstruction(mode))
                        }
                    },
                    onStageSizeChanged = { stageSize = it },
                )

                // Top-Left Compact Viewport Zoom & Multi-Page PDF Navigator Pill (reads viewportState in isolated scope!)
                StageViewportHud(
                    viewportState = viewportState,
                    pages = board.pages.orEmpty(),
                    stageHeight = stageSize.height,
                    onToggleZoomFitOr100 = {
                        if (abs(viewportState.value.zoom - 1f) > 0.04f) resetZoomTo100() else fitBoardToViewport(board)
                    },
                    onFitAll = { fitBoardToViewport(board) },
                    onJumpToPage = { page ->
                        fitWorldBoxToViewport(
                            CanvasStrokeBBox(
                                page.x.toDouble(),
                                page.y.toDouble(),
                                (page.x + page.w).toDouble(),
                                (page.y + page.h).toDouble(),
                            ),
                            preferTopAlign = true,
                        )
                    },
                    modifier = Modifier.align(Alignment.TopStart).padding(10.dp),
                )

                // Top-Center Transient Stylus Hardware Tool-Switch Pill (non-blocking, auto-fades in 0.95s)
                androidx.compose.animation.AnimatedVisibility(
                    visible = stylusHudLabel != null,
                    enter = androidx.compose.animation.fadeIn(),
                    exit = androidx.compose.animation.fadeOut(),
                    modifier = Modifier.align(Alignment.TopCenter).padding(top = 12.dp),
                ) {
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(20.dp))
                            .background(Pi.c.fg.copy(alpha = 0.92f))
                            .padding(horizontal = 14.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        PiIcon(
                            icon = if (activeTool == MobileCanvasTool.ERASER) PiIcons.Eraser else PiIcons.Pencil,
                            tint = Pi.c.bg,
                            size = 14.dp,
                        )
                        Text(
                            text = stylusHudLabel.orEmpty(),
                            style = Pi.t.secondary.copy(color = Pi.c.bg),
                        )
                    }
                }

                // Draggable & Collapsible Floating Tool Dock (viewport-clamped across rotations)
                val densityPx = LocalDensity.current.density
                val marginPx = (10f * densityPx).roundToInt()
                val dw = dockSize.width.coerceAtLeast((80f * densityPx).roundToInt())
                val dh = dockSize.height.coerceAtLeast((44f * densityPx).roundToInt())
                val sw = stageSize.width
                val sh = stageSize.height
                val openSubBelow = dockHasCustomPos && dockRy < 0.38f

                val dockModifier = if (dockHasCustomPos && sw > dw + marginPx * 2 && sh > dh + marginPx * 2) {
                    val cx = (dockRx * sw).roundToInt().coerceIn(marginPx + dw / 2, sw - marginPx - dw / 2)
                    val cy = (dockRy * sh).roundToInt().coerceIn(marginPx + dh / 2, sh - marginPx - dh / 2)
                    Modifier
                        .widthIn(max = ((sw - marginPx * 2) / densityPx).dp)
                        .onSizeChanged { dockSize = it }
                        .offset { IntOffset(cx - dw / 2, cy - dh / 2) }
                } else {
                    Modifier
                        .align(Alignment.BottomCenter)
                        .navigationBarsPadding()
                        .padding(horizontal = 10.dp, vertical = 10.dp)
                        .onSizeChanged { dockSize = it }
                }

                BottomCanvasToolDock(
                    activeTool = activeTool,
                    lastShapeTool = lastShapeTool,
                    collapsed = dockCollapsed,
                    openSubBelow = openSubBelow,
                    showSubDock = showSubDock,
                    inkBrush = inkBrush,
                    stabilizeLevel = stabilizeLevel,
                    rawInputMode = rawInputMode,
                    highlighterStraight = highlighterStraight,
                    eraserMode = eraserMode,
                    eraserRadius = eraserRadius,
                    allowEraseAi = allowEraseAi,
                    scribbleErase = scribbleErase,
                    inkColorHex = currentColor,
                    strokeSize = currentWidth,
                    penOnlyDraw = penOnlyDraw,
                    canWrite = canWrite,
                    canUndo = canWrite && undoStack.isNotEmpty(),
                    canRedo = canWrite && redoStack.isNotEmpty(),
                    userStrokeCount = board.strokes.count { it.author != "ai" && it.layer != "grading" },
                    hasBoardContent = board.strokes.isNotEmpty() || board.nodes.isNotEmpty() || !board.pages.isNullOrEmpty(),
                    onUndo = ::performUndo,
                    onRedo = ::performRedo,
                    onClearUserStrokes = {
                        clearUserStrokes()
                        showSubDock = false
                    },
                    onClearBoard = {
                        clearCurrentBoard()
                        showSubDock = false
                    },
                    onToggleCollapsed = {
                        val nextCollapsed = !dockCollapsed
                        dockCollapsed = nextCollapsed
                        if (nextCollapsed) showSubDock = false
                    },
                    onDragDelta = { dxPx, dyPx ->
                        if (sw > 80 && sh > 80) {
                            if (!dockHasCustomPos) {
                                dockRx = 0.5f
                                dockRy = ((sh - dh / 2f - 16f * densityPx) / sh).coerceIn(0.08f, 0.95f)
                                dockHasCustomPos = true
                            }
                            val nextCx = (dockRx * sw + dxPx).coerceIn((marginPx + dw / 2).toFloat(), (sw - marginPx - dw / 2).coerceAtLeast(marginPx + dw / 2).toFloat())
                            val nextCy = (dockRy * sh + dyPx).coerceIn((marginPx + dh / 2).toFloat(), (sh - marginPx - dh / 2).coerceAtLeast(marginPx + dh / 2).toFloat())
                            dockRx = (nextCx / sw).coerceIn(0.02f, 0.98f)
                            dockRy = (nextCy / sh).coerceIn(0.02f, 0.98f)
                        }
                    },
                    onResetPosition = {
                        dockHasCustomPos = false
                        dockRx = 0.5f
                        dockRy = 0.92f
                    },
                    onSelectTool = { t ->
                        if (t != MobileCanvasTool.SELECT && t != MobileCanvasTool.LASSO && t != MobileCanvasTool.HAND) {
                            selection = null
                        }
                        if (t.isFreehandInk) {
                            lastInkToolBeforeEraser = t
                        }
                        if (t == activeTool && (t.isFreehandInk || t == MobileCanvasTool.ERASER)) {
                            // 2nd tap on already-selected Eraser / Pen / Highlighter toggles its secondary studio card
                            showSubDock = !showSubDock
                        } else {
                            if (t.isGeometricShape) lastShapeTool = t
                            activeTool = t
                            // 1st tap on Eraser selects cleanly without popping a drawer; 2nd tap opens Eraser Studio Card
                            showSubDock = !dockCollapsed && t.isFreehandInk
                        }
                    },
                    onOpenShapeMenu = { shapePickerOpen = true },
                    onSelectBrush = { inkBrush = it },
                    onSelectStabilize = { stabilizeLevel = it },
                    onToggleRawInput = {
                        rawInputMode = !rawInputMode
                        stylusHudLabel = if (rawInputMode) "原生输入 · 1:1 直通" else "已开启笔迹优化"
                    },
                    onToggleHlStraight = { highlighterStraight = !highlighterStraight },
                    onSelectEraserMode = { eraserMode = it },
                    onSelectEraserRadius = { eraserRadius = it },
                    onToggleAllowEraseAi = { allowEraseAi = !allowEraseAi },
                    onToggleScribbleErase = { scribbleErase = !scribbleErase },
                    onSelectColor = { hex ->
                        if (activeTool == MobileCanvasTool.HIGHLIGHTER) highlighterColorHex = hex else inkColorHex = hex
                    },
                    onSelectWidth = { w ->
                        if (activeTool == MobileCanvasTool.HIGHLIGHTER) highlighterSize = w else brushWidths[inkBrush] = w
                    },
                    onTogglePenOnly = {
                        val nextPenOnly = !penOnlyDraw
                        val nextMode = if (nextPenOnly) 1 else 2
                        stylusBridge?.prefs?.setPenFingerMode(nextMode)
                        stylusHudLabel = if (nextPenOnly) "仅手写笔 · 手指平移与点选" else "手写笔与手指均可书写"
                    },
                    onOpenInsert = { insertSheetOpen = true },
                    modifier = dockModifier,
                )
            }
        }
    }

    // ── Sheet 1: Board Switcher, Rename, Paper Settings, Clear & Delete ──
    if (boardPickerOpen) {
        PiSheet(onDismiss = { boardPickerOpen = false }) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 18.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.canvas_open), style = Pi.t.title.copy(color = Pi.c.fg), modifier = Modifier.weight(1f))
                    if (canWrite) {
                        QuietButton(
                            text = stringResource(R.string.canvas_new_blank),
                            icon = PiIcons.Plus,
                            onClick = {
                                boardPickerOpen = false
                                createBlankBoard()
                            },
                        )
                    }
                }

                activeBoard?.let { cur ->
                    // Inline board title rename row
                    if (canWrite) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(9.dp))
                                .border(1.dp, Pi.c.line, RoundedCornerShape(9.dp))
                                .padding(horizontal = 11.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            BasicTextField(
                                value = editingBoardTitle,
                                onValueChange = { editingBoardTitle = it },
                                textStyle = Pi.t.body.copy(color = Pi.c.fg),
                                cursorBrush = SolidColor(Pi.c.blue),
                                singleLine = true,
                                modifier = Modifier.weight(1f),
                            )
                            val trimmed = editingBoardTitle.trim()
                            if (trimmed.isNotEmpty() && trimmed != cur.title) {
                                Text(
                                    text = "保存",
                                    style = Pi.t.meta.copy(color = Pi.c.blue),
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(6.dp))
                                        .clickable { dispatchPatch(CanvasPatchBody(title = trimmed)) }
                                        .padding(horizontal = 8.dp, vertical = 4.dp),
                                )
                            }
                        }
                    }

                    // Paper pattern selector
                    val curPattern = cur.background?.pattern ?: "dots"
                    Segmented(
                        options = listOf("dots" to "点阵", "grid" to "方格", "ruled" to "横线", "blank" to "空白"),
                        selected = curPattern,
                        fill = true,
                        onSelect = { pat ->
                            if (canWrite) dispatchPatch(CanvasPatchBody(background = CanvasBoardBg(pattern = pat)))
                        },
                    )

                    Row(
                        modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(stringResource(R.string.canvas_pen_only), style = Pi.t.body.copy(color = Pi.c.fg))
                            Text(
                                text = if (prefPenFingerMode == 0 && stylusDetected) "已自动识别手写笔 · 手指平移与长按抓卡片" else "手指滑动仅平移画布，长按抓取卡片",
                                style = Pi.t.meta.copy(color = Pi.c.fg3),
                            )
                        }
                        QuietSwitch(
                            on = penOnlyDraw,
                            onChange = { next -> stylusBridge?.prefs?.setPenFingerMode(if (next) 1 else 2) },
                            description = stringResource(R.string.canvas_pen_only),
                        )
                    }

                    if (!cur.pages.isNullOrEmpty() && canWrite) {
                        val invertNow = cur.pages!!.any { it.invertInDark == true }
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(stringResource(R.string.canvas_dark_paper), style = Pi.t.body.copy(color = Pi.c.fg), modifier = Modifier.weight(1f))
                            QuietSwitch(
                                on = invertNow,
                                onChange = { nextInv ->
                                    val updatedPages = cur.pages!!.map { it.copy(invertInDark = nextInv) }
                                    dispatchPatch(CanvasPatchBody(upsertPages = updatedPages))
                                },
                                description = stringResource(R.string.canvas_dark_paper),
                            )
                        }
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        QuietButton(
                            text = "适应视图",
                            icon = PiIcons.Expand,
                            onClick = {
                                boardPickerOpen = false
                                fitBoardToViewport(cur)
                            },
                        )
                        if (canWrite && cur.strokes.any { it.author == "ai" || it.layer == "grading" }) {
                            QuietButton(
                                text = stringResource(R.string.canvas_clear_grading),
                                icon = PiIcons.Eraser,
                                onClick = {
                                    boardPickerOpen = false
                                    dispatchPatch(CanvasPatchBody(clearAuthorStrokes = "ai"))
                                },
                            )
                        }
                        val hasAnyItems = cur.strokes.isNotEmpty() || cur.nodes.isNotEmpty() || !cur.pages.isNullOrEmpty()
                        if (canWrite && hasAnyItems) {
                            QuietButton(
                                text = "清空画布",
                                color = Pi.c.bad,
                                icon = PiIcons.Trash,
                                onClick = {
                                    boardPickerOpen = false
                                    clearCurrentBoard()
                                },
                            )
                        }
                    }
                }

                if (boards.isNotEmpty()) {
                    Spacer(Modifier.height(2.dp))
                    Hairline()
                    Text("画板列表 (${boards.size})", style = Pi.t.meta.copy(color = Pi.c.fg3), modifier = Modifier.padding(top = 4.dp))
                    for (b in boards) {
                        val isCurrent = b.id == activeBoardId
                        val metaParts = ArrayList<String>(3)
                        if (b.pageCount > 0) metaParts += "${b.pageCount} 页"
                        if (b.nodeCount > 0) metaParts += "${b.nodeCount} 卡片"
                        metaParts += "${b.strokeCount} 笔迹"
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .background(if (isCurrent) Pi.c.surface else Color.Transparent)
                                .clickable {
                                    boardPickerOpen = false
                                    if (!isCurrent) {
                                        selection = null
                                        scope.launch { openAndHydrateBoard(b.id, useCursor = false) }
                                    }
                                }
                                .padding(horizontal = 12.dp, vertical = 9.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            PiIcon(PiIcons.Board, if (isCurrent) Pi.c.blue else Pi.c.fg2, 17.dp)
                            Spacer(Modifier.width(10.dp))
                            Column(Modifier.weight(1f)) {
                                Text(b.title, style = Pi.t.body.copy(color = Pi.c.fg), maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(metaParts.joinToString(" · "), style = Pi.t.meta.copy(color = Pi.c.fg3))
                            }
                            if (canWrite) {
                                IconAction(
                                    icon = PiIcons.Trash,
                                    description = "删除画板",
                                    tint = Pi.c.fg3,
                                    size = 16.dp,
                                    onClick = {
                                        scope.launch {
                                            if (b.id == activeBoardId) {
                                                activeBoard = null
                                                activeBoardId = null
                                                selection = null
                                            }
                                            repo.removeLocalCanvasBoard(sessionKey, b.id)
                                            boards = boards.filterNot { it.id == b.id }
                                            repo.canvasClose(sessionKey, boardId = b.id)
                                            if (ready) refreshBoards(autoOpen = true)
                                            if (boards.isEmpty()) boardPickerOpen = false
                                        }
                                    },
                                )
                            }
                        }
                    }
                }
                Spacer(Modifier.height(12.dp))
            }
        }
    }

    // ── Sheet 2: Insert Object (`便签` / `拍照` / `图片` / `PDF`) ──
    if (insertSheetOpen && canWrite) {
        PiSheet(onDismiss = { insertSheetOpen = false }) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text("插入到画板", style = Pi.t.title.copy(color = Pi.c.fg))
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    SheetActionCard(
                        icon = PiIcons.Note,
                        label = "文字便签",
                        modifier = Modifier.weight(1f),
                        onClick = {
                            insertSheetOpen = false
                            editingNoteTarget = null
                            creatingNewNote = true
                        },
                    )
                    SheetActionCard(
                        icon = PiIcons.Camera,
                        label = stringResource(R.string.attach_camera),
                        modifier = Modifier.weight(1f),
                        onClick = {
                            insertSheetOpen = false
                            triggerCameraSheet()
                        },
                    )
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    SheetActionCard(
                        icon = PiIcons.Image,
                        label = stringResource(R.string.canvas_new_photo),
                        modifier = Modifier.weight(1f),
                        onClick = {
                            insertSheetOpen = false
                            pickPhoto.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                        },
                    )
                    SheetActionCard(
                        icon = PiIcons.File,
                        label = stringResource(R.string.canvas_new_pdf),
                        modifier = Modifier.weight(1f),
                        onClick = {
                            insertSheetOpen = false
                            pickPdf.launch(arrayOf("application/pdf"))
                        },
                    )
                }
                Spacer(Modifier.height(12.dp))
            }
        }
    }

    // ── Sheet 3: Note Card Creator / Editor ──
    if (creatingNewNote || editingNoteTarget != null) {
        val target = editingNoteTarget
        var noteTitle by remember(target?.id, creatingNewNote) { mutableStateOf(target?.title ?: "") }
        var noteBody by remember(target?.id, creatingNewNote) { mutableStateOf(target?.markdown ?: target?.caption ?: "") }
        var noteTone by remember(target?.id, creatingNewNote) { mutableStateOf(target?.tone ?: "neutral") }

        PiSheet(onDismiss = {
            creatingNewNote = false
            editingNoteTarget = null
        }) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(if (target != null) "编辑便签" else "新建便签", style = Pi.t.title.copy(color = Pi.c.fg), modifier = Modifier.weight(1f))
                    PrimaryButton(
                        text = "确定",
                        onClick = {
                            upsertNoteCard(target, noteTitle, noteBody, noteTone)
                            creatingNewNote = false
                            editingNoteTarget = null
                        },
                    )
                }
                Segmented(
                    options = NOTE_TONE_PRESETS,
                    selected = noteTone,
                    fill = true,
                    onSelect = { noteTone = it },
                )
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(9.dp))
                        .border(1.dp, Pi.c.line, RoundedCornerShape(9.dp))
                        .padding(horizontal = 12.dp, vertical = 9.dp),
                ) {
                    if (noteTitle.isEmpty()) Text("标题", style = Pi.t.bodyMedium.copy(color = Pi.c.fg3))
                    BasicTextField(
                        value = noteTitle,
                        onValueChange = { noteTitle = it },
                        textStyle = Pi.t.bodyMedium.copy(color = Pi.c.fg),
                        cursorBrush = SolidColor(Pi.c.blue),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 120.dp, max = 260.dp)
                        .clip(RoundedCornerShape(9.dp))
                        .border(1.dp, Pi.c.line, RoundedCornerShape(9.dp))
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                ) {
                    if (noteBody.isEmpty()) Text("输入内容…", style = Pi.t.body.copy(color = Pi.c.fg3))
                    BasicTextField(
                        value = noteBody,
                        onValueChange = { noteBody = it },
                        textStyle = Pi.t.body.copy(color = Pi.c.fg),
                        cursorBrush = SolidColor(Pi.c.blue),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                Spacer(Modifier.height(12.dp))
            }
        }
    }

    // ── Sheet 4: Full-Text Card Inspector (for AI Diagram / Code / Markdown Cards) ──
    inspectingNode?.let { node ->
        val fullText = listOfNotNull(
            node.markdown?.takeIf { it.isNotBlank() },
            node.caption?.takeIf { it.isNotBlank() },
            node.code?.takeIf { it.isNotBlank() },
        ).joinToString("\n\n")

        PiSheet(onDismiss = { inspectingNode = null }) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 460.dp)
                    .padding(horizontal = 18.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = node.title?.takeIf { it.isNotBlank() } ?: node.type,
                        style = Pi.t.title.copy(color = Pi.c.fg),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    if (fullText.isNotBlank()) {
                        QuietButton(
                            text = "复制",
                            icon = PiIcons.Copy,
                            onClick = {
                                val cm = context.getSystemService(ClipboardManager::class.java)
                                cm?.setPrimaryClip(ClipData.newPlainText(node.title ?: "card", fullText))
                                toastBanner = "已复制"
                            },
                        )
                    }
                }
                Hairline()
                SelectionContainer(
                    modifier = Modifier
                        .weight(1f, fill = false)
                        .fillMaxWidth()
                        .verticalScroll(rememberScrollState()),
                ) {
                    Text(
                        text = fullText.ifBlank { node.filePath ?: "(无文本内容)" },
                        style = if (node.code != null) Pi.t.mono.copy(color = Pi.c.fg) else Pi.t.body.copy(color = Pi.c.fg),
                    )
                }
                Spacer(Modifier.height(10.dp))
            }
        }
    }

    // ── Sheet 5: Geometric Shape Tool Picker ──
    if (shapePickerOpen) {
        PiSheet(onDismiss = { shapePickerOpen = false }) {
            Column(Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("图形", style = Pi.t.title.copy(color = Pi.c.fg))
                        Text("手绘停顿亦可自动规整", style = Pi.t.meta.copy(color = Pi.c.fg3))
                    }
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("虚线", style = Pi.t.secondary.copy(color = Pi.c.fg2))
                        QuietSwitch(shapeDashed, { shapeDashed = it }, "虚线")
                    }
                }
                val items = listOf(
                    MobileCanvasTool.LINE to "直线",
                    MobileCanvasTool.ARROW to "箭头",
                    MobileCanvasTool.RECT to "矩形",
                    MobileCanvasTool.ELLIPSE to "椭圆",
                )
                for ((tool, label) in items) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(if (activeTool == tool) Pi.c.surface else Color.Transparent)
                            .clickable {
                                lastShapeTool = tool
                                activeTool = tool
                                shapePickerOpen = false
                            }
                            .padding(horizontal = 12.dp, vertical = 11.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(label, style = Pi.t.body.copy(color = Pi.c.fg), modifier = Modifier.weight(1f))
                        if (activeTool == tool) PiIcon(PiIcons.Check, Pi.c.blue, 16.dp)
                    }
                }
                Spacer(Modifier.height(12.dp))
            }
        }
    }

    // ── Sheet 6: Ask AI Sheet ──
    aiSubmitTarget?.let { req ->
        PiSheet(onDismiss = { aiSubmitTarget = null }) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                val scopeLabel = when {
                    req.page != null -> "提问 · P${req.page.index + 1}"
                    req.region != null -> "提问 · 选中区域"
                    else -> stringResource(R.string.canvas_submit_ai)
                }
                Text(scopeLabel, style = Pi.t.title.copy(color = Pi.c.fg))
                val presets = listOf(
                    "grade" to stringResource(R.string.canvas_submit_grade),
                    "hint" to stringResource(R.string.canvas_submit_hint),
                    "ui" to stringResource(R.string.canvas_submit_ui),
                    "diagram" to stringResource(R.string.canvas_submit_diagram),
                )
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    for ((mode, label) in presets.take(2)) {
                        Row(
                            modifier = Modifier
                                .weight(1f)
                                .clip(RoundedCornerShape(10.dp))
                                .background(Pi.c.surface)
                                .clickable {
                                    aiSubmitTarget = null
                                    submitRegionOrBoardToAi(req, presetInstruction(mode))
                                }
                                .padding(horizontal = 12.dp, vertical = 11.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(label, style = Pi.t.secondary.copy(color = Pi.c.fg), modifier = Modifier.weight(1f))
                            PiIcon(PiIcons.ChevronRight, Pi.c.fg3, 14.dp)
                        }
                    }
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    for ((mode, label) in presets.drop(2)) {
                        Row(
                            modifier = Modifier
                                .weight(1f)
                                .clip(RoundedCornerShape(10.dp))
                                .background(Pi.c.surface)
                                .clickable {
                                    aiSubmitTarget = null
                                    submitRegionOrBoardToAi(req, presetInstruction(mode))
                                }
                                .padding(horizontal = 12.dp, vertical = 11.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(label, style = Pi.t.secondary.copy(color = Pi.c.fg), modifier = Modifier.weight(1f))
                            PiIcon(PiIcons.ChevronRight, Pi.c.fg3, 14.dp)
                        }
                    }
                }

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .border(1.dp, Pi.c.line, RoundedCornerShape(10.dp))
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(Modifier.weight(1f)) {
                        if (customAiPrompt.isEmpty()) {
                            Text("输入问题或说明…", style = Pi.t.body.copy(color = Pi.c.fg3))
                        }
                        BasicTextField(
                            value = customAiPrompt,
                            onValueChange = { customAiPrompt = it },
                            textStyle = Pi.t.body.copy(color = Pi.c.fg),
                            cursorBrush = SolidColor(Pi.c.blue),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    if (customAiPrompt.isNotBlank()) {
                        Spacer(Modifier.width(8.dp))
                        Box(
                            modifier = Modifier
                                .size(30.dp)
                                .clip(CircleShape)
                                .background(Pi.c.fg)
                                .clickable {
                                    val text = customAiPrompt.trim()
                                    customAiPrompt = ""
                                    aiSubmitTarget = null
                                    submitRegionOrBoardToAi(req, text)
                                },
                            contentAlignment = Alignment.Center,
                        ) {
                            PiIcon(PiIcons.ArrowUp, Pi.c.bg, 15.dp)
                        }
                    }
                }
                Spacer(Modifier.height(12.dp))
            }
        }
    }
}

@Composable
private fun StageViewportHud(
    viewportState: State<CanvasViewport>,
    pages: List<CanvasPageFrame>,
    stageHeight: Int,
    onToggleZoomFitOr100: () -> Unit,
    onFitAll: () -> Unit,
    onJumpToPage: (CanvasPageFrame) -> Unit,
    modifier: Modifier = Modifier,
) {
    val zoomPct by remember(viewportState) {
        derivedStateOf { (viewportState.value.zoom * 100f).roundToInt() }
    }
    val sortedPages = remember(pages) { pages.sortedBy { it.index } }
    val currentPageIdx by remember(sortedPages, stageHeight, viewportState) {
        derivedStateOf {
            if (sortedPages.size < 2) 0
            else {
                val vp = viewportState.value
                val viewCenterY = ((if (stageHeight > 0) stageHeight * 0.42f else 320f) - vp.panY) / vp.zoom
                sortedPages.indices.minByOrNull { idx ->
                    val p = sortedPages[idx]
                    abs((p.y + p.h * 0.5f) - viewCenterY)
                } ?: 0
            }
        }
    }

    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(
            modifier = Modifier
                .clip(RoundedCornerShape(8.dp))
                .background(Pi.c.bg.copy(alpha = 0.92f))
                .border(0.8.dp, Pi.c.line, RoundedCornerShape(8.dp)),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = "$zoomPct%",
                style = Pi.t.small.copy(color = Pi.c.fg2),
                modifier = Modifier
                    .clickable(onClick = onToggleZoomFitOr100)
                    .padding(horizontal = 8.dp, vertical = 5.dp),
            )
            Box(Modifier.width(0.8.dp).height(13.dp).background(Pi.c.line))
            Box(
                modifier = Modifier
                    .clickable(onClick = onFitAll)
                    .padding(horizontal = 7.dp, vertical = 5.dp),
                contentAlignment = Alignment.Center,
            ) {
                PiIcon(PiIcons.Expand, Pi.c.fg3, 12.dp, contentDescription = "适应视图")
            }
        }

        if (sortedPages.size >= 2) {
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(8.dp))
                    .background(Pi.c.bg.copy(alpha = 0.92f))
                    .border(0.8.dp, Pi.c.line, RoundedCornerShape(8.dp)),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(
                    modifier = Modifier
                        .clickable(enabled = currentPageIdx > 0) {
                            onJumpToPage(sortedPages[(currentPageIdx - 1).coerceAtLeast(0)])
                        }
                        .padding(horizontal = 6.dp, vertical = 5.dp),
                ) {
                    PiIcon(PiIcons.ChevronLeft, if (currentPageIdx > 0) Pi.c.fg2 else Pi.c.fg3.copy(alpha = 0.4f), 13.dp)
                }
                Text(
                    text = "${currentPageIdx + 1} / ${sortedPages.size}",
                    style = Pi.t.small.copy(color = Pi.c.fg2),
                    modifier = Modifier.padding(horizontal = 2.dp),
                )
                Box(
                    modifier = Modifier
                        .clickable(enabled = currentPageIdx < sortedPages.lastIndex) {
                            onJumpToPage(sortedPages[(currentPageIdx + 1).coerceAtMost(sortedPages.lastIndex)])
                        }
                        .padding(horizontal = 6.dp, vertical = 5.dp),
                ) {
                    PiIcon(PiIcons.ChevronRight, if (currentPageIdx < sortedPages.lastIndex) Pi.c.fg2 else Pi.c.fg3.copy(alpha = 0.4f), 13.dp)
                }
            }
        }
    }
}

@Composable
private fun EmptyCanvasOnboarding(
    loading: Boolean,
    canWrite: Boolean,
    onCreateBlank: () -> Unit,
    onSnapCamera: () -> Unit,
    onPickPhoto: () -> Unit,
    onPickPdf: () -> Unit,
) {
    Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
        if (loading) {
            Spinner(Pi.c.blue, 20.dp)
        } else {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                PiIcon(PiIcons.Board, Pi.c.fg3, 28.dp)
                Text(stringResource(R.string.canvas_empty), style = Pi.t.title.copy(color = Pi.c.fg))
                if (canWrite) {
                    Spacer(Modifier.height(2.dp))
                    PrimaryButton(
                        text = stringResource(R.string.canvas_new_blank),
                        icon = PiIcons.Plus,
                        onClick = onCreateBlank,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        QuietButton(stringResource(R.string.attach_camera), onSnapCamera, icon = PiIcons.Camera)
                        QuietButton(stringResource(R.string.canvas_new_photo), onPickPhoto, icon = PiIcons.Image)
                        QuietButton(stringResource(R.string.canvas_new_pdf), onPickPdf, icon = PiIcons.File)
                    }
                }
            }
        }
    }
}

@Composable
private fun SheetActionCard(
    icon: ImageVector,
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier
            .clip(RoundedCornerShape(10.dp))
            .background(Pi.c.surface)
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        PiIcon(icon, Pi.c.fg, 16.dp)
        Text(label, style = Pi.t.secondary.copy(color = Pi.c.fg), maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun BottomCanvasToolDock(
    activeTool: MobileCanvasTool,
    lastShapeTool: MobileCanvasTool,
    collapsed: Boolean,
    openSubBelow: Boolean,
    showSubDock: Boolean,
    inkBrush: String,
    stabilizeLevel: Int,
    rawInputMode: Boolean,
    highlighterStraight: Boolean,
    eraserMode: String,
    eraserRadius: Float,
    allowEraseAi: Boolean,
    scribbleErase: Boolean,
    inkColorHex: String,
    strokeSize: Float,
    penOnlyDraw: Boolean,
    canWrite: Boolean,
    canUndo: Boolean,
    canRedo: Boolean,
    userStrokeCount: Int,
    hasBoardContent: Boolean,
    onUndo: () -> Unit,
    onRedo: () -> Unit,
    onClearUserStrokes: () -> Unit,
    onClearBoard: () -> Unit,
    onToggleCollapsed: () -> Unit,
    onDragDelta: (Float, Float) -> Unit,
    onResetPosition: () -> Unit,
    onSelectTool: (MobileCanvasTool) -> Unit,
    onOpenShapeMenu: () -> Unit,
    onSelectBrush: (String) -> Unit,
    onSelectStabilize: (Int) -> Unit,
    onToggleRawInput: () -> Unit,
    onToggleHlStraight: () -> Unit,
    onSelectEraserMode: (String) -> Unit,
    onSelectEraserRadius: (Float) -> Unit,
    onToggleAllowEraseAi: () -> Unit,
    onToggleScribbleErase: () -> Unit,
    onSelectColor: (String) -> Unit,
    onSelectWidth: (Float) -> Unit,
    onTogglePenOnly: () -> Unit,
    onOpenInsert: () -> Unit,
    modifier: Modifier = Modifier,
) {
    @Composable
    fun SubDockPopoverCard() {
        if (!canWrite || !showSubDock) return
        val hasContent = activeTool == MobileCanvasTool.ERASER || activeTool.isFreehandInk || activeTool.isGeometricShape
        if (!hasContent) return

        if (activeTool == MobileCanvasTool.ERASER) {
            // Dedicated High-Density Eraser Studio Popover Card (floating independently without shifting dock width!)
            Column(
                modifier = Modifier
                    .widthIn(min = 276.dp, max = 312.dp)
                    .clip(RoundedCornerShape(14.dp))
                    .background(Pi.c.bg.copy(alpha = 0.98f))
                    .border(1.dp, Pi.c.line, RoundedCornerShape(14.dp))
                    .padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                // 1. Two-card visual mode switcher
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    val strokeSel = eraserMode == "stroke"
                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .clip(RoundedCornerShape(10.dp))
                            .background(if (strokeSel) Pi.c.surface else Pi.c.bg)
                            .border(
                                width = if (strokeSel) 1.2.dp else 0.8.dp,
                                color = if (strokeSel) Pi.c.fg else Pi.c.line,
                                shape = RoundedCornerShape(10.dp),
                            )
                            .clickable { onSelectEraserMode("stroke") }
                            .padding(horizontal = 10.dp, vertical = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            PiIcon(PiIcons.Eraser, if (strokeSel) Pi.c.fg else Pi.c.fg2, 14.dp)
                            Text("笔画擦除", style = Pi.t.bodyMedium.copy(color = if (strokeSel) Pi.c.fg else Pi.c.fg2))
                        }
                        Text("划过整笔即清", style = Pi.t.small.copy(color = Pi.c.fg3))
                    }

                    val areaSel = eraserMode == "area"
                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .clip(RoundedCornerShape(10.dp))
                            .background(if (areaSel) Pi.c.surface else Pi.c.bg)
                            .border(
                                width = if (areaSel) 1.2.dp else 0.8.dp,
                                color = if (areaSel) Pi.c.fg else Pi.c.line,
                                shape = RoundedCornerShape(10.dp),
                            )
                            .clickable { onSelectEraserMode("area") }
                            .padding(horizontal = 10.dp, vertical = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            Box(
                                Modifier
                                    .size(12.dp)
                                    .clip(CircleShape)
                                    .border(1.3.dp, if (areaSel) Pi.c.bad else Pi.c.fg3, CircleShape),
                            )
                            Text("局部擦除", style = Pi.t.bodyMedium.copy(color = if (areaSel) Pi.c.fg else Pi.c.fg2))
                        }
                        Text("按圆环切分笔迹", style = Pi.t.small.copy(color = Pi.c.fg3))
                    }
                }

                // 2. Physical radius preview + wide smooth slider + 4 quick size pills (only in Area mode)
                if (eraserMode == "area") {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(Pi.c.surface)
                            .border(0.8.dp, Pi.c.line, RoundedCornerShape(10.dp))
                            .padding(horizontal = 10.dp, vertical = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(30.dp)
                                    .clip(RoundedCornerShape(7.dp))
                                    .background(Pi.c.bg)
                                    .border(0.6.dp, Pi.c.line, RoundedCornerShape(7.dp)),
                                contentAlignment = Alignment.Center,
                            ) {
                                val previewDp = (eraserRadius * 0.42f).coerceIn(5f, 24f).dp
                                Box(
                                    Modifier
                                        .size(previewDp)
                                        .clip(CircleShape)
                                        .border(1.3.dp, Pi.c.bad, CircleShape)
                                        .background(Pi.c.bad.copy(alpha = 0.16f)),
                                )
                            }
                            Slider(
                                value = eraserRadius.coerceIn(8f, 64f),
                                onValueChange = { onSelectEraserRadius(it.roundToInt().toFloat()) },
                                valueRange = 8f..64f,
                                modifier = Modifier.weight(1f).height(26.dp),
                                colors = SliderDefaults.colors(
                                    thumbColor = Pi.c.fg,
                                    activeTrackColor = Pi.c.fg,
                                    inactiveTrackColor = Pi.c.line,
                                ),
                            )
                            Text(
                                text = "${eraserRadius.roundToInt()}dp",
                                style = Pi.t.monoSmall.copy(color = Pi.c.fg),
                            )
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            for (r in ERASER_RADIUS_PRESETS) {
                                val isSel = abs(eraserRadius - r) <= 2f
                                Box(
                                    modifier = Modifier
                                        .weight(1f)
                                        .clip(RoundedCornerShape(6.dp))
                                        .background(if (isSel) Pi.c.fg else Pi.c.bg)
                                        .border(0.6.dp, if (isSel) Pi.c.fg else Pi.c.line, RoundedCornerShape(6.dp))
                                        .clickable { onSelectEraserRadius(r) }
                                        .padding(vertical = 4.dp),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Text(
                                        text = "${r.toInt()}",
                                        style = Pi.t.monoSmall.copy(color = if (isSel) Pi.c.bg else Pi.c.fg2),
                                    )
                                }
                            }
                        }
                    }
                }

                // 3. Strategy toggles row
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    SubDockChip(
                        label = "折返涂抹擦",
                        selected = scribbleErase,
                        activeTint = Pi.c.blue,
                        onClick = onToggleScribbleErase,
                    )
                    SubDockChip(
                        label = "可擦批注",
                        selected = allowEraseAi,
                        activeTint = Pi.c.warn,
                        onClick = onToggleAllowEraseAi,
                    )
                }

                Hairline()

                // 4. Separated destructive Clear Actions
                val hasUserStrokes = userStrokeCount > 0
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Row(
                        modifier = Modifier
                            .weight(1f)
                            .clip(RoundedCornerShape(8.dp))
                            .background(Pi.c.bad.copy(alpha = if (hasUserStrokes) 0.10f else 0.04f))
                            .border(0.8.dp, Pi.c.bad.copy(alpha = if (hasUserStrokes) 0.35f else 0.14f), RoundedCornerShape(8.dp))
                            .clickable(enabled = hasUserStrokes, onClick = onClearUserStrokes)
                            .padding(vertical = 7.dp),
                        horizontalArrangement = Arrangement.Center,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        PiIcon(PiIcons.Trash, Pi.c.bad.copy(alpha = if (hasUserStrokes) 1f else 0.38f), 13.dp)
                        Spacer(Modifier.width(5.dp))
                        Text(
                            text = "清除手写 ($userStrokeCount)",
                            style = Pi.t.small.copy(color = Pi.c.bad.copy(alpha = if (hasUserStrokes) 1f else 0.38f)),
                        )
                    }
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .background(Pi.c.bad.copy(alpha = if (hasBoardContent) 0.16f else 0.04f))
                            .border(0.8.dp, Pi.c.bad.copy(alpha = if (hasBoardContent) 0.45f else 0.14f), RoundedCornerShape(8.dp))
                            .clickable(enabled = hasBoardContent, onClick = onClearBoard)
                            .padding(horizontal = 12.dp, vertical = 7.dp),
                        horizontalArrangement = Arrangement.Center,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        PiIcon(PiIcons.Trash, Pi.c.bad.copy(alpha = if (hasBoardContent) 1f else 0.38f), 13.dp)
                        Spacer(Modifier.width(4.dp))
                        Text(
                            text = "清屏",
                            style = Pi.t.small.copy(color = Pi.c.bad.copy(alpha = if (hasBoardContent) 1f else 0.38f)),
                        )
                    }
                }
            }
            return
        }

        // Brush / Highlighter / Shape floating studio card
        Column(
            modifier = Modifier
                .clip(RoundedCornerShape(13.dp))
                .background(Pi.c.bg.copy(alpha = 0.97f))
                .border(1.dp, Pi.c.line, RoundedCornerShape(13.dp))
                .padding(horizontal = 10.dp, vertical = 7.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            if (activeTool == MobileCanvasTool.PEN) {
                Row(
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    for ((id, label) in MOBILE_PEN_BRUSHES) {
                        SubDockChip(label = label, selected = inkBrush == id) { onSelectBrush(id) }
                    }
                    Box(Modifier.width(1.dp).height(14.dp).background(Pi.c.line))
                    if (!rawInputMode) {
                        Text("防抖", style = Pi.t.small.copy(color = Pi.c.fg3))
                        for (st in CanvasStrokeEngine.StabilizePreset.entries) {
                            SubDockChip(label = st.label, selected = stabilizeLevel == st.level) {
                                onSelectStabilize(st.level)
                            }
                        }
                        Box(Modifier.width(1.dp).height(14.dp).background(Pi.c.line))
                    }
                    SubDockChip(
                        label = "原生输入",
                        selected = rawInputMode,
                        activeTint = Pi.c.blue,
                        onClick = onToggleRawInput,
                    )
                }
            }

            if (activeTool.isFreehandInk || activeTool.isGeometricShape) {
                Row(
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    val palette = if (activeTool == MobileCanvasTool.HIGHLIGHTER) HIGHLIGHTER_COLOR_PRESETS else INK_COLOR_PRESETS
                    for ((hex, swatchColor) in palette) {
                        val resolvedSwatch = if (hex == "ink") Pi.c.fg else swatchColor
                        val selected = inkColorHex.equals(hex, ignoreCase = true)
                        Box(
                            modifier = Modifier
                                .size(21.dp)
                                .clip(CircleShape)
                                .background(resolvedSwatch)
                                .border(
                                    width = if (selected) 2.dp else 0.75.dp,
                                    color = if (selected) Pi.c.blue else Pi.c.line,
                                    shape = CircleShape,
                                )
                                .clickable { onSelectColor(hex) },
                        )
                    }

                    Box(Modifier.width(1.dp).height(15.dp).background(Pi.c.line))

                    val widths = if (activeTool == MobileCanvasTool.HIGHLIGHTER) HIGHLIGHTER_WIDTH_PRESETS else PEN_WIDTH_PRESETS
                    for (w in widths) {
                        val isSel = abs(strokeSize - w) < 0.45f
                        Box(
                            modifier = Modifier
                                .size(25.dp)
                                .clip(RoundedCornerShape(7.dp))
                                .background(if (isSel) Pi.c.surface else Color.Transparent)
                                .clickable { onSelectWidth(w) },
                            contentAlignment = Alignment.Center,
                        ) {
                            val dotDp = (if (activeTool == MobileCanvasTool.HIGHLIGHTER) w / 2.6f else w * 1.45f).coerceIn(4f, 13f).dp
                            Box(Modifier.size(dotDp).clip(CircleShape).background(if (isSel) Pi.c.fg else Pi.c.fg3))
                        }
                    }

                    if (activeTool == MobileCanvasTool.HIGHLIGHTER) {
                        Box(Modifier.width(1.dp).height(15.dp).background(Pi.c.line))
                        SubDockChip("直线", highlighterStraight, activeTint = Pi.c.blue) { onToggleHlStraight() }
                        SubDockChip("原生输入", rawInputMode, activeTint = Pi.c.blue) { onToggleRawInput() }
                    }
                }
            }
        }
    }

    @Composable
    fun PrimaryToolsRow() {
        Row(
            modifier = Modifier.horizontalScroll(rememberScrollState()),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            // 6-dot tactile drag grip (drag to move dock anywhere; double-tap to reset to bottom-center)
            Column(
                modifier = Modifier
                    .size(width = 20.dp, height = 36.dp)
                    .clip(RoundedCornerShape(6.dp))
                    .pointerInput(Unit) {
                        detectTapGestures(onDoubleTap = { onResetPosition() })
                    }
                    .pointerInput(Unit) {
                        detectDragGestures { change, dragAmount ->
                            change.consume()
                            onDragDelta(dragAmount.x, dragAmount.y)
                        }
                    },
                verticalArrangement = Arrangement.spacedBy(3.5.dp, Alignment.CenterVertically),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                repeat(3) {
                    Row(horizontalArrangement = Arrangement.spacedBy(3.5.dp)) {
                        Box(Modifier.size(2.5.dp).clip(CircleShape).background(Pi.c.fg3))
                        Box(Modifier.size(2.5.dp).clip(CircleShape).background(Pi.c.fg3))
                    }
                }
            }

            if (collapsed) {
                // Compact drawing palette: keeps core daily tools (`Select · Pen · Highlighter · Eraser`),
                // 3 quick-swap ink dots, and Undo/Redo right under hand while hiding sub-dock & management actions.
                ToolDockButton(PiIcons.Pointer, "选择", activeTool == MobileCanvasTool.SELECT) {
                    onSelectTool(MobileCanvasTool.SELECT)
                }
                if (canWrite) {
                    ToolDockButton(PiIcons.Pencil, "画笔", activeTool == MobileCanvasTool.PEN) {
                        onSelectTool(MobileCanvasTool.PEN)
                    }
                    ToolDockButton(PiIcons.Highlighter, "荧光笔", activeTool == MobileCanvasTool.HIGHLIGHTER) {
                        onSelectTool(MobileCanvasTool.HIGHLIGHTER)
                    }
                    ToolDockButton(
                        icon = PiIcons.Eraser,
                        label = "橡皮",
                        selected = activeTool == MobileCanvasTool.ERASER,
                        showMenuDot = activeTool == MobileCanvasTool.ERASER,
                    ) {
                        onSelectTool(MobileCanvasTool.ERASER)
                    }
                    Box(Modifier.width(1.dp).height(16.dp).background(Pi.c.line))
                    val quickPalette = if (activeTool == MobileCanvasTool.HIGHLIGHTER) {
                        HIGHLIGHTER_COLOR_PRESETS.take(3)
                    } else {
                        INK_COLOR_PRESETS.take(3)
                    }
                    Row(
                        modifier = Modifier.padding(horizontal = 3.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        for ((hex, swatchColor) in quickPalette) {
                            val resolvedSwatch = if (hex == "ink") Pi.c.fg else swatchColor
                            val selected = inkColorHex.equals(hex, ignoreCase = true)
                            Box(
                                modifier = Modifier
                                    .size(18.dp)
                                    .clip(CircleShape)
                                    .background(resolvedSwatch)
                                    .border(
                                        width = if (selected) 2.dp else 0.75.dp,
                                        color = if (selected) Pi.c.blue else Pi.c.line,
                                        shape = CircleShape,
                                    )
                                    .clickable {
                                        onSelectColor(hex)
                                        if (activeTool != MobileCanvasTool.PEN && activeTool != MobileCanvasTool.HIGHLIGHTER) {
                                            onSelectTool(MobileCanvasTool.PEN)
                                        }
                                    },
                            )
                        }
                    }
                    Box(Modifier.width(1.dp).height(16.dp).background(Pi.c.line))
                    Box(
                        modifier = Modifier
                            .size(34.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .clickable(enabled = canUndo, onClick = onUndo),
                        contentAlignment = Alignment.Center,
                    ) {
                        PiIcon(PiIcons.Undo, if (canUndo) Pi.c.fg2 else Pi.c.fg3.copy(alpha = 0.35f), 16.dp, contentDescription = "撤销")
                    }
                    Box(
                        modifier = Modifier
                            .size(34.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .clickable(enabled = canRedo, onClick = onRedo),
                        contentAlignment = Alignment.Center,
                    ) {
                        PiIcon(PiIcons.Redo, if (canRedo) Pi.c.fg2 else Pi.c.fg3.copy(alpha = 0.35f), 16.dp, contentDescription = "重做")
                    }
                }
                Box(
                    modifier = Modifier
                        .size(width = 28.dp, height = 38.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .clickable(onClick = onToggleCollapsed),
                    contentAlignment = Alignment.Center,
                ) {
                    PiIcon(PiIcons.ChevronRight, Pi.c.fg3, 15.dp, contentDescription = "展开工具栏")
                }
            } else {
                ToolDockButton(PiIcons.Pointer, "选择", activeTool == MobileCanvasTool.SELECT) {
                    onSelectTool(MobileCanvasTool.SELECT)
                }
                ToolDockButton(PiIcons.Hand, "平移", activeTool == MobileCanvasTool.HAND) {
                    onSelectTool(MobileCanvasTool.HAND)
                }
                if (canWrite) {
                    ToolDockButton(PiIcons.Pencil, "画笔", activeTool == MobileCanvasTool.PEN) {
                        onSelectTool(MobileCanvasTool.PEN)
                    }
                    ToolDockButton(PiIcons.Highlighter, "荧光笔", activeTool == MobileCanvasTool.HIGHLIGHTER) {
                        onSelectTool(MobileCanvasTool.HIGHLIGHTER)
                    }
                    ToolDockButton(
                        icon = PiIcons.Shapes,
                        label = "图形",
                        selected = activeTool.isGeometricShape,
                        onClick = {
                            if (activeTool.isGeometricShape) onOpenShapeMenu() else onSelectTool(lastShapeTool)
                        },
                    )
                    ToolDockButton(
                        icon = PiIcons.Eraser,
                        label = "橡皮",
                        selected = activeTool == MobileCanvasTool.ERASER,
                        showMenuDot = activeTool == MobileCanvasTool.ERASER,
                    ) {
                        onSelectTool(MobileCanvasTool.ERASER)
                    }
                    ToolDockButton(PiIcons.Lasso, "套索", activeTool == MobileCanvasTool.LASSO) {
                        onSelectTool(MobileCanvasTool.LASSO)
                    }
                    ToolDockButton(
                        icon = PiIcons.Sparkles,
                        label = "激光",
                        selected = activeTool == MobileCanvasTool.LASER,
                        selectedBg = Pi.c.bad,
                    ) {
                        onSelectTool(MobileCanvasTool.LASER)
                    }
                    Box(Modifier.width(1.dp).height(18.dp).background(Pi.c.line))
                    ToolDockButton(
                        icon = PiIcons.Lock,
                        label = stringResource(R.string.canvas_pen_only),
                        selected = penOnlyDraw,
                        onClick = onTogglePenOnly,
                    )
                    ToolDockButton(
                        icon = PiIcons.Plus,
                        label = stringResource(R.string.canvas_add_page),
                        selected = false,
                        onClick = onOpenInsert,
                    )
                }
                Box(
                    modifier = Modifier
                        .size(width = 28.dp, height = 38.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .clickable(onClick = onToggleCollapsed),
                    contentAlignment = Alignment.Center,
                ) {
                    PiIcon(PiIcons.ChevronLeft, Pi.c.fg3, 15.dp, contentDescription = "收起工具栏")
                }
            }
        }
    }

    @Composable
    fun PrimaryToolsPill() {
        Box(
            modifier = Modifier
                .clip(RoundedCornerShape(14.dp))
                .background(Pi.c.bg.copy(alpha = 0.96f))
                .border(1.dp, Pi.c.line, RoundedCornerShape(14.dp))
                .padding(horizontal = 6.dp, vertical = 5.dp),
        ) {
            PrimaryToolsRow()
        }
    }

    // Independent floating sub-card + rigid primary dock pill -> ZERO width jump when opening/closing sub-dock!
    Column(
        modifier = modifier,
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        if (openSubBelow) {
            PrimaryToolsPill()
            SubDockPopoverCard()
        } else {
            SubDockPopoverCard()
            PrimaryToolsPill()
        }
    }
}

@Composable
private fun SubDockChip(
    label: String,
    selected: Boolean,
    activeTint: Color? = null,
    textColorOverride: Color? = null,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    val bg = if (selected) (activeTint?.copy(alpha = 0.14f) ?: Pi.c.surface) else Color.Transparent
    val fg = textColorOverride ?: if (selected) (activeTint ?: Pi.c.fg) else Pi.c.fg3
    Text(
        text = label,
        style = Pi.t.small.copy(color = fg),
        modifier = Modifier
            .clip(RoundedCornerShape(6.dp))
            .background(bg)
            .border(
                width = if (selected) 0.8.dp else 0.dp,
                color = if (selected) (activeTint ?: Pi.c.line) else Color.Transparent,
                shape = RoundedCornerShape(6.dp),
            )
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 7.dp, vertical = 4.dp),
    )
}

@Composable
private fun ToolDockButton(
    icon: ImageVector,
    label: String,
    selected: Boolean,
    selectedBg: Color? = null,
    showMenuDot: Boolean = false,
    onClick: () -> Unit,
) {
    Box(
        modifier = Modifier
            .size(38.dp)
            .clip(RoundedCornerShape(9.dp))
            .background(if (selected) (selectedBg ?: Pi.c.fg) else Color.Transparent)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        PiIcon(icon, if (selected) Pi.c.bg else Pi.c.fg2, 18.dp, contentDescription = label)
        if (showMenuDot) {
            Box(
                Modifier
                    .align(Alignment.BottomEnd)
                    .padding(5.dp)
                    .size(4.dp)
                    .clip(CircleShape)
                    .background(Pi.c.bg.copy(alpha = 0.8f)),
            )
        }
    }
}
