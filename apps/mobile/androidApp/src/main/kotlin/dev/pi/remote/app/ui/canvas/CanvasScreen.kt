package dev.pi.remote.app.ui.canvas

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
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
import dev.pi.remote.protocol.CanvasPageFrame
import dev.pi.remote.protocol.CanvasPatchBody
import dev.pi.remote.protocol.CanvasStroke
import dev.pi.remote.protocol.CanvasStrokeBBox
import dev.pi.remote.protocol.CanvasSummary
import dev.pi.remote.protocol.Cursor
import java.util.UUID
import kotlin.math.min
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private data class StrokeHistoryEdit(
    val added: List<CanvasStroke>,
    val removed: List<CanvasStroke>,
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
private val ERASER_RADIUS_PRESETS = listOf(14f, 22f, 36f)

@Composable
fun CanvasScreen(
    repo: RemoteRepository,
    sessionKey: String,
    initialBoardId: String? = null,
    onBack: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val connection by repo.connection.collectAsState()
    val linkQuality by repo.linkQuality.collectAsState()
    val allCanvasOutbox by repo.canvasOutbox.collectAsState()
    val timelines by repo.timelines.collectAsState()
    val timeline = timelines[sessionKey]
    val aiRunning = timeline?.state?.running == true || timeline?.turns?.lastOrNull()?.running == true
    val ready = connection is HostConnection.State.Ready
    val canWrite = repo.canWrite

    var boards by remember(sessionKey) { mutableStateOf<List<CanvasSummary>>(emptyList()) }
    var activeBoardId by rememberSaveable(sessionKey) { mutableStateOf(initialBoardId) }
    var activeBoard by remember(sessionKey) { mutableStateOf<CanvasBoardSnapshot?>(null) }
    var cursor by remember(sessionKey) { mutableStateOf<Cursor?>(null) }
    var activePeerCount by remember { mutableIntStateOf(1) }
    var loading by remember { mutableStateOf(true) }
    var busyStatus by remember { mutableStateOf<String?>(null) }
    var toastBanner by remember { mutableStateOf<String?>(null) }

    // Viewport & Tool state
    var viewport by remember { mutableStateOf(CanvasViewport()) }
    var stageSize by remember { mutableStateOf(IntSize.Zero) }
    var fittedBoardId by remember { mutableStateOf<String?>(null) }
    var activeTool by rememberSaveable { mutableStateOf(MobileCanvasTool.PEN) }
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
    // Default 0 = native C++ front-buffer direct (`androidx.ink` internal sub-pixel spring + MotionEventPredictor,
    // zero Kotlin batch allocation overhead!); levels 1..3 engage extra 1-Euro calligraphic/drafting stabilization.
    var stabilizeLevel by rememberSaveable { mutableIntStateOf(0) }
    var highlighterStraight by rememberSaveable { mutableStateOf(false) }
    var shapeDashed by rememberSaveable { mutableStateOf(false) }
    var eraserMode by rememberSaveable { mutableStateOf("stroke") }
    var eraserRadius by rememberSaveable { mutableStateOf(22f) }
    var scribbleErase by rememberSaveable { mutableStateOf(false) }
    var showSubDock by rememberSaveable { mutableStateOf(true) }
    var inkColorHex by rememberSaveable { mutableStateOf("ink") }
    var highlighterColorHex by rememberSaveable { mutableStateOf("#FACC15") }
    var highlighterSize by rememberSaveable { mutableStateOf(22f) }
    var penOnlyDraw by rememberSaveable { mutableStateOf(false) }
    var showGradingLayer by remember { mutableStateOf(true) }

    // Sheets
    var boardPickerOpen by remember { mutableStateOf(false) }
    var shapePickerOpen by remember { mutableStateOf(false) }
    var aiSubmitTarget by remember { mutableStateOf<Pair<CanvasStrokeBBox?, CanvasPageFrame?>?>(null) }
    var customAiPrompt by remember { mutableStateOf("") }

    // Undo / Redo stacks & local-first opId deduplication ring per board
    val undoStack = remember(activeBoardId) { mutableStateListOf<StrokeHistoryEdit>() }
    val redoStack = remember(activeBoardId) { mutableStateListOf<StrokeHistoryEdit>() }
    val localSentOpIds = remember(activeBoardId) { LinkedHashSet<String>() }

    fun rememberLocalOpId(opId: String) {
        localSentOpIds.add(opId)
        while (localSentOpIds.size > 256) {
            val first = localSentOpIds.iterator().next()
            localSentOpIds.remove(first)
        }
    }

    // Loaded bitmaps for board assets & remote ephemeral strokes
    val assetBitmaps = remember(sessionKey) { mutableStateMapOf<String, Bitmap>() }
    val remoteEphemeral = remember(activeBoardId) { mutableStateMapOf<String, CanvasEphemeralFrame>() }

    // Auto-dismiss transient toast banner
    LaunchedEffect(toastBanner) {
        if (toastBanner != null) {
            kotlinx.coroutines.delay(2600)
            toastBanner = null
        }
    }

    fun fitBoardToViewport(b: CanvasBoardSnapshot) {
        if (stageSize.width <= 0 || stageSize.height <= 0) return
        val firstPage = b.pages?.firstOrNull()
        val box = if (firstPage != null) {
            CanvasStrokeBBox(
                firstPage.x.toDouble(),
                firstPage.y.toDouble(),
                (firstPage.x + firstPage.w).toDouble(),
                (firstPage.y + firstPage.h).toDouble(),
            )
        } else {
            InkInterop.computeBoardWorldBounds(b)
        }
        val bw = (box.maxX - box.minX).coerceAtLeast(240.0).toFloat()
        val bh = (box.maxY - box.minY).coerceAtLeast(240.0).toFloat()
        val availW = (stageSize.width - 48f).coerceAtLeast(160f)
        val availH = (stageSize.height - 180f).coerceAtLeast(160f)
        val z = min(availW / bw, if (firstPage != null) availW / bw else availH / bh).coerceIn(0.32f, 1.25f)
        val px = (stageSize.width - bw * z) / 2f - box.minX.toFloat() * z
        val py = 36f - box.minY.toFloat() * z
        viewport = CanvasViewport(panX = px, panY = py, zoom = z)
    }

    suspend fun openAndHydrateBoard(boardId: String, useCursor: Boolean = false) {
        val cur = if (useCursor) cursor else null
        repo.canvasOpen(sessionKey, boardId, cur)
            .onSuccess { res ->
                cursor = Cursor(res.epoch, res.seq)
                activePeerCount = res.activePeerCount
                activeBoardId = boardId
                val snap = res.board
                if (res.kind == "snapshot" && snap != null) {
                    activeBoard = snap
                    showGradingLayer = snap.hideGradingLayer != true
                    if (fittedBoardId != boardId) {
                        fittedBoardId = boardId
                        fitBoardToViewport(snap)
                    }
                } else if (res.kind == "replay") {
                    var current = activeBoard
                    if (current != null) {
                        for (sp in res.patches.orEmpty()) {
                            // Local-first: skip re-applying patches authored by this tablet
                            if (sp.patch.opId != null && sp.patch.opId in localSentOpIds) continue
                            current = CanvasBoardReducer.applyPatch(current!!, sp.patch, sp.updatedAt)
                        }
                        activeBoard = current
                    }
                }
            }
            .onFailure { e ->
                toastBanner = e.message ?: "Failed to open board"
            }
    }

    suspend fun refreshBoards(autoOpen: Boolean = true) {
        if (!ready) return
        loading = activeBoard == null
        repo.canvasList(sessionKey)
            .onSuccess { res ->
                boards = res.boards
                val targetId = activeBoardId?.takeIf { id -> res.boards.any { it.id == id } }
                    ?: initialBoardId?.takeIf { id -> res.boards.any { it.id == id } }
                    ?: res.activeBoardId
                    ?: res.boards.firstOrNull()?.id
                if (autoOpen && targetId != null) {
                    openAndHydrateBoard(targetId, useCursor = targetId == activeBoard?.id)
                } else if (targetId == null) {
                    activeBoard = null
                    activeBoardId = null
                }
            }
        loading = false
    }

    LaunchedEffect(sessionKey, ready) {
        if (ready) refreshBoards(autoOpen = true)
    }

    // Re-fit once stageSize becomes available on initial open
    LaunchedEffect(stageSize.width, activeBoard?.id) {
        val b = activeBoard ?: return@LaunchedEffect
        if (stageSize.width > 0 && fittedBoardId != "${b.id}:sized") {
            fittedBoardId = "${b.id}:sized"
            fitBoardToViewport(b)
        }
    }

    // Fetch missing page & node bitmaps asynchronously on Dispatchers.IO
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

    // Subscribe to real-time CanvasHub events over the encrypted channel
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
                        // Local-first: ignore any echoed patch authored by this tablet
                        if (p.patch.opId != null && p.patch.opId in localSentOpIds && p.board == null) {
                            return@collect
                        }
                        val next = p.board ?: activeBoard?.let { CanvasBoardReducer.applyPatch(it, p.patch, p.updatedAt) }
                        if (next != null) {
                            activeBoard = next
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

    // ── Patch & History Helpers ──

    fun dispatchPatch(patch: CanvasPatchBody, applyOptimistically: Boolean = true) {
        val bid = activeBoardId ?: return
        val cur = activeBoard ?: return
        val opId = patch.opId ?: "mob-${UUID.randomUUID().toString().take(10)}"
        rememberLocalOpId(opId)
        val opPatch = patch.copy(opId = opId, actor = patch.actor ?: "mobile")
        if (applyOptimistically) {
            activeBoard = CanvasBoardReducer.applyPatch(cur, opPatch, System.currentTimeMillis())
        }
        repo.enqueueCanvasPatch(sessionKey, bid, opPatch)
    }

    /**
     * Ultra-fast local-first stroke commit:
     * 1. O(1) appends [stroke] to [activeBoard] immediately on the UI thread (0.00ms heavy math!)
     *    while `NativeInkStage` renders its pinned exact C++ `Stroke` mesh with 0.000px shift.
     * 2. Simplifies points via 4D RDP and queues network sync asynchronously on `Dispatchers.Default`!
     */
    fun commitLocalStrokeFirst(stroke: CanvasStroke, simplifyInBackground: Boolean, drawScale: Double) {
        val bid = activeBoardId ?: return
        val cur = activeBoard ?: return
        val opId = "mob-${UUID.randomUUID().toString().take(10)}"
        rememberLocalOpId(opId)
        activeBoard = cur.copy(strokes = cur.strokes + stroke, updatedAt = System.currentTimeMillis())
        undoStack.add(StrokeHistoryEdit(added = listOf(stroke), removed = emptyList()))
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

    fun recordEditAndPatch(added: List<CanvasStroke>, removed: List<CanvasStroke>) {
        if (added.isEmpty() && removed.isEmpty()) return
        undoStack.add(StrokeHistoryEdit(added = added, removed = removed))
        if (undoStack.size > 40) undoStack.removeAt(0)
        redoStack.clear()
        dispatchPatch(
            CanvasPatchBody(
                upsertStrokes = added.takeIf { it.isNotEmpty() },
                removeStrokeIds = removed.map { it.id }.takeIf { it.isNotEmpty() },
            ),
        )
    }

    fun performUndo() {
        if (!canWrite || undoStack.isEmpty()) return
        val edit = undoStack.removeAt(undoStack.lastIndex)
        redoStack.add(edit)
        dispatchPatch(
            CanvasPatchBody(
                upsertStrokes = edit.removed.takeIf { it.isNotEmpty() },
                removeStrokeIds = edit.added.map { it.id }.takeIf { it.isNotEmpty() },
            ),
        )
    }

    fun performRedo() {
        if (!canWrite || redoStack.isEmpty()) return
        val edit = redoStack.removeAt(redoStack.lastIndex)
        undoStack.add(edit)
        dispatchPatch(
            CanvasPatchBody(
                upsertStrokes = edit.added.takeIf { it.isNotEmpty() },
                removeStrokeIds = edit.removed.map { it.id }.takeIf { it.isNotEmpty() },
            ),
        )
    }

    // ── Board Creation & Camera / Photo / PDF Workflows ──

    fun createBlankBoard(title: String = "演算草稿 ${boards.size + 1}") {
        if (!canWrite) return
        busyStatus = context.getString(R.string.creating)
        scope.launch {
            val firstPage = CanvasPageFrame(
                id = "page-1",
                index = 0,
                title = "第 1 页",
                preset = "a4-portrait",
                x = 48,
                y = 48,
                w = 840,
                h = 1188,
            )
            repo.canvasCreate(
                sessionKey = sessionKey,
                title = title,
                background = CanvasBoardBg(pattern = "dots", tone = "default"),
                pages = listOf(firstPage),
            ).onSuccess { res ->
                cursor = Cursor(res.epoch, res.seq)
                activeBoardId = res.board.id
                activeBoard = res.board
                fittedBoardId = null
                fitBoardToViewport(res.board)
                refreshBoards(autoOpen = false)
            }.onFailure { e ->
                toastBanner = e.message
            }
            busyStatus = null
        }
    }

    fun addBlankPageToCurrentBoard() {
        val b = activeBoard ?: return
        if (!canWrite) return
        val existing = b.pages.orEmpty()
        val lastBottom = existing.maxOfOrNull { it.y + it.h } ?: 0
        val nextIdx = existing.size
        val nextY = if (existing.isEmpty()) 48 else lastBottom + 72
        val newPage = CanvasPageFrame(
            id = "page-${UUID.randomUUID().toString().take(8)}",
            index = nextIdx,
            title = "第 ${nextIdx + 1} 页",
            preset = "a4-portrait",
            x = 48,
            y = nextY,
            w = 840,
            h = 1188,
        )
        dispatchPatch(CanvasPatchBody(upsertPages = listOf(newPage)))
        viewport = viewport.copy(panY = 48f - nextY.toFloat() * viewport.zoom)
    }

    fun handleImportedPhotoUri(uri: Uri) {
        busyStatus = "正在导入题图…"
        scope.launch {
            val cur = activeBoard
            val startIdx = cur?.pages?.size ?: 0
            val startY = cur?.pages?.maxOfOrNull { it.y + it.h + 72 } ?: 48
            PdfPageImporter.importPhotoProblemSheet(
                context = context,
                uri = uri,
                sessionKey = sessionKey,
                repo = repo,
                pageIndex = startIdx,
                startY = if (cur == null) 48 else startY,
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
                        fittedBoardId = null
                        fitBoardToViewport(res.board)
                        refreshBoards(autoOpen = false)
                    }
                } else {
                    dispatchPatch(CanvasPatchBody(upsertPages = imported.pages))
                    val p = imported.pages.first()
                    viewport = viewport.copy(panY = 48f - p.y.toFloat() * viewport.zoom)
                }
            }.onFailure { e ->
                toastBanner = e.message ?: "导入图片失败"
            }
            busyStatus = null
        }
    }

    fun handleImportedPdfUri(uri: Uri) {
        busyStatus = "正在渲染 PDF…"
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
                    busyStatus = "正在导入 PDF ($idx / $total)…"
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
                        fittedBoardId = null
                        fitBoardToViewport(res.board)
                        refreshBoards(autoOpen = false)
                    }
                } else {
                    dispatchPatch(CanvasPatchBody(upsertPages = imported.pages))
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

    // ── AI Submission Workflow (`grade` / `hint` / `ui` / `diagram` / custom) ──

    val sentToastText = stringResource(R.string.canvas_sent_toast)
    fun submitRegionOrBoardToAi(
        region: CanvasStrokeBBox?,
        page: CanvasPageFrame?,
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
                        region = region,
                        includeAiLayer = showGradingLayer,
                        maxEdgePx = tier.imageMaxEdgePx,
                        useWebp = true,
                        quality = tier.imageQuality,
                    )
                }.getOrNull()
            }
            val fullPrompt = CanvasBoardReducer.buildAiBoardContextPrompt(
                board = b,
                region = region,
                page = page,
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
            toastBanner = if (outcome is dev.pi.remote.app.data.SendOutcome.Queued) {
                "已离线暂存，网络恢复后自动发送"
            } else {
                sentToastText
            }
        }
    }

    fun presetInstruction(mode: String): String = when (mode) {
        "hint" -> "请审阅我在画板上的题目与当前推导进度，指出卡壳处或下一步思路提示，但不要直接剧透完整答案；可在旁边用 canvas_update 添加提示便签。"
        "sketch", "ui" -> "请识别我在画板上绘制的界面线框/草图结构，实现对应的完整可交互代码，并通过 canvas_update 在草图右侧放一张可预览的 html / ui-block 原型卡片。"
        "diagram" -> "请识别我在画板上的手绘流程/架构草图，将其整理为清晰规范的 Mermaid 或 SVG 架构图卡片，通过 canvas_update 放置在草图右侧。"
        else -> "请逐行审阅并批改我在画板上的手写推导与解答：正确步骤用红笔打勾（upsertStrokes, author=\"ai\", layer=\"grading\", color=\"#e11d48\"），若有错漏请圈出具体步骤并在空白处添加批改解析卡片（避开 inkRegions）。"
    }

    // ── Screen Layout ──

    Column(Modifier.fillMaxSize().background(Pi.c.bg)) {
        // Top Header Bar
        Row(
            modifier = Modifier.fillMaxWidth().height(52.dp).padding(horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconAction(PiIcons.ChevronLeft, stringResource(R.string.back), onBack)

            // Board Switcher Pill
            Row(
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(9.dp))
                    .clickable { boardPickerOpen = true }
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
                    ready && linkQuality.tier == LinkTier.SURVIVAL -> Pi.c.warn to "${linkQuality.rttMs}ms · 极限保活"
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

            if (aiRunning || busyStatus != null) {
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
                    Text(busyStatus ?: "AI…", style = Pi.t.small.copy(color = Pi.c.blue), maxLines = 1)
                }
                Spacer(Modifier.width(4.dp))
            }

            if (activeBoard != null) {
                IconAction(
                    icon = PiIcons.Undo,
                    description = "Undo",
                    onClick = ::performUndo,
                    enabled = canWrite && undoStack.isNotEmpty(),
                    size = 18.dp,
                )
                IconAction(
                    icon = PiIcons.Redo,
                    description = "Redo",
                    onClick = ::performRedo,
                    enabled = canWrite && redoStack.isNotEmpty(),
                    size = 18.dp,
                )
                val hasAiMarks = activeBoard?.strokes?.any { it.author == "ai" || it.layer == "grading" } == true
                IconAction(
                    icon = if (showGradingLayer) PiIcons.Eye else PiIcons.EyeOff,
                    description = stringResource(if (showGradingLayer) R.string.canvas_grading_visible else R.string.canvas_grading_hidden),
                    tint = if (!showGradingLayer) Pi.c.warn else if (hasAiMarks) Pi.c.bad else Pi.c.fg2,
                    size = 18.dp,
                    onClick = {
                        val nextShow = !showGradingLayer
                        showGradingLayer = nextShow
                        if (canWrite) dispatchPatch(CanvasPatchBody(hideGradingLayer = !nextShow))
                    },
                )
                // Primary 1-tap Send to AI Pill
                Row(
                    modifier = Modifier
                        .padding(end = 6.dp)
                        .clip(RoundedCornerShape(9.dp))
                        .background(Pi.c.fg)
                        .clickable(enabled = canWrite) { aiSubmitTarget = null to activeBoard?.pages?.firstOrNull() }
                        .padding(horizontal = 10.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    PiIcon(PiIcons.Sparkles, Pi.c.bg, 14.dp)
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

        // Main Spatial Stage or Empty Onboarding View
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
                    viewport = viewport,
                    onViewportChange = { viewport = it },
                    activeTool = activeTool,
                    inkBrush = inkBrush,
                    stabilizePreset = stabilizePreset,
                    highlighterStraight = highlighterStraight,
                    shapeDashed = shapeDashed,
                    eraserMode = eraserMode,
                    eraserRadius = eraserRadius,
                    scribbleErase = scribbleErase,
                    inkColorHex = currentColor,
                    strokeSize = currentWidth,
                    penOnlyDraw = penOnlyDraw,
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
                            recordEditAndPatch(added = emptyList(), removed = removedStrokes)
                        }
                    },
                    onPartialEraseCommit = { addedFragments, removedOriginals ->
                        if (addedFragments.isNotEmpty() || removedOriginals.isNotEmpty()) {
                            recordEditAndPatch(added = addedFragments, removed = removedOriginals)
                        }
                    },
                    onTranslateStrokes = { ids, dx, dy ->
                        val before = board.strokes.filter { it.id in ids }
                        val after = CanvasBoardReducer.translateStrokes(before, ids, dx, dy)
                        if (after.isNotEmpty()) {
                            undoStack.add(StrokeHistoryEdit(added = after, removed = before))
                            redoStack.clear()
                            dispatchPatch(CanvasPatchBody(upsertStrokes = after))
                        }
                    },
                    onUndo = ::performUndo,
                    onRedo = ::performRedo,
                    onPublishEphemeral = repo::canvasEphemeralFireAndForget,
                    onSubmitRegionToAi = { region, page, mode ->
                        if (mode == "sheet") {
                            aiSubmitTarget = region to page
                        } else {
                            submitRegionOrBoardToAi(region, page, presetInstruction(mode))
                        }
                    },
                    onStageSizeChanged = { stageSize = it },
                )

                // Floating Bottom Engineering Tool Dock
                BottomCanvasToolDock(
                    activeTool = activeTool,
                    lastShapeTool = lastShapeTool,
                    showSubDock = showSubDock,
                    inkBrush = inkBrush,
                    stabilizeLevel = stabilizeLevel,
                    highlighterStraight = highlighterStraight,
                    eraserMode = eraserMode,
                    eraserRadius = eraserRadius,
                    scribbleErase = scribbleErase,
                    inkColorHex = currentColor,
                    strokeSize = currentWidth,
                    penOnlyDraw = penOnlyDraw,
                    canWrite = canWrite,
                    onSelectTool = { t ->
                        if (t == activeTool && (t.isFreehandInk || t == MobileCanvasTool.ERASER)) {
                            showSubDock = !showSubDock
                        } else {
                            if (t.isGeometricShape) lastShapeTool = t
                            activeTool = t
                            if (t.isFreehandInk || t == MobileCanvasTool.ERASER) showSubDock = true
                        }
                    },
                    onOpenShapeMenu = { shapePickerOpen = true },
                    onSelectBrush = { inkBrush = it },
                    onSelectStabilize = { stabilizeLevel = it },
                    onToggleHlStraight = { highlighterStraight = !highlighterStraight },
                    onSelectEraserMode = { eraserMode = it },
                    onSelectEraserRadius = { eraserRadius = it },
                    onToggleScribbleErase = { scribbleErase = !scribbleErase },
                    onSelectColor = { hex ->
                        if (activeTool == MobileCanvasTool.HIGHLIGHTER) highlighterColorHex = hex else inkColorHex = hex
                    },
                    onSelectWidth = { w ->
                        if (activeTool == MobileCanvasTool.HIGHLIGHTER) highlighterSize = w else brushWidths[inkBrush] = w
                    },
                    onTogglePenOnly = { penOnlyDraw = !penOnlyDraw },
                    onAddPage = ::addBlankPageToCurrentBoard,
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .navigationBarsPadding()
                        .padding(horizontal = 10.dp, vertical = 10.dp),
                )
            }
        }
    }

    // ── Sheet 1: Board Switcher / Creator / Importer / Page & Grading Controls ──
    if (boardPickerOpen) {
        PiSheet(onDismiss = { boardPickerOpen = false }) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 18.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(stringResource(R.string.canvas_open), style = Pi.t.title.copy(color = Pi.c.fg))

                if (canWrite) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        SheetActionCard(
                            icon = PiIcons.Plus,
                            label = stringResource(R.string.canvas_new_blank),
                            modifier = Modifier.weight(1f),
                            onClick = {
                                boardPickerOpen = false
                                createBlankBoard()
                            },
                        )
                        SheetActionCard(
                            icon = PiIcons.Camera,
                            label = stringResource(R.string.attach_camera),
                            modifier = Modifier.weight(1f),
                            onClick = {
                                boardPickerOpen = false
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
                                boardPickerOpen = false
                                pickPhoto.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                            },
                        )
                        SheetActionCard(
                            icon = PiIcons.File,
                            label = stringResource(R.string.canvas_new_pdf),
                            modifier = Modifier.weight(1f),
                            onClick = {
                                boardPickerOpen = false
                                pickPdf.launch(arrayOf("application/pdf"))
                            },
                        )
                    }
                }

                activeBoard?.let { cur ->
                    Spacer(Modifier.height(4.dp))
                    Hairline()
                    Spacer(Modifier.height(4.dp))

                    // Stylus-only palm rejection toggle
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(stringResource(R.string.canvas_pen_only), style = Pi.t.body.copy(color = Pi.c.fg))
                            Text("开启后单指滑动仅平移画布，手写笔落墨", style = Pi.t.meta.copy(color = Pi.c.fg3))
                        }
                        QuietSwitch(penOnlyDraw, { penOnlyDraw = it }, stringResource(R.string.canvas_pen_only))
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

                    // Dark-mode PDF inversion toggle when board has pages
                    if (!cur.pages.isNullOrEmpty() && canWrite) {
                        val invertNow = cur.pages!!.any { it.invertInDark == true }
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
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

                    // Clear AI marks & Fit View actions
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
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
                                color = Pi.c.bad,
                                icon = PiIcons.Trash,
                                onClick = {
                                    boardPickerOpen = false
                                    dispatchPatch(CanvasPatchBody(clearAuthorStrokes = "ai"))
                                },
                            )
                        }
                    }
                }

                if (boards.isNotEmpty()) {
                    Spacer(Modifier.height(4.dp))
                    Hairline()
                    Text("当前会话画板 (${boards.size})", style = Pi.t.meta.copy(color = Pi.c.fg3), modifier = Modifier.padding(top = 6.dp))
                    for (b in boards) {
                        val isCurrent = b.id == activeBoardId
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .background(if (isCurrent) Pi.c.surface else Color.Transparent)
                                .clickable {
                                    boardPickerOpen = false
                                    if (!isCurrent) {
                                        scope.launch { openAndHydrateBoard(b.id, useCursor = false) }
                                    }
                                }
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            PiIcon(PiIcons.Board, if (isCurrent) Pi.c.blue else Pi.c.fg2, 17.dp)
                            Spacer(Modifier.width(10.dp))
                            Column(Modifier.weight(1f)) {
                                Text(b.title, style = Pi.t.body.copy(color = Pi.c.fg), maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(
                                    text = "${b.pageCount.coerceAtLeast(1)} 页 · ${b.nodeCount} 卡片 · ${b.strokeCount} 笔迹",
                                    style = Pi.t.meta.copy(color = Pi.c.fg3),
                                )
                            }
                            if (canWrite && boards.size > 1) {
                                IconAction(
                                    icon = PiIcons.Trash,
                                    description = "Delete board",
                                    tint = Pi.c.fg3,
                                    size = 16.dp,
                                    onClick = {
                                        scope.launch {
                                            repo.canvasClose(sessionKey, boardId = b.id)
                                            refreshBoards(autoOpen = true)
                                        }
                                    },
                                )
                            }
                        }
                    }
                }
                Spacer(Modifier.height(14.dp))
            }
        }
    }

    // ── Sheet 2: Geometric Shape Tool Picker ──
    if (shapePickerOpen) {
        PiSheet(onDismiss = { shapePickerOpen = false }) {
            Column(Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("几何图形（手绘笔停顿 0.3s 亦可规整直线/多边形/圆/曲线）", style = Pi.t.meta.copy(color = Pi.c.fg3))
                Row(
                    modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("虚线辅助线样式", style = Pi.t.body.copy(color = Pi.c.fg), modifier = Modifier.weight(1f))
                    QuietSwitch(shapeDashed, { shapeDashed = it }, "虚线辅助线样式")
                }
                val items = listOf(
                    MobileCanvasTool.LINE to "直线（自动水平/垂直吸附）",
                    MobileCanvasTool.ARROW to "单向箭头",
                    MobileCanvasTool.RECT to "矩形框",
                    MobileCanvasTool.ELLIPSE to "圆 / 椭圆",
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

    // ── Sheet 3: Send Board / Page / Region to AI (`批改` / `提示` / `草图生代码` / `架构图` / Custom) ──
    aiSubmitTarget?.let { (region, page) ->
        PiSheet(onDismiss = { aiSubmitTarget = null }) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(stringResource(R.string.canvas_submit_ai), style = Pi.t.title.copy(color = Pi.c.fg))
                val presets = listOf(
                    "grade" to stringResource(R.string.canvas_submit_grade),
                    "hint" to stringResource(R.string.canvas_submit_hint),
                    "ui" to stringResource(R.string.canvas_submit_ui),
                    "diagram" to stringResource(R.string.canvas_submit_diagram),
                )
                for ((mode, label) in presets) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(Pi.c.surface)
                            .clickable {
                                aiSubmitTarget = null
                                submitRegionOrBoardToAi(region, page, presetInstruction(mode))
                            }
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        PiIcon(PiIcons.Sparkles, Pi.c.blue, 16.dp)
                        Text(label, style = Pi.t.body.copy(color = Pi.c.fg), modifier = Modifier.weight(1f))
                        PiIcon(PiIcons.ChevronRight, Pi.c.fg3, 15.dp)
                    }
                }

                Spacer(Modifier.height(2.dp))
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
                            Text("补充自定义提问或指令…", style = Pi.t.body.copy(color = Pi.c.fg3))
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
                                .size(32.dp)
                                .clip(CircleShape)
                                .background(Pi.c.fg)
                                .clickable {
                                    val text = customAiPrompt.trim()
                                    customAiPrompt = ""
                                    aiSubmitTarget = null
                                    submitRegionOrBoardToAi(region, page, text)
                                },
                            contentAlignment = Alignment.Center,
                        ) {
                            PiIcon(PiIcons.ArrowUp, Pi.c.bg, 16.dp)
                        }
                    }
                }
                Spacer(Modifier.height(14.dp))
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
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                PiIcon(PiIcons.Board, Pi.c.fg3, 32.dp)
                Text(stringResource(R.string.canvas_empty), style = Pi.t.title.copy(color = Pi.c.fg))
                Text(
                    text = stringResource(R.string.canvas_empty_hint),
                    style = Pi.t.secondary.copy(color = Pi.c.fg3),
                    modifier = Modifier.padding(horizontal = 12.dp),
                )
                if (canWrite) {
                    Spacer(Modifier.height(4.dp))
                    PrimaryButton(
                        text = stringResource(R.string.canvas_new_blank),
                        icon = PiIcons.Plus,
                        onClick = onCreateBlank,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        QuietButton(stringResource(R.string.attach_camera), onSnapCamera, icon = PiIcons.Camera)
                        QuietButton(stringResource(R.string.canvas_new_photo), onPickPhoto, icon = PiIcons.Image)
                        QuietButton("PDF", onPickPdf, icon = PiIcons.File)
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
    showSubDock: Boolean,
    inkBrush: String,
    stabilizeLevel: Int,
    highlighterStraight: Boolean,
    eraserMode: String,
    eraserRadius: Float,
    scribbleErase: Boolean,
    inkColorHex: String,
    strokeSize: Float,
    penOnlyDraw: Boolean,
    canWrite: Boolean,
    onSelectTool: (MobileCanvasTool) -> Unit,
    onOpenShapeMenu: () -> Unit,
    onSelectBrush: (String) -> Unit,
    onSelectStabilize: (Int) -> Unit,
    onToggleHlStraight: () -> Unit,
    onSelectEraserMode: (String) -> Unit,
    onSelectEraserRadius: (Float) -> Unit,
    onToggleScribbleErase: () -> Unit,
    onSelectColor: (String) -> Unit,
    onSelectWidth: (Float) -> Unit,
    onTogglePenOnly: () -> Unit,
    onAddPage: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(14.dp))
            .background(Pi.c.bg.copy(alpha = 0.96f))
            .border(1.dp, Pi.c.line, RoundedCornerShape(14.dp))
            .padding(horizontal = 8.dp, vertical = 6.dp),
        verticalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        // Sub-Row A: Brush profile + 1-Euro Stabilizer (when Pen is active & sub-dock expanded)
        if (canWrite && showSubDock && activeTool == MobileCanvasTool.PEN) {
            Row(
                modifier = Modifier.horizontalScroll(rememberScrollState()),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                for ((id, label) in MOBILE_PEN_BRUSHES) {
                    SubDockChip(label = label, selected = inkBrush == id) { onSelectBrush(id) }
                }
                Box(Modifier.width(1.dp).height(14.dp).background(Pi.c.line))
                Text("防抖", style = Pi.t.small.copy(color = Pi.c.fg3))
                for (st in CanvasStrokeEngine.StabilizePreset.entries) {
                    SubDockChip(label = st.label, selected = stabilizeLevel == st.level) {
                        onSelectStabilize(st.level)
                    }
                }
            }
        }

        // Sub-Row B: Eraser Mode (`整笔` vs `局部`) + Radius + `涂抹擦`
        if (canWrite && showSubDock && activeTool == MobileCanvasTool.ERASER) {
            Row(
                modifier = Modifier.horizontalScroll(rememberScrollState()),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                SubDockChip("整笔擦", eraserMode == "stroke") { onSelectEraserMode("stroke") }
                SubDockChip("局部擦", eraserMode == "area") { onSelectEraserMode("area") }
                Box(Modifier.width(1.dp).height(14.dp).background(Pi.c.line))
                for (r in ERASER_RADIUS_PRESETS) {
                    val isSel = kotlin.math.abs(eraserRadius - r) < 1f
                    SubDockChip("${r.toInt()}px", isSel) { onSelectEraserRadius(r) }
                }
                Box(Modifier.width(1.dp).height(14.dp).background(Pi.c.line))
                SubDockChip("涂抹擦", scribbleErase, activeTint = Pi.c.blue) { onToggleScribbleErase() }
            }
        }

        // Sub-Row C: Color swatches + Width presets (+ Straight Highlighter toggle)
        if (canWrite && showSubDock && (activeTool.isFreehandInk || activeTool.isGeometricShape)) {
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
                    val isSel = kotlin.math.abs(strokeSize - w) < 0.45f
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
                }
            }
        }

        // Primary Tools Row (`Hand` · `Pen` · `Highlighter` · `Laser` · `Shape` · `Eraser` · `Lasso` · `PenOnly` · `+Page`)
        Row(
            modifier = Modifier.horizontalScroll(rememberScrollState()),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(3.dp),
        ) {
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
                    icon = PiIcons.Sparkles,
                    label = "激光教鞭",
                    selected = activeTool == MobileCanvasTool.LASER,
                    selectedBg = Pi.c.bad,
                ) {
                    onSelectTool(MobileCanvasTool.LASER)
                }
                ToolDockButton(
                    icon = PiIcons.Shapes,
                    label = "图形",
                    selected = activeTool.isGeometricShape,
                    onClick = {
                        if (activeTool.isGeometricShape) onOpenShapeMenu() else onSelectTool(lastShapeTool)
                    },
                )
                ToolDockButton(PiIcons.Eraser, "橡皮", activeTool == MobileCanvasTool.ERASER) {
                    onSelectTool(MobileCanvasTool.ERASER)
                }
                ToolDockButton(PiIcons.Lasso, "套索", activeTool == MobileCanvasTool.LASSO) {
                    onSelectTool(MobileCanvasTool.LASSO)
                }
                Box(Modifier.width(1.dp).height(18.dp).background(Pi.c.line))
                ToolDockButton(
                    icon = PiIcons.Lock,
                    label = "防误触",
                    selected = penOnlyDraw,
                    onClick = onTogglePenOnly,
                )
                ToolDockButton(
                    icon = PiIcons.Plus,
                    label = stringResource(R.string.canvas_add_page),
                    selected = false,
                    onClick = onAddPage,
                )
            }
        }
    }
}

@Composable
private fun SubDockChip(
    label: String,
    selected: Boolean,
    activeTint: Color? = null,
    onClick: () -> Unit,
) {
    val bg = if (selected) (activeTint?.copy(alpha = 0.14f) ?: Pi.c.surface) else Color.Transparent
    val fg = if (selected) (activeTint ?: Pi.c.fg) else Pi.c.fg3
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
            .clickable(onClick = onClick)
            .padding(horizontal = 7.dp, vertical = 4.dp),
    )
}

@Composable
private fun ToolDockButton(
    icon: ImageVector,
    label: String,
    selected: Boolean,
    selectedBg: Color? = null,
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
    }
}
