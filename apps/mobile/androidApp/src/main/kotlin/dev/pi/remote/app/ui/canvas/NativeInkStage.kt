package dev.pi.remote.app.ui.canvas

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.BlendMode
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.DashPathEffect
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RectF
import android.graphics.Shader
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.HapticFeedbackConstants
import android.view.InputDevice
import android.view.MotionEvent
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameMillis
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.graphics.withSave
import androidx.ink.authoring.InProgressStrokeId
import androidx.ink.authoring.InProgressStrokesFinishedListener
import androidx.ink.authoring.InProgressStrokesView
import androidx.ink.brush.InputToolType
import androidx.ink.geometry.AffineTransform
import androidx.ink.geometry.Intersection.intersects
import androidx.ink.geometry.MutableParallelogram
import androidx.ink.geometry.MutableSegment
import androidx.ink.geometry.MutableVec
import androidx.ink.rendering.android.canvas.CanvasStrokeRenderer
import androidx.ink.strokes.MutableStrokeInputBatch
import androidx.ink.strokes.Stroke
import androidx.ink.strokes.StrokeInput
import androidx.input.motionprediction.MotionEventPredictor
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.canvas.CanvasBoardReducer
import dev.pi.remote.canvas.CanvasShapeRecognizer
import dev.pi.remote.canvas.CanvasStrokeEngine
import dev.pi.remote.protocol.CanvasBoardSnapshot
import dev.pi.remote.protocol.CanvasEphemeralFrame
import dev.pi.remote.protocol.CanvasNodeWire
import dev.pi.remote.protocol.CanvasPageFrame
import dev.pi.remote.protocol.CanvasStroke
import dev.pi.remote.protocol.CanvasStrokeBBox
import java.util.UUID
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.round
import kotlin.math.roundToInt

enum class MobileCanvasTool(val wireName: String) {
    SELECT("select"),
    HAND("hand"),
    PEN("pen"),
    HIGHLIGHTER("highlighter"),
    LASER("laser"),
    LINE("line"),
    ARROW("arrow"),
    RECT("rect"),
    ELLIPSE("ellipse"),
    ERASER("eraser"),
    LASSO("lasso"),
    ;

    val isFreehandInk: Boolean get() = this == PEN || this == HIGHLIGHTER
    val isGeometricShape: Boolean get() = this == LINE || this == ARROW || this == RECT || this == ELLIPSE
}

data class CanvasViewport(
    val panX: Float = 24f,
    val panY: Float = 36f,
    val zoom: Float = 1f,
) {
    fun screenToWorld(sx: Float, sy: Float): Pair<Double, Double> =
        ((sx - panX) / zoom).toDouble() to ((sy - panY) / zoom).toDouble()

    fun worldToScreen(wx: Double, wy: Double): Offset =
        Offset((wx.toFloat() * zoom) + panX, (wy.toFloat() * zoom) + panY)

    fun toWorldToScreenMatrix(out: Matrix = Matrix()): Matrix = out.apply {
        reset()
        postScale(zoom, zoom)
        postTranslate(panX, panY)
    }

    fun toScreenToWorldMatrix(out: Matrix = Matrix()): Matrix = out.apply {
        reset()
        postTranslate(-panX, -panY)
        val inv = 1f / zoom.coerceAtLeast(0.05f)
        postScale(inv, inv)
    }
}

private data class FadingLaserTrail(
    val points: List<List<Double>>,
    val size: Double,
    val endedAtMs: Long,
)

private val DARK_PAPER_COLOR_FILTER = ColorMatrixColorFilter(
    ColorMatrix(
        floatArrayOf(
            -0.88f, 0f, 0f, 0f, 242f,
            0f, -0.88f, 0f, 0f, 242f,
            0f, 0f, -0.86f, 0f, 244f,
            0f, 0f, 0f, 1f, 0f,
        ),
    ),
)

