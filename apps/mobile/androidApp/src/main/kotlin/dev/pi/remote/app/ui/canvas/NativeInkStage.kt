package dev.pi.remote.app.ui.canvas

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.DashPathEffect
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RectF
import android.os.Handler
import android.os.Looper
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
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
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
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
import androidx.ink.geometry.AffineTransform
import androidx.ink.geometry.Intersection.intersects
import androidx.ink.geometry.MutableParallelogram
import androidx.ink.geometry.MutableSegment
import androidx.ink.geometry.MutableVec
import androidx.ink.rendering.android.canvas.CanvasStrokeRenderer
import androidx.ink.strokes.Stroke
import androidx.input.motionprediction.MotionEventPredictor
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.canvas.CanvasBoardReducer
import dev.pi.remote.canvas.CanvasShapeRecognizer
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
    HAND("hand"),
    PEN("pen"),
    HIGHLIGHTER("highlighter"),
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

/**
 * Luminance-inverting approximate hue-preserving matrix for dark-mode PDF/exam paper comfort
 * (maps white #FFFFFF -> dark slate #18181B and black ink -> crisp off-white #ECECEF).
 */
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
    viewport: CanvasViewport,
    onViewportChange: (CanvasViewport) -> Unit,
    activeTool: MobileCanvasTool,
    inkColorHex: String,
    strokeSize: Float,
    penOnlyDraw: Boolean,
    showGradingLayer: Boolean,
    canWrite: Boolean,
    assetBitmaps: Map<String, Bitmap>,
    remoteEphemeral: Map<String, CanvasEphemeralFrame>,
    activePeerCount: Int,
    ephemeralIntervalMs: Long = 33L,
    onCommitStroke: (CanvasStroke) -> Unit,
    onEraseStrokeIds: (Set<String>) -> Unit,
    onTranslateStrokes: (Set<String>, Double, Double) -> Unit,
    onUndo: () -> Unit,
    onRedo: () -> Unit,
    onPublishEphemeral: (CanvasEphemeralFrame) -> Unit,
    onSubmitRegionToAi: (region: CanvasStrokeBBox, page: CanvasPageFrame?, mode: String) -> Unit,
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

    // Cache compiled androidx.ink `Stroke` meshes per stroke ID + dark/light ink color so 60/120fps panning never rebuilds meshes
    val dryStrokeCache = remember(isDarkSurface) { HashMap<String, Pair<CanvasStroke, Stroke?>>() }
    val visibleStrokes = remember(board.strokes, showGradingLayer, isDarkSurface) {
        val currentIds = HashSet<String>(board.strokes.size)
        val out = ArrayList<Pair<CanvasStroke, Stroke?>>(board.strokes.size)
        for (s in board.strokes) {
            currentIds.add(s.id)
            if (!showGradingLayer && (s.author == "ai" || s.layer == "grading")) continue
            val cached = dryStrokeCache[s.id]
            val pair = if (cached != null && cached.first == s) {
                cached
            } else {
                val built = s to InkInterop.wireToInkStroke(s, defaultInkColor)
                dryStrokeCache[s.id] = built
                built
            }
            out.add(pair)
        }
        dryStrokeCache.keys.retainAll(currentIds)
        out
    }

    val strokeRenderer = remember { CanvasStrokeRenderer.create(InkInterop.NoOpTextureStore) }
    var inkViewRef by remember { mutableStateOf<InProgressStrokesView?>(null) }
    val finishedIdsToClear = remember { mutableStateListOf<InProgressStrokeId>() }

    // Live overlay state for geometric preview, mid-stroke hold-to-snap preview, eraser trail, and lasso
    var previewShapeStroke by remember { mutableStateOf<CanvasStroke?>(null) }
    var activeLassoPath by remember { mutableStateOf<List<Pair<Double, Double>>>(emptyList()) }
    var lassoSelection by remember(board.id) { mutableStateOf<CanvasBoardReducer.LassoSelection?>(null) }
    var lassoDragOffset by remember { mutableStateOf(0.0 to 0.0) }
    var eraserCursorWorld by remember { mutableStateOf<Pair<Double, Double>?>(null) }
    var stageSize by remember { mutableStateOf(IntSize.Zero) }

    // Keep fresh lambdas/values accessible inside AndroidView's persistent OnTouchListener
    val latestBoard by rememberUpdatedState(board)
    val latestVisibleStrokes by rememberUpdatedState(visibleStrokes)
    val latestViewport by rememberUpdatedState(viewport)
    val latestOnViewport by rememberUpdatedState(onViewportChange)
    val latestTool by rememberUpdatedState(activeTool)
    val latestColor by rememberUpdatedState(inkColorHex)
    val latestSize by rememberUpdatedState(strokeSize)
    val latestPenOnly by rememberUpdatedState(penOnlyDraw)
    val latestCanWrite by rememberUpdatedState(canWrite)
    val latestDefaultInk by rememberUpdatedState(defaultInkColor)
    val latestPeerCount by rememberUpdatedState(activePeerCount)
    val latestEphemeralIntervalMs by rememberUpdatedState(ephemeralIntervalMs)
    val latestOnCommit by rememberUpdatedState(onCommitStroke)
    val latestOnErase by rememberUpdatedState(onEraseStrokeIds)
    val latestOnTranslate by rememberUpdatedState(onTranslateStrokes)
    val latestOnUndo by rememberUpdatedState(onUndo)
    val latestOnRedo by rememberUpdatedState(onRedo)
    val latestOnEphemeral by rememberUpdatedState(onPublishEphemeral)

    // Mapping from InProgressStrokeId -> metadata captured at ACTION_DOWN
    class ActiveWetMeta(
        val wireId: String,
        val tool: MobileCanvasTool,
        val colorHex: String,
        val size: Float,
        val rawWorldPts: MutableList<List<Double>> = ArrayList(128),
        var snappedStroke: CanvasStroke? = null,
        var holdAnchorX: Double = Double.NaN,
        var holdAnchorY: Double = Double.NaN,
        var cancelled: Boolean = false,
    )
    val wetMetaMap = remember { mutableStateMapOf<InProgressStrokeId, ActiveWetMeta>() }

    // Remove wet strokes from InProgressStrokesView only AFTER Compose commits the dry frame (prevents 1-frame flicker)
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
        // ── Layer 1: Dry World Canvas (Grid + PDF/Photo Pages + Cards + Edges + Dry Ink + Ephemeral + Lasso) ──
        Canvas(Modifier.fillMaxSize()) {
            val nc = drawContext.canvas.nativeCanvas
            val worldToScreen = latestViewport.toWorldToScreenMatrix()
            val zoom = latestViewport.zoom

            // 1a. Paper pattern (dots / grid / ruled / isometric)
            drawPaperBackground(
                nc = nc,
                width = size.width,
                height = size.height,
                viewport = latestViewport,
                pattern = bgPattern,
                isDark = isDarkSurface,
                isBlueprint = paperTone == "blueprint",
            )

            // 1b. World-space Pages, Edges, and Cards
            nc.withSave {
                concat(worldToScreen)
                drawPagesEdgesAndCards(
                    nc = this,
                    board = board,
                    assetBitmaps = assetBitmaps,
                    isDarkSurface = isDarkSurface,
                    defaultInkArgb = defaultInkArgb,
                )
            }

            // 1c. Committed Dry Ink (`androidx.ink` CanvasStrokeRenderer + vector shapes)
            val multiplyPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                xfermode = PorterDuffXfermode(PorterDuff.Mode.MULTIPLY)
            }
            val draggingIds = if (lassoDragOffset.first != 0.0 || lassoDragOffset.second != 0.0) {
                lassoSelection?.strokeIds.orEmpty()
            } else emptySet()

            for ((wire, ink) in visibleStrokes) {
                val isDragged = wire.id in draggingIds
                val txMatrix = if (isDragged) {
                    Matrix().apply {
                        postTranslate(lassoDragOffset.first.toFloat(), lassoDragOffset.second.toFloat())
                        postScale(zoom, zoom)
                        postTranslate(latestViewport.panX, latestViewport.panY)
                    }
                } else {
                    worldToScreen
                }

                if (ink != null) {
                    if (wire.tool == "highlighter" && !isDarkSurface) {
                        val layer = nc.saveLayer(0f, 0f, size.width, size.height, multiplyPaint)
                        strokeRenderer.draw(canvas = nc, stroke = ink, strokeToScreenTransform = txMatrix)
                        nc.restoreToCount(layer)
                    } else {
                        nc.withSave {
                            strokeRenderer.draw(canvas = this, stroke = ink, strokeToScreenTransform = txMatrix)
                        }
                    }
                } else {
                    nc.withSave {
                        concat(txMatrix)
                        InkInterop.drawGeometricShapeWorld(this, wire, defaultInkArgb)
                    }
                }
            }

            // 1d. Remote Peers' Live Ephemeral Nib Frames
            for (ephem in remoteEphemeral.values) {
                if (ephem.points.isEmpty()) continue
                if (!showGradingLayer && (ephem.author == "ai" || ephem.layer == "grading")) continue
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
                )
                val tempInk = InkInterop.wireToInkStroke(tempWire, defaultInkColor)
                if (tempInk != null) {
                    nc.withSave {
                        strokeRenderer.draw(canvas = this, stroke = tempInk, strokeToScreenTransform = worldToScreen)
                    }
                } else {
                    nc.withSave {
                        concat(worldToScreen)
                        InkInterop.drawGeometricShapeWorld(this, tempWire, defaultInkArgb)
                    }
                }
            }

            // 1e. Local Geometric Shape / Snapped Hold-to-Shape Preview
            previewShapeStroke?.let { preview ->
                val snappedInk = InkInterop.wireToInkStroke(preview, defaultInkColor)
                if (snappedInk != null) {
                    nc.withSave {
                        strokeRenderer.draw(canvas = this, stroke = snappedInk, strokeToScreenTransform = worldToScreen)
                    }
                } else {
                    nc.withSave {
                        concat(worldToScreen)
                        InkInterop.drawGeometricShapeWorld(this, preview, defaultInkArgb)
                    }
                }
            }

            // 1f. Active Lasso Loop & Selected Region Box + Eraser Ring
            nc.withSave {
                concat(worldToScreen)
                if (activeLassoPath.size >= 2) {
                    val lassoPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                        style = Paint.Style.STROKE
                        strokeWidth = 1.8f / zoom.coerceAtLeast(0.2f)
                        color = android.graphics.Color.rgb(37, 99, 235)
                        pathEffect = DashPathEffect(floatArrayOf(10f / zoom, 6f / zoom), 0f)
                    }
                    val path = Path().apply {
                        moveTo(activeLassoPath[0].first.toFloat(), activeLassoPath[0].second.toFloat())
                        for (i in 1 until activeLassoPath.size) {
                            lineTo(activeLassoPath[i].first.toFloat(), activeLassoPath[i].second.toFloat())
                        }
                    }
                    nc.drawPath(path, lassoPaint)
                }

                lassoSelection?.bounds?.let { b ->
                    val dx = lassoDragOffset.first.toFloat()
                    val dy = lassoDragOffset.second.toFloat()
                    val rect = RectF(b.minX.toFloat() + dx, b.minY.toFloat() + dy, b.maxX.toFloat() + dx, b.maxY.toFloat() + dy)
                    val boxFill = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                        style = Paint.Style.FILL
                        color = android.graphics.Color.argb(18, 37, 99, 235)
                    }
                    val boxStroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                        style = Paint.Style.STROKE
                        strokeWidth = 1.8f / zoom.coerceAtLeast(0.2f)
                        color = android.graphics.Color.rgb(37, 99, 235)
                        pathEffect = DashPathEffect(floatArrayOf(10f / zoom, 6f / zoom), 0f)
                    }
                    nc.drawRoundRect(rect, 8f / zoom, 8f / zoom, boxFill)
                    nc.drawRoundRect(rect, 8f / zoom, 8f / zoom, boxStroke)
                }

                eraserCursorWorld?.let { (ex, ey) ->
                    val erPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                        style = Paint.Style.STROKE
                        strokeWidth = 1.5f / zoom.coerceAtLeast(0.2f)
                        color = android.graphics.Color.argb(190, 225, 29, 72)
                    }
                    nc.drawCircle(ex.toFloat(), ey.toFloat(), 20f, erPaint)
                }
            }
        }

        // ── Layer 2: Hardware Front-Buffer Wet Ink + Unified Stylus/Touch Gesture Arbitrator ──
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { ctx ->
                val inkView = InProgressStrokesView(ctx)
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
                            val wire = InkInterop.inkStrokeToWire(
                                id = meta.wireId,
                                stroke = stroke,
                                tool = meta.tool.wireName,
                                colorHex = meta.colorHex,
                                size = meta.size.toDouble(),
                                opacity = if (meta.tool == MobileCanvasTool.HIGHLIGHTER) 0.34 else null,
                            )
                            if (wire.points.isNotEmpty()) {
                                latestOnCommit(wire)
                            }
                        }
                        finishedIdsToClear.addAll(toRemove)
                    }
                }
                inkView.addFinishedStrokesListener(finishedListener)
                inkView.tag = finishedListener

                // Mutable gesture state machine
                var activeStrokeId: InProgressStrokeId? = null
                var activePointerId = MotionEvent.INVALID_POINTER_ID
                var gestureMode = "none" // "wet_ink", "shape", "eraser", "lasso", "lasso_drag", "pan_1f", "pinch_2f"
                var downTimeMs = 0L
                var downScreenX = 0f
                var downScreenY = 0f
                var maxPointerCountSeen = 0
                var maxFingerTravelPx = 0f
                var lastPanX = 0f
                var lastPanY = 0f
                var prevCentroidX = 0f
                var prevCentroidY = 0f
                var prevSpan = 0f
                var prevEraseWorld: MutableVec? = null
                val erasedIdsInGesture = LinkedHashSet<String>()
                var shapeStartWorld = 0.0 to 0.0
                var shapeWireId = ""
                var lassoStartWorld = 0.0 to 0.0
                var lastEphemeralAt = 0L
                var holdSnapRunnable: Runnable? = null

                fun cancelHoldTimer() {
                    holdSnapRunnable?.let { mainHandler.removeCallbacks(it) }
                    holdSnapRunnable = null
                }

                fun eraseAtWorld(wx: Double, wy: Double) {
                    eraserCursorWorld = wx to wy
                    val curr = MutableVec(wx.toFloat(), wy.toFloat())
                    val prev = prevEraseWorld ?: curr
                    prevEraseWorld = curr
                    val seg = MutableSegment(prev, curr)
                    val box = MutableParallelogram().populateFromSegmentAndPadding(seg, 22f)
                    val newlyHit = HashSet<String>()
                    for ((wire, ink) in latestVisibleStrokes) {
                        if (wire.id in erasedIdsInGesture) continue
                        val hit = if (ink != null) {
                            ink.shape.intersects(box, AffineTransform.IDENTITY)
                        } else {
                            val b = wire.bbox ?: CanvasBoardReducer.computeStrokeBounds(wire)
                            wx >= b.minX - 22.0 && wx <= b.maxX + 22.0 && wy >= b.minY - 22.0 && wy <= b.maxY + 22.0
                        }
                        if (hit) {
                            erasedIdsInGesture.add(wire.id)
                            newlyHit.add(wire.id)
                        }
                    }
                    if (newlyHit.isNotEmpty()) {
                        latestOnErase(newlyHit)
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
                    predictor.record(event)
                    val action = event.actionMasked
                    val vp = latestViewport

                    when (action) {
                        MotionEvent.ACTION_DOWN -> {
                            cancelHoldTimer()
                            downTimeMs = event.eventTime
                            downScreenX = event.x
                            downScreenY = event.y
                            maxPointerCountSeen = 1
                            maxFingerTravelPx = 0f
                            activePointerId = event.getPointerId(0)

                            val toolType = event.getToolType(0)
                            val isStylus = toolType == MotionEvent.TOOL_TYPE_STYLUS
                            val isTailEraser = toolType == MotionEvent.TOOL_TYPE_ERASER
                            val isBarrelButton = (event.buttonState and MotionEvent.BUTTON_STYLUS_PRIMARY) != 0
                            val worldPt = vp.screenToWorld(event.x, event.y)

                            // Check if dragging inside an existing lasso selection box
                            val selBounds = lassoSelection?.bounds
                            if (latestTool == MobileCanvasTool.LASSO &&
                                selBounds != null &&
                                lassoSelection?.strokeIds?.isNotEmpty() == true &&
                                worldPt.first in selBounds.minX..selBounds.maxX &&
                                worldPt.second in selBounds.minY..selBounds.maxY
                            ) {
                                gestureMode = "lasso_drag"
                                lassoStartWorld = worldPt
                                lassoDragOffset = 0.0 to 0.0
                                return@setOnTouchListener true
                            }

                            if (lassoSelection != null && latestTool != MobileCanvasTool.HAND) {
                                lassoSelection = null
                                lassoDragOffset = 0.0 to 0.0
                            }

                            // 1. Read-only / Hand tool / Pen-only palm rejection on finger touch -> smooth 1-finger pan
                            if (!latestCanWrite ||
                                latestTool == MobileCanvasTool.HAND ||
                                (latestPenOnly && !isStylus && !isTailEraser)
                            ) {
                                gestureMode = "pan_1f"
                                lastPanX = event.x
                                lastPanY = event.y
                                return@setOnTouchListener true
                            }

                            // 2. Stylus tail eraser, stylus barrel button, or Eraser tool -> geometry eraser
                            if (isTailEraser || isBarrelButton || latestTool == MobileCanvasTool.ERASER) {
                                gestureMode = "eraser"
                                prevEraseWorld = null
                                erasedIdsInGesture.clear()
                                eraseAtWorld(worldPt.first, worldPt.second)
                                return@setOnTouchListener true
                            }

                            // 3. Lasso selection tool
                            if (latestTool == MobileCanvasTool.LASSO) {
                                gestureMode = "lasso"
                                activeLassoPath = listOf(worldPt)
                                return@setOnTouchListener true
                            }

                            // 4. Explicit geometric shape tool (Line / Arrow / Rect / Ellipse)
                            if (latestTool.isGeometricShape) {
                                gestureMode = "shape"
                                shapeStartWorld = worldPt
                                shapeWireId = "st-${UUID.randomUUID().toString().take(8)}"
                                val p0 = listOf(round(worldPt.first * 10) / 10.0, round(worldPt.second * 10) / 10.0, 0.5)
                                previewShapeStroke = CanvasStroke(
                                    id = shapeWireId,
                                    tool = latestTool.wireName,
                                    color = latestColor,
                                    size = latestSize.toDouble(),
                                    author = "user",
                                    layer = "ink",
                                    points = listOf(p0, p0),
                                )
                                return@setOnTouchListener true
                            }

                            // 5. Ultra-low-latency hardware front-buffer Wet Ink (`InProgressStrokesView`)
                            v.requestUnbufferedDispatch(event)
                            gestureMode = "wet_ink"
                            val wireId = "st-${UUID.randomUUID().toString().take(8)}"
                            val brush = InkInterop.createInkBrush(
                                tool = latestTool.wireName,
                                colorHex = latestColor,
                                size = latestSize,
                                opacity = if (latestTool == MobileCanvasTool.HIGHLIGHTER) 0.34f else 1f,
                                defaultInk = latestDefaultInk,
                            )
                            val strokeId = inkView.startStroke(
                                event = event,
                                pointerId = activePointerId,
                                brush = brush,
                                motionEventToWorldTransform = vp.toScreenToWorldMatrix(),
                                strokeToWorldTransform = Matrix(),
                            )
                            activeStrokeId = strokeId
                            val meta = ActiveWetMeta(
                                wireId = wireId,
                                tool = latestTool,
                                colorHex = latestColor,
                                size = latestSize,
                            )
                            val p = if (event.pressure > 0f) event.pressure.toDouble().coerceIn(0.02, 1.0) else 0.5
                            meta.rawWorldPts.add(listOf(worldPt.first, worldPt.second, p))
                            meta.holdAnchorX = worldPt.first
                            meta.holdAnchorY = worldPt.second
                            wetMetaMap[strokeId] = meta
                            true
                        }

                        MotionEvent.ACTION_POINTER_DOWN -> {
                            maxPointerCountSeen = max(maxPointerCountSeen, event.pointerCount)
                            cancelHoldTimer()

                            // PinchGate: if a 2nd finger lands shortly after finger 1 before a real stroke was drawn,
                            // cancel the stray dot cleanly and switch into 2-finger pan/zoom!
                            if (event.pointerCount >= 2 && gestureMode != "pinch_2f") {
                                val elapsed = event.eventTime - downTimeMs
                                val isEarlyMultiTouch = elapsed <= 110L || maxFingerTravelPx <= 12f * density
                                if (gestureMode == "wet_ink" && activeStrokeId != null && isEarlyMultiTouch) {
                                    val sid = activeStrokeId!!
                                    wetMetaMap[sid]?.cancelled = true
                                    wetMetaMap.remove(sid)
                                    runCatching { inkView.cancelStroke(sid, event) }
                                    activeStrokeId = null
                                } else if ((gestureMode == "shape" || gestureMode == "lasso" || gestureMode == "eraser") && isEarlyMultiTouch) {
                                    previewShapeStroke = null
                                    activeLassoPath = emptyList()
                                    eraserCursorWorld = null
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
                                maxFingerTravelPx = max(maxFingerTravelPx, hypot(event.getX(i) - downScreenX, event.getY(i) - downScreenY))
                            }

                            when (gestureMode) {
                                "pinch_2f" -> {
                                    if (event.pointerCount >= 2) {
                                        val (cx, cy, sp) = centroidAndSpan(event)
                                        val scaleDelta = if (prevSpan > 12f && sp > 12f) sp / prevSpan else 1f
                                        val newZoom = (vp.zoom * scaleDelta).coerceIn(0.2f, 4.5f)
                                        // Lock world point under previous centroid so zoom + pan never drifts!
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
                                "lasso_drag" -> {
                                    val idx = event.findPointerIndex(activePointerId).takeIf { it >= 0 } ?: 0
                                    val cw = vp.screenToWorld(event.getX(idx), event.getY(idx))
                                    lassoDragOffset = (cw.first - lassoStartWorld.first) to (cw.second - lassoStartWorld.second)
                                }
                                "shape" -> {
                                    val idx = event.findPointerIndex(activePointerId).takeIf { it >= 0 } ?: 0
                                    val cw = vp.screenToWorld(event.getX(idx), event.getY(idx))
                                    val p0 = listOf(round(shapeStartWorld.first * 10) / 10.0, round(shapeStartWorld.second * 10) / 10.0, 0.5)
                                    val snappedEnd = if (latestTool == MobileCanvasTool.LINE || latestTool == MobileCanvasTool.ARROW) {
                                        CanvasShapeRecognizer.snapAxisAligned(
                                            CanvasShapeRecognizer.Pt(p0[0], p0[1]),
                                            CanvasShapeRecognizer.Pt(cw.first, cw.second),
                                        )
                                    } else {
                                        CanvasShapeRecognizer.Pt(round(cw.first * 10) / 10.0, round(cw.second * 10) / 10.0)
                                    }
                                    previewShapeStroke = previewShapeStroke?.copy(
                                        points = listOf(p0, listOf(snappedEnd.x, snappedEnd.y, 0.5)),
                                    )
                                }
                                "wet_ink" -> {
                                    val sid = activeStrokeId
                                    val idx = event.findPointerIndex(activePointerId)
                                    if (sid != null && idx >= 0) {
                                        val meta = wetMetaMap[sid]
                                        if (meta != null && meta.snappedStroke != null) {
                                            // Already snapped mid-stroke: allow endpoint adjustment for 2-point shapes
                                            val snapped = meta.snappedStroke!!
                                            if (snapped.tool != "pen" && snapped.points.size >= 2) {
                                                val cw = vp.screenToWorld(event.getX(idx), event.getY(idx))
                                                val startPt = snapped.points.first()
                                                val endPt = if (snapped.tool == "line" || snapped.tool == "arrow") {
                                                    CanvasShapeRecognizer.snapAxisAligned(
                                                        CanvasShapeRecognizer.Pt(startPt[0], startPt[1]),
                                                        CanvasShapeRecognizer.Pt(cw.first, cw.second),
                                                    )
                                                } else {
                                                    CanvasShapeRecognizer.Pt(round(cw.first * 10) / 10.0, round(cw.second * 10) / 10.0)
                                                }
                                                val updated = snapped.copy(points = listOf(startPt, listOf(endPt.x, endPt.y, 0.5)))
                                                meta.snappedStroke = updated
                                                previewShapeStroke = updated
                                            }
                                        } else {
                                            val predicted = predictor.predict()
                                            try {
                                                inkView.addToStroke(event, activePointerId, sid, predicted)
                                            } finally {
                                                predicted?.recycle()
                                            }
                                            if (meta != null) {
                                                for (h in 0 until event.historySize) {
                                                    val hw = vp.screenToWorld(event.getHistoricalX(idx, h), event.getHistoricalY(idx, h))
                                                    val hp = event.getHistoricalPressure(idx, h).let { if (it > 0f) it.toDouble().coerceIn(0.02, 1.0) else 0.5 }
                                                    meta.rawWorldPts.add(listOf(hw.first, hw.second, hp))
                                                }
                                                val cw = vp.screenToWorld(event.getX(idx), event.getY(idx))
                                                val cp = event.getPressure(idx).let { if (it > 0f) it.toDouble().coerceIn(0.02, 1.0) else 0.5 }
                                                meta.rawWorldPts.add(listOf(cw.first, cw.second, cp))

                                                // 280ms Hold-to-Snap geometric recognizer
                                                if (meta.tool == MobileCanvasTool.PEN && meta.rawWorldPts.size >= 8) {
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
                                                                color = curMeta.colorHex,
                                                                size = curMeta.size.toDouble(),
                                                                shape = recognized,
                                                            )
                                                            curMeta.snappedStroke = snappedWire
                                                            previewShapeStroke = snappedWire
                                                            runCatching { inkView.cancelStroke(sid) }
                                                            v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
                                                        }
                                                        holdSnapRunnable = runnable
                                                        mainHandler.postDelayed(runnable, 280L)
                                                    }
                                                }

                                                // Adaptive 60fps..10fps (or 0fps on Survival) live ephemeral nib streaming
                                                val ephemMs = latestEphemeralIntervalMs
                                                val nowMs = System.currentTimeMillis()
                                                if (latestPeerCount >= 2 && ephemMs > 0L && nowMs - lastEphemeralAt >= ephemMs) {
                                                    lastEphemeralAt = nowMs
                                                    latestOnEphemeral(
                                                        CanvasEphemeralFrame(
                                                            boardId = latestBoard.id,
                                                            actorId = "mobile",
                                                            strokeId = meta.wireId,
                                                            tool = meta.tool.wireName,
                                                            color = meta.colorHex,
                                                            size = meta.size.toDouble(),
                                                            opacity = if (meta.tool == MobileCanvasTool.HIGHLIGHTER) 0.34 else null,
                                                            author = "user",
                                                            layer = "ink",
                                                            points = CanvasBoardReducer.compactPoints(meta.rawWorldPts).takeLast(192),
                                                            at = nowMs,
                                                        ),
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            true
                        }

                        MotionEvent.ACTION_POINTER_UP -> {
                            if (gestureMode == "pinch_2f" && event.pointerCount <= 2) {
                                // Prevent jump when lifting 1 of 2 fingers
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
                            val canceled = action == MotionEvent.ACTION_CANCEL
                            val durationMs = event.eventTime - downTimeMs

                            // Check 2-finger tap Undo / 3-finger tap Redo
                            if (!canceled && gestureMode == "pinch_2f" && durationMs <= 240L && maxFingerTravelPx <= 16f * density) {
                                if (maxPointerCountSeen == 2) {
                                    v.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                                    latestOnUndo()
                                } else if (maxPointerCountSeen >= 3) {
                                    v.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                                    latestOnRedo()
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
                                            runCatching { inkView.cancelStroke(sid, event) }
                                        } else if (meta?.snappedStroke != null) {
                                            val snapped = meta.snappedStroke!!
                                            wetMetaMap.remove(sid)
                                            previewShapeStroke = null
                                            latestOnCommit(snapped.copy(bbox = CanvasBoardReducer.computeStrokeBounds(snapped)))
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
                                                ),
                                            )
                                        }
                                    }
                                }
                                "shape" -> {
                                    val committed = previewShapeStroke
                                    previewShapeStroke = null
                                    if (!canceled && committed != null && committed.points.size >= 2) {
                                        val a = committed.points.first()
                                        val b = committed.points.last()
                                        if (hypot(b[0] - a[0], b[1] - a[1]) >= 4.0) {
                                            latestOnCommit(committed.copy(bbox = CanvasBoardReducer.computeStrokeBounds(committed)))
                                        }
                                    }
                                }
                                "eraser" -> {
                                    eraserCursorWorld = null
                                    prevEraseWorld = null
                                }
                                "lasso" -> {
                                    val loop = activeLassoPath
                                    activeLassoPath = emptyList()
                                    if (!canceled && loop.size >= 4) {
                                        val hit = CanvasBoardReducer.hitTestLasso(
                                            strokes = latestBoard.strokes,
                                            nodes = latestBoard.nodes,
                                            polygon = loop,
                                            includeAiLayer = showGradingLayer,
                                        )
                                        lassoSelection = hit.takeIf { it.bounds != null }
                                    }
                                }
                                "lasso_drag" -> {
                                    val (dx, dy) = lassoDragOffset
                                    lassoDragOffset = 0.0 to 0.0
                                    val sel = lassoSelection
                                    if (!canceled && sel != null && sel.strokeIds.isNotEmpty() && (abs(dx) >= 1.0 || abs(dy) >= 1.0)) {
                                        latestOnTranslate(sel.strokeIds, dx, dy)
                                        sel.bounds?.let { b ->
                                            lassoSelection = sel.copy(
                                                bounds = CanvasStrokeBBox(b.minX + dx, b.minY + dy, b.maxX + dx, b.maxY + dy),
                                            )
                                        }
                                    }
                                }
                            }

                            gestureMode = "none"
                            activePointerId = MotionEvent.INVALID_POINTER_ID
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

        // ── Layer 3: Page Header Quick Actions (`P1 · 本页发 AI`) ──
        board.pages?.forEach { page ->
            val topLeft = viewport.worldToScreen(page.x.toDouble(), page.y.toDouble())
            val pillX = topLeft.x.roundToInt()
            val pillY = (topLeft.y - 30f * density).roundToInt()
            if (pillY > -40 && pillY < stageSize.height && pillX < stageSize.width) {
                Row(
                    modifier = Modifier
                        .offset { IntOffset(pillX.coerceAtLeast(8), pillY.coerceAtLeast(8)) }
                        .clip(RoundedCornerShape(8.dp))
                        .background(Pi.c.surface.copy(alpha = 0.94f))
                        .border(0.75.dp, Pi.c.line, RoundedCornerShape(8.dp))
                        .clickable {
                            val pageBox = CanvasStrokeBBox(
                                minX = page.x.toDouble(),
                                minY = page.y.toDouble(),
                                maxX = (page.x + page.w).toDouble(),
                                maxY = (page.y + page.h).toDouble(),
                            )
                            onSubmitRegionToAi(pageBox, page, "grade")
                        }
                        .padding(horizontal = 9.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = "P${page.index + 1}" + (page.title?.let { " · ${it.take(18)}" } ?: ""),
                        style = Pi.t.meta.copy(color = Pi.c.fg2),
                    )
                    Text(
                        text = "本页发 AI",
                        style = Pi.t.meta.copy(color = Pi.c.blue),
                    )
                }
            }
        }

        // ── Layer 4: Contextual Floating Action Bar for Active Lasso Selection ──
        lassoSelection?.bounds?.let { bounds ->
            val dx = lassoDragOffset.first
            val dy = lassoDragOffset.second
            val screenBottomCenter = viewport.worldToScreen((bounds.minX + bounds.maxX) / 2.0 + dx, bounds.maxY + dy)
            val barX = (screenBottomCenter.x - 135f * density).roundToInt().coerceIn(12, max(12, stageSize.width - (280f * density).roundToInt()))
            val barY = (screenBottomCenter.y + 10f * density).roundToInt().coerceIn(12, max(12, stageSize.height - (124f * density).roundToInt()))
            val effectiveRegion = CanvasStrokeBBox(bounds.minX + dx, bounds.minY + dy, bounds.maxX + dx, bounds.maxY + dy)

            Row(
                modifier = Modifier
                    .offset { IntOffset(barX, barY) }
                    .clip(RoundedCornerShape(10.dp))
                    .background(Pi.c.surface)
                    .border(1.dp, Pi.c.line, RoundedCornerShape(10.dp))
                    .padding(horizontal = 6.dp, vertical = 5.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                LassoActionChip("批改此区", Pi.c.blue) {
                    onSubmitRegionToAi(effectiveRegion, null, "grade")
                    lassoSelection = null
                }
                LassoActionChip("提示", Pi.c.fg) {
                    onSubmitRegionToAi(effectiveRegion, null, "hint")
                    lassoSelection = null
                }
                LassoActionChip("生代码/图", Pi.c.fg) {
                    onSubmitRegionToAi(effectiveRegion, null, "sketch")
                    lassoSelection = null
                }
                if (canWrite && lassoSelection?.strokeIds?.isNotEmpty() == true) {
                    LassoActionChip("删除", Pi.c.bad) {
                        val ids = lassoSelection?.strokeIds.orEmpty()
                        lassoSelection = null
                        onEraseStrokeIds(ids)
                    }
                }
            }
        }
    }
}

@Composable
private fun LassoActionChip(label: String, tint: Color, onClick: () -> Unit) {
    Text(
        text = label,
        style = Pi.t.meta.copy(color = tint),
        modifier = Modifier
            .clip(RoundedCornerShape(6.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 8.dp, vertical = 5.dp),
    )
}

private fun drawPaperBackground(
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

    val lineColor = when {
        isBlueprint -> android.graphics.Color.argb(46, 147, 197, 253)
        isDark -> android.graphics.Color.argb(34, 255, 255, 255)
        else -> android.graphics.Color.argb(34, 24, 24, 27)
    }
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = lineColor
        strokeWidth = 1f
    }

    val startX = viewport.panX - floor(viewport.panX / step) * step
    val startY = viewport.panY - floor(viewport.panY / step) * step

    when (pattern) {
        "grid", "isometric" -> {
            var x = startX
            while (x < width) {
                nc.drawLine(x, 0f, x, height, paint)
                x += step
            }
            var y = startY
            while (y < height) {
                nc.drawLine(0f, y, width, y, paint)
                y += step
            }
        }
        "ruled" -> {
            var y = startY
            while (y < height) {
                nc.drawLine(0f, y, width, y, paint)
                y += step * 1.35f
            }
        }
        else -> {
            paint.style = Paint.Style.FILL
            val r = (1.15f * viewport.zoom.coerceIn(0.75f, 1.5f))
            var x = startX
            while (x < width) {
                var y = startY
                while (y < height) {
                    nc.drawCircle(x, y, r, paint)
                    y += step
                }
                x += step
            }
        }
    }
}

private fun drawPagesEdgesAndCards(
    nc: android.graphics.Canvas,
    board: CanvasBoardSnapshot,
    assetBitmaps: Map<String, Bitmap>,
    isDarkSurface: Boolean,
    defaultInkArgb: Int,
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

    // 1. Paginated scratchpad / PDF / exam photo sheets
    board.pages?.forEach { p ->
        val rect = RectF(p.x.toFloat(), p.y.toFloat(), (p.x + p.w).toFloat(), (p.y + p.h).toFloat())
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

    // 2. Directed Bezier Connectors (`edges[]`)
    val nodesById = board.nodes.associateBy { it.id }
    if (board.edges.isNotEmpty()) {
        val edgePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 1.8f
            color = if (isDarkSurface) android.graphics.Color.argb(175, 175, 180, 195) else android.graphics.Color.argb(165, 95, 100, 115)
        }
        for (edge in board.edges) {
            val a = nodesById[edge.from] ?: continue
            val b = nodesById[edge.to] ?: continue
            val x1 = a.x + a.w / 2f
            val y1 = a.y + a.h / 2f
            val x2 = b.x + b.w / 2f
            val y2 = b.y + b.h / 2f
            val path = Path().apply {
                moveTo(x1, y1)
                val mx = (x1 + x2) / 2f
                cubicTo(mx, y1, mx, y2, x2, y2)
            }
            if (edge.style == "dashed") {
                edgePaint.pathEffect = DashPathEffect(floatArrayOf(8f, 5f), 0f)
            } else {
                edgePaint.pathEffect = null
            }
            nc.drawPath(path, edgePaint)
        }
    }

    // 3. Spatial Board Cards (`group`, `note`, `image`, `diagram`, etc.)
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
        val rect = RectF(g.x.toFloat(), g.y.toFloat(), (g.x + g.w).toFloat(), (g.y + g.h).toFloat())
        val (fill, stroke) = toneColors(g.tone, isDarkSurface, isGroup = true)
        nc.drawRoundRect(rect, 14f, 14f, Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL; color = fill })
        nc.drawRoundRect(rect, 14f, 14f, Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = 1.3f; color = stroke })
        g.title?.takeIf { it.isNotBlank() }?.let { t ->
            nc.drawText(t, rect.left + 16f, rect.top + 26f, titlePaint)
        }
    }

    for (node in cards) {
        drawBoardCard(nc, node, assetBitmaps, isDarkSurface, titlePaint, bodyPaint, normalBmpPaint)
    }
}

private fun drawBoardCard(
    nc: android.graphics.Canvas,
    node: CanvasNodeWire,
    assetBitmaps: Map<String, Bitmap>,
    isDarkSurface: Boolean,
    titlePaint: Paint,
    bodyPaint: Paint,
    bmpPaint: Paint,
) {
    val rect = RectF(node.x.toFloat(), node.y.toFloat(), (node.x + node.w).toFloat(), (node.y + node.h).toFloat())
    val (fill, stroke) = toneColors(node.tone, isDarkSurface, isGroup = false)
    nc.drawRoundRect(rect, 12f, 12f, Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL; color = fill })
    nc.drawRoundRect(rect, 12f, 12f, Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = 1.25f; color = stroke })

    nc.withSave {
        clipRect(rect)
        val header = node.title?.takeIf { it.isNotBlank() } ?: "[${node.type}] ${node.id}"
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
                else -> node.caption ?: node.markdown ?: node.filePath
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
