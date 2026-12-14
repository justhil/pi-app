package dev.pi.remote.app.ui.canvas

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import android.view.InputDevice
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.snapshotFlow
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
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
import dev.pi.remote.app.data.CanvasOutboxEntry
import dev.pi.remote.app.data.asRecoveredCopy
import dev.pi.remote.app.data.isHeld
import dev.pi.remote.app.data.CanvasVisit
import dev.pi.remote.app.data.RemoteCanvasEvent
import dev.pi.remote.app.data.RemoteRepository
import dev.pi.remote.app.data.SendOutcome
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.IncomingShare
import dev.pi.remote.app.ui.Banner
import dev.pi.remote.app.ui.ConfirmActionSheet
import dev.pi.remote.app.ui.ConnectionBanner
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.PrimaryButton
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.QuietSwitch
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.canvas.CanvasBoardReducer
import dev.pi.remote.canvas.CanvasQuote
import dev.pi.remote.canvas.CanvasStrokeEngine
import dev.pi.remote.net.HostConnection
import dev.pi.remote.protocol.CanvasBoardBg
import dev.pi.remote.protocol.CanvasBoardSnapshot
import dev.pi.remote.protocol.CanvasEphemeralFrame
import dev.pi.remote.protocol.CanvasEdgeWire
import dev.pi.remote.protocol.CanvasNodeWire
import dev.pi.remote.protocol.CanvasOpenResult
import dev.pi.remote.protocol.CanvasPageFrame
import dev.pi.remote.protocol.CanvasPatchBody
import dev.pi.remote.protocol.CanvasStroke
import dev.pi.remote.protocol.CanvasStrokeBBox
import dev.pi.remote.protocol.Cursor
import java.util.UUID
import kotlin.math.min
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

/** Same overlay on cold load, live replacement and reconnect. No cross-board replay. */
internal fun CanvasBoardSnapshot.withPending(
    session: String, pending: List<CanvasOutboxEntry>, fromCache: Boolean = false,
): CanvasBoardSnapshot {
    val result = pending.fold(this) { board, op ->
        if (op.sessionKey == session && op.boardId == id) CanvasBoardReducer.applyPatch(board, op.patch, op.createdAt)
        else board
    }
    // A disk cache can already include the entire outbox. Repeating delete+add in
    // that case silently changes z-order even though the ink values are identical.
    if (fromCache && result !== this && result.strokes.size == strokes.size &&
        strokes.associateBy { it.id } == result.strokes.associateBy { it.id }) {
        return result.copy(strokes = strokes)
    }
    return result
}

/** The event collector lives for a session, but these caches belong to the current board. */
internal class CanvasBoardFeed {
    private val sent = LinkedHashSet<String>()
    val tips = mutableStateMapOf<String, CanvasEphemeralFrame>()

    fun markLocal(opId: String) {
        sent.add(opId)
        if (sent.size > 256) sent.remove(sent.first())
    }

    fun isEcho(patch: CanvasPatchBody) = patch.opId in sent

    fun resolve(
        opened: CanvasOpenResult, active: CanvasBoardSnapshot?, deferred: CanvasBoardSnapshot?,
        session: String, pending: List<CanvasOutboxEntry>,
    ): CanvasBoardSnapshot? {
        if (opened.kind == "snapshot") return opened.board?.withPending(session, pending)
        if (opened.kind != "replay") return null
        // During a gesture the cursor already includes live edits held off-screen.
        var board = deferred?.takeIf { it.id == opened.boardId }
            ?: active?.takeIf { it.id == opened.boardId } ?: return null
        for (op in opened.patches.orEmpty()) {
            if (!isEcho(op.patch)) board = CanvasBoardReducer.applyPatch(board, op.patch, op.updatedAt)
        }
        return board.withPending(session, pending, fromCache = true)
    }
}

@Composable
internal fun rememberCanvasBoardFeed(session: String, boardId: String?): State<CanvasBoardFeed> =
    rememberUpdatedState(remember(session, boardId) { CanvasBoardFeed() })

/**
 * Unified board transaction entry supporting Undo/Redo across strokes, cards (`note`/`image`/`diagram`), and PDF pages.
 */