@SuppressLint("ClickableViewAccessibility")
@Composable
fun NativeInkStage(
    board: CanvasBoardSnapshot,
    viewportState: State<CanvasViewport>,
    onViewportChange: (CanvasViewport) -> Unit,
    activeTool: MobileCanvasTool,
    selection: CanvasBoardReducer.LassoSelection?,
    onSelectionChange: (CanvasBoardReducer.LassoSelection?) -> Unit,
    inkBrush: String = "gel",
    stabilizePreset: CanvasStrokeEngine.StabilizePreset = CanvasStrokeEngine.StabilizePreset.OFF,
    rawInputMode: Boolean = false,
    highlighterStraight: Boolean = false,
    shapeDashed: Boolean = false,
    eraserMode: String = "stroke",
    eraserRadius: Float = 22f,
    allowEraseAi: Boolean = false,
    scribbleErase: Boolean = false,
    twoFingerUndoEnabled: Boolean = true,
    holdShapeSnapEnabled: Boolean = true,
    stylusBridge: StylusHardwareBridge? = null,
    onActiveGestureChanged: (Boolean) -> Unit = {},
    ephemeralIntervalMs: Long = 33L,
    inkColorHex: String,
    strokeSize: Float,
    penOnlyDraw: Boolean,
    allowAutoStylusSwitch: Boolean = true,
    onStylusDetected: () -> Unit = {},
    showGradingLayer: Boolean,
    canWrite: Boolean,
    assetBitmaps: Map<String, Bitmap>,
    remoteEphemeral: Map<String, CanvasEphemeralFrame>,
    activePeerCount: Int,
    onCommitStroke: (stroke: CanvasStroke, simplifyInBackground: Boolean, drawScale: Double) -> Unit,
    onEraseStrokeIds: (Set<String>) -> Unit,
    onPartialEraseCommit: (added: List<CanvasStroke>, removed: List<CanvasStroke>) -> Unit = { _, _ -> },
    onTransformSelection: (CanvasBoardReducer.SelectionTransformDiff) -> Unit,
    onDuplicateSelection: (CanvasBoardReducer.LassoSelection) -> Unit,
    onDeleteSelection: (CanvasBoardReducer.LassoSelection) -> Unit,
    onInspectOrEditNode: (CanvasNodeWire) -> Unit,
    onFitWorldBox: (CanvasStrokeBBox) -> Unit,
    onUndo: () -> Unit,
    onRedo: () -> Unit,
    onPublishEphemeral: (CanvasEphemeralFrame) -> Unit,
    onSubmitRegionToAi: (region: CanvasStrokeBBox, page: CanvasPageFrame?, focusNodeIds: List<String>, mode: String) -> Unit,
    onStageSizeChanged: (IntSize) -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val density = LocalDensity.current.density
    val isSystemDark = isSystemInDarkTheme()
    val paperTone = board.background?.tone ?: "default"
    val bgPattern = board.background?.pattern ?: "dots"
    val isDarkSurface = paperTone == "slate" || paperTone == "blueprint" || (paperTone == "default" && isSystemDark)

    val stageBgColor = when (paperTone) {
        "paper" -> Color(0xFFFDFBF7)
        "slate" -> Color(0xFF14161A)
        "blueprint" -> Color(0xFF0E2540)
        else -> if (isSystemDark) Color(0xFF121316) else Color(0xFFF8F9FA)
    }
    val defaultInkColor = if (isDarkSurface) Color(0xFFF1F3F5) else Color(0xFF18181B)
    val defaultInkArgb = defaultInkColor.toArgb()
    val accentArgb = Pi.c.blue.toArgb()

    // CRITICAL: Keep all mutable states & caches referenced inside `AndroidView(factory = ...)` as stable
    // lifetime-bound instances (NEVER `remember(board.id)`!), because `AndroidView.factory` runs once on
    // Frame 0 (before async disk/server hydration upgrades `board.id` or user switches boards) and would
    // otherwise hold orphaned state references! Clear them in-place when `board.id` / `isDarkSurface` changes.
    var liveAreaEraserStrokes by remember { mutableStateOf<List<CanvasStroke>?>(null) }
    var liveStrokeErasedIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var eraseDrawVersion by remember { androidx.compose.runtime.mutableIntStateOf(0) }
    val liveVisibleStrokesRef = remember {
        java.util.concurrent.atomic.AtomicReference<List<Pair<CanvasStroke, Stroke?>>?>(null)
    }
    val localPinnedInkMeshes = remember { HashMap<String, Stroke>() }
    val dryStrokeCache = remember { HashMap<String, Pair<CanvasStroke, Stroke?>>() }
    var lastSyncedBoardKey by remember { mutableStateOf("${board.id}|$isDarkSurface") }
    val curBoardKey = "${board.id}|$isDarkSurface"
    if (lastSyncedBoardKey != curBoardKey) {
        lastSyncedBoardKey = curBoardKey
        liveAreaEraserStrokes = null
        liveStrokeErasedIds = emptySet()
        liveVisibleStrokesRef.set(null)
        localPinnedInkMeshes.clear()
        dryStrokeCache.clear()
    }
    val effectiveStrokesSource = liveAreaEraserStrokes ?: board.strokes

    val visibleStrokes = remember(effectiveStrokesSource, liveStrokeErasedIds, showGradingLayer, isDarkSurface, curBoardKey) {
        val currentIds = HashSet<String>(effectiveStrokesSource.size)
        val out = ArrayList<Pair<CanvasStroke, Stroke?>>(effectiveStrokesSource.size)
        for (s in effectiveStrokesSource) {
            currentIds.add(s.id)
            if (s.id in liveStrokeErasedIds) continue
            if (!showGradingLayer && (s.author == "ai" || s.layer == "grading")) continue
            val pinnedMesh = localPinnedInkMeshes[s.id]
            val pair = if (pinnedMesh != null) {
                s to pinnedMesh
            } else {
                val cached = dryStrokeCache[s.id]
                if (cached != null && cached.first == s) {
                    cached
                } else {
                    val built = s to InkInterop.wireToInkStroke(s, defaultInkColor)
                    dryStrokeCache[s.id] = built
                    built
                }
            }
            out.add(pair)
        }
        dryStrokeCache.keys.retainAll(currentIds)
        localPinnedInkMeshes.keys.retainAll(currentIds)
        out
    }

    val ephemMeshCache = remember(board.id, isDarkSurface) { HashMap<String, Pair<Int, Stroke?>>() }
    val strokeRenderer = remember { CanvasStrokeRenderer.create(InkInterop.NoOpTextureStore) }
    var inkViewRef by remember { mutableStateOf<InProgressStrokesView?>(null) }
    val finishedIdsToClear = remember { mutableStateListOf<InProgressStrokeId>() }

    // Live overlay state
    var previewShapeStroke by remember { mutableStateOf<CanvasStroke?>(null) }
    var activeLaserPoints by remember { mutableStateOf<List<List<Double>>>(emptyList()) }
    val fadingLasers = remember { mutableStateListOf<FadingLaserTrail>() }
    var laserClockMs by remember { mutableLongStateOf(0L) }
    var activeLassoPath by remember { mutableStateOf<List<Pair<Double, Double>>>(emptyList()) }
    var activeMarqueeBox by remember { mutableStateOf<CanvasStrokeBBox?>(null) }
    var selectionDragOffset by remember { mutableStateOf(0.0 to 0.0) }
    var selectionResizePreview by remember { mutableStateOf<CanvasStrokeBBox?>(null) }
    var eraserCursorWorld by remember { mutableStateOf<Pair<Double, Double>?>(null) }
    var activeEraserTrail by remember { mutableStateOf<List<Pair<Double, Double>>>(emptyList()) }
    var stageSize by remember { mutableStateOf(IntSize.Zero) }

    LaunchedEffect(fadingLasers.size) {
        while (fadingLasers.isNotEmpty()) {
            withFrameMillis {
                val now = System.currentTimeMillis()
                laserClockMs = now
                fadingLasers.removeAll { now - it.endedAtMs >= 700L }
            }
        }
    }

    val latestBoard by rememberUpdatedState(board)
    val latestVisibleStrokes by rememberUpdatedState(visibleStrokes)
    val latestOnViewport by rememberUpdatedState(onViewportChange)
    // Pre-allocated Draw-phase scratch objects (0 GC allocations during 144Hz pan & zoom!)
    val paperShaderCache = remember { PaperTileShaderCache() }
    val scratchWorldToScreen = remember { Matrix() }
    val scratchTxMatrix = remember { Matrix() }
    val scratchHighlighterPaint = remember(isDarkSurface) {
        Paint(Paint.ANTI_ALIAS_FLAG).apply {
            // CRITICAL: NEVER use `PorterDuff.Mode.MULTIPLY` on `saveLayer`! In Android/Skia,
            // `PorterDuff.Mode.MULTIPLY` maps to `SkBlendMode::kModulate` (`[Sa*Da, Sc*Dc]`), which
            // multiplies transparent `(0,0,0,0)` offscreen layer pixels by 0 and wipes the entire canvas black!
            // `android.graphics.BlendMode.MULTIPLY` (API 29+) implements W3C separable multiply (`Cd*(1-As) + Cs*Cd`),
            // preserving background paper & cards outside strokes while keeping dark pen ink crisp underneath.
            if (Build.VERSION.SDK_INT >= 29) {
                blendMode = if (isDarkSurface) BlendMode.SCREEN else BlendMode.MULTIPLY
            } else if (isDarkSurface) {
                xfermode = PorterDuffXfermode(PorterDuff.Mode.SCREEN)
            }
        }
    }
    val scratchVisibleHighlighters = remember { ArrayList<Pair<CanvasStroke, Stroke?>>(32) }
    val latestTool by rememberUpdatedState(activeTool)
    val latestSelection by rememberUpdatedState(selection)
    val latestOnSelection by rememberUpdatedState(onSelectionChange)
    val latestBrush by rememberUpdatedState(inkBrush)
    val latestStabilize by rememberUpdatedState(stabilizePreset)
    val latestRawInput by rememberUpdatedState(rawInputMode)
    val latestHlStraight by rememberUpdatedState(highlighterStraight)
    val latestShapeDashed by rememberUpdatedState(shapeDashed)
    val latestEraserMode by rememberUpdatedState(eraserMode)
    val latestEraserRadius by rememberUpdatedState(eraserRadius)
    val latestAllowEraseAi by rememberUpdatedState(allowEraseAi)
    val latestScribbleErase by rememberUpdatedState(scribbleErase)
    val latestTwoFingerUndo by rememberUpdatedState(twoFingerUndoEnabled)
    val latestHoldShapeSnap by rememberUpdatedState(holdShapeSnapEnabled)
    val latestStylusBridge by rememberUpdatedState(stylusBridge)
    val latestOnActiveGesture by rememberUpdatedState(onActiveGestureChanged)
    val latestEphemInterval by rememberUpdatedState(ephemeralIntervalMs)
    val latestColor by rememberUpdatedState(inkColorHex)
    val latestSize by rememberUpdatedState(strokeSize)
    val latestPenOnly by rememberUpdatedState(penOnlyDraw)
    val latestAllowAutoStylus by rememberUpdatedState(allowAutoStylusSwitch)
    val latestOnStylusDetected by rememberUpdatedState(onStylusDetected)
    val latestCanWrite by rememberUpdatedState(canWrite)
    val latestShowGradingLayer by rememberUpdatedState(showGradingLayer)
    val latestDefaultInk by rememberUpdatedState(defaultInkColor)
    val latestIsDarkSurface by rememberUpdatedState(isDarkSurface)
    val latestPeerCount by rememberUpdatedState(activePeerCount)
    val latestOnCommit by rememberUpdatedState(onCommitStroke)
    val latestOnErase by rememberUpdatedState(onEraseStrokeIds)
    val latestOnPartialErase by rememberUpdatedState(onPartialEraseCommit)
    val latestOnTransform by rememberUpdatedState(onTransformSelection)
    val latestOnInspectNode by rememberUpdatedState(onInspectOrEditNode)
    val latestOnFitBox by rememberUpdatedState(onFitWorldBox)
    val latestOnUndo by rememberUpdatedState(onUndo)
    val latestOnRedo by rememberUpdatedState(onRedo)
    val latestOnEphemeral by rememberUpdatedState(onPublishEphemeral)

    class ActiveWetMeta(
        val wireId: String,
        val tool: MobileCanvasTool,
        val brushId: String?,
        val colorHex: String,
        val size: Float,
        val opacity: Double?,
        val drawZoom: Float,
        val rawMode: Boolean,
        val customInputDriven: Boolean,
        val inputToolType: InputToolType,
        val strokeUnitCm: Float,
        val startTimeMs: Long,
        val stabilizer: CanvasStrokeEngine.OneEuroStabilizer?,
        val predictor: CanvasStrokeEngine.KinematicPredictor,
        val rawWorldPts: MutableList<List<Double>> = ArrayList(128),
        var lastSubmittedElapsedMs: Long = 0L,
        var lastSubmittedX: Float = Float.NaN,
        var lastSubmittedY: Float = Float.NaN,
        var snappedStroke: CanvasStroke? = null,
        var holdAnchorX: Double = Double.NaN,
        var holdAnchorY: Double = Double.NaN,
        var cancelled: Boolean = false,
    )
    val wetMetaMap = remember { HashMap<InProgressStrokeId, ActiveWetMeta>() }

    SideEffect {
        val view = inkViewRef
        if (view != null && finishedIdsToClear.isNotEmpty()) {
            val copy = finishedIdsToClear.toSet()
            finishedIdsToClear.clear()
            runCatching { view.removeFinishedStrokes(copy) }
        }
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(stageBgColor)
            .onSizeChanged { sz ->
                stageSize = sz
                onStageSizeChanged(sz)
            },
    ) {
        // ── Layer 1: Dry World Canvas (reads viewportState & eraseDrawVersion directly in Draw phase -> 0-frame lag at 144Hz!) ──
        Canvas(Modifier.fillMaxSize().clipToBounds()) {
            // Observe eraseDrawVersion directly inside DrawScope so RenderNode invalidates immediately on every erased stroke!
            val drawVersion = eraseDrawVersion
            if (drawVersion < 0) return@Canvas
            val nc = drawContext.canvas.nativeCanvas
            val vp = viewportState.value
            val worldToScreen = vp.toWorldToScreenMatrix(scratchWorldToScreen)
            val zoom = vp.zoom

            paperShaderCache.draw(
                nc = nc,
                width = size.width,
                height = size.height,
                viewport = vp,
                pattern = bgPattern,
                isDark = isDarkSurface,
                isBlueprint = paperTone == "blueprint",
            )

            val curSel = selection
            val origSelBounds = curSel?.bounds
            val resizeBox = selectionResizePreview
            val isTranslatingSel = selectionDragOffset.first != 0.0 || selectionDragOffset.second != 0.0

            nc.withSave {
                concat(worldToScreen)
                drawPagesEdgesAndCards(
                    nc = this,
                    board = board,
                    assetBitmaps = assetBitmaps,
                    isDarkSurface = isDarkSurface,
                    defaultInkArgb = defaultInkArgb,
                    selectedNodeIds = curSel?.nodeIds.orEmpty(),
                    selectedPageIds = curSel?.pageIds.orEmpty(),
                    dragDelta = selectionDragOffset,
                    resizeFrom = origSelBounds,
                    resizeTo = resizeBox,
                )
            }

            // World-space viewport frustum culling (skip off-screen strokes with 72px world pad)
            val safeZoom = zoom.coerceAtLeast(0.1f)
            val visMinX = (-vp.panX / safeZoom) - 72.0
            val visMinY = (-vp.panY / safeZoom) - 72.0
            val visMaxX = ((size.width - vp.panX) / safeZoom) + 72.0
            val visMaxY = ((size.height - vp.panY) / safeZoom) + 72.0
            val selectedStrokes = curSel?.strokeIds.orEmpty()

            fun resolveTxMatrix(inSel: Boolean): Matrix {
                if (inSel && resizeBox != null && origSelBounds != null) {
                    val ow = (origSelBounds.maxX - origSelBounds.minX).coerceAtLeast(8.0).toFloat()
                    val oh = (origSelBounds.maxY - origSelBounds.minY).coerceAtLeast(8.0).toFloat()
                    val sx = ((resizeBox.maxX - resizeBox.minX).toFloat() / ow)
                    val sy = ((resizeBox.maxY - resizeBox.minY).toFloat() / oh)
                    return scratchTxMatrix.apply {
                        reset()
                        postTranslate(-origSelBounds.minX.toFloat(), -origSelBounds.minY.toFloat())
                        postScale(sx, sy)
                        postTranslate(resizeBox.minX.toFloat(), resizeBox.minY.toFloat())
                        postScale(zoom, zoom)
                        postTranslate(vp.panX, vp.panY)
                    }
                }
                if (inSel && isTranslatingSel) {
                    return scratchTxMatrix.apply {
                        reset()
                        postTranslate(selectionDragOffset.first.toFloat(), selectionDragOffset.second.toFloat())
                        postScale(zoom, zoom)
                        postTranslate(vp.panX, vp.panY)
                    }
                }
                return worldToScreen
            }

            val activeStrokesForDraw = liveVisibleStrokesRef.get() ?: visibleStrokes
            scratchVisibleHighlighters.clear()
            for (pair in activeStrokesForDraw) {
                val (wire, ink) = pair
                val inSel = wire.id in selectedStrokes
                if (!inSel) {
                    val b = wire.bbox
                    if (b != null && (b.maxX < visMinX || b.minX > visMaxX || b.maxY < visMinY || b.minY > visMaxY)) {
                        continue
                    }
                }
                if (wire.tool == "highlighter" && ink != null) {
                    scratchVisibleHighlighters.add(pair)
                    continue
                }
                val txMatrix = resolveTxMatrix(inSel)
                if (ink != null) {
                    nc.withSave {
                        concat(txMatrix)
                        strokeRenderer.draw(canvas = this, stroke = ink, strokeToScreenTransform = txMatrix)
                    }
                } else if (wire.tool == "pen" || wire.tool == "highlighter") {
                    nc.withSave {
                        concat(txMatrix)
                        InkInterop.drawFallbackFreehandWorld(this, wire, defaultInkArgb)
                    }
                } else {
                    nc.withSave {
                        concat(txMatrix)
                        InkInterop.drawGeometricShapeWorld(this, wire, defaultInkArgb)
                    }
                }
            }

            // Batch ALL visible highlighters inside ONE single `saveLayer` FBO instead of 1 full-screen FBO per stroke!
            if (scratchVisibleHighlighters.isNotEmpty()) {
                val layer = nc.saveLayer(0f, 0f, size.width, size.height, scratchHighlighterPaint)
                for ((wire, ink) in scratchVisibleHighlighters) {
                    if (ink == null) continue
                    val txMatrix = resolveTxMatrix(wire.id in selectedStrokes)
                    nc.withSave {
                        concat(txMatrix)
                        strokeRenderer.draw(canvas = this, stroke = ink, strokeToScreenTransform = txMatrix)
                    }
                }
                nc.restoreToCount(layer)
                scratchVisibleHighlighters.clear()
            }

            // Remote Peers' Live Ephemeral Nib & Laser Frames
            for (ephem in remoteEphemeral.values) {
                if (ephem.points.isEmpty()) continue
                if (!showGradingLayer && (ephem.author == "ai" || ephem.layer == "grading")) continue
                if (ephem.brush == "laser") {
                    nc.withSave {
                        concat(worldToScreen)
                        InkInterop.drawLaserTrailWorld(this, ephem.points, ephem.size, 1f)
                    }
                    continue
                }
                val tempWire = CanvasStroke(
                    id = ephem.strokeId,
                    tool = ephem.tool,
                    color = ephem.color,
                    size = ephem.size,
                    opacity = ephem.opacity,
                    author = ephem.author,
                    layer = ephem.layer,
                    hasRealPressure = true,
                    points = ephem.points,
                    brush = ephem.brush,
                    straight = ephem.straight,
                )
                val cachedEphem = ephemMeshCache[ephem.strokeId]
                val tempInk = if (cachedEphem != null && cachedEphem.first == ephem.points.size) {
                    cachedEphem.second
                } else {
                    InkInterop.wireToInkStroke(tempWire, defaultInkColor).also { built ->
                        ephemMeshCache[ephem.strokeId] = ephem.points.size to built
                    }
                }
                if (tempInk != null) {
                    if (tempWire.tool == "highlighter") {
                        val layer = nc.saveLayer(0f, 0f, size.width, size.height, scratchHighlighterPaint)
                        nc.withSave {
                            concat(worldToScreen)
                            strokeRenderer.draw(canvas = this, stroke = tempInk, strokeToScreenTransform = worldToScreen)
                        }
                        nc.restoreToCount(layer)
                    } else {
                        nc.withSave {
                            concat(worldToScreen)
                            strokeRenderer.draw(canvas = this, stroke = tempInk, strokeToScreenTransform = worldToScreen)
                        }
                    }
                } else if (tempWire.tool == "pen" || tempWire.tool == "highlighter") {
                    nc.withSave {
                        concat(worldToScreen)
                        InkInterop.drawFallbackFreehandWorld(this, tempWire, defaultInkArgb)
                    }
                } else {
                    nc.withSave {
                        concat(worldToScreen)
                        InkInterop.drawGeometricShapeWorld(this, tempWire, defaultInkArgb)
                    }
                }
            }

            if (activeLaserPoints.isNotEmpty() || fadingLasers.isNotEmpty()) {
                val now = if (laserClockMs > 0L) laserClockMs else System.currentTimeMillis()
                nc.withSave {
                    concat(worldToScreen)
                    for (fl in fadingLasers) {
                        val age = ((now - fl.endedAtMs).toFloat() / 700f).coerceIn(0f, 1f)
                        val alpha = (1f - age) * (1f - age)
                        InkInterop.drawLaserTrailWorld(this, fl.points, fl.size, alpha)
                    }
                    if (activeLaserPoints.isNotEmpty()) {
                        InkInterop.drawLaserTrailWorld(this, activeLaserPoints, 4.2, 1f)
                    }
                }
            }

            previewShapeStroke?.let { preview ->
                val snappedInk = InkInterop.wireToInkStroke(preview, defaultInkColor)
                if (snappedInk != null) {
                    if (preview.tool == "highlighter") {
                        val layer = nc.saveLayer(0f, 0f, size.width, size.height, scratchHighlighterPaint)
                        nc.withSave {
                            concat(worldToScreen)
                            strokeRenderer.draw(canvas = this, stroke = snappedInk, strokeToScreenTransform = worldToScreen)
                        }
                        nc.restoreToCount(layer)
                    } else {
                        nc.withSave {
                            concat(worldToScreen)
                            strokeRenderer.draw(canvas = this, stroke = snappedInk, strokeToScreenTransform = worldToScreen)
                        }
                    }
                } else if (preview.tool == "pen" || preview.tool == "highlighter") {
                    nc.withSave {
                        concat(worldToScreen)
                        InkInterop.drawFallbackFreehandWorld(this, preview, defaultInkArgb)
                    }
                } else {
                    nc.withSave {
                        concat(worldToScreen)
                        InkInterop.drawGeometricShapeWorld(this, preview, defaultInkArgb)
                    }
                }
            }

            // Selection Bounding Box + 4 Corner Resize Handles + Active Marquee / Lasso + Eraser Ring
            nc.withSave {
                concat(worldToScreen)
                val invZ = 1f / zoom.coerceAtLeast(0.2f)

                if (activeLassoPath.size >= 2) {
                    val lassoPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                        style = Paint.Style.STROKE
                        strokeWidth = 1.6f * invZ
                        color = accentArgb
                        pathEffect = DashPathEffect(floatArrayOf(9f * invZ, 6f * invZ), 0f)
                    }
                    val path = Path().apply {
                        moveTo(activeLassoPath[0].first.toFloat(), activeLassoPath[0].second.toFloat())
                        for (i in 1 until activeLassoPath.size) {
                            lineTo(activeLassoPath[i].first.toFloat(), activeLassoPath[i].second.toFloat())
                        }
                    }
                    nc.drawPath(path, lassoPaint)
                }

                activeMarqueeBox?.let { mb ->
                    val rect = RectF(mb.minX.toFloat(), mb.minY.toFloat(), mb.maxX.toFloat(), mb.maxY.toFloat())
                    nc.drawRect(rect, Paint(Paint.ANTI_ALIAS_FLAG).apply {
                        style = Paint.Style.FILL
                        color = (accentArgb and 0x00FFFFFF) or (20 shl 24)
                    })
                    nc.drawRect(rect, Paint(Paint.ANTI_ALIAS_FLAG).apply {
                        style = Paint.Style.STROKE
                        strokeWidth = 1.4f * invZ
                        color = accentArgb
                        pathEffect = DashPathEffect(floatArrayOf(8f * invZ, 5f * invZ), 0f)
                    })
                }

                val liveBounds = resizeBox ?: curSel?.bounds?.let { b ->
                    CanvasStrokeBBox(
                        b.minX + selectionDragOffset.first,
                        b.minY + selectionDragOffset.second,
                        b.maxX + selectionDragOffset.first,
                        b.maxY + selectionDragOffset.second,
                    )
                }
                if (liveBounds != null) {
                    val pad = 4f * invZ
                    val rect = RectF(
                        liveBounds.minX.toFloat() - pad,
                        liveBounds.minY.toFloat() - pad,
                        liveBounds.maxX.toFloat() + pad,
                        liveBounds.maxY.toFloat() + pad,
                    )
                    nc.drawRoundRect(
                        rect,
                        6f * invZ,
                        6f * invZ,
                        Paint(Paint.ANTI_ALIAS_FLAG).apply {
                            style = Paint.Style.FILL
                            color = (accentArgb and 0x00FFFFFF) or (14 shl 24)
                        },
                    )
                    nc.drawRoundRect(
                        rect,
                        6f * invZ,
                        6f * invZ,
                        Paint(Paint.ANTI_ALIAS_FLAG).apply {
                            style = Paint.Style.STROKE
                            strokeWidth = 1.5f * invZ
                            color = accentArgb
                            if (curSel?.hasObjects != true) {
                                pathEffect = DashPathEffect(floatArrayOf(8f * invZ, 5f * invZ), 0f)
                            }
                        },
                    )

                    // Draw 4 corner resize handles when real board objects are selected and editable
                    if (canWrite && curSel?.hasObjects == true) {
                        val hs = 4.2f * density * invZ
                        val handleFill = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                            style = Paint.Style.FILL
                            color = if (isDarkSurface) android.graphics.Color.rgb(24, 24, 28) else android.graphics.Color.WHITE
                        }
                        val handleBorder = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                            style = Paint.Style.STROKE
                            strokeWidth = 1.7f * invZ
                            color = accentArgb
                        }
                        val corners = arrayOf(
                            rect.left to rect.top,
                            rect.right to rect.top,
                            rect.left to rect.bottom,
                            rect.right to rect.bottom,
                        )
                        for ((cx, cy) in corners) {
                            val hr = RectF(cx - hs, cy - hs, cx + hs, cy + hs)
                            nc.drawRoundRect(hr, 2.2f * invZ, 2.2f * invZ, handleFill)
                            nc.drawRoundRect(hr, 2.2f * invZ, 2.2f * invZ, handleBorder)
                        }
                    }
                }

                if (latestEraserMode == "area") {
                    eraserCursorWorld?.let { (ex, ey) ->
                        val worldR = (latestEraserRadius * density) / zoom.coerceAtLeast(0.25f)
                        val fillP = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                            style = Paint.Style.FILL
                            color = android.graphics.Color.argb(30, 225, 29, 72)
                        }
                        val strokeP = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                            style = Paint.Style.STROKE
                            strokeWidth = 1.5f * density * invZ
                            color = android.graphics.Color.argb(200, 225, 29, 72)
                        }
                        nc.drawCircle(ex.toFloat(), ey.toFloat(), worldR, fillP)
                        nc.drawCircle(ex.toFloat(), ey.toFloat(), worldR, strokeP)
                    }
                } else if (activeEraserTrail.size >= 2) {
                    val trailP = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                        style = Paint.Style.STROKE
                        strokeCap = Paint.Cap.ROUND
                        strokeJoin = Paint.Join.ROUND
                    }
                    val lastIdx = activeEraserTrail.lastIndex
                    for (i in 1..lastIdx) {
                        val frac = i.toFloat() / lastIdx.toFloat()
                        trailP.strokeWidth = (1.6f + 2.4f * frac) * density * invZ
                        trailP.color = android.graphics.Color.argb((32 + 120 * frac).toInt(), 225, 29, 72)
                        val a = activeEraserTrail[i - 1]
                        val b = activeEraserTrail[i]
                        nc.drawLine(a.first.toFloat(), a.second.toFloat(), b.first.toFloat(), b.second.toFloat(), trailP)
                    }
                }
            }
        }

        // ── Layer 2: Hardware Front-Buffer Wet Ink + Unified Gesture & Object Manipulation Arbitrator ──
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { ctx ->
                val inkView = InProgressStrokesView(ctx).apply {
                    // CRITICAL LATENCY FIX: pre-warm OpenGL ES front-buffer render thread & EGL shaders on mount
                    // so the user's VERY FIRST stroke has 0ms startup delay instead of a 300-500ms GL cold-start freeze!
                    handoffDebounceTimeMs = 60L
                    runCatching { eagerInit() }
                    post { runCatching { eagerInit() } }
                }
                inkViewRef = inkView
                val predictor = MotionEventPredictor.newInstance(inkView)
                val mainHandler = Handler(Looper.getMainLooper())

                val finishedListener = object : InProgressStrokesFinishedListener {
                    override fun onStrokesFinished(strokes: Map<InProgressStrokeId, Stroke>) {
                        val toRemove = ArrayList<InProgressStrokeId>(strokes.size)
                        for ((id, stroke) in strokes) {
                            toRemove.add(id)
                            val meta = wetMetaMap.remove(id) ?: continue
                            if (meta.cancelled || meta.snappedStroke != null) continue

                            if (!meta.rawMode && latestScribbleErase && meta.tool == MobileCanvasTool.PEN && meta.rawWorldPts.size >= 12) {
                                val dpPerWorld = (meta.drawZoom / density).toDouble().coerceAtLeast(0.05)
                                val hitIds = CanvasStrokeEngine.detectScribbleErasedStrokeIds(
                                    scribblePoints = meta.rawWorldPts,
                                    scribbleSize = meta.size.toDouble(),
                                    candidates = latestBoard.strokes,
                                    dpPerWorldUnit = dpPerWorld,
                                )
                                if (hitIds.isNotEmpty()) {
                                    inkView.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
                                    latestOnErase(hitIds)
                                    continue
                                }
                            }

                            val fastWire = InkInterop.inkStrokeToFastLocalWire(
                                id = meta.wireId,
                                stroke = stroke,
                                tool = meta.tool.wireName,
                                brushId = meta.brushId,
                                colorHex = meta.colorHex,
                                size = meta.size.toDouble(),
                                opacity = meta.opacity,
                            ).let { w -> if (meta.rawMode) w.copy(rawInput = true) else w }
                            if (fastWire.points.isNotEmpty()) {
                                localPinnedInkMeshes[meta.wireId] = stroke
                                val drawScale = (1f / meta.drawZoom.coerceAtLeast(0.25f)).toDouble()
                                latestOnCommit(fastWire, !meta.rawMode, drawScale)
                            }
                        }
                        finishedIdsToClear.addAll(toRemove)
                    }
                }
                inkView.addFinishedStrokesListener(finishedListener)
                inkView.tag = finishedListener

                var activeStrokeId: InProgressStrokeId? = null
                var activePointerId = MotionEvent.INVALID_POINTER_ID
                var activePointerIsStylus = false
                var autoStylusLatched = false
                // Modes: "wet_ink", "laser", "shape", "eraser", "lasso", "marquee", "sel_drag", "sel_resize", "pan_1f", "pinch_2f"
                var gestureMode = "none"
                var downTimeMs = 0L
                var downScreenX = 0f
                var downScreenY = 0f
                var maxPointerCountSeen = 0
                var maxFingerTravelPx = 0f
                var panDownDismissSelection = false
                var lastPanX = 0f
                var lastPanY = 0f
                var prevCentroidX = 0f
                var prevCentroidY = 0f
                var prevSpan = 0f
                var prevEraseWorld: MutableVec? = null
                val erasedIdsInGesture = LinkedHashSet<String>()
                var areaOriginalRemoved = LinkedHashMap<String, CanvasStroke>()
                var areaSessionSeed = ""
                var shapeStartWorld = 0.0 to 0.0
                var shapeWireId = ""
                var laserWireId = ""
                var dragStartWorld = 0.0 to 0.0
                var resizeCorner = -1 // 0=TL, 1=TR, 2=BL, 3=BR
                var resizeStartBounds: CanvasStrokeBBox? = null
                var resizeLockAspect = false
                var lastSingleTapAtMs = 0L
                var lastSingleTapX = 0f
                var lastSingleTapY = 0f
                var lastEphemeralAt = 0L
                var holdSnapRunnable: Runnable? = null
                var fingerLongPressRunnable: Runnable? = null

                fun cancelHoldTimer() {
                    holdSnapRunnable?.let { mainHandler.removeCallbacks(it) }
                    holdSnapRunnable = null
                }

                fun cancelFingerLongPress() {
                    fingerLongPressRunnable?.let { mainHandler.removeCallbacks(it) }
                    fingerLongPressRunnable = null
                }

                // Detect stylus hover (before nib even touches glass!) so finger immediately switches to pan/manipulate
                inkView.setOnGenericMotionListener { _, hoverEv ->
                    latestStylusBridge?.onStylusHoverMotion(hoverEv)
                    val fromStylusSource = (hoverEv.source and InputDevice.SOURCE_STYLUS) == InputDevice.SOURCE_STYLUS
                    val hasStylusTool = (0 until hoverEv.pointerCount).any { idx ->
                        val tt = hoverEv.getToolType(idx)
                        tt == MotionEvent.TOOL_TYPE_STYLUS || tt == MotionEvent.TOOL_TYPE_ERASER
                    }
                    if (fromStylusSource || hasStylusTool) {
                        if (!autoStylusLatched) {
                            autoStylusLatched = true
                        }
                        latestOnStylusDetected()
                    }
                    false
                }

                fun hitCornerHandle(sel: CanvasBoardReducer.LassoSelection?, wx: Double, wy: Double, zoom: Float): Int {
                    if (!latestCanWrite || sel == null || !sel.hasObjects) return -1
                    val b = sel.bounds ?: return -1
                    val pad = 4.0 / zoom.coerceAtLeast(0.2f)
                    val hitR = (22.0 * density) / zoom.coerceAtLeast(0.2f)
                    val corners = arrayOf(
                        (b.minX - pad) to (b.minY - pad),
                        (b.maxX + pad) to (b.minY - pad),
                        (b.minX - pad) to (b.maxY + pad),
                        (b.maxX + pad) to (b.maxY + pad),
                    )
                    var bestIdx = -1
                    var bestDist = hitR
                    for (i in corners.indices) {
                        val d = hypot(wx - corners[i].first, wy - corners[i].second)
                        if (d <= bestDist) {
                            bestDist = d
                            bestIdx = i
                        }
                    }
                    return bestIdx
                }

                fun computeResizedBounds(
                    orig: CanvasStrokeBBox,
                    corner: Int,
                    wx: Double,
                    wy: Double,
                    lockAspect: Boolean,
                ): CanvasStrokeBBox {
                    val minW = 40.0
                    val minH = 36.0
                    val anchorX = if (corner == 0 || corner == 2) orig.maxX else orig.minX
                    val anchorY = if (corner == 0 || corner == 1) orig.maxY else orig.minY
                    val signX = if (corner == 0 || corner == 2) -1.0 else 1.0
                    val signY = if (corner == 0 || corner == 1) -1.0 else 1.0

                    var spanW = max(minW, (wx - anchorX) * signX)
                    var spanH = max(minH, (wy - anchorY) * signY)
                    if (lockAspect) {
                        val origW = (orig.maxX - orig.minX).coerceAtLeast(16.0)
                        val origH = (orig.maxY - orig.minY).coerceAtLeast(16.0)
                        val ratio = origW / origH
                        val scale = max(spanW / origW, spanH / origH)
                        spanW = max(minW, origW * scale)
                        spanH = max(minW / ratio.coerceAtLeast(0.2), origH * scale)
                    }
                    val xA = anchorX
                    val xB = anchorX + signX * spanW
                    val yA = anchorY
                    val yB = anchorY + signY * spanH
                    return CanvasStrokeBBox(min(xA, xB), min(yA, yB), max(xA, xB), max(yA, yB))
                }

                fun eraseAtWorld(wx: Double, wy: Double) {
                    val curr = MutableVec(wx.toFloat(), wy.toFloat())
                    val prev = prevEraseWorld ?: curr
                    prevEraseWorld = curr
                    val safeZoom = viewportState.value.zoom.coerceAtLeast(0.25f)
                    val allowAi = latestAllowEraseAi

                    if (latestEraserMode == "area") {
                        eraserCursorWorld = wx to wy
                        val worldRadius = ((latestEraserRadius * density) / safeZoom).toDouble()
                        val currentList = liveAreaEraserStrokes ?: latestBoard.strokes
                        val diff = CanvasStrokeEngine.partialEraseAlongSegment(
                            strokes = currentList,
                            ax = prev.x.toDouble(),
                            ay = prev.y.toDouble(),
                            bx = curr.x.toDouble(),
                            by = curr.y.toDouble(),
                            radius = worldRadius,
                            allowEraseAi = allowAi,
                            idSeed = "${areaSessionSeed}_${areaOriginalRemoved.size}",
                        )
                        if (diff.changed) {
                            val removedSet = diff.removedStrokes.map { it.id }.toSet()
                            val boardOriginalById = latestBoard.strokes.associateBy { it.id }
                            for (rem in diff.removedStrokes) {
                                if (rem.id in boardOriginalById) {
                                    areaOriginalRemoved.putIfAbsent(rem.id, rem)
                                }
                            }
                            val nextList = currentList.filterNot { it.id in removedSet } + diff.addedFragments
                            liveAreaEraserStrokes = nextList
                            // Synchronously rebuild Draw-phase stroke list & invalidate RenderNode immediately (0-frame lag!)
                            val livePairs = ArrayList<Pair<CanvasStroke, Stroke?>>(nextList.size)
                            for (s in nextList) {
                                if (!latestShowGradingLayer && (s.author == "ai" || s.layer == "grading")) continue
                                val pair = localPinnedInkMeshes[s.id]?.let { s to it }
                                    ?: dryStrokeCache[s.id]?.takeIf { it.first == s }
                                    ?: (s to InkInterop.wireToInkStroke(s, latestDefaultInk)).also { dryStrokeCache[s.id] = it }
                                livePairs.add(pair)
                            }
                            liveVisibleStrokesRef.set(livePairs)
                            eraseDrawVersion++
                        }
                        return
                    }

                    // Whole-stroke eraser: razor-sharp pointer swipe (NO big brush circle!) + fading swipe trail + immediate 0-frame removal!
                    val nextTrail = if (activeEraserTrail.size >= 18) activeEraserTrail.takeLast(17) + (wx to wy) else activeEraserTrail + (wx to wy)
                    activeEraserTrail = nextTrail
                    val swipeDp = if (activePointerIsStylus) 3.8f else 6.0f
                    val swipeRadiusWorld = ((swipeDp * density) / safeZoom).toDouble()

                    // Guard against zero-length segment on initial ACTION_DOWN tap (`prev == curr`) so single-tap erase ALWAYS hits!
                    val segDx = curr.x - prev.x
                    val segDy = curr.y - prev.y
                    val segA = if (hypot(segDx, segDy) < 0.25f) MutableVec(curr.x - 0.5f, curr.y) else prev
                    val segB = if (hypot(segDx, segDy) < 0.25f) MutableVec(curr.x + 0.5f, curr.y) else curr
                    val seg = MutableSegment(segA, segB)
                    val box = MutableParallelogram().populateFromSegmentAndPadding(seg, swipeRadiusWorld.toFloat())
                    val candidates = liveVisibleStrokesRef.get() ?: latestVisibleStrokes
                    var hitAny = false
                    for ((wire, ink) in candidates) {
                        if (wire.id in erasedIdsInGesture) continue
                        if (!allowAi && (wire.author == "ai" || wire.layer == "grading")) continue
                        val hitMesh = ink?.shape?.intersects(box, AffineTransform.IDENTITY) == true
                        val hitGeom = CanvasStrokeEngine.strokeTouchesSegment(
                            wire,
                            prev.x.toDouble(),
                            prev.y.toDouble(),
                            curr.x.toDouble(),
                            curr.y.toDouble(),
                            swipeRadiusWorld,
                        )
                        if (hitMesh || hitGeom) {
                            erasedIdsInGesture.add(wire.id)
                            localPinnedInkMeshes.remove(wire.id)
                            hitAny = true
                        }
                    }
                    if (hitAny) {
                        // Synchronously hide erased strokes in Draw-phase ref & bump eraseDrawVersion for instant same-frame disappearance!
                        liveVisibleStrokesRef.set(candidates.filterNot { it.first.id in erasedIdsInGesture })
                        liveStrokeErasedIds = HashSet(erasedIdsInGesture)
                        eraseDrawVersion++
                        val bridge = latestStylusBridge
                        if (activePointerIsStylus && bridge != null && bridge.prefs.hapticsEnabled.value) {
                            bridge.haptics.pulseImpact(1 /* CLICK */, bridge.prefs.hapticLevel.value, 1, null)
                        }
                    }
                }

                fun centroidAndSpan(ev: MotionEvent): Triple<Float, Float, Float> {
                    val count = ev.pointerCount.coerceAtLeast(1)
                    var sx = 0f
                    var sy = 0f
                    for (i in 0 until count) {
                        sx += ev.getX(i)
                        sy += ev.getY(i)
                    }
                    val cx = sx / count
                    val cy = sy / count
                    var span = 0f
                    for (i in 0 until count) {
                        span += hypot(ev.getX(i) - cx, ev.getY(i) - cy)
                    }
                    return Triple(cx, cy, (span / count) * 2f)
                }

                inkView.setOnTouchListener { v, event ->
                    latestStylusBridge?.onStylusTouchMotion(event)
                    predictor.record(event)
                    val action = event.actionMasked
                    val vp = viewportState.value

                    when (action) {
                        MotionEvent.ACTION_DOWN -> {
                            latestOnActiveGesture(true)
                            cancelHoldTimer()
                            cancelFingerLongPress()
                            downTimeMs = event.eventTime
                            downScreenX = event.x
                            downScreenY = event.y
                            maxPointerCountSeen = 1
                            maxFingerTravelPx = 0f
                            panDownDismissSelection = false
                            activePointerId = event.getPointerId(0)

                            val toolType = event.getToolType(0)
                            val fromStylusSource = (event.source and InputDevice.SOURCE_STYLUS) == InputDevice.SOURCE_STYLUS
                            val isTailEraser = toolType == MotionEvent.TOOL_TYPE_ERASER
                            val isStylus = toolType == MotionEvent.TOOL_TYPE_STYLUS || (fromStylusSource && !isTailEraser)
                            val bridge = latestStylusBridge
                            val sideHeld = if (bridge != null) {
                                bridge.isSideButtonHeldForMotion(event)
                            } else {
                                (event.buttonState and MotionEvent.BUTTON_STYLUS_PRIMARY) != 0
                            }
                            val holdMode = bridge?.prefs?.holdAction?.value ?: StylusHoldAction.HOLD_ERASER
                            val isHoldEraser = sideHeld && holdMode == StylusHoldAction.HOLD_ERASER
                            val isHoldLasso = sideHeld && holdMode == StylusHoldAction.HOLD_LASSO
                            val isHoldLaser = sideHeld && holdMode == StylusHoldAction.HOLD_LASER
                            activePointerIsStylus = isStylus || isTailEraser

                            if (activePointerIsStylus) {
                                autoStylusLatched = true
                                latestOnStylusDetected()
                            }

                            val fingerNavigates = !activePointerIsStylus &&
                                (latestPenOnly || (autoStylusLatched && latestAllowAutoStylus))
                            val worldPt = vp.screenToWorld(event.x, event.y)
                            val curSel = latestSelection

                            // 1. Active selection handles & interior drag:
                            // Works in SELECT / LASSO, AND ALSO for a finger touch in Stylus mode (`fingerNavigates`)
                            // so your finger can directly drag/resize an active selection without switching away from Pen!
                            if ((latestTool == MobileCanvasTool.SELECT || latestTool == MobileCanvasTool.LASSO || fingerNavigates) && curSel != null) {
                                val corner = hitCornerHandle(curSel, worldPt.first, worldPt.second, vp.zoom)
                                if (corner >= 0 && curSel.bounds != null) {
                                    gestureMode = "sel_resize"
                                    resizeCorner = corner
                                    resizeStartBounds = curSel.bounds
                                    val singleImg = curSel.singleNodeId?.let { nid ->
                                        latestBoard.nodes.firstOrNull { it.id == nid }?.type == "image"
                                    } == true
                                    resizeLockAspect = singleImg || curSel.singlePageId != null
                                    selectionResizePreview = curSel.bounds
                                    return@setOnTouchListener true
                                }
                                val b = curSel.bounds
                                if (latestCanWrite && curSel.hasObjects && b != null &&
                                    worldPt.first in b.minX..b.maxX && worldPt.second in b.minY..b.maxY
                                ) {
                                    gestureMode = "sel_drag"
                                    dragStartWorld = worldPt
                                    selectionDragOffset = 0.0 to 0.0
                                    return@setOnTouchListener true
                                }
                            }

                            // 2. Pointer / Select tool: tap-and-drag any object immediately, or drag empty space for marquee
                            // (When `fingerNavigates` is on and tool is SELECT, finger still selects/drags objects or pans empty space!)
                            if (latestTool == MobileCanvasTool.SELECT) {
                                val hitTol = (12.0 * density) / vp.zoom.coerceAtLeast(0.25f)
                                val hitObj = CanvasBoardReducer.hitTestPoint(
                                    board = latestBoard,
                                    wx = worldPt.first,
                                    wy = worldPt.second,
                                    toleranceWorld = hitTol,
                                    includeAiLayer = showGradingLayer,
                                )
                                if (hitObj != null) {
                                    latestOnSelection(hitObj)
                                    if (latestCanWrite) {
                                        gestureMode = "sel_drag"
                                        dragStartWorld = worldPt
                                        selectionDragOffset = 0.0 to 0.0
                                    } else {
                                        gestureMode = "pan_1f"
                                        lastPanX = event.x
                                        lastPanY = event.y
                                    }
                                } else {
                                    latestOnSelection(null)
                                    if (fingerNavigates) {
                                        gestureMode = "pan_1f"
                                        lastPanX = event.x
                                        lastPanY = event.y
                                    } else {
                                        gestureMode = "marquee"
                                        dragStartWorld = worldPt
                                        activeMarqueeBox = null
                                    }
                                }
                                return@setOnTouchListener true
                            }

                            // 3. Read-only / Hand tool / Auto Stylus-vs-Finger separation (`fingerNavigates`):
                            // Finger smoothly pans on drag, dismisses selection on tap, and grabs any card/stroke on 280ms long-press!
                            if (!latestCanWrite || latestTool == MobileCanvasTool.HAND || fingerNavigates) {
                                gestureMode = "pan_1f"
                                lastPanX = event.x
                                lastPanY = event.y
                                panDownDismissSelection = curSel != null && fingerNavigates
                                if (fingerNavigates && latestCanWrite) {
                                    val lpRunnable = Runnable {
                                        if (gestureMode != "pan_1f" || maxPointerCountSeen > 1 || maxFingerTravelPx > 9f * density) return@Runnable
                                        val hitTol = (14.0 * density) / viewportState.value.zoom.coerceAtLeast(0.25f)
                                        val hitObj = CanvasBoardReducer.hitTestPoint(
                                            board = latestBoard,
                                            wx = worldPt.first,
                                            wy = worldPt.second,
                                            toleranceWorld = hitTol,
                                            includeAiLayer = latestShowGradingLayer,
                                        )
                                        if (hitObj != null) {
                                            v.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                                            panDownDismissSelection = false
                                            latestOnSelection(hitObj)
                                            gestureMode = "sel_drag"
                                            dragStartWorld = worldPt
                                            selectionDragOffset = 0.0 to 0.0
                                        }
                                    }
                                    fingerLongPressRunnable = lpRunnable
                                    mainHandler.postDelayed(lpRunnable, 280L)
                                }
                                return@setOnTouchListener true
                            }

                            if (curSel != null) {
                                latestOnSelection(null)
                                selectionDragOffset = 0.0 to 0.0
                                selectionResizePreview = null
                            }

                            // 4. Eraser (tail, side-button hold eraser, or Eraser tool)
                            if (isTailEraser || isHoldEraser || latestTool == MobileCanvasTool.ERASER) {
                                v.requestUnbufferedDispatch(event)
                                // Force immediate handoff & clear any freshly-finished front-buffer strokes so erasing works at 0ms!
                                runCatching { inkView.requestHandoff() }
                                val finishedNow = runCatching { inkView.getFinishedStrokes().keys }.getOrNull()
                                if (!finishedNow.isNullOrEmpty()) {
                                    runCatching { inkView.removeFinishedStrokes(finishedNow) }
                                    finishedIdsToClear.clear()
                                }
                                if (activePointerIsStylus && bridge != null &&
                                    bridge.prefs.hapticsEnabled.value && bridge.prefs.writingFrictionHaptics.value
                                ) {
                                    bridge.haptics.startWritingContinuous(
                                        tool = "eraser",
                                        brushId = null,
                                        level = bridge.prefs.hapticLevel.value,
                                        withSound = bridge.prefs.writingFrictionSound.value,
                                    )
                                }
                                gestureMode = "eraser"
                                prevEraseWorld = null
                                erasedIdsInGesture.clear()
                                areaOriginalRemoved = LinkedHashMap()
                                areaSessionSeed = UUID.randomUUID().toString().take(4)
                                liveVisibleStrokesRef.set(latestVisibleStrokes)
                                liveAreaEraserStrokes = if (latestEraserMode == "area") latestBoard.strokes else null
                                eraseAtWorld(worldPt.first, worldPt.second)
                                return@setOnTouchListener true
                            }

                            // 5. Freehand Lasso (or side-button hold lasso)
                            if (isHoldLasso || latestTool == MobileCanvasTool.LASSO) {
                                v.requestUnbufferedDispatch(event)
                                gestureMode = "lasso"
                                activeLassoPath = listOf(worldPt)
                                return@setOnTouchListener true
                            }

                            // 6. Transient Laser Pointer (or side-button hold laser)
                            if (isHoldLaser || latestTool == MobileCanvasTool.LASER) {
                                v.requestUnbufferedDispatch(event)
                                gestureMode = "laser"
                                laserWireId = "las-${UUID.randomUUID().toString().take(8)}"
                                activeLaserPoints = listOf(listOf(round(worldPt.first * 10) / 10.0, round(worldPt.second * 10) / 10.0, 0.7))
                                return@setOnTouchListener true
                            }

                            // 7. Geometric Shape or Straight-Line Highlighter
                            if (latestTool.isGeometricShape || (latestTool == MobileCanvasTool.HIGHLIGHTER && latestHlStraight)) {
                                v.requestUnbufferedDispatch(event)
                                gestureMode = "shape"
                                shapeStartWorld = worldPt
                                shapeWireId = "st-${UUID.randomUUID().toString().take(8)}"
                                val p0 = listOf(round(worldPt.first * 10) / 10.0, round(worldPt.second * 10) / 10.0, 0.7)
                                val isHl = latestTool == MobileCanvasTool.HIGHLIGHTER
                                previewShapeStroke = CanvasStroke(
                                    id = shapeWireId,
                                    tool = if (isHl) "highlighter" else latestTool.wireName,
                                    color = latestColor,
                                    size = latestSize.toDouble(),
                                    opacity = if (isHl) (if (latestIsDarkSurface) 0.42 else 0.34) else null,
                                    author = "user",
                                    layer = "ink",
                                    points = listOf(p0, p0),
                                    brush = if (!isHl && latestShapeDashed) "dashed" else null,
                                    straight = true,
                                )
                                return@setOnTouchListener true
                            }

                            // 8. Hardware Front-Buffer Wet Ink (`InProgressStrokesView`)
                            v.requestUnbufferedDispatch(event)
                            gestureMode = "wet_ink"
                            val wireId = "st-${UUID.randomUUID().toString().take(8)}"
                            val isHl = latestTool == MobileCanvasTool.HIGHLIGHTER
                            val effBrushId = if (isHl) null else latestBrush
                            val effOpacity = if (isHl) (if (latestIsDarkSurface) 0.42 else 0.34) else null
                            val isRaw = latestRawInput
                            val brush = InkInterop.createInkBrush(
                                tool = latestTool.wireName,
                                brushId = effBrushId,
                                colorHex = latestColor,
                                size = latestSize,
                                opacity = effOpacity?.toFloat() ?: 1f,
                                defaultInk = latestDefaultInk,
                                rawInput = isRaw,
                            )

                            val speedScale = (vp.zoom / density).toDouble().coerceAtLeast(0.05)
                            val stab = if (isRaw) null else CanvasStrokeEngine.OneEuroStabilizer.forPreset(latestStabilize, speedScale)
                            stab?.start(worldPt.first, worldPt.second, 0.0)
                            val kinPred = CanvasStrokeEngine.KinematicPredictor().also {
                                it.reset(worldPt.first, worldPt.second, 0.0)
                            }
                            val inputType = if (isStylus) InputToolType.STYLUS else InputToolType.TOUCH
                            val xdpi = ctx.resources.displayMetrics.xdpi.takeIf { it > 40f } ?: (160f * density)
                            val unitCm = (2.54f / xdpi) * vp.zoom.coerceAtLeast(0.1f)
                            val useCustomBatch = stab != null
                            val rawP = if (event.pressure > 0f) {
                                val p = event.pressure.coerceIn(0.02f, 1f)
                                bridge?.prefs?.applyPressureCurve(p) ?: p
                            } else {
                                0.5f
                            }
                            if (activePointerIsStylus && bridge != null &&
                                bridge.prefs.hapticsEnabled.value && bridge.prefs.writingFrictionHaptics.value
                            ) {
                                bridge.haptics.startWritingContinuous(
                                    tool = latestTool.wireName,
                                    brushId = effBrushId,
                                    level = bridge.prefs.hapticLevel.value,
                                    withSound = bridge.prefs.writingFrictionSound.value,
                                )
                            }

                            val strokeId = if (useCustomBatch) {
                                val firstInput = StrokeInput.create(
                                    x = worldPt.first.toFloat(),
                                    y = worldPt.second.toFloat(),
                                    elapsedTimeMillis = 0L,
                                    toolType = inputType,
                                    strokeUnitLengthCm = unitCm,
                                    pressure = if (isStylus && effBrushId != "fineliner" && effBrushId != "dashed") rawP else StrokeInput.NO_PRESSURE,
                                )
                                inkView.startStroke(firstInput, brush, vp.toWorldToScreenMatrix())
                            } else {
                                inkView.startStroke(
                                    event = event,
                                    pointerId = activePointerId,
                                    brush = brush,
                                    motionEventToWorldTransform = vp.toScreenToWorldMatrix(),
                                    strokeToWorldTransform = Matrix(),
                                )
                            }

                            activeStrokeId = strokeId
                            val meta = ActiveWetMeta(
                                wireId = wireId,
                                tool = latestTool,
                                brushId = effBrushId,
                                colorHex = latestColor,
                                size = latestSize,
                                opacity = effOpacity,
                                drawZoom = vp.zoom,
                                rawMode = isRaw,
                                customInputDriven = useCustomBatch,
                                inputToolType = inputType,
                                strokeUnitCm = unitCm,
                                startTimeMs = event.eventTime,
                                stabilizer = stab,
                                predictor = kinPred,
                                lastSubmittedElapsedMs = 0L,
                                lastSubmittedX = worldPt.first.toFloat(),
                                lastSubmittedY = worldPt.second.toFloat(),
                            )
                            meta.rawWorldPts.add(listOf(worldPt.first, worldPt.second, rawP.toDouble()))
                            meta.holdAnchorX = worldPt.first
                            meta.holdAnchorY = worldPt.second
                            wetMetaMap[strokeId] = meta
                            true
                        }

                        MotionEvent.ACTION_POINTER_DOWN -> {
                            maxPointerCountSeen = max(maxPointerCountSeen, event.pointerCount)
                            cancelFingerLongPress()
                            // Active stylus stroke / erase / shape / laser MUST ignore incidental palm or second-finger touches!
                            if (activePointerIsStylus && gestureMode != "pan_1f" && gestureMode != "pinch_2f") {
                                return@setOnTouchListener true
                            }
                            cancelHoldTimer()

                            if (event.pointerCount >= 2 && gestureMode != "pinch_2f") {
                                val elapsed = event.eventTime - downTimeMs
                                val isEarlyMultiTouch = elapsed <= 110L || maxFingerTravelPx <= 12f * density
                                if (gestureMode == "wet_ink" && activeStrokeId != null && isEarlyMultiTouch) {
                                    val sid = activeStrokeId!!
                                    wetMetaMap[sid]?.cancelled = true
                                    wetMetaMap.remove(sid)
                                    if (latestStabilize != CanvasStrokeEngine.StabilizePreset.OFF) {
                                        runCatching { inkView.cancelStroke(sid) }
                                    } else {
                                        runCatching { inkView.cancelStroke(sid, event) }
                                    }
                                    activeStrokeId = null
                                } else if (gestureMode != "wet_ink" && gestureMode != "pan_1f" && isEarlyMultiTouch) {
                                    previewShapeStroke = null
                                    activeLaserPoints = emptyList()
                                    activeLassoPath = emptyList()
                                    activeMarqueeBox = null
                                    selectionDragOffset = 0.0 to 0.0
                                    selectionResizePreview = null
                                    eraserCursorWorld = null
                                    activeEraserTrail = emptyList()
                                    liveAreaEraserStrokes = null
                                    liveStrokeErasedIds = emptySet()
                                    liveVisibleStrokesRef.set(null)
                                    eraseDrawVersion++
                                    erasedIdsInGesture.clear()
                                    areaOriginalRemoved.clear()
                                    latestStylusBridge?.haptics?.stopContinuous()
                                }
                                if (gestureMode == "pan_1f" || activeStrokeId == null) {
                                    gestureMode = "pinch_2f"
                                    val (cx, cy, sp) = centroidAndSpan(event)
                                    prevCentroidX = cx
                                    prevCentroidY = cy
                                    prevSpan = sp
                                }
                            }
                            true
                        }

                        MotionEvent.ACTION_MOVE -> {
                            for (i in 0 until event.pointerCount) {
                                if (activePointerIsStylus && event.getPointerId(i) != activePointerId) continue
                                maxFingerTravelPx = max(maxFingerTravelPx, hypot(event.getX(i) - downScreenX, event.getY(i) - downScreenY))
                            }
                            if (maxFingerTravelPx > 9f * density) {
                                cancelFingerLongPress()
                            }

                            when (gestureMode) {
                                "pinch_2f" -> {
                                    if (event.pointerCount >= 2) {
                                        val (cx, cy, sp) = centroidAndSpan(event)
                                        val scaleDelta = if (prevSpan > 12f && sp > 12f) sp / prevSpan else 1f
                                        val newZoom = (vp.zoom * scaleDelta).coerceIn(0.2f, 4.5f)
                                        val worldUnderPrevX = (prevCentroidX - vp.panX) / vp.zoom
                                        val worldUnderPrevY = (prevCentroidY - vp.panY) / vp.zoom
                                        val newPanX = cx - worldUnderPrevX * newZoom
                                        val newPanY = cy - worldUnderPrevY * newZoom
                                        latestOnViewport(CanvasViewport(panX = newPanX, panY = newPanY, zoom = newZoom))
                                        prevCentroidX = cx
                                        prevCentroidY = cy
                                        prevSpan = sp
                                    }
                                }
                                "pan_1f" -> {
                                    val idx = event.findPointerIndex(activePointerId).takeIf { it >= 0 } ?: 0
                                    val dx = event.getX(idx) - lastPanX
                                    val dy = event.getY(idx) - lastPanY
                                    lastPanX = event.getX(idx)
                                    lastPanY = event.getY(idx)
                                    latestOnViewport(vp.copy(panX = vp.panX + dx, panY = vp.panY + dy))
                                }
                                "sel_drag" -> {
                                    val idx = event.findPointerIndex(activePointerId).takeIf { it >= 0 } ?: 0
                                    val cw = vp.screenToWorld(event.getX(idx), event.getY(idx))
                                    if (maxFingerTravelPx > 4f * density) {
                                        selectionDragOffset = (cw.first - dragStartWorld.first) to (cw.second - dragStartWorld.second)
                                    }
                                }
                                "sel_resize" -> {
                                    val orig = resizeStartBounds
                                    if (orig != null && resizeCorner >= 0) {
                                        val idx = event.findPointerIndex(activePointerId).takeIf { it >= 0 } ?: 0
                                        val cw = vp.screenToWorld(event.getX(idx), event.getY(idx))
                                        selectionResizePreview = computeResizedBounds(orig, resizeCorner, cw.first, cw.second, resizeLockAspect)
                                    }
                                }
                                "marquee" -> {
                                    val idx = event.findPointerIndex(activePointerId).takeIf { it >= 0 } ?: 0
                                    val cw = vp.screenToWorld(event.getX(idx), event.getY(idx))
                                    activeMarqueeBox = CanvasStrokeBBox(
                                        min(dragStartWorld.first, cw.first),
                                        min(dragStartWorld.second, cw.second),
                                        max(dragStartWorld.first, cw.first),
                                        max(dragStartWorld.second, cw.second),
                                    )
                                }
                                "eraser" -> {
                                    val idx = event.findPointerIndex(activePointerId).takeIf { it >= 0 } ?: 0
                                    for (h in 0 until event.historySize) {
                                        val hw = vp.screenToWorld(event.getHistoricalX(idx, h), event.getHistoricalY(idx, h))
                                        eraseAtWorld(hw.first, hw.second)
                                    }
                                    val cw = vp.screenToWorld(event.getX(idx), event.getY(idx))
                                    eraseAtWorld(cw.first, cw.second)
                                }
                                "lasso" -> {
                                    val idx = event.findPointerIndex(activePointerId).takeIf { it >= 0 } ?: 0
                                    val cw = vp.screenToWorld(event.getX(idx), event.getY(idx))
                                    val last = activeLassoPath.lastOrNull()
                                    if (last == null || hypot(cw.first - last.first, cw.second - last.second) >= 3.0 / vp.zoom) {
                                        activeLassoPath = activeLassoPath + cw
                                    }
                                }
                                "laser" -> {
                                    val idx = event.findPointerIndex(activePointerId).takeIf { it >= 0 } ?: 0
                                    val pts = ArrayList<List<Double>>(activeLaserPoints)
                                    for (h in 0 until event.historySize) {
                                        val hw = vp.screenToWorld(event.getHistoricalX(idx, h), event.getHistoricalY(idx, h))
                                        pts.add(listOf(round(hw.first * 10) / 10.0, round(hw.second * 10) / 10.0, 0.7))
                                    }
                                    val cw = vp.screenToWorld(event.getX(idx), event.getY(idx))
                                    pts.add(listOf(round(cw.first * 10) / 10.0, round(cw.second * 10) / 10.0, 0.7))
                                    activeLaserPoints = if (pts.size > 46) pts.takeLast(46) else pts

                                    val nowMs = System.currentTimeMillis()
                                    val interval = latestEphemInterval
                                    if (latestPeerCount >= 2 && interval > 0L && nowMs - lastEphemeralAt >= interval) {
                                        lastEphemeralAt = nowMs
                                        latestOnEphemeral(
                                            CanvasEphemeralFrame(
                                                boardId = latestBoard.id,
                                                actorId = "mobile",
                                                strokeId = laserWireId,
                                                tool = "pen",
                                                color = "#E11D48",
                                                size = 4.2,
                                                author = "user",
                                                layer = "ink",
                                                points = activeLaserPoints,
                                                at = nowMs,
                                                brush = "laser",
                                            ),
                                        )
                                    }
                                }
                                "shape" -> {
                                    val idx = event.findPointerIndex(activePointerId).takeIf { it >= 0 } ?: 0
                                    val cw = vp.screenToWorld(event.getX(idx), event.getY(idx))
                                    val p0 = listOf(round(shapeStartWorld.first * 10) / 10.0, round(shapeStartWorld.second * 10) / 10.0, 0.7)
                                    val curPreview = previewShapeStroke
                                    val snappedEnd = if (curPreview?.tool == "line" || curPreview?.tool == "arrow" || curPreview?.tool == "highlighter") {
                                        CanvasShapeRecognizer.snapAxisAligned(
                                            CanvasShapeRecognizer.Pt(p0[0], p0[1]),
                                            CanvasShapeRecognizer.Pt(cw.first, cw.second),
                                        )
                                    } else {
                                        CanvasShapeRecognizer.Pt(round(cw.first * 10) / 10.0, round(cw.second * 10) / 10.0)
                                    }
                                    previewShapeStroke = curPreview?.copy(
                                        points = listOf(p0, listOf(snappedEnd.x, snappedEnd.y, 0.7)),
                                    )
                                }
                                "wet_ink" -> {
                                    val sid = activeStrokeId
                                    val idx = event.findPointerIndex(activePointerId)
                                    if (sid != null && idx >= 0) {
                                        val meta = wetMetaMap[sid]
                                        if (meta != null && meta.snappedStroke != null) {
                                            val snapped = meta.snappedStroke!!
                                            if ((snapped.tool != "pen" || snapped.points.size == 2) && snapped.points.size == 2) {
                                                val cw = vp.screenToWorld(event.getX(idx), event.getY(idx))
                                                val startPt = snapped.points.first()
                                                val endPt = if (snapped.tool == "line" || snapped.tool == "arrow" || snapped.tool == "highlighter") {
                                                    CanvasShapeRecognizer.snapAxisAligned(
                                                        CanvasShapeRecognizer.Pt(startPt[0], startPt[1]),
                                                        CanvasShapeRecognizer.Pt(cw.first, cw.second),
                                                    )
                                                } else {
                                                    CanvasShapeRecognizer.Pt(round(cw.first * 10) / 10.0, round(cw.second * 10) / 10.0)
                                                }
                                                val updated = snapped.copy(points = listOf(startPt, listOf(endPt.x, endPt.y, 0.7)))
                                                meta.snappedStroke = updated
                                                previewShapeStroke = updated
                                            }
                                        } else if (meta != null) {
                                            val predictedEv = if (meta.rawMode) null else predictor.predict()
                                            try {
                                                if (!meta.customInputDriven) {
                                                    inkView.addToStroke(event, activePointerId, sid, predictedEv)
                                                    for (h in 0 until event.historySize) {
                                                        val hw = vp.screenToWorld(event.getHistoricalX(idx, h), event.getHistoricalY(idx, h))
                                                        val hp = event.getHistoricalPressure(idx, h).let { if (it > 0f) it.toDouble().coerceIn(0.02, 1.0) else 0.5 }
                                                        meta.rawWorldPts.add(listOf(hw.first, hw.second, hp))
                                                    }
                                                    val cw = vp.screenToWorld(event.getX(idx), event.getY(idx))
                                                    val cp = event.getPressure(idx).let { if (it > 0f) it.toDouble().coerceIn(0.02, 1.0) else 0.5 }
                                                    meta.rawWorldPts.add(listOf(cw.first, cw.second, cp))
                                                } else {
                                                    val stab = meta.stabilizer!!
                                                    val realBatch = MutableStrokeInputBatch()
                                                    val sendsPressure = meta.inputToolType == InputToolType.STYLUS &&
                                                        meta.brushId != "fineliner" && meta.brushId != "dashed"

                                                    fun appendStabilized(sxScreen: Float, syScreen: Float, rawP: Float, evTime: Long): Pair<Double, Double> {
                                                        val (wx, wy) = vp.screenToWorld(sxScreen, syScreen)
                                                        val elapsed = max(meta.lastSubmittedElapsedMs + 1L, evTime - meta.startTimeMs)
                                                        meta.predictor.record(wx, wy, elapsed.toDouble())
                                                        val st = stab.step(wx, wy, elapsed.toDouble())
                                                        var fx = st.x.toFloat()
                                                        val fy = st.y.toFloat()
                                                        if (fx == meta.lastSubmittedX && fy == meta.lastSubmittedY) fx += 0.04f
                                                        val curvedP = if (rawP > 0f) {
                                                            val p = rawP.coerceIn(0.02f, 1f)
                                                            latestStylusBridge?.prefs?.applyPressureCurve(p) ?: p
                                                        } else {
                                                            0f
                                                        }
                                                        val pVal = if (sendsPressure && curvedP > 0f) curvedP else StrokeInput.NO_PRESSURE
                                                        runCatching {
                                                            realBatch.add(
                                                                type = meta.inputToolType,
                                                                x = fx,
                                                                y = fy,
                                                                elapsedTimeMillis = elapsed,
                                                                strokeUnitLengthCm = meta.strokeUnitCm,
                                                                pressure = pVal,
                                                                tiltRadians = StrokeInput.NO_TILT,
                                                                orientationRadians = StrokeInput.NO_ORIENTATION,
                                                            )
                                                            meta.lastSubmittedElapsedMs = elapsed
                                                            meta.lastSubmittedX = fx
                                                            meta.lastSubmittedY = fy
                                                        }
                                                        val pRec = if (rawP > 0f) rawP.toDouble().coerceIn(0.02, 1.0) else 0.5
                                                        meta.rawWorldPts.add(listOf(st.x, st.y, pRec))
                                                        return wx to wy
                                                    }

                                                    for (h in 0 until event.historySize) {
                                                        appendStabilized(
                                                            event.getHistoricalX(idx, h),
                                                            event.getHistoricalY(idx, h),
                                                            event.getHistoricalPressure(idx, h),
                                                            event.getHistoricalEventTime(h),
                                                        )
                                                    }
                                                    val curRawP = event.getPressure(idx)
                                                    val (lastNibX, lastNibY) = appendStabilized(
                                                        event.getX(idx),
                                                        event.getY(idx),
                                                        curRawP,
                                                        event.eventTime,
                                                    )

                                                    val predBatch = MutableStrokeInputBatch()
                                                    var predT = meta.lastSubmittedElapsedMs
                                                    var predPrevX = meta.lastSubmittedX
                                                    var predPrevY = meta.lastSubmittedY
                                                    val bridgePts = meta.predictor.predictBridge(
                                                        steadyX = stab.x,
                                                        steadyY = stab.y,
                                                        nibX = lastNibX,
                                                        nibY = lastNibY,
                                                        pressure = if (curRawP > 0f) curRawP.toDouble().coerceIn(0.05, 1.0) else 0.5,
                                                        baseTimeMs = meta.lastSubmittedElapsedMs.toDouble(),
                                                        tipTimeMs = stab.tipTimeMs,
                                                        horizonMs = if (predictedEv != null) 0.0 else 11.0,
                                                        maxLookaheadWorld = (16f / vp.zoom.coerceAtLeast(0.3f)).toDouble(),
                                                    )
                                                    for (bp in bridgePts) {
                                                        predT = max(predT + 1L, bp.tMs.toLong())
                                                        var px = bp.x.toFloat()
                                                        val py = bp.y.toFloat()
                                                        if (px == predPrevX && py == predPrevY) px += 0.04f
                                                        runCatching {
                                                            predBatch.add(
                                                                type = meta.inputToolType,
                                                                x = px,
                                                                y = py,
                                                                elapsedTimeMillis = predT,
                                                                strokeUnitLengthCm = meta.strokeUnitCm,
                                                                pressure = if (sendsPressure) bp.pressure.toFloat() else StrokeInput.NO_PRESSURE,
                                                                tiltRadians = StrokeInput.NO_TILT,
                                                                orientationRadians = StrokeInput.NO_ORIENTATION,
                                                            )
                                                            predPrevX = px
                                                            predPrevY = py
                                                        }
                                                    }
                                                    if (predictedEv != null) {
                                                        val pidx = predictedEv.findPointerIndex(activePointerId)
                                                        if (pidx >= 0) {
                                                            val (pwx, pwy) = vp.screenToWorld(predictedEv.getX(pidx), predictedEv.getY(pidx))
                                                            val maxLook = (20f / vp.zoom.coerceAtLeast(0.3f)).toDouble()
                                                            if (hypot(pwx - lastNibX, pwy - lastNibY) <= maxLook) {
                                                                predT = max(predT + 1L, predictedEv.eventTime - meta.startTimeMs)
                                                                var px = pwx.toFloat()
                                                                val py = pwy.toFloat()
                                                                if (px == predPrevX && py == predPrevY) px += 0.04f
                                                                runCatching {
                                                                    predBatch.add(
                                                                        type = meta.inputToolType,
                                                                        x = px,
                                                                        y = py,
                                                                        elapsedTimeMillis = predT,
                                                                        strokeUnitLengthCm = meta.strokeUnitCm,
                                                                        pressure = if (sendsPressure && curRawP > 0f) (curRawP * 0.85f).coerceIn(0.05f, 1f) else StrokeInput.NO_PRESSURE,
                                                                        tiltRadians = StrokeInput.NO_TILT,
                                                                        orientationRadians = StrokeInput.NO_ORIENTATION,
                                                                    )
                                                                }
                                                            }
                                                        }
                                                    }
                                                    if (!realBatch.isEmpty()) {
                                                        inkView.addToStroke(realBatch, sid, predBatch)
                                                    }
                                                }
                                            } finally {
                                                predictedEv?.recycle()
                                            }

                                            val cw = vp.screenToWorld(event.getX(idx), event.getY(idx))
                                            if (!meta.rawMode &&
                                                latestHoldShapeSnap &&
                                                (meta.tool == MobileCanvasTool.PEN || meta.tool == MobileCanvasTool.HIGHLIGHTER) &&
                                                meta.rawWorldPts.size >= 8
                                            ) {
                                                val holdTolWorld = (5f * density) / vp.zoom.coerceAtLeast(0.2f)
                                                if (meta.holdAnchorX.isNaN() ||
                                                    hypot(cw.first - meta.holdAnchorX, cw.second - meta.holdAnchorY) > holdTolWorld
                                                ) {
                                                    meta.holdAnchorX = cw.first
                                                    meta.holdAnchorY = cw.second
                                                    cancelHoldTimer()
                                                    val runnable = Runnable {
                                                        val curMeta = wetMetaMap[sid] ?: return@Runnable
                                                        if (curMeta.snappedStroke != null || curMeta.cancelled) return@Runnable
                                                        val recognized = CanvasShapeRecognizer.recognize(curMeta.rawWorldPts) ?: return@Runnable
                                                        val snappedWire = CanvasShapeRecognizer.toCanvasStroke(
                                                            id = curMeta.wireId,
                                                            tool = curMeta.tool.wireName,
                                                            brush = curMeta.brushId,
                                                            color = curMeta.colorHex,
                                                            size = curMeta.size.toDouble(),
                                                            opacity = curMeta.opacity,
                                                            shape = recognized,
                                                        )
                                                        curMeta.snappedStroke = snappedWire
                                                        previewShapeStroke = snappedWire
                                                        runCatching { inkView.cancelStroke(sid) }
                                                        val b = latestStylusBridge
                                                        if (b != null && b.prefs.hapticsEnabled.value) {
                                                            b.haptics.stopContinuous()
                                                            b.haptics.pulseImpact(6 /* RECOGNITION_FINISH */, b.prefs.hapticLevel.value, 1, v)
                                                        } else {
                                                            v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
                                                        }
                                                    }
                                                    holdSnapRunnable = runnable
                                                    mainHandler.postDelayed(runnable, 280L)
                                                }
                                            }

                                            val nowMs = System.currentTimeMillis()
                                            val interval = latestEphemInterval
                                            if (latestPeerCount >= 2 && interval > 0L && nowMs - lastEphemeralAt >= interval) {
                                                lastEphemeralAt = nowMs
                                                latestOnEphemeral(
                                                    CanvasEphemeralFrame(
                                                        boardId = latestBoard.id,
                                                        actorId = "mobile",
                                                        strokeId = meta.wireId,
                                                        tool = meta.tool.wireName,
                                                        color = meta.colorHex,
                                                        size = meta.size.toDouble(),
                                                        opacity = meta.opacity,
                                                        author = "user",
                                                        layer = "ink",
                                                        points = CanvasBoardReducer.compactPoints(meta.rawWorldPts).takeLast(192),
                                                        at = nowMs,
                                                        brush = meta.brushId,
                                                    ),
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                            true
                        }

                        MotionEvent.ACTION_POINTER_UP -> {
                            if (gestureMode == "pinch_2f" && event.pointerCount <= 2) {
                                val remainingIdx = if (event.actionIndex == 0) 1 else 0
                                if (remainingIdx < event.pointerCount) {
                                    activePointerId = event.getPointerId(remainingIdx)
                                    lastPanX = event.getX(remainingIdx)
                                    lastPanY = event.getY(remainingIdx)
                                }
                            }
                            true
                        }

                        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                            cancelHoldTimer()
                            cancelFingerLongPress()
                            val canceled = action == MotionEvent.ACTION_CANCEL
                            val durationMs = event.eventTime - downTimeMs
                            val isQuickSingleTap = !canceled && maxPointerCountSeen == 1 &&
                                durationMs <= 250L && maxFingerTravelPx <= 12f * density

                            if (isQuickSingleTap && gestureMode == "pan_1f" && panDownDismissSelection) {
                                latestOnSelection(null)
                            }
                            panDownDismissSelection = false

                            if (!canceled && latestTwoFingerUndo && gestureMode == "pinch_2f" && durationMs <= 240L && maxFingerTravelPx <= 16f * density) {
                                if (maxPointerCountSeen == 2) {
                                    v.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                                    latestOnUndo()
                                } else if (maxPointerCountSeen >= 3) {
                                    v.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                                    latestOnRedo()
                                }
                            }

                            // Double-tap on a card / page in SELECT or HAND mode -> edit note / inspect card / zoom-to-fit image or page!
                            if (isQuickSingleTap && (gestureMode == "sel_drag" || gestureMode == "pan_1f" || gestureMode == "marquee")) {
                                val sinceLastTap = event.eventTime - lastSingleTapAtMs
                                val tapDist = hypot(event.x - lastSingleTapX, event.y - lastSingleTapY)
                                if (sinceLastTap in 40L..320L && tapDist <= 28f * density) {
                                    lastSingleTapAtMs = 0L
                                    val wPt = vp.screenToWorld(event.x, event.y)
                                    val hit = CanvasBoardReducer.hitTestPoint(latestBoard, wPt.first, wPt.second, 14.0 / vp.zoom, latestShowGradingLayer)
                                    val node = hit?.singleNodeId?.let { nid -> latestBoard.nodes.firstOrNull { it.id == nid } }
                                    val page = hit?.singlePageId?.let { pid -> latestBoard.pages?.firstOrNull { it.id == pid } }
                                    if (node != null) {
                                        if (node.type == "image" && hit.bounds != null) {
                                            latestOnFitBox(hit.bounds!!)
                                        } else {
                                            latestOnInspectNode(node)
                                        }
                                    } else if (page != null && hit.bounds != null) {
                                        latestOnFitBox(hit.bounds!!)
                                    }
                                } else {
                                    lastSingleTapAtMs = event.eventTime
                                    lastSingleTapX = event.x
                                    lastSingleTapY = event.y
                                }
                            }

                            when (gestureMode) {
                                "wet_ink" -> {
                                    val sid = activeStrokeId
                                    activeStrokeId = null
                                    if (sid != null) {
                                        val meta = wetMetaMap[sid]
                                        if (canceled) {
                                            wetMetaMap.remove(sid)
                                            previewShapeStroke = null
                                            if (meta?.customInputDriven == true) {
                                                runCatching { inkView.cancelStroke(sid) }
                                            } else {
                                                runCatching { inkView.cancelStroke(sid, event) }
                                            }
                                        } else if (meta?.snappedStroke != null) {
                                            val snapped = meta.snappedStroke!!
                                            wetMetaMap.remove(sid)
                                            previewShapeStroke = null
                                            latestOnCommit(snapped.copy(bbox = CanvasBoardReducer.computeStrokeBounds(snapped)), false, 1.0)
                                        } else if (meta?.customInputDriven == true) {
                                            val idx = event.findPointerIndex(activePointerId).coerceAtLeast(0)
                                            val (endWx, endWy) = vp.screenToWorld(event.getX(idx), event.getY(idx))
                                            val finalT = max(meta.lastSubmittedElapsedMs + 1L, event.eventTime - meta.startTimeMs)
                                            val stEnd = meta.stabilizer?.step(endWx, endWy, finalT.toDouble())
                                            var fx = (stEnd?.x ?: endWx).toFloat()
                                            val fy = (stEnd?.y ?: endWy).toFloat()
                                            if (fx == meta.lastSubmittedX && fy == meta.lastSubmittedY) fx += 0.04f
                                            val sendsPressure = meta.inputToolType == InputToolType.STYLUS &&
                                                meta.brushId != "fineliner" && meta.brushId != "dashed"
                                            val rawP = event.getPressure(idx)
                                            val finalInput = StrokeInput.create(
                                                x = fx,
                                                y = fy,
                                                elapsedTimeMillis = finalT,
                                                toolType = meta.inputToolType,
                                                strokeUnitLengthCm = meta.strokeUnitCm,
                                                pressure = if (sendsPressure && rawP > 0f) rawP.coerceIn(0.02f, 1f) else StrokeInput.NO_PRESSURE,
                                            )
                                            meta.rawWorldPts.add(listOf(fx.toDouble(), fy.toDouble(), if (rawP > 0f) rawP.toDouble() else 0.5))
                                            runCatching { inkView.finishStroke(finalInput, sid) }
                                        } else {
                                            runCatching { inkView.finishStroke(event, activePointerId, sid) }
                                        }
                                        if (latestPeerCount >= 2 && meta != null) {
                                            latestOnEphemeral(
                                                CanvasEphemeralFrame(
                                                    boardId = latestBoard.id,
                                                    actorId = "mobile",
                                                    strokeId = meta.wireId,
                                                    tool = meta.tool.wireName,
                                                    color = meta.colorHex,
                                                    size = meta.size.toDouble(),
                                                    points = emptyList(),
                                                    ended = true,
                                                    at = System.currentTimeMillis(),
                                                    brush = meta.brushId,
                                                ),
                                            )
                                        }
                                    }
                                }
                                "laser" -> {
                                    val trail = activeLaserPoints
                                    activeLaserPoints = emptyList()
                                    if (!canceled && trail.size >= 2) {
                                        val now = System.currentTimeMillis()
                                        laserClockMs = now
                                        fadingLasers.add(FadingLaserTrail(trail, 4.2, now))
                                    }
                                    if (latestPeerCount >= 2 && laserWireId.isNotEmpty()) {
                                        latestOnEphemeral(
                                            CanvasEphemeralFrame(
                                                boardId = latestBoard.id,
                                                actorId = "mobile",
                                                strokeId = laserWireId,
                                                tool = "pen",
                                                color = "#E11D48",
                                                size = 4.2,
                                                points = emptyList(),
                                                ended = true,
                                                at = System.currentTimeMillis(),
                                                brush = "laser",
                                            ),
                                        )
                                    }
                                }
                                "shape" -> {
                                    val committed = previewShapeStroke
                                    previewShapeStroke = null
                                    if (!canceled && committed != null && committed.points.size >= 2) {
                                        val a = committed.points.first()
                                        val b = committed.points.last()
                                        if (hypot(b[0] - a[0], b[1] - a[1]) >= 4.0) {
                                            latestOnCommit(committed.copy(bbox = CanvasBoardReducer.computeStrokeBounds(committed)), false, 1.0)
                                        }
                                    }
                                }
                                "eraser" -> {
                                    eraserCursorWorld = null
                                    activeEraserTrail = emptyList()
                                    prevEraseWorld = null
                                    val liveStrokes = liveAreaEraserStrokes
                                    liveAreaEraserStrokes = null
                                    liveStrokeErasedIds = emptySet()
                                    liveVisibleStrokesRef.set(null)
                                    eraseDrawVersion++
                                    if (!canceled && latestEraserMode == "area" && liveStrokes != null && areaOriginalRemoved.isNotEmpty()) {
                                        val origIds = latestBoard.strokes.map { it.id }.toSet()
                                        val survivingFragments = liveStrokes.filter { it.id !in origIds }
                                        latestOnPartialErase(survivingFragments, areaOriginalRemoved.values.toList())
                                    } else if (!canceled && latestEraserMode != "area" && erasedIdsInGesture.isNotEmpty()) {
                                        latestOnErase(HashSet(erasedIdsInGesture))
                                    }
                                    erasedIdsInGesture.clear()
                                    areaOriginalRemoved.clear()
                                }
                                "lasso" -> {
                                    val loop = activeLassoPath
                                    activeLassoPath = emptyList()
                                    if (!canceled && loop.size >= 4) {
                                        val hit = CanvasBoardReducer.hitTestLasso(
                                            strokes = latestBoard.strokes,
                                            nodes = latestBoard.nodes,
                                            polygon = loop,
                                            includeAiLayer = latestShowGradingLayer,
                                            pages = latestBoard.pages.orEmpty(),
                                        )
                                        latestOnSelection(hit.takeIf { it.bounds != null })
                                    }
                                }
                                "marquee" -> {
                                    val mb = activeMarqueeBox
                                    activeMarqueeBox = null
                                    if (!canceled && mb != null) {
                                        val hit = CanvasBoardReducer.hitTestMarquee(
                                            board = latestBoard,
                                            x0 = mb.minX,
                                            y0 = mb.minY,
                                            x1 = mb.maxX,
                                            y1 = mb.maxY,
                                            includeAiLayer = latestShowGradingLayer,
                                        )
                                        latestOnSelection(hit.takeIf { it.bounds != null })
                                    }
                                }
                                "sel_drag" -> {
                                    val (dx, dy) = selectionDragOffset
                                    selectionDragOffset = 0.0 to 0.0
                                    val sel = latestSelection
                                    if (!canceled && sel != null && sel.hasObjects && (abs(dx) >= 1.0 || abs(dy) >= 1.0)) {
                                        sel.strokeIds.forEach { localPinnedInkMeshes.remove(it) }
                                        val diff = CanvasBoardReducer.translateSelection(latestBoard, sel, dx, dy)
                                        if (diff.changed) {
                                            latestOnTransform(diff)
                                            latestOnSelection(sel.copy(bounds = diff.nextBounds))
                                        }
                                    }
                                }
                                "sel_resize" -> {
                                    val orig = resizeStartBounds
                                    val target = selectionResizePreview
                                    resizeStartBounds = null
                                    selectionResizePreview = null
                                    resizeCorner = -1
                                    val sel = latestSelection
                                    if (!canceled && sel != null && orig != null && target != null && sel.hasObjects) {
                                        sel.strokeIds.forEach { localPinnedInkMeshes.remove(it) }
                                        val diff = CanvasBoardReducer.scaleSelection(latestBoard, sel, orig, target)
                                        if (diff.changed) {
                                            latestOnTransform(diff)
                                            latestOnSelection(sel.copy(bounds = diff.nextBounds))
                                        }
                                    }
                                }
                            }

                            latestStylusBridge?.haptics?.stopContinuous()
                            latestOnActiveGesture(false)
                            gestureMode = "none"
                            activePointerId = MotionEvent.INVALID_POINTER_ID
                            activePointerIsStylus = false
                            true
                        }

                        else -> false
                    }
                }
                inkView
            },
        )

        DisposableEffect(Unit) {
            onDispose {
                val view = inkViewRef
                val listener = view?.tag as? InProgressStrokesFinishedListener
                if (view != null && listener != null) {
                    runCatching { view.removeFinishedStrokesListener(listener) }
                }
            }
        }

        // ── Layer 3: Isolated PDF Page Header Bar Overlay (only composes when pages exist) ──
        if (!board.pages.isNullOrEmpty()) {
            PageHeadersOverlay(
                pages = board.pages!!,
                viewportState = viewportState,
                selection = selection,
                selectionDragOffset = selectionDragOffset,
                stageSize = stageSize,
                density = density,
                onSelectPage = { page, pageBox ->
                    onSelectionChange(
                        CanvasBoardReducer.LassoSelection(
                            strokeIds = emptySet(),
                            nodeIds = emptySet(),
                            pageIds = setOf(page.id),
                            bounds = pageBox,
                        ),
                    )
                },
                onSubmitPage = { page, pageBox -> onSubmitRegionToAi(pageBox, page, emptyList(), "sheet") },
            )
        }

        // ── Layer 4: Isolated Contextual Floating Action Bar Overlay (only composes when selection != null) ──
        val activeSel = selection
        if (activeSel != null && selectionResizePreview == null &&
            abs(selectionDragOffset.first) < 2.0 && abs(selectionDragOffset.second) < 2.0
        ) {
            SelectionActionBarOverlay(
                board = board,
                activeSel = activeSel,
                selectionDragOffset = selectionDragOffset,
                viewportState = viewportState,
                stageSize = stageSize,
                density = density,
                canWrite = canWrite,
                onSubmitRegionToAi = onSubmitRegionToAi,
                onInspectOrEditNode = onInspectOrEditNode,
                onDuplicateSelection = onDuplicateSelection,
                onDeleteSelection = onDeleteSelection,
            )
        }
    }
}

@Composable
private fun PageHeadersOverlay(
    pages: List<CanvasPageFrame>,
    viewportState: State<CanvasViewport>,
    selection: CanvasBoardReducer.LassoSelection?,
    selectionDragOffset: Pair<Double, Double>,
    stageSize: IntSize,
    density: Float,
    onSelectPage: (CanvasPageFrame, CanvasStrokeBBox) -> Unit,
    onSubmitPage: (CanvasPageFrame, CanvasStrokeBBox) -> Unit,
) {
    val viewport = viewportState.value
    pages.forEach { page ->
        val isPageSelected = selection?.pageIds?.contains(page.id) == true
        val dx = if (isPageSelected) selectionDragOffset.first else 0.0
        val dy = if (isPageSelected) selectionDragOffset.second else 0.0
        val topLeft = viewport.worldToScreen(page.x.toDouble() + dx, page.y.toDouble() + dy)
        val pillX = topLeft.x.roundToInt()
        val pillY = (topLeft.y - 30f * density).roundToInt()
        if (pillY > -36 && pillY < stageSize.height - 96 && pillX < stageSize.width - 40) {
            Row(
                modifier = Modifier
                    .offset { IntOffset(pillX.coerceAtLeast(8), pillY.coerceAtLeast(8)) }
                    .clip(RoundedCornerShape(8.dp))
                    .background(Pi.c.surface.copy(alpha = 0.94f))
                    .border(
                        width = if (isPageSelected) 1.2.dp else 0.75.dp,
                        color = if (isPageSelected) Pi.c.blue else Pi.c.line,
                        shape = RoundedCornerShape(8.dp),
                    ),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val pageBox = CanvasStrokeBBox(
                    minX = page.x.toDouble(),
                    minY = page.y.toDouble(),
                    maxX = (page.x + page.w).toDouble(),
                    maxY = (page.y + page.h).toDouble(),
                )
                Text(
                    text = "P${page.index + 1}" + (page.title?.let { " · ${it.take(16)}" } ?: ""),
                    style = Pi.t.meta.copy(color = if (isPageSelected) Pi.c.blue else Pi.c.fg2),
                    modifier = Modifier
                        .clickable { onSelectPage(page, pageBox) }
                        .padding(start = 9.dp, end = 6.dp, top = 4.dp, bottom = 4.dp),
                )
                Box(Modifier.padding(vertical = 4.dp).background(Pi.c.line).padding(horizontal = 0.4.dp, vertical = 5.dp))
                Text(
                    text = "提问",
                    style = Pi.t.meta.copy(color = Pi.c.blue),
                    modifier = Modifier
                        .clickable { onSubmitPage(page, pageBox) }
                        .padding(start = 7.dp, end = 9.dp, top = 4.dp, bottom = 4.dp),
                )
            }
        }
    }
}

@Composable
private fun SelectionActionBarOverlay(
    board: CanvasBoardSnapshot,
    activeSel: CanvasBoardReducer.LassoSelection,
    selectionDragOffset: Pair<Double, Double>,
    viewportState: State<CanvasViewport>,
    stageSize: IntSize,
    density: Float,
    canWrite: Boolean,
    onSubmitRegionToAi: (region: CanvasStrokeBBox, page: CanvasPageFrame?, focusNodeIds: List<String>, mode: String) -> Unit,
    onInspectOrEditNode: (CanvasNodeWire) -> Unit,
    onDuplicateSelection: (CanvasBoardReducer.LassoSelection) -> Unit,
    onDeleteSelection: (CanvasBoardReducer.LassoSelection) -> Unit,
) {
    val liveSelBounds = activeSel.bounds?.let { b ->
        CanvasStrokeBBox(
            b.minX + selectionDragOffset.first,
            b.minY + selectionDragOffset.second,
            b.maxX + selectionDragOffset.first,
            b.maxY + selectionDragOffset.second,
        )
    } ?: return
    val viewport = viewportState.value
    val singleNode = activeSel.singleNodeId?.let { nid -> board.nodes.firstOrNull { it.id == nid } }
    val singlePage = activeSel.singlePageId?.let { pid -> board.pages?.firstOrNull { it.id == pid } }
    val screenBottomCenter = viewport.worldToScreen(
        (liveSelBounds.minX + liveSelBounds.maxX) / 2.0,
        liveSelBounds.maxY,
    )
    val screenTopCenter = viewport.worldToScreen(
        (liveSelBounds.minX + liveSelBounds.maxX) / 2.0,
        liveSelBounds.minY,
    )
    val maxBottomY = max(56, stageSize.height - (142f * density).roundToInt())
    val rawBelowY = (screenBottomCenter.y + 12f * density).roundToInt()
    val barY = if (rawBelowY <= maxBottomY) {
        rawBelowY.coerceAtLeast(52)
    } else {
        (screenTopCenter.y - 46f * density).roundToInt().coerceIn(52, maxBottomY)
    }
    val barX = (screenBottomCenter.x - 115f * density).roundToInt()
        .coerceIn(12, max(12, stageSize.width - (240f * density).roundToInt()))

    Row(
        modifier = Modifier
            .offset { IntOffset(barX, barY) }
            .clip(RoundedCornerShape(10.dp))
            .background(Pi.c.surface)
            .border(1.dp, Pi.c.line, RoundedCornerShape(10.dp))
            .padding(horizontal = 6.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        SelectionActionChip("提问", Pi.c.blue) {
            onSubmitRegionToAi(liveSelBounds, singlePage, activeSel.nodeIds.toList(), "sheet")
        }
        if (singleNode != null && singleNode.type != "image") {
            val label = if (singleNode.type == "note" && canWrite) "编辑" else "查看"
            SelectionActionChip(label, Pi.c.fg) {
                onInspectOrEditNode(singleNode)
            }
        }
        if (canWrite && activeSel.hasObjects) {
            SelectionActionChip("复制", Pi.c.fg) {
                onDuplicateSelection(activeSel)
            }
            SelectionActionChip("删除", Pi.c.bad) {
                onDeleteSelection(activeSel)
            }
        }
    }
}

@Composable
private fun SelectionActionChip(label: String, tint: Color, onClick: () -> Unit) {
    Text(
        text = label,
        style = Pi.t.meta.copy(color = tint),
        modifier = Modifier
            .clip(RoundedCornerShape(6.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 8.dp, vertical = 5.dp),
    )
}

/**
 * GPU-tiled `BitmapShader` paper background renderer: replaces 7,000+ per-frame `drawCircle` JNI loops
 * with 1 single tiled GPU `drawRect` call (< 0.04 ms at 2560x1600 @ 144Hz!).
 */
private class PaperTileShaderCache {
    private var cachedKey: Long = Long.MIN_VALUE
    private var cachedStep: Float = 24f
    private var shader: BitmapShader? = null
    private val shaderPaint = Paint()
    private val localMatrix = Matrix()

    fun draw(
        nc: android.graphics.Canvas,
        width: Float,
        height: Float,
        viewport: CanvasViewport,
        pattern: String,
        isDark: Boolean,
        isBlueprint: Boolean,
    ) {
        if (pattern == "blank") return
        val baseCell = 24f * viewport.zoom
        val step = when {
            baseCell < 10f -> baseCell * 4f
            baseCell < 18f -> baseCell * 2f
            else -> baseCell
        }.coerceAtLeast(12f)
        val cellPx = step.roundToInt().coerceIn(12, 160)
        val rowStep = if (pattern == "ruled") (step * 1.35f).roundToInt().coerceIn(16, 200) else cellPx
        val patCode = when (pattern) {
            "grid", "isometric" -> 1L
            "ruled" -> 2L
            else -> 0L
        }
        val key = (patCode shl 24) or
            ((if (isDark) 1L else 0L) shl 20) or
            ((if (isBlueprint) 1L else 0L) shl 18) or
            (cellPx.toLong() shl 9) or
            rowStep.toLong()

        if (key != cachedKey || shader == null) {
            cachedKey = key
            cachedStep = cellPx.toFloat()
            val tileW = if (pattern == "ruled") 16 else cellPx
            val tileH = rowStep
            val bmp = Bitmap.createBitmap(tileW, tileH, Bitmap.Config.ARGB_8888)
            val c = android.graphics.Canvas(bmp)
            val lineColor = when {
                isBlueprint -> android.graphics.Color.argb(46, 147, 197, 253)
                isDark -> android.graphics.Color.argb(36, 255, 255, 255)
                else -> android.graphics.Color.argb(36, 24, 24, 27)
            }
            val p = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = lineColor
                strokeWidth = 1.1f
            }
            when (pattern) {
                "grid", "isometric" -> {
                    c.drawLine(0.5f, 0f, 0.5f, tileH.toFloat(), p)
                    c.drawLine(0f, 0.5f, tileW.toFloat(), 0.5f, p)
                }
                "ruled" -> {
                    c.drawLine(0f, 0.5f, tileW.toFloat(), 0.5f, p)
                }
                else -> {
                    p.style = Paint.Style.FILL
                    val r = (1.25f * (cellPx / 24f).coerceIn(0.8f, 1.45f))
                    c.drawCircle(cellPx * 0.5f, cellPx * 0.5f, r, p)
                }
            }
            val nextShader = BitmapShader(bmp, Shader.TileMode.REPEAT, Shader.TileMode.REPEAT)
            shader = nextShader
            shaderPaint.shader = nextShader
        }

        val sh = shader ?: return
        val tileW = if (pattern == "ruled") 16f else cachedStep
        val tileH = if (pattern == "ruled") rowStep.toFloat() else cachedStep
        val tx = viewport.panX - floor(viewport.panX / tileW) * tileW
        val ty = viewport.panY - floor(viewport.panY / tileH) * tileH
        localMatrix.setTranslate(tx, ty)
        sh.setLocalMatrix(localMatrix)
        nc.drawRect(0f, 0f, width, height, shaderPaint)
    }
}

private fun mapBoxWithLiveTransform(
    x: Int,
    y: Int,
    w: Int,
    h: Int,
    selected: Boolean,
    dragDelta: Pair<Double, Double>,
    resizeFrom: CanvasStrokeBBox?,
    resizeTo: CanvasStrokeBBox?,
): RectF {
    if (!selected) return RectF(x.toFloat(), y.toFloat(), (x + w).toFloat(), (y + h).toFloat())
    if (resizeFrom != null && resizeTo != null) {
        val ow = (resizeFrom.maxX - resizeFrom.minX).coerceAtLeast(8.0)
        val oh = (resizeFrom.maxY - resizeFrom.minY).coerceAtLeast(8.0)
        val sx = (resizeTo.maxX - resizeTo.minX) / ow
        val sy = (resizeTo.maxY - resizeTo.minY) / oh
        val nx = (resizeTo.minX + (x - resizeFrom.minX) * sx).toFloat()
        val ny = (resizeTo.minY + (y - resizeFrom.minY) * sy).toFloat()
        val nw = (w * sx).toFloat()
        val nh = (h * sy).toFloat()
        return RectF(nx, ny, nx + nw, ny + nh)
    }
    val dx = dragDelta.first.toFloat()
    val dy = dragDelta.second.toFloat()
    return RectF(x + dx, y + dy, x + w + dx, y + h + dy)
}

private fun drawPagesEdgesAndCards(
    nc: android.graphics.Canvas,
    board: CanvasBoardSnapshot,
    assetBitmaps: Map<String, Bitmap>,
    isDarkSurface: Boolean,
    defaultInkArgb: Int,
    selectedNodeIds: Set<String>,
    selectedPageIds: Set<String>,
    dragDelta: Pair<Double, Double>,
    resizeFrom: CanvasStrokeBBox?,
    resizeTo: CanvasStrokeBBox?,
) {
    val pageFill = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = if (isDarkSurface) android.graphics.Color.rgb(24, 24, 28) else android.graphics.Color.WHITE
    }
    val pageBorder = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 1.4f
        color = if (isDarkSurface) android.graphics.Color.argb(95, 200, 200, 214) else android.graphics.Color.argb(85, 110, 110, 125)
    }
    val normalBmpPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    val darkPaperBmpPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG).apply {
        colorFilter = DARK_PAPER_COLOR_FILTER
    }

    board.pages?.forEach { p ->
        val rect = mapBoxWithLiveTransform(
            p.x, p.y, p.w, p.h,
            selected = p.id in selectedPageIds,
            dragDelta = dragDelta,
            resizeFrom = resizeFrom,
            resizeTo = resizeTo,
        )
        nc.drawRoundRect(rect, 10f, 10f, pageFill)
        p.backgroundFilePath?.let { path ->
            assetBitmaps[path]?.let { bmp ->
                val dst = fitRect(bmp.width, bmp.height, rect)
                val paint = if (isDarkSurface && p.invertInDark == true) darkPaperBmpPaint else normalBmpPaint
                nc.drawBitmap(bmp, null, dst, paint)
            }
        }
        nc.drawRoundRect(rect, 10f, 10f, pageBorder)
    }

    val nodeRects = HashMap<String, RectF>(board.nodes.size)
    for (n in board.nodes) {
        nodeRects[n.id] = mapBoxWithLiveTransform(
            n.x, n.y, n.w, n.h,
            selected = n.id in selectedNodeIds,
            dragDelta = dragDelta,
            resizeFrom = resizeFrom,
            resizeTo = resizeTo,
        )
    }

    if (board.edges.isNotEmpty()) {
        val edgePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 1.8f
            color = if (isDarkSurface) android.graphics.Color.argb(175, 175, 180, 195) else android.graphics.Color.argb(165, 95, 100, 115)
        }
        for (edge in board.edges) {
            val a = nodeRects[edge.from] ?: continue
            val b = nodeRects[edge.to] ?: continue
            val x1 = a.centerX()
            val y1 = a.centerY()
            val x2 = b.centerX()
            val y2 = b.centerY()
            val path = Path().apply {
                moveTo(x1, y1)
                val mx = (x1 + x2) / 2f
                cubicTo(mx, y1, mx, y2, x2, y2)
            }
            edgePaint.pathEffect = if (edge.style == "dashed") DashPathEffect(floatArrayOf(8f, 5f), 0f) else null
            nc.drawPath(path, edgePaint)
        }
    }

    val titlePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = defaultInkArgb
        textSize = 13.5f
        isFakeBoldText = true
    }
    val bodyPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = (defaultInkArgb and 0x00FFFFFF) or (215 shl 24)
        textSize = 12.4f
    }

    val groups = board.nodes.filter { it.type == "group" }
    val cards = board.nodes.filter { it.type != "group" }

    for (g in groups) {
        val rect = nodeRects[g.id] ?: continue
        val (fill, stroke) = toneColors(g.tone, isDarkSurface, isGroup = true)
        nc.drawRoundRect(rect, 14f, 14f, Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL; color = fill })
        nc.drawRoundRect(rect, 14f, 14f, Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = 1.3f; color = stroke })
        g.title?.takeIf { it.isNotBlank() }?.let { t ->
            nc.drawText(t, rect.left + 16f, rect.top + 26f, titlePaint)
        }
    }

    for (node in cards) {
        val rect = nodeRects[node.id] ?: continue
        drawBoardCard(nc, node, rect, assetBitmaps, isDarkSurface, titlePaint, bodyPaint, normalBmpPaint)
    }
}

private fun drawBoardCard(
    nc: android.graphics.Canvas,
    node: CanvasNodeWire,
    rect: RectF,
    assetBitmaps: Map<String, Bitmap>,
    isDarkSurface: Boolean,
    titlePaint: Paint,
    bodyPaint: Paint,
    bmpPaint: Paint,
) {
    val (fill, stroke) = toneColors(node.tone, isDarkSurface, isGroup = false)
    nc.drawRoundRect(rect, 12f, 12f, Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL; color = fill })
    nc.drawRoundRect(rect, 12f, 12f, Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = 1.25f; color = stroke })

    nc.withSave {
        clipRect(rect)
        val header = node.title?.takeIf { it.isNotBlank() } ?: node.type
        drawText(header.take(56), rect.left + 14f, rect.top + 23f, titlePaint)

        val bmp = node.filePath?.let { assetBitmaps[it] }
        if (bmp != null) {
            val contentRect = RectF(rect.left + 10f, rect.top + 32f, rect.right - 10f, rect.bottom - 10f)
            if (contentRect.width() > 8f && contentRect.height() > 8f) {
                val compareBmp = if (node.imageMode == "compare") node.compareFilePath?.let { assetBitmaps[it] } else null
                if (compareBmp != null) {
                    val leftHalf = RectF(contentRect.left, contentRect.top, contentRect.centerX() - 2f, contentRect.bottom)
                    val rightHalf = RectF(contentRect.centerX() + 2f, contentRect.top, contentRect.right, contentRect.bottom)
                    drawBitmap(bmp, null, fitRect(bmp.width, bmp.height, leftHalf), bmpPaint)
                    drawBitmap(compareBmp, null, fitRect(compareBmp.width, compareBmp.height, rightHalf), bmpPaint)
                } else {
                    drawBitmap(bmp, null, fitRect(bmp.width, bmp.height, contentRect), bmpPaint)
                }
            }
        } else {
            val textContent = when (node.type) {
                "note" -> node.markdown ?: node.caption
                "diagram" -> node.caption ?: node.code
                else -> node.caption ?: node.markdown ?: node.code ?: node.filePath
            }.orEmpty()
            if (textContent.isNotBlank()) {
                var y = rect.top + 45f
                for (rawLine in textContent.lines()) {
                    if (y > rect.bottom - 12f) break
                    for (chunk in rawLine.chunked(54).ifEmpty { listOf("") }) {
                        if (y > rect.bottom - 12f) break
                        drawText(chunk, rect.left + 14f, y, bodyPaint)
                        y += 17.5f
                    }
                }
            }
        }
    }
}