internal data class BoardHistoryEdit(
    val addedStrokes: List<CanvasStroke> = emptyList(),
    val removedStrokes: List<CanvasStroke> = emptyList(),
    val addedNodes: List<CanvasNodeWire> = emptyList(),
    val removedNodes: List<CanvasNodeWire> = emptyList(),
    val addedEdges: List<CanvasEdgeWire> = emptyList(),
    val removedEdges: List<CanvasEdgeWire> = emptyList(),
    val addedPages: List<CanvasPageFrame> = emptyList(),
    val removedPages: List<CanvasPageFrame> = emptyList(),
) {
    val isNoOp: Boolean
        get() = addedStrokes.isEmpty() && removedStrokes.isEmpty() &&
            addedNodes.isEmpty() && removedNodes.isEmpty() && addedEdges.isEmpty() && removedEdges.isEmpty() &&
            addedPages.isEmpty() && removedPages.isEmpty()

    fun toForwardPatch(): CanvasPatchBody {
        val addedStrokeIdSet = addedStrokes.map { it.id }.toSet()
        val addedNodeIdSet = addedNodes.map { it.id }.toSet()
        val addedPageIdSet = addedPages.map { it.id }.toSet()
        return CanvasPatchBody(
            upsertStrokes = addedStrokes.takeIf { it.isNotEmpty() },
            removeStrokeIds = removedStrokes.map { it.id }.filter { it !in addedStrokeIdSet }.takeIf { it.isNotEmpty() },
            upsertNodes = addedNodes.takeIf { it.isNotEmpty() },
            upsertEdges = addedEdges.takeIf { it.isNotEmpty() },
            removeEdgeIds = removedEdges.map { it.id }.takeIf { it.isNotEmpty() },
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
        addedEdges = removedEdges,
        removedEdges = addedEdges,
        addedPages = removedPages,
        removedPages = addedPages,
    )
}

/** Activation is not a new document. Keep undo stacks in this navigation entry, never in the Activity bundle. */
internal class CanvasHistory : ViewModel() {
    private class UndoLog {
        val undo = mutableStateListOf<BoardHistoryEdit>()
        val redo = mutableStateListOf<BoardHistoryEdit>()
    }
    private val entries = linkedMapOf<String, UndoLog>()

    private fun log(board: String): UndoLog {
        val log = entries.remove(board) ?: UndoLog()
        entries[board] = log
        if (entries.size > 6) entries.remove(entries.keys.first())
        return log
    }

    internal fun forBoard(board: String) = log(board).let { it.undo to it.redo }
    internal fun discard(board: String) { entries.remove(board) }
}

@Composable
fun CanvasScreen(
    repo: RemoteRepository,
    sessionKey: String,
    initialBoardId: String? = null,
    initialQuote: CanvasQuote? = null,
    onAvailable: () -> Unit = {},
    onConversation: (() -> Unit)? = null,
    onBack: () -> Unit,
    onOpenStylusSettings: () -> Unit = {},
) {
    val context = LocalContext.current
    val resources = androidx.compose.ui.platform.LocalResources.current
    val hostId = remember(sessionKey) { repo.active.value?.hostId.orEmpty() }
    val visit = remember(repo, hostId, sessionKey) { CanvasVisit(hostId, sessionKey) }
    val cameras = rememberSaveable(sessionKey, saver = BoardCameras.Saver) {
        BoardCameras().apply { if (initialBoardId == null) resume(repo.peekReading(hostId, sessionKey)) }
    }
    var cacheReady by remember(sessionKey) { mutableStateOf(false) }
    val fallbackTitle = stringResource(R.string.canvas_untitled)
    val hostView = androidx.compose.ui.platform.LocalView.current
    val stylusBridge = LocalStylusBridge.current
    val scope = rememberCoroutineScope()
    val connection by repo.connection.collectAsState()
    val linkQuality by repo.linkQuality.collectAsState()
    val allCanvasOutbox by repo.canvasOutbox.collectAsState()
    // The chat subscription closes while reading a board. The inbox still reports this
    // conversation's live status, without forwarding partial answer text to the canvas.
    val initialActivity = remember(repo, sessionKey) {
        repo.inbox.value.sessions.firstOrNull { it.sessionKey == sessionKey }?.status
    }
    val activity by remember(repo, sessionKey) {
        repo.inbox.map { inbox -> inbox.sessions.firstOrNull { it.sessionKey == sessionKey }?.status }
            .distinctUntilChanged()
    }.collectAsState(initial = initialActivity)
    val aiRunning = activity == "running"
    val ready = connection is HostConnection.State.Ready
    val canWrite = repo.canWrite

    // Frame-0 Synchronous Memory Peek: mount `NativeInkStage` + `eagerInit()` on the VERY FIRST Compose frame (0ms wait!)
    var awaitingBase by remember(sessionKey) {
        val warm = repo.peekLocalCanvasBoardsSync(visit)
        mutableStateOf(repo.canvasOutbox.value.any { op -> op.sessionKey == sessionKey && warm.none { it.id == op.boardId } })
    }
    val blankId = rememberSaveable(sessionKey) { "board-${UUID.randomUUID().toString().take(8)}" }
    // A reference points at one physical version. Never substitute the first available board.
    var checkingQuote by rememberSaveable(sessionKey) { mutableStateOf(initialQuote != null) }
    var fittedQuote by rememberSaveable(sessionKey) { mutableStateOf(false) }
    var quoteStatus by remember { mutableStateOf(QuoteStatus.CHECKING) }
    val frame0Boot = remember(sessionKey) {
        val replayed = cachedWithEdits(sessionKey, repo.peekLocalCanvasBoardsSync(visit), repo.canvasOutbox.value, fallbackTitle, diskLoaded = false)
        val chosen = if (checkingQuote) null else
            replayed.firstOrNull { it.id == (cameras.lastBoard ?: initialBoardId) } ?: replayed.firstOrNull()
        if (chosen != null) {
            Triple(replayed, chosen, false)
        } else if (repo.canWrite && !awaitingBase && !checkingQuote) {
            val instantDraft = CanvasBoardSnapshot(
                id = blankId,
                title = fallbackTitle,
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

    var boards by remember(sessionKey) { mutableStateOf(frame0Boot.first.map { it.summary() }) }
    var lastList by remember(sessionKey) { mutableStateOf<Cursor?>(null) }
    var listing by remember(sessionKey) { mutableIntStateOf(0) }
    var opening by remember(sessionKey) { mutableIntStateOf(0) }
    var wantedBoard by remember(visit) { mutableStateOf<String?>(null) }
    var refreshAfterInput by remember(sessionKey) { mutableStateOf(false) }
    var additions by rememberSaveable(sessionKey) { mutableStateOf(emptyList<String>()) }
    var settingsId by rememberSaveable(sessionKey) { mutableStateOf<String?>(null) }
    var recoveryBoard by remember { mutableStateOf<String?>(null) }
    var pendingAction by remember { mutableStateOf<CanvasDecision?>(null) }
    var activeBoardId by remember(sessionKey) { mutableStateOf(frame0Boot.second?.id ?: initialBoardId) }
    fun boardSettingsOpen() = settingsId != null && settingsId == activeBoardId
    var activeBoard by remember(sessionKey) { mutableStateOf<CanvasBoardSnapshot?>(frame0Boot.second) }
    var isAutoLocalDraft by remember(sessionKey) { mutableStateOf(frame0Boot.third) }
    var isUserGestureActive by remember { mutableStateOf(false) }
    var sheetTouched by rememberSaveable(activeBoardId) { mutableStateOf(false) }
    var showFirstHint by remember(activeBoardId) { mutableStateOf(false) }
    LaunchedEffect(activeBoardId, cacheReady, activeBoard?.isEmptySheet) {
        if (cacheReady && activeBoard?.isEmptySheet == true) {
            // Give an existing board time to arrive without obstructing immediate pen input.
            kotlinx.coroutines.delay(360)
            showFirstHint = true
        } else {
            if (activeBoard?.isEmptySheet == false) sheetTouched = true
            showFirstHint = false
        }
    }
    var deferredServerSnapshot by remember(sessionKey) { mutableStateOf<CanvasBoardSnapshot?>(null) }
    var cursor by remember(sessionKey) { mutableStateOf<Cursor?>(null) }
    var activePeerCount by remember { mutableIntStateOf(1) }
    var loading by remember { mutableStateOf(awaitingBase) }
    var busyStatus by remember { mutableStateOf<String?>(null) }
    var toastBanner by remember { mutableStateOf<String?>(null) }
    var stylusHudLabel by remember { mutableStateOf<String?>(null) }

    // Viewport state held as `MutableState` and deferred to Draw-phase readers -> 0 recompositions during 144Hz pan/zoom!
    val density = LocalDensity.current.density
    val viewportState = remember { mutableStateOf(BoardWindow(IntSize.Zero, density, 0).empty()) }
    var stageSize by remember { mutableStateOf(IntSize.Zero) }
    var followedItem by remember(sessionKey, activeBoardId) { mutableStateOf(activeBoardId?.let(cameras::focused)) }
    var fittedId by remember { mutableStateOf<String?>(null) }
    var selection by remember(sessionKey, activeBoardId) { mutableStateOf<CanvasBoardReducer.LassoSelection?>(null) }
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
    var previousDefaultStab by rememberSaveable { mutableIntStateOf(prefDefaultStab) }
    var previousDefaultRaw by rememberSaveable { mutableStateOf(prefDefaultRaw) }
    LaunchedEffect(prefDefaultStab, prefDefaultRaw) {
        if (prefDefaultStab != previousDefaultStab) stabilizeLevel = prefDefaultStab
        if (prefDefaultRaw != previousDefaultRaw) rawInputMode = prefDefaultRaw
        previousDefaultStab = prefDefaultStab
        previousDefaultRaw = prefDefaultRaw
    }
    var highlighterStraight by rememberSaveable { mutableStateOf(false) }
    var shapeDashed by rememberSaveable { mutableStateOf(false) }
    var eraserMode by rememberSaveable { mutableStateOf("stroke") }
    var eraserRadius by rememberSaveable { mutableStateOf(22f) }
    var allowEraseAi by rememberSaveable { mutableStateOf(false) }
    var scribbleErase by rememberSaveable { mutableStateOf(false) }
    var showSubDock by rememberSaveable { mutableStateOf(false) }
    var dockCollapsed by rememberSaveable { mutableStateOf(false) }
    var dockHasCustomPos by rememberSaveable { mutableStateOf(false) }
    var dockRx by rememberSaveable { mutableFloatStateOf(0.5f) }
    var dockRy by rememberSaveable { mutableFloatStateOf(0.92f) }
    var dockSize by remember { mutableStateOf(IntSize.Zero) }
    val window = remember(stageSize, density, dockSize, dockHasCustomPos) {
        BoardWindow(stageSize, density, if (dockHasCustomPos) 0 else dockSize.height.takeIf { it > 0 } ?: (58 * density).roundToInt())
    }
    val pending = remember(allCanvasOutbox, sessionKey) { allCanvasOutbox.filter { it.sessionKey == sessionKey } }
    val heldIds = remember(pending) { pending.filter { it.needsRecovery }.mapTo(hashSetOf()) { it.boardId } }
    val held = activeBoardId in heldIds
    var canvasAskPending by rememberSaveable(sessionKey) { mutableStateOf(false) }
    var sawRun by rememberSaveable(sessionKey) { mutableStateOf(false) }
    val sent = stringResource(R.string.canvas_sent_toast)
    val queuedPrompt = stringResource(R.string.canvas_ask_in_queue)
    val reviewPrompt = stringResource(R.string.canvas_ask_review)
    val complete = stringResource(R.string.workspace_ready)
    LaunchedEffect(activity, canvasAskPending) {
        if (!canvasAskPending) return@LaunchedEffect
        if (aiRunning) sawRun = true
        if (sawRun && !aiRunning && activity != null) {
            if (activity == "idle" && (toastBanner == null || toastBanner == sent)) toastBanner = complete
            sawRun = false
            canvasAskPending = false
        } else if (!aiRunning) {
            // Short runs can settle between two inbox updates. Do not associate a later,
            // unrelated run with this request.
            kotlinx.coroutines.delay(12_000)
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
            InputDevice.getDeviceIds().any { InputDevice.getDevice(it)?.isPenAccessory() == true }
        }.getOrDefault(false)
    }
    var stylusDetected by rememberSaveable { mutableStateOf(hasConnectedStylusAccessory) }
    fun initialTool(board: CanvasBoardSnapshot?): MobileCanvasTool =
        if (!canWrite || ((board?.nodes?.isNotEmpty() == true || !board?.pages.isNullOrEmpty()) && !stylusDetected))
            MobileCanvasTool.HAND else MobileCanvasTool.PEN
    var activeTool by rememberSaveable(sessionKey) { mutableStateOf(initialTool(activeBoard)) }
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
    var boardPickerOpen by rememberSaveable(sessionKey) { mutableStateOf(false) }
    var directoryOpen by rememberSaveable(sessionKey) { mutableStateOf(false) }
    var insertSheetOpen by remember { mutableStateOf(false) }
    var importTarget by rememberSaveable(sessionKey) { mutableStateOf<String?>(null) }
    var incomingId by rememberSaveable(sessionKey) { mutableStateOf<String?>(null) }
    var importSeparate by rememberSaveable(sessionKey) { mutableStateOf(false) }
    var importUri by rememberSaveable(sessionKey) { mutableStateOf<String?>(null) }
    var pdfCount by rememberSaveable(sessionKey) { mutableIntStateOf(0) }
    var firstPage by rememberSaveable(sessionKey) { mutableIntStateOf(0) }
    var lastPage by rememberSaveable(sessionKey) { mutableIntStateOf(0) }
    var shapePickerOpen by remember { mutableStateOf(false) }
    var editingBoardTitle by rememberSaveable(sessionKey) { mutableStateOf("") }
    var noteId by rememberSaveable(sessionKey) { mutableStateOf<String?>(null) }
    var noteBoard by rememberSaveable(sessionKey) { mutableStateOf<String?>(null) }
    val inspection = viewModel<CardInspection>(key = "reader:$hostId:$sessionKey")
    val questions = viewModel<CanvasQuestions>(key = "ask:$hostId:$sessionKey")
    val question = questions.current?.takeIf { it.boardId == activeBoardId }
    val noLongerShared = held || (lastList != null && !isAutoLocalDraft &&
        boards.none { it.id == activeBoardId } && pending.none { it.boardId == activeBoardId })
    androidx.compose.runtime.SideEffect {
        if (cacheReady && repo.owns(visit)) questions.observe(activeBoard, !noLongerShared && canWrite)
    }
    LaunchedEffect(questions.receipt) {
        val outcome = questions.receipt ?: return@LaunchedEffect
        sawRun = aiRunning
        canvasAskPending = outcome == SendOutcome.Sent
        toastBanner = when (outcome) {
            SendOutcome.Sent -> sent
            SendOutcome.Queued -> queuedPrompt
            else -> reviewPrompt
        }
        questions.clearReceipt()
    }

    BackHandler(enabled = showSubDock || selection != null) {
        if (showSubDock) showSubDock = false else selection = null
    }

    // Full transaction Undo / Redo stacks & local-first opId deduplication ring per board
    val history = viewModel<CanvasHistory>(key = "$hostId:$sessionKey")
    val (undoStack, redoStack) = remember(history, activeBoardId) { history.forBoard(activeBoardId.orEmpty()) }
    val feed by rememberCanvasBoardFeed(sessionKey, activeBoardId)
    val media by rememberUpdatedState(rememberCanvasImages(repo, hostId, sessionKey, activeBoard, viewportState, stageSize, ready))

    LaunchedEffect(toastBanner) {
        if (toastBanner != null) {
            kotlinx.coroutines.delay(if (toastBanner in listOf(sent, complete, queuedPrompt, reviewPrompt)) 5600 else 3000)
            toastBanner = null
        }
    }

    fun moveViewport(next: CanvasViewport, itemId: String? = null) {
        val id = activeBoard?.id ?: return
        followedItem = itemId
        cameras.capture(id, next, window, itemId)
        viewportState.value = next
    }

    fun fitWorldBoxToViewport(box: CanvasStrokeBBox, preferTopAlign: Boolean = false, itemId: String? = null) {
        if (window.measured && window.size == stageSize) moveViewport(window.fit(box, preferTopAlign), itemId)
    }

    fun fitBoardToViewport(b: CanvasBoardSnapshot, firstOpen: Boolean = false) {
        if (!window.measured || window.size != stageSize) return
        cameras.reset(b.id)
        followedItem = null
        val firstPage = b.pages?.minByOrNull { it.index }
        val firstCard = b.nodes.minWithOrNull(compareBy({ it.y }, { it.x }))
        if (firstPage == null && firstCard == null && b.strokes.isEmpty()) {
            viewportState.value = window.empty()
            cameras.capture(b.id, viewportState.value, window)
            return
        }
        val overview = window.fit(InkInterop.computeBoardWorldBounds(b, showGradingLayer))
        // A 13-world-unit caption at overview scale is often only 5–7 sp on a phone.
        // Start on the first legible card, keeping an explicit overview and next/previous.
        when {
            firstOpen && firstPage != null && (b.nodes.isEmpty() || overview.zoom < density * .40f) ->
                fitWorldBoxToViewport(firstPage.bounds(), true, firstPage.id)
            firstOpen && firstPage == null && firstCard != null && b.nodes.size > 1 &&
                b.strokes.isEmpty() && overview.zoom < density * .83f ->
                fitWorldBoxToViewport(firstCard.bounds(), itemId = firstCard.id)
            else -> {
                viewportState.value = overview
                cameras.capture(b.id, overview, window, overview = true)
            }
        }
    }

    fun resetZoomTo100() {
        val (x, y) = viewportState.value.screenToWorld(window.cx, window.cy)
        moveViewport(window.centered(x, y, window.actualZoom))
    }

    fun currentViewportCenterWorld(): Pair<Int, Int> {
        val (wx, wy) = viewportState.value.screenToWorld(window.cx, window.cy)
        return wx.roundToInt() to wy.roundToInt()
    }

    fun boardToSummary(b: CanvasBoardSnapshot) = b.summary(if (b.id == activeBoardId) activePeerCount else 1)

    fun makeBlankLocalBoard(title: String = fallbackTitle): CanvasBoardSnapshot = CanvasBoardSnapshot(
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
        repo.enqueueCanvasCreate(visit, cur)
    }

    // The event collector lives across recompositions. Read each current state here,
    // including editors opened long after the subscription was established.
    fun inputInProgress() = isUserGestureActive || noteId != null ||
        (activeBoardId != null && questions.current?.boardId == activeBoardId) ||
        inspection.reading(activeBoardId) || boardSettingsOpen() || busyStatus != null ||
        pendingAction != null || recoveryBoard != null || importTarget != null ||
        directoryOpen || boardPickerOpen || insertSheetOpen || shapePickerOpen

    fun activate(b: CanvasBoardSnapshot?, draft: Boolean = false) {
        if (activeBoard?.id != b?.id) {
            directoryOpen = false
            val previous = activeBoard
            if (previous != null && !isAutoLocalDraft &&
                (boards.any { it.id == previous.id } || repo.canvasOutbox.value.any { it.sessionKey == sessionKey && it.boardId == previous.id })) {
                repo.saveLocalCanvasBoard(visit, previous)
            }
            previous?.let { repo.canvasUnwatch(visit, it.id) }
            cursor = null
            selection = null
            activePeerCount = 1
            if (b != null) {
                activeTool = initialTool(b)
                showSubDock = false
            }
        }
        activeBoardId = b?.id
        deferredServerSnapshot = null
        activeBoard = b
        isAutoLocalDraft = draft
        if (b != null && b.id in additions) additions = additions - b.id
        if (!boardSettingsOpen()) editingBoardTitle = b?.title.orEmpty()
        showGradingLayer = b?.hideGradingLayer != true
    }

    fun availableLocal() = cachedWithEdits(sessionKey, repo.peekLocalCanvasBoardsSync(visit), repo.canvasOutbox.value, fallbackTitle)

    // A delayed cache read must not reinstate a removed board or overwrite a network list.
    LaunchedEffect(sessionKey) {
        if (initialBoardId == null && cameras.lastBoard == null) cameras.resume(repo.loadReading(hostId, sessionKey))
        val preferred = cameras.lastBoard ?: initialBoardId
        val local = repo.loadLocalCanvasBoards(visit)
        cacheReady = true
        awaitingBase = false
        loading = false
        if (checkingQuote || lastList != null || !repo.owns(visit)) return@LaunchedEffect
        val cached = cachedWithEdits(sessionKey, local, repo.canvasOutbox.value, fallbackTitle)
        if (cached.isEmpty()) return@LaunchedEffect
        boards = cached.map(::boardToSummary)
        if ((activeBoard == null || isAutoLocalDraft) && !inputInProgress()) {
            activate(cached.firstOrNull { it.id == preferred } ?: cached.first())
        }
    }

    LaunchedEffect(isUserGestureActive) {
        if (isUserGestureActive) return@LaunchedEffect
        val deferred = deferredServerSnapshot ?: return@LaunchedEffect
        deferredServerSnapshot = null
        if (activeBoardId == deferred.id) {
            activeBoard = deferred
            if (!boardSettingsOpen()) editingBoardTitle = deferred.title
            showGradingLayer = deferred.hideGradingLayer != true
            repo.saveLocalCanvasBoard(visit, deferred)
        }
    }

    LaunchedEffect(activeBoard?.id, activeBoard?.updatedAt, isAutoLocalDraft) {
        val b = activeBoard ?: return@LaunchedEffect
        if (isAutoLocalDraft) return@LaunchedEffect
        cameras.lastBoard = b.id
        kotlinx.coroutines.delay(300)
        if (repo.owns(visit)) repo.saveLocalCanvasBoard(visit, b)
    }

    suspend fun openAndHydrateBoard(boardId: String, useCursor: Boolean = false, manual: Boolean = false) {
        val openedFrom = activeBoardId
        val request = ++opening
        wantedBoard = boardId
        val localOnly = repo.canvasOutbox.value.any {
            it.sessionKey == sessionKey && it.boardId == boardId && (it.needsRecovery || it.createTitle != null)
        }
        fun stillCurrent() = request == opening && activeBoardId == openedFrom && repo.owns(visit)
        if (localOnly || repo.connection.value !is HostConnection.State.Ready) {
            val cached = availableLocal().firstOrNull { it.id == boardId }
            if (cached != null && !inputInProgress()) activate(cached)
            else if (manual) toastBanner = resources.getString(R.string.canvas_open_error)
            return
        }
        val cur = if (useCursor && activeBoard?.id == boardId) cursor else null
        val result = repo.canvasOpen(visit, boardId, cur)
        if (!stillCurrent()) {
            if (result.isSuccess && activeBoardId != boardId && wantedBoard != boardId) repo.canvasUnwatch(visit, boardId)
            return
        }
        result.onSuccess { res ->
            if (res.boardId != boardId) return@onSuccess
            if (openedFrom != boardId && (inputInProgress() || (!manual && openedFrom != null &&
                    repo.canvasOutbox.value.any { it.sessionKey == sessionKey && it.boardId == openedFrom }))) {
                repo.canvasUnwatch(visit, boardId)
                refreshAfterInput = true
                return@onSuccess
            }
            val latest = cursor
            if (openedFrom == boardId && latest != null && latest.epoch == res.epoch && latest.seq > res.seq) return@onSuccess
            val resolved = feed.resolve(res, activeBoard, deferredServerSnapshot, sessionKey, repo.canvasOutbox.value)
                ?: return@onSuccess
            if (isUserGestureActive) deferredServerSnapshot = resolved
            else {
                activate(resolved)
                repo.saveLocalCanvasBoard(visit, resolved)
            }
            cursor = Cursor(res.epoch, res.seq)
            activePeerCount = res.activePeerCount
        }.onFailure {
            if (manual || activeBoard == null) {
                val cached = availableLocal().firstOrNull { it.id == boardId }
                if (cached != null && repo.connection.value !is HostConnection.State.Ready) activate(cached)
                else toastBanner = resources.getString(R.string.canvas_open_error)
            }
        }
    }

    suspend fun refreshBoards(autoOpen: Boolean = true, offlineBoards: Set<Pair<String, String>> = emptySet()) {
        if (!cacheReady || awaitingBase || repo.connection.value !is HostConnection.State.Ready) return
        val request = ++listing
        val openedFrom = activeBoardId
        val response = repo.canvasList(visit)
        if (request != listing || !repo.owns(visit)) return
        loading = false
        val res = response.getOrNull()
        if (res == null) {
            if (checkingQuote) quoteStatus = QuoteStatus.FAILED
            return
        }
        val prev = lastList
        if (prev?.epoch == res.epoch && prev.seq > res.seq) return
        lastList = Cursor(res.epoch, res.seq)
        val before = boards
        val pendingNow = repo.canvasOutbox.value
        val merged = mergeBoardRows(res.boards, before, pendingNow, sessionKey, fallbackTitle)
        boards = merged
        val current = activeBoard
        if (checkingQuote && initialQuote != null) {
            if (res.boards.none { initialQuote.matches(it.id, it.version) }) {
                quoteStatus = QuoteStatus.REMOVED
                return
            }
            openAndHydrateBoard(initialQuote.board)
            if (request != listing) return
            val resolved = activeBoard
            if (resolved != null && initialQuote.matches(resolved.id, resolved.version)) checkingQuote = false
            else quoteStatus = QuoteStatus.FAILED
            return
        }
        val removed = current != null && !isAutoLocalDraft && merged.none { it.id == current.id }
        val beforeIds = before.mapTo(hashSetOf()) { it.id }
        val known = merged.mapTo(hashSetOf()) { it.id }
        additions = (additions.filter { it in known } + if (prev != null && !removed) {
            res.boards.map { it.id }.filter { it != activeBoardId && it !in beforeIds }
        } else emptyList()).distinct()
        if (removed && (inputInProgress() || openedFrom != activeBoardId)) {
            refreshAfterInput = true
            return
        }
        // Only prune confirmed, fully synced copies. The outbox is the authority for local work.
        val stale = (before.map { it.id } + repo.peekLocalCanvasBoardsSync(visit).map { it.id }).distinct()
        for (id in stale) {
            if (id !in known && id != activeBoardId) repo.removeLocalCanvasBoard(visit, id)
        }
        if (current != null && pendingNow.any { it.sessionKey == sessionKey && it.boardId == current.id }) {
            if (autoOpen && !pendingNow.isHeld(sessionKey, current.id) && res.boards.any { it.id == current.id }) {
                openAndHydrateBoard(current.id)
            }
            return
        }
        if (!removed && !autoOpen && !isAutoLocalDraft && current != null) return
        if (openedFrom != activeBoardId) return
        val target = listOf(activeBoardId, initialBoardId, res.activeBoardId).firstOrNull { it in known }
            ?: merged.firstOrNull()?.id
        if (removed) {
            val nextVersion = merged.firstOrNull { it.id == target }?.version ?: 1
            if (toastBanner != reviewPrompt && toastBanner != queuedPrompt && toastBanner != sent) {
                toastBanner = resources.getString(if (nextVersion > 1) R.string.canvas_latest else R.string.canvas_removed)
            }
            activate(null)
            repo.removeLocalCanvasBoard(visit, current.id)
            history.discard(current.id)
        }
        if (target != null) {
            val replay = target == activeBoard?.id && (sessionKey to target) !in offlineBoards
            openAndHydrateBoard(target, useCursor = replay)
        } else if (activeBoard == null && repo.canWrite) {
            activate(makeBlankLocalBoard(), draft = true)
        }
    }

    val editing = inputInProgress()
    LaunchedEffect(sessionKey, ready, awaitingBase, cacheReady) {
        if (!cacheReady || awaitingBase) return@LaunchedEffect
        if (ready) {
            if (checkingQuote) quoteStatus = QuoteStatus.CHECKING
            refreshBoards()
        } else if (checkingQuote && initialQuote != null) {
            val cached = availableLocal()
            val original = cached.firstOrNull { initialQuote.matches(it.id, it.version) }
            if (original != null) {
                boards = cached.map(::boardToSummary)
                activate(original)
                checkingQuote = false
            } else quoteStatus = QuoteStatus.OFFLINE
        }
    }
    LaunchedEffect(editing, refreshAfterInput) {
        if (!editing && refreshAfterInput) {
            // Reset this effect's own key only after the suspended list + open are
            // complete. Clearing it first cancels the request on recomposition.
            refreshBoards()
            refreshAfterInput = false
        }
    }

    LaunchedEffect(window.size, activeBoard?.id, checkingQuote) {
        val b = activeBoard ?: return@LaunchedEffect
        // onSizeChanged can run between composition and this effect. Never save a
        // fit computed from an older, zero-sized measurement as a manual zoom.
        if (!window.measured || window.size != stageSize || isUserGestureActive) return@LaunchedEffect
        if (!fittedQuote && !checkingQuote && initialQuote != null && initialQuote.matches(b.id, b.version)) {
            val item = initialQuote.cards.singleOrNull()?.let { id -> b.nodes.firstOrNull { it.id == id } }
            val page = b.pages?.firstOrNull { it.index + 1 == initialQuote.page }
            val region = initialQuote.region
            when {
                item != null -> fitWorldBoxToViewport(item.bounds(), itemId = item.id)
                region != null -> fitWorldBoxToViewport(region)
                page != null -> fitWorldBoxToViewport(page.bounds(), true, page.id)
                else -> fitBoardToViewport(b, firstOpen = true)
            }
            fittedQuote = true
            fittedId = b.id
            return@LaunchedEffect
        }
        val previous = cameras.restore(b.id, window)
        val focused = cameras.focused(b.id)
        val page = focused?.let { id -> b.pages?.firstOrNull { it.id == id } }
        val card = focused?.let { id -> b.nodes.firstOrNull { it.id == id } }
        when {
            page != null -> fitWorldBoxToViewport(page.bounds(), true, page.id)
            card != null -> fitWorldBoxToViewport(card.bounds(), itemId = card.id)
            cameras.overview(b.id) -> fitBoardToViewport(b)
            previous != null -> viewportState.value = previous
            else -> fitBoardToViewport(b, firstOpen = fittedId != b.id)
        }
        fittedId = b.id
    }

    LaunchedEffect(sessionKey) {
        repo.canvasEvents.collect { ev ->
            if (!repo.owns(visit)) return@collect
            when (ev) {
                is RemoteCanvasEvent.Created -> if (ev.session == sessionKey && ev.boardId == activeBoardId) {
                    openAndHydrateBoard(ev.boardId)
                }
                is RemoteCanvasEvent.Reconnected -> refreshBoards(offlineBoards = ev.offlineBoards)
                is RemoteCanvasEvent.ListChanged -> refreshBoards(autoOpen = activeBoard == null || isAutoLocalDraft)
                is RemoteCanvasEvent.Patch -> {
                    val p = ev.event
                    if (p.boardId == activeBoardId) {
                        val last = cursor
                        if (last != null && last.epoch == p.epoch && last.seq >= p.seq) return@collect
                        if (last != null && last.epoch != p.epoch && p.board == null) {
                            openAndHydrateBoard(p.boardId)
                            return@collect
                        }
                        cursor = Cursor(p.epoch, p.seq)
                        activePeerCount = p.activePeerCount
                        if (p.board == null && feed.isEcho(p.patch)) {
                            return@collect
                        }
                        val base = deferredServerSnapshot?.takeIf { it.id == p.boardId } ?: activeBoard
                        val remote = p.board ?: base?.let { CanvasBoardReducer.applyPatch(it, p.patch, p.updatedAt) }
                        if (remote != null) {
                            val next = if (p.board != null) remote.withPending(sessionKey, repo.canvasOutbox.value) else remote
                            if (isUserGestureActive) {
                                deferredServerSnapshot = next
                            } else {
                                deferredServerSnapshot = null
                                activeBoard = next
                                if (!boardSettingsOpen()) editingBoardTitle = next.title
                                showGradingLayer = next.hideGradingLayer != true
                            }
                            val committedIds = next.strokes.map { it.id }.toSet()
                            val staleEphem = feed.tips.keys.filter { it in committedIds }
                            staleEphem.forEach { feed.tips.remove(it) }
                        }
                    }
                }
                is RemoteCanvasEvent.Ephemeral -> {
                    val fr = ev.frame
                    if (fr.boardId == activeBoardId) {
                        if (fr.ended == true || fr.points.isEmpty()) {
                            feed.tips.remove(fr.strokeId)
                        } else {
                            feed.tips[fr.strokeId] = fr
                        }
                    }
                }
                is RemoteCanvasEvent.CaptureRequest -> {
                    val req = ev.event
                    val b = activeBoard
                    if (b != null && req.boardId == b.id && !repo.canvasOutbox.value.isHeld(sessionKey, b.id)) {
                        val bitmapsCopy = HashMap(media.images)
                        val tier = linkQuality.tier
                        launch(Dispatchers.Default) {
                            val webp = runCatching {
                                val all = repo.captureMedia(hostId, sessionKey, AiAskRequest().needsAssets(b), bitmapsCopy)
                                    ?: return@runCatching null
                                InkInterop.renderBoardRegionToPng(
                                    board = b,
                                    assetBitmaps = all,
                                    maxEdgePx = tier.imageMaxEdgePx,
                                    useWebp = true,
                                    quality = tier.imageQuality,
                                )
                            }.getOrNull()
                            if (repo.owns(visit)) repo.canvasCaptureRespond(visit, req.requestId, webp, mime = "image/webp")
                        }
                    }
                }
            }
        }
    }

    fun rememberPosition() {
        if (!cacheReady || isAutoLocalDraft) return
        val board = activeBoard ?: return
        cameras.lastPosition(board.id)?.let { view ->
            repo.saveReading(hostId, sessionKey, view.copy(
                title = board.title.take(160), version = board.version, openedAt = System.currentTimeMillis(),
                pages = board.pages.orEmpty().size, cards = board.nodes.size, strokes = board.strokes.size,
            ))
        }
    }

    LaunchedEffect(sessionKey, activeBoardId, cacheReady, isAutoLocalDraft) {
        if (cacheReady && !isAutoLocalDraft) {
            snapshotFlow { viewportState.value to activeBoard?.updatedAt }.collectLatest {
                kotlinx.coroutines.delay(360)
                if (!isUserGestureActive) rememberPosition()
            }
        }
    }

    DisposableEffect(visit) {
        repo.enterCanvas(visit)
        onDispose {
            if (repo.owns(visit)) {
                rememberPosition()
                if (!isAutoLocalDraft) activeBoard?.let { repo.saveLocalCanvasBoard(visit, it) }
                repo.canvasUnwatch(visit)
            }
        }
    }

    // ── Patch & Full-Object Transaction Undo/Redo ──

    fun dispatchPatch(patch: CanvasPatchBody) {
        val bid = activeBoardId ?: return
        val cur = activeBoard?.takeIf { it.id == bid && repo.owns(visit) && repo.canWrite } ?: return
        ensureAutoDraftPromoted(cur)
        val next = CanvasBoardReducer.applyPatch(cur, patch, System.currentTimeMillis())
        activeBoard = next
        if (patch.title != null) editingBoardTitle = next.title
        boards = boards.map { if (it.id == next.id) boardToSummary(next) else it }
        if (deferredServerSnapshot?.id == bid) {
            deferredServerSnapshot = CanvasBoardReducer.applyPatch(deferredServerSnapshot!!, patch)
        }
        repo.enqueueCanvasPatch(visit, bid, patch).forEach(feed::markLocal)
    }

    fun recordHistoryAndPatch(edit: BoardHistoryEdit) {
        if (edit.isNoOp) return
        // Import can switch to a fresh canvas in this same callback, before recomposition.
        val id = activeBoardId ?: return
        val (undo, redo) = history.forBoard(id)
        undo.add(edit)
        if (undo.size > 40) undo.removeAt(0)
        redo.clear()
        dispatchPatch(edit.toForwardPatch())
    }

    fun commitLocalStrokeFirst(stroke: CanvasStroke, simplifyInBackground: Boolean, drawScale: Double) {
        val bid = activeBoardId ?: return
        val cur = activeBoard?.takeIf { it.id == bid && repo.owns(visit) && repo.canWrite } ?: return
        ensureAutoDraftPromoted(cur)
        val opId = "mob-${UUID.randomUUID().toString().take(10)}"
        feed.markLocal(opId)
        val next = cur.copy(strokes = cur.strokes + stroke, updatedAt = System.currentTimeMillis())
        activeBoard = next
        boards = boards.map { if (it.id == next.id) boardToSummary(next) else it }
        undoStack.add(BoardHistoryEdit(addedStrokes = listOf(stroke)))
        if (undoStack.size > 40) undoStack.removeAt(0)
        redoStack.clear()

        // Queue in gesture order. An immediate undo must never overtake slow RDP.
        val patch = CanvasPatchBody(opId = opId, actor = "mobile", upsertStrokes = listOf(stroke))
        if (deferredServerSnapshot?.id == bid) {
            deferredServerSnapshot = CanvasBoardReducer.applyPatch(deferredServerSnapshot!!, patch)
        }
        repo.enqueueCanvasPatch(visit, bid, patch, drawScale.takeIf { simplifyInBackground })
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
                removedEdges = cur.edges.filter { it.from in sel.nodeIds || it.to in sel.nodeIds },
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
                addedEdges = diff.afterEdges,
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
        toastBanner = resources.getString(R.string.canvas_cleared)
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
                removedEdges = cur.edges,
                removedPages = cur.pages.orEmpty(),
            ),
        )
        toastBanner = resources.getString(R.string.canvas_cleared)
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
                    stylusHudLabel = resources.getString(if (back == MobileCanvasTool.HIGHLIGHTER) R.string.ink_highlight
                        else MOBILE_PEN_BRUSHES.firstOrNull { it.first == inkBrush }?.second ?: R.string.ink_draw)
                } else {
                    if (activeTool.isFreehandInk) lastInkToolBeforeEraser = activeTool
                    selection = null
                    activeTool = MobileCanvasTool.ERASER
                    stylusHudLabel = resources.getString(if (eraserMode == "area") R.string.ink_erase_area else R.string.ink_erase_stroke)
                }
                fireHaptic()
            }
            StylusButtonAction.CYCLE_BRUSH -> {
                selection = null
                activeTool = MobileCanvasTool.PEN
                val idx = MOBILE_PEN_BRUSHES.indexOfFirst { it.first == inkBrush }
                val next = MOBILE_PEN_BRUSHES[(idx + 1).coerceAtLeast(0) % MOBILE_PEN_BRUSHES.size]
                inkBrush = next.first
                stylusHudLabel = resources.getString(next.second)
                fireHaptic()
            }
            StylusButtonAction.TOGGLE_HIGHLIGHTER -> {
                selection = null
                showSubDock = false
                activeTool = if (activeTool == MobileCanvasTool.HIGHLIGHTER) MobileCanvasTool.PEN else MobileCanvasTool.HIGHLIGHTER
                stylusHudLabel = resources.getString(if (activeTool == MobileCanvasTool.HIGHLIGHTER) R.string.ink_highlight else R.string.ink_draw)
                fireHaptic()
            }
            StylusButtonAction.UNDO -> {
                performUndo()
                stylusHudLabel = resources.getString(R.string.canvas_undo)
                fireHaptic()
            }
            StylusButtonAction.REDO -> {
                performRedo()
                stylusHudLabel = resources.getString(R.string.canvas_redo)
                fireHaptic()
            }
            StylusButtonAction.LASSO -> {
                showSubDock = false
                activeTool = if (activeTool == MobileCanvasTool.LASSO) lastInkToolBeforeEraser else MobileCanvasTool.LASSO
                stylusHudLabel = resources.getString(if (activeTool == MobileCanvasTool.LASSO) R.string.ink_lasso else R.string.ink_draw)
                fireHaptic()
            }
            StylusButtonAction.LASER -> {
                showSubDock = false
                activeTool = if (activeTool == MobileCanvasTool.LASER) lastInkToolBeforeEraser else MobileCanvasTool.LASER
                stylusHudLabel = resources.getString(if (activeTool == MobileCanvasTool.LASER) R.string.ink_laser else R.string.ink_draw)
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
                        stylusHudLabel = resources.getString(R.string.ink_eraser_value, eraserRadius.roundToInt())
                    }
                    MobileCanvasTool.HIGHLIGHTER -> {
                        highlighterSize = (highlighterSize + delta * 3f).coerceIn(10f, 40f)
                        stylusHudLabel = resources.getString(R.string.ink_highlight_value, highlighterSize.roundToInt())
                    }
                    else -> {
                        val curW = brushWidths[inkBrush] ?: 3.8f
                        val nextW = (curW + delta * 0.8f).coerceIn(1.4f, 14f)
                        brushWidths[inkBrush] = nextW
                        stylusHudLabel = resources.getString(R.string.ink_brush_value, "%.1f".format(nextW))
                    }
                }
                if (bridge.prefs.hapticsEnabled.value) {
                    bridge.haptics.pulseImpact(1, bridge.prefs.hapticLevel.value, 1, hostView)
                }
            }
            StylusSlideAction.UNDO_REDO -> {
                if (up) {
                    performRedo()
                    stylusHudLabel = resources.getString(R.string.canvas_redo)
                } else {
                    performUndo()
                    stylusHudLabel = resources.getString(R.string.canvas_undo)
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
                stylusHudLabel = resources.getString(next.second)
                if (bridge.prefs.hapticsEnabled.value) {
                    bridge.haptics.pulseImpact(4, bridge.prefs.hapticLevel.value, 1, hostView)
                }
            }
            StylusSlideAction.NONE -> {}
        }
    }

    val receiveKeys = canWrite && !checkingQuote && !boardPickerOpen && !boardSettingsOpen() &&
        !insertSheetOpen && !directoryOpen && !shapePickerOpen && question == null &&
        noteId == null && !inspection.reading(activeBoardId) && pendingAction == null && recoveryBoard == null && importTarget == null
    if (receiveKeys && stylusBridge != null) {
        LifecycleResumeEffect(stylusBridge) {
            stylusBridge.enter(StylusHardwareBridge.Surface.CANVAS)
            onPauseOrDispose { stylusBridge.leave(StylusHardwareBridge.Surface.CANVAS) }
        }
    }

    LaunchedEffect(stylusBridge, activeBoardId, canWrite) {
        val bridge = stylusBridge ?: return@LaunchedEffect
        bridge.gestures.collect { g ->
            if (bridge.surface != StylusHardwareBridge.Surface.CANVAS || !canWrite || inputInProgress() ||
                !hostView.hasWindowFocus() || !repo.owns(visit)) return@collect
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
                        stylusHudLabel = resources.getString(R.string.ink_tail)
                    }
                }
                is StylusHardwareGesture.RawKeyObserved -> {}
            }
        }
    }

    // ── Board Creation, Note Card & Photo / PDF Import Workflows ──

    fun createBlankBoard(title: String = resources.getString(R.string.canvas_board_name, boards.size + 1)) {
        if (!canWrite) return
        val local = makeBlankLocalBoard(title)
        activate(local)
        boards = listOf(boardToSummary(local)) + boards
        repo.enqueueCanvasCreate(visit, local)
    }

    fun upsertNoteCard(existing: CanvasNodeWire?, title: String, markdown: String, tone: String) {
        if (!canWrite) return
        val cleanTitle = title.trim().ifEmpty { resources.getString(R.string.canvas_note_name) }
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
                bounds = updated.bounds(),
            )
        } else {
            val (cx, cy) = currentViewportCenterWorld()
            val w = 340
            val lines = cleanBody.lineSequence().sumOf { maxOf(1, (it.length + 18) / 19) }
            val h = (78 + lines * 22).coerceIn(140, 580)
            val created = activeBoard?.placeCard(CanvasNodeWire(
                id = "note-${UUID.randomUUID().toString().take(8)}",
                type = "note",
                x = cx - w / 2,
                y = cy - h / 2,
                w = w,
                h = h,
                title = cleanTitle,
                tone = tone,
                markdown = cleanBody,
            )) ?: return
            recordHistoryAndPatch(BoardHistoryEdit(addedNodes = listOf(created)))
            fitWorldBoxToViewport(created.bounds(), itemId = created.id)
            activeTool = MobileCanvasTool.SELECT
            selection = CanvasBoardReducer.LassoSelection(
                strokeIds = emptySet(),
                nodeIds = setOf(created.id),
                bounds = created.bounds(),
            )
        }
    }

    fun dismissImport() {
        importTarget = null
        incomingId = null
        importSeparate = false
        importUri = null
        pdfCount = 0
        firstPage = 0
        lastPage = 0
        busyStatus = null
    }

    fun beginImport(): Boolean {
        if (busyStatus != null || !canWrite || importTarget != null) return false
        if (!ready) {
            toastBanner = resources.getString(R.string.canvas_import_offline)
            return false
        }
        importTarget = activeBoardId.orEmpty()
        return true
    }

    fun importIsCurrent() = importTarget == activeBoardId.orEmpty() && repo.owns(visit) && repo.canWrite

    // Keep the picker and the selected source pages across Activity recreation. Place against the latest
    // snapshot on return, never a stale centre from the moment the document picker was opened.
    LaunchedEffect(importUri, firstPage, lastPage) {
        val uri = importUri?.let(Uri::parse) ?: return@LaunchedEffect
        if (pdfCount > 0 && firstPage == 0) return@LaunchedEffect
        if (!importIsCurrent()) {
            dismissImport()
            toastBanner = resources.getString(R.string.canvas_changed)
            return@LaunchedEffect
        }
        val isPdf = pdfCount != 0
        busyStatus = resources.getString(if (isPdf) R.string.canvas_import_pdf else R.string.canvas_import_photo)
        if (pdfCount < 0) {
            val count = PdfPageImporter.pageCount(context, uri)
            if (count == 0) {
                dismissImport()
                toastBanner = resources.getString(R.string.canvas_import_pdf_error)
            } else {
                pdfCount = count
                busyStatus = null
            }
            return@LaunchedEffect
        }
        val pdf = if (isPdf) PdfPageImporter.importPdfPages(
            context, uri, sessionKey, repo, hostId, firstPage..lastPage,
        ) { idx, total -> busyStatus = resources.getString(R.string.canvas_import_progress, idx, total) }.getOrNull() else null
        val photo = if (!isPdf) PdfPageImporter.importPhotoAsCardNode(context, uri, sessionKey, repo, hostId).getOrNull() else null
        kotlinx.coroutines.currentCoroutineContext().ensureActive()
        when {
            !importIsCurrent() -> toastBanner = resources.getString(R.string.canvas_changed)
            photo == null && pdf == null -> toastBanner = resources.getString(
                if (isPdf) R.string.canvas_import_pdf_error else R.string.canvas_import_photo_error,
            )
            else -> {
                val title = pdf?.title ?: photo?.title ?: fallbackTitle
                val current = activeBoard?.takeUnless { importSeparate }
                    ?: makeBlankLocalBoard(title).also { activate(it, draft = true) }
                if (isAutoLocalDraft) activeBoard = current.copy(title = title)
                if (photo != null) {
                    val (cx, cy) = currentViewportCenterWorld()
                    val node = current.placeCard(photo.node.copy(x = cx - photo.node.w / 2, y = cy - photo.node.h / 2))
                    recordHistoryAndPatch(BoardHistoryEdit(addedNodes = listOf(node)))
                    activeTool = MobileCanvasTool.SELECT
                    selection = CanvasBoardReducer.LassoSelection(emptySet(), setOf(node.id), node.bounds())
                    fitWorldBoxToViewport(node.bounds(), itemId = node.id)
                } else if (pdf != null) {
                    val pages = current.appendPages(pdf.pages)
                    recordHistoryAndPatch(BoardHistoryEdit(addedPages = pages))
                    selection = null
                    activeTool = if (stylusDetected) MobileCanvasTool.PEN else MobileCanvasTool.HAND
                    val page = pages.first()
                    fitWorldBoxToViewport(page.bounds(), preferTopAlign = true, itemId = page.id)
                }
                incomingId?.let(repo.shares::take)
            }
        }
        dismissImport()
    }

    var cameraUri by rememberSaveable { mutableStateOf<String?>(null) }
    val takePicture = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        if (ok && cameraUri != null) importUri = cameraUri else dismissImport()
        cameraUri = null
    }
    fun launchCameraCapture() {
        runCatching {
            val uri = AttachmentPrep.newCameraUri(context)
            cameraUri = uri.toString()
            takePicture.launch(uri)
        }.onFailure {
            dismissImport()
            toastBanner = resources.getString(R.string.canvas_import_photo_error)
        }
    }
    val cameraPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) launchCameraCapture() else {
            dismissImport()
            toastBanner = resources.getString(R.string.camera_denied)
        }
    }
    val pickPhoto = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) importUri = uri.toString() else dismissImport()
    }
    val pickPdf = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) {
            pdfCount = -1
            importUri = uri.toString()
        } else dismissImport()
    }
    fun choosePhoto() {
        if (beginImport()) pickPhoto.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
    }
    fun choosePdf() {
        if (beginImport()) pickPdf.launch(arrayOf("application/pdf"))
    }
    fun triggerCameraSheet() {
        if (!beginImport()) return
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            launchCameraCapture()
        } else {
            cameraPermission.launch(Manifest.permission.CAMERA)
        }
    }

    // ── AI Submission Workflow ──

    fun askTarget(): AiAskRequest {
        val cur = activeBoard
        val sel = selection
        if (sel != null) return AiAskRequest(
            region = sel.bounds, page = cur?.pages?.firstOrNull { it.id == sel.singlePageId }, focusNodeIds = sel.nodeIds.toList(),
        )
        cur?.nodes?.firstOrNull { it.id == followedItem }?.let { return AiAskRequest(it.bounds(), focusNodeIds = listOf(it.id)) }
        cur?.pages?.firstOrNull { it.id == followedItem }?.let { return AiAskRequest(it.bounds(), page = it) }
        centeredPage(cur?.pages.orEmpty(), viewportState.value, stageSize)?.let { return AiAskRequest(it.bounds(), page = it) }
        return AiAskRequest()
    }

    fun ask(target: AiAskRequest) {
        val board = activeBoard ?: return
        if (held) {
            recoveryBoard = board.id
            return
        }
        if (!canWrite || !repo.owns(visit)) return
        val (left, top) = viewportState.value.screenToWorld(0f, 0f)
        val (right, bottom) = viewportState.value.screenToWorld(stageSize.width.toFloat(), stageSize.height.toFloat())
        questions.open(board, target, CanvasStrokeBBox(left, top, right, bottom), showGradingLayer)
    }

    // ── Screen Layout ──

    fun openSettings() {
        editingBoardTitle = activeBoard?.title.orEmpty()
        settingsId = activeBoardId
    }

    if (checkingQuote && initialQuote != null) {
        CanvasQuoteStatus(initialQuote, quoteStatus, onRetry = {
            if (!ready) repo.retry()
            else scope.launch { quoteStatus = QuoteStatus.CHECKING; refreshBoards() }
        }, onAvailable = onAvailable, onBack = onBack)
        return
    }

    Column(Modifier.fillMaxSize().background(Pi.c.bg)) {
        CanvasHeader(
            board = activeBoard, draft = isAutoLocalDraft, canWrite = canWrite, ready = ready, held = held, stale = noLongerShared,
            busy = busyStatus ?: when {
                questions.sending -> stringResource(R.string.sending)
                canvasAskPending && aiRunning -> stringResource(R.string.canvas_busy)
                else -> null
            },
            pending = pending.count { it.boardId == activeBoardId }, added = additions.size, peers = activePeerCount, tier = linkQuality.tier,
            canUndo = undoStack.isNotEmpty(), canRedo = redoStack.isNotEmpty(),
            onBack = onBack, onBoards = { boardPickerOpen = true }, onUndo = ::performUndo,
            onRedo = ::performRedo, onSettings = ::openSettings,
            onAsk = { ask(askTarget()) },
        )
        Hairline()
        ConnectionBanner(connection, repo::retry)
        if (incomingId == null && !loading && importTarget == null && busyStatus == null) {
            val board = activeBoard
            val append = board != null && !isAutoLocalDraft && !held
            androidx.compose.runtime.key(activeBoardId) {
                IncomingShare(
                    repo, hostId,
                    destination = if (append) board.title else stringResource(R.string.canvas_new_blank),
                    currentBoard = append, onSwitch = onConversation,
                    onImport = { share, separate ->
                        val part = share.boardFile
                        if (part != null && repo.owns(visit) &&
                            share.id == repo.shares.waiting.value.firstOrNull()?.id && board?.id == activeBoardId && beginImport()) {
                            incomingId = share.id
                            importSeparate = separate && !isAutoLocalDraft
                            pdfCount = if (part.pdf) -1 else 0
                            importUri = part.uri.toString()
                        } else toastBanner = resources.getString(R.string.canvas_changed)
                    },
                )
            }
        }
        when {
            held -> Banner(stringResource(R.string.canvas_pending_hint))
            heldIds.isNotEmpty() && !awaitingBase -> Banner(stringResource(R.string.canvas_held_others, heldIds.size), stringResource(R.string.canvas_handle)) {
                boardPickerOpen = true
            }
            !repo.supportsCanvas && ready -> Banner(stringResource(R.string.canvas_host_unsupported))
            media.unavailable && ready -> Banner(stringResource(R.string.canvas_asset_error), stringResource(R.string.canvas_asset_retry)) {
                media.retry++
            }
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
                    onPickPhoto = { choosePhoto() },
                    onPickPdf = { choosePdf() },
                )
            } else {
                val penSize = brushWidths[inkBrush] ?: 3.8f
                val currentWidth = if (activeTool == MobileCanvasTool.HIGHLIGHTER) highlighterSize else penSize
                val currentColor = if (activeTool == MobileCanvasTool.HIGHLIGHTER) highlighterColorHex else inkColorHex
                val stabilizePreset = CanvasStrokeEngine.StabilizePreset.fromLevel(stabilizeLevel)
                NativeInkStage(
                    board = board,
                    viewportState = viewportState,
                    onViewportChange = { moveViewport(it) },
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
                    onActiveGestureChanged = {
                        isUserGestureActive = it
                        if (it) {
                            showSubDock = false
                            sheetTouched = true
                        }
                    },
                    inkColorHex = currentColor,
                    strokeSize = currentWidth,
                    penOnlyDraw = penOnlyDraw,
                    allowAutoStylusSwitch = prefPenFingerMode == 0,
                    onStylusDetected = {
                        if (!stylusDetected) {
                            stylusDetected = true
                            if (prefPenFingerMode == 0) {
                                stylusHudLabel = resources.getString(R.string.ink_detected)
                            }
                        }
                    },
                    showGradingLayer = showGradingLayer,
                    canWrite = canWrite,
                    assetBitmaps = media.images,
                    remoteEphemeral = feed.tips,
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
                        if (node.type == "note" && canWrite && node.locked != true) {
                            noteBoard = activeBoardId
                            noteId = node.id
                        } else {
                            inspection.open(board.id, node)
                        }
                    },
                    onFitWorldBox = { box ->
                        val page = board.pages?.firstOrNull { it.bounds() == box }
                        val itemId = page?.id ?: board.nodes.firstOrNull { it.bounds() == box }?.id
                        selection = null
                        fitWorldBoxToViewport(box, page != null, itemId)
                    },
                    onUndo = ::performUndo,
                    onRedo = ::performRedo,
                    onPublishEphemeral = { if (!held && !isAutoLocalDraft) repo.canvasEphemeralFireAndForget(visit, it) },
                    onSubmitRegionToAi = { region, page, focusNodeIds, _ -> ask(AiAskRequest(region, page, focusNodeIds)) },
                    onStageSizeChanged = { stageSize = it },
                )

                val showGuide = showFirstHint && board.isEmptySheet && canWrite && !sheetTouched &&
                    !showSubDock && !dockHasCustomPos && !dockCollapsed && !held && busyStatus == null &&
                    activeTool == MobileCanvasTool.PEN && (board.background?.tone ?: "default") == "default"
                if (showGuide) {
                    val stageDp = stageSize.height / density
                    val font = LocalDensity.current.fontScale
                    if (stageDp > 330f + font * 75) {
                        FirstStrokeHint(penOnlyDraw, prefTwoFingerUndo, Modifier.align(Alignment.Center).padding(bottom = 58.dp))
                    }
                    if (stageDp > 198f + font * 26) {
                        CanvasQuickAdd(
                            ready = ready && repo.supportsCanvas,
                            note = { noteBoard = activeBoardId; noteId = "" },
                            camera = ::triggerCameraSheet, photo = ::choosePhoto, pdf = ::choosePdf,
                            modifier = Modifier.align(Alignment.BottomCenter)
                                .padding(bottom = (dockSize.height / density + 24f).dp, start = 10.dp, end = 10.dp),
                        )
                    }
                }

                CanvasNavigator(
                    board, viewportState, followedItem, stageSize, directoryOpen, { directoryOpen = it }, onActual = ::resetZoomTo100,
                    thumbnail = { path -> repo.canvasThumbnail(hostId, sessionKey, path) },
                    onFit = { selection = null; fitBoardToViewport(board) },
                    onFocus = { id ->
                        selection = null
                        board.pages?.firstOrNull { it.id == id }?.let { fitWorldBoxToViewport(it.bounds(), true, id) }
                        board.nodes.firstOrNull { it.id == id }?.let { fitWorldBoxToViewport(it.bounds(), itemId = id) }
                    },
                    onRead = { id -> board.nodes.firstOrNull { it.id == id }?.let { inspection.open(board.id, it) } },
                    modifier = Modifier.align(Alignment.TopStart).padding(horizontal = 12.dp, vertical = 10.dp),
                )

                // Top-Center Transient Stylus Hardware Tool-Switch Pill (non-blocking, auto-fades in 0.95s)
                androidx.compose.animation.AnimatedVisibility(
                    visible = stylusHudLabel != null,
                    enter = androidx.compose.animation.fadeIn(),
                    exit = androidx.compose.animation.fadeOut(),
                    modifier = Modifier.align(Alignment.TopCenter).padding(top = 68.dp),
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
                    stageHeightDp = stageSize.height / densityPx,
                    onSettings = ::openSettings,
                    userStrokeCount = board.strokes.count { it.author != "ai" && it.layer != "grading" },
                    hasBoardContent = !board.isEmptySheet,
                    onClearUserStrokes = {
                        pendingAction = CanvasDecision(BoardAction.CLEAR_INK, board.summary())
                        showSubDock = false
                    },
                    onClearBoard = {
                        pendingAction = CanvasDecision(BoardAction.CLEAR, board.summary())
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
                            // Switching tools must not cover the drawing or move the dock.
                            showSubDock = false
                        }
                    },
                    onOpenShapeMenu = { shapePickerOpen = true },
                    onSelectBrush = { inkBrush = it },
                    onSelectStabilize = { stabilizeLevel = it },
                    onToggleRawInput = {
                        rawInputMode = !rawInputMode
                        stylusHudLabel = if (rawInputMode) resources.getString(R.string.ink_native) else resources.getString(R.string.ink_smooth)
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
                        stylusHudLabel = if (nextPenOnly) resources.getString(R.string.ink_stylus_only) else resources.getString(R.string.ink_finger_on)
                    },
                    onOpenInsert = { insertSheetOpen = true },
                    modifier = dockModifier,
                )
            }
            toastBanner?.let { message ->
                val link = onConversation?.takeIf { message == sent || message == complete || message == queuedPrompt || message == reviewPrompt }
                Row(
                    Modifier.align(Alignment.TopCenter).padding(start = 14.dp, end = 14.dp, top = 70.dp)
                        .clip(RoundedCornerShape(14.dp)).background(Pi.c.fg)
                        .clickable { toastBanner = null }.heightIn(min = 48.dp).padding(start = 16.dp, end = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(message, style = Pi.t.secondary, color = Pi.c.bg,
                        modifier = Modifier.weight(1f, false).padding(end = 8.dp, top = 12.dp, bottom = 12.dp))
                    if (link != null) QuietButton(stringResource(R.string.workspace_go_chat), {
                        toastBanner = null
                        link()
                    }, color = Pi.c.bg, icon = PiIcons.ChevronRight)
                }
            }
        }
    }

    if (boardPickerOpen) {
        fun closeShelf() {
            boardPickerOpen = false
            additions = emptyList()
        }
        CanvasShelf(
            rows = boards, active = activeBoardId, held = heldIds, added = additions.toSet(),
            onConversation = onConversation?.let { open -> ({ closeShelf(); open() }) },
            pending = pending.groupingBy { it.boardId }.eachCount(), canWrite = canWrite,
            onDismiss = ::closeShelf,
            onSelect = { id ->
                closeShelf()
                if (activeBoardId != id) {
                    refreshAfterInput = false
                    scope.launch {
                        openAndHydrateBoard(id, manual = true)
                        if (activeBoardId != id && noLongerShared) refreshBoards()
                    }
                }
            },
            onNew = { closeShelf(); createBlankBoard() },
            onSettings = { closeShelf(); openSettings() },
            onRecover = { closeShelf(); recoveryBoard = it },
            onClose = { item ->
                closeShelf()
                if (pending.any { it.boardId == item.id }) toastBanner = resources.getString(R.string.canvas_close_pending)
                else if (!ready) toastBanner = resources.getString(R.string.canvas_close_error)
                else pendingAction = CanvasDecision(BoardAction.CLOSE, item)
            },
        )
    }
    if (boardSettingsOpen()) activeBoard?.let { cur ->
        CanvasSettings(
            board = cur, canWrite = canWrite, editing = editingBoardTitle, onEdit = { editingBoardTitle = it },
            onSave = { dispatchPatch(CanvasPatchBody(title = it)) },
            penOnly = penOnlyDraw, autoPen = prefPenFingerMode == 0 && stylusDetected, showGrading = showGradingLayer,
            onPen = { stylusBridge?.prefs?.setPenFingerMode(if (it) 1 else 2) },
            onToggleAi = {
                showGradingLayer = it
                if (canWrite) dispatchPatch(CanvasPatchBody(hideGradingLayer = !it))
            },
            onInvert = { invert ->
                dispatchPatch(CanvasPatchBody(upsertPages = cur.pages.orEmpty().map { it.copy(invertInDark = invert) }))
            },
            onPaper = { dispatchPatch(CanvasPatchBody(background = it)) },
            onStylus = { settingsId = null; onOpenStylusSettings() },
            onFit = { settingsId = null; fitBoardToViewport(cur) },
            onClear = { settingsId = null; pendingAction = CanvasDecision(it, cur.summary()) },
            onDismiss = { settingsId = null },
        )
    }
    recoveryBoard?.let { id ->
        val edits = pending.filter { it.boardId == id }
        val source = activeBoard?.takeIf { it.id == id } ?: availableLocal().firstOrNull { it.id == id }
        if (source != null) {
            RecoverySheet(
                title = source.title, canWrite = canWrite, onDismiss = { recoveryBoard = null },
                onSave = {
                    val copy = source.asRecoveredCopy(resources.getString(R.string.canvas_copy_name, source.title.take(240)))
                    recoveryBoard = null
                    if (repo.resolveCanvasRecovery(hostId, sessionKey, id, edits, copy)) {
                        boards = listOf(copy.summary()) + boards.filterNot { it.id == id }
                        activate(copy)
                        toastBanner = resources.getString(R.string.canvas_saved_copy)
                    } else toastBanner = resources.getString(R.string.canvas_changed)
                },
                onDiscard = {
                    recoveryBoard = null
                    pendingAction = CanvasDecision(BoardAction.DISCARD, source.summary(), edits)
                },
            )
        }
    }
    pendingAction?.let { decision ->
        val item = decision.board
        val label = stringResource(decision.action.label)
        ConfirmActionSheet(
            title = label, message = stringResource(decision.action.hint, item.title), confirm = label,
            destructive = decision.action != BoardAction.CLOSE, onDismiss = { pendingAction = null },
            onConfirm = {
                pendingAction = null
                val cur = activeBoard
                val changed = resources.getString(R.string.canvas_changed)
                when {
                    !repo.owns(visit) -> Unit
                    decision.action == BoardAction.DISCARD -> {
                        if (repo.resolveCanvasRecovery(hostId, sessionKey, item.id, decision.edits)) {
                            boards = boards.filterNot { it.id == item.id }
                            if (activeBoardId == item.id) {
                                activate(null)
                                if (ready) scope.launch { refreshBoards() }
                                else activate(availableLocal().firstOrNull { it.id != item.id } ?: makeBlankLocalBoard(),
                                    draft = boards.isEmpty())
                            }
                        } else toastBanner = changed
                    }
                    !repo.canWrite -> toastBanner = changed
                    decision.action == BoardAction.CLOSE -> {
                        if (repo.canvasOutbox.value.any { it.sessionKey == sessionKey && it.boardId == item.id }) {
                            toastBanner = resources.getString(R.string.canvas_close_pending)
                        } else scope.launch {
                            val result = repo.canvasClose(visit, item.id)
                            if (item.id !in result.getOrNull()?.removed.orEmpty()) {
                                toastBanner = resources.getString(R.string.canvas_close_error)
                            } else refreshBoards(autoOpen = true)
                        }
                    }
                    cur == null || cur.id != item.id || cur.updatedAt != item.updatedAt -> toastBanner = changed
                    decision.action == BoardAction.CLEAR -> clearCurrentBoard()
                    decision.action == BoardAction.CLEAR_INK -> clearUserStrokes()
                    decision.action == BoardAction.CLEAR_AI -> {
                        val marks = cur.strokes.filter { it.author == "ai" || it.layer == "grading" }
                        recordHistoryAndPatch(BoardHistoryEdit(removedStrokes = marks))
                        toastBanner = resources.getString(R.string.canvas_cleared)
                    }
                }
            },
        )
    }

    if (pdfCount > 0 && firstPage == 0) {
        PdfPageSheet(pdfCount, onImport = { firstPage = it.first; lastPage = it.last }, onDismiss = ::dismissImport)
    }

    if (insertSheetOpen && canWrite) {
        PiSheet(onDismiss = { insertSheetOpen = false }) {
            Column(
                modifier = Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 18.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(stringResource(R.string.canvas_insert), style = Pi.t.title.copy(color = Pi.c.fg))
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    SheetActionCard(
                        icon = PiIcons.Note,
                        label = stringResource(R.string.canvas_note_add),
                        modifier = Modifier.weight(1f),
                        onClick = {
                            insertSheetOpen = false
                            noteBoard = activeBoardId
                            noteId = ""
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
                            choosePhoto()
                        },
                    )
                    SheetActionCard(
                        icon = PiIcons.File,
                        label = stringResource(R.string.canvas_new_pdf),
                        modifier = Modifier.weight(1f),
                        onClick = {
                            insertSheetOpen = false
                            choosePdf()
                        },
                    )
                }
                Spacer(Modifier.height(12.dp))
            }
        }
    }

    noteId?.let { id ->
        val stopped = noLongerShared && !held
        NoteSheet(
            creating = id.isEmpty(), live = activeBoard?.nodes?.firstOrNull { it.id == id && noteBoard == activeBoardId },
            canSave = canWrite && activeBoard != null && noteBoard == activeBoardId, stopped = stopped,
            onSave = { current, title, text, tone ->
                val board = activeBoard
                if (board != null && board.id == noteBoard && noteId == id && repo.canWrite && repo.owns(visit)) {
                    if (stopped) {
                        // Never retarget edits to a successor. The user chose a new board for this note.
                        refreshAfterInput = false
                        createBlankBoard(resources.getString(R.string.canvas_copy_name, board.title.take(220)))
                    }
                    upsertNoteCard(current, title, text, tone)
                    noteId = null
                }
            },
            onDismiss = { noteId = null },
        )
    }
    if (inspection.reading(activeBoardId)) inspection.node?.let { node ->
        val board = activeBoard
        val live = board?.nodes?.firstOrNull { it.id == node.id && !noLongerShared }
        CanvasCardReader(
            node, live, remember(repo) { dev.pi.remote.app.ui.rich.MermaidSource { repo.mermaidScript() } },
            onDismiss = inspection::close,
            onRefresh = { if (live != null) inspection.open(board.id, live) },
            onLocate = {
                if (live != null) {
                    inspection.close()
                    selection = null
                    fitWorldBoxToViewport(live.bounds(), itemId = live.id)
                }
            },
            onEdit = if (canWrite && live?.type == "note" && live.locked != true) ({
                inspection.close()
                noteBoard = activeBoardId
                noteId = live.id
            }) else null,
            onAsk = if (canWrite && live != null) ({
                inspection.close()
                ask(AiAskRequest(live.bounds(), focusNodeIds = listOf(live.id)))
            }) else null,
        ) { path ->
            repo.canvasPicture(hostId, sessionKey, path, media.images[path], node.imageMode == "compare")
        }
    }

    if (shapePickerOpen) {
        PiSheet(onDismiss = { shapePickerOpen = false }) {
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 18.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(stringResource(R.string.ink_shape), style = Pi.t.title.copy(color = Pi.c.fg))
                        Text(stringResource(R.string.ink_shape_hint), style = Pi.t.meta.copy(color = Pi.c.fg3))
                    }
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(stringResource(R.string.ink_dashed), style = Pi.t.secondary.copy(color = Pi.c.fg2))
                        QuietSwitch(shapeDashed, { shapeDashed = it }, stringResource(R.string.ink_dashed))
                    }
                }
                val items = listOf(
                    MobileCanvasTool.LINE to stringResource(R.string.ink_shape_line),
                    MobileCanvasTool.ARROW to stringResource(R.string.ink_shape_arrow),
                    MobileCanvasTool.RECT to stringResource(R.string.ink_shape_rect),
                    MobileCanvasTool.ELLIPSE to stringResource(R.string.ink_shape_ellipse),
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
                            .heightIn(min = 48.dp).padding(horizontal = 12.dp, vertical = 11.dp),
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

    if (question != null) activeBoard?.let { board ->
        CanvasAskSheet(
            board, question, showGradingLayer, noLongerShared || !canWrite,
            ready, questions.sending, questions::edit, questions::attach, onConversation,
            onCapture = { request ->
                questions.capture(question, repo, visit, board, request, linkQuality.tier, HashMap(media.images))
            },
            onRefresh = { ask(askTarget()) }, onRetry = repo::retry,
            onSend = { image ->
                if (repo.owns(visit) && ready && !questions.sending && !noLongerShared && repo.canWrite &&
                    activeBoard?.let { question.matches(it, showGradingLayer) } == true) {
                    ensureAutoDraftPromoted(board)
                    questions.submit(repo, visit, board, image, linkQuality.tier,
                        if (image) HashMap(media.images) else emptyMap())
                }
            },
            onDismiss = questions::dismiss,
        )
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
            .heightIn(min = 48.dp).padding(horizontal = 12.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        PiIcon(icon, Pi.c.fg, 16.dp)
        Text(label, style = Pi.t.secondary.copy(color = Pi.c.fg), maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}