private fun toneColors(tone: String?, isDark: Boolean, isGroup: Boolean): Pair<Int, Int> {
    val alphaFill = if (isGroup) 24 else if (isDark) 236 else 246
    return when (tone) {
        "emerald" -> (if (isDark) android.graphics.Color.argb(alphaFill, 14, 42, 32) else android.graphics.Color.argb(alphaFill, 236, 253, 245)) to android.graphics.Color.argb(140, 16, 185, 129)
        "rose" -> (if (isDark) android.graphics.Color.argb(alphaFill, 48, 18, 26) else android.graphics.Color.argb(alphaFill, 255, 241, 242)) to android.graphics.Color.argb(145, 244, 63, 94)
        "amber" -> (if (isDark) android.graphics.Color.argb(alphaFill, 46, 33, 14) else android.graphics.Color.argb(alphaFill, 255, 251, 235)) to android.graphics.Color.argb(140, 245, 158, 11)
        "blue" -> (if (isDark) android.graphics.Color.argb(alphaFill, 16, 32, 54) else android.graphics.Color.argb(alphaFill, 239, 246, 255)) to android.graphics.Color.argb(140, 59, 130, 246)
        "violet" -> (if (isDark) android.graphics.Color.argb(alphaFill, 34, 20, 54) else android.graphics.Color.argb(alphaFill, 245, 243, 255)) to android.graphics.Color.argb(140, 139, 92, 246)
        else -> (if (isDark) android.graphics.Color.argb(alphaFill, 28, 30, 36) else android.graphics.Color.argb(alphaFill, 255, 255, 255)) to
            (if (isDark) android.graphics.Color.argb(95, 190, 195, 210) else android.graphics.Color.argb(90, 115, 115, 128))
    }
}

private fun fitRect(srcW: Int, srcH: Int, dst: RectF): RectF {
    if (srcW <= 0 || srcH <= 0) return dst
    val scale = min(dst.width() / srcW.toFloat(), dst.height() / srcH.toFloat())
    val w = srcW * scale
    val h = srcH * scale
    val cx = dst.centerX()
    val cy = dst.centerY()
    return RectF(cx - w / 2f, cy - h / 2f, cx + w / 2f, cy + h / 2f)
}
