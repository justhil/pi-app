package dev.pi.remote.app.ui.canvas

import android.graphics.Bitmap
import android.graphics.BlendMode
import android.graphics.Canvas
import android.graphics.DashPathEffect
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.os.Build
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.core.graphics.withSave
import androidx.ink.brush.Brush
import androidx.ink.brush.BrushBehavior
import androidx.ink.brush.BrushFamily
import androidx.ink.brush.BrushPaint
import androidx.ink.brush.BrushTip
import androidx.ink.brush.EasingFunction
import androidx.ink.brush.ExperimentalInkCustomBrushApi
import androidx.ink.brush.InputToolType
import androidx.ink.brush.StockBrushes
import androidx.ink.brush.TextureBitmapStore
import androidx.ink.brush.compose.createWithComposeColor
import androidx.ink.rendering.android.canvas.CanvasStrokeRenderer
import androidx.ink.strokes.MutableStrokeInputBatch
import androidx.ink.strokes.Stroke
import androidx.ink.strokes.StrokeInput
import dev.pi.remote.canvas.CanvasBoardReducer
import dev.pi.remote.canvas.CanvasStrokeEngine
import dev.pi.remote.protocol.CanvasBoardSnapshot
import dev.pi.remote.protocol.CanvasNodeWire
import dev.pi.remote.protocol.CanvasStroke
import dev.pi.remote.protocol.CanvasStrokeBBox
import java.io.ByteArrayOutputStream
import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * Bidirectional bridge between Pi's cross-platform `.canvas.json` vector stroke schema
 * and Google Jetpack `androidx.ink` 1.0.0 (`StockBrushes` + custom `BrushFamily` nibs for
 * calligraphic fountain, velocity-thinning rollerball, and tapered brush pen), plus
 * high-DPI offscreen board/region PNG/WebP rasterization.
 */
object InkInterop {

    val NoOpTextureStore: TextureBitmapStore = TextureBitmapStore { null }

    @OptIn(ExperimentalInkCustomBrushApi::class)
    private val fountainFamilyLazy: BrushFamily? by lazy {
        runCatching {
            val pressureMod = BrushBehavior.builder()
                .setSource(BrushBehavior.Source.NORMALIZED_PRESSURE)
                .setSourceValueRangeStart(0f)
                .setSourceValueRangeEnd(1f)
                .setTarget(BrushBehavior.Target.SIZE_MULTIPLIER)
                .setTargetModifierRangeStart(0.58f)
                .setTargetModifierRangeEnd(1.32f)
                .setResponseCurve(EasingFunction.Predefined.EASE_IN_OUT)
                .setResponseTimeMillis(16L)
                .build()
            val tip = BrushTip.builder()
                .setScaleX(0.28f)
                .setScaleY(1.0f)
                .setCornerRounding(0.32f)
                .setRotationDegrees(35f)
                .setBehaviors(listOf(pressureMod, StockBrushes.predictionFadeOutBehavior))
                .build()
            BrushFamily(tip = tip, paint = BrushPaint(), clientBrushFamilyId = "pi-fountain-v1")
        }.getOrNull()
    }

    @OptIn(ExperimentalInkCustomBrushApi::class)
    private val speedFamilyLazy: BrushFamily? by lazy {
        runCatching {
            val speedThinning = BrushBehavior.builder()
                .setSource(BrushBehavior.Source.SPEED_IN_MULTIPLES_OF_BRUSH_SIZE_PER_SECOND)
                .setSourceValueRangeStart(0f)
                .setSourceValueRangeEnd(36f)
                .setTarget(BrushBehavior.Target.SIZE_MULTIPLIER)
                .setTargetModifierRangeStart(1.08f)
                .setTargetModifierRangeEnd(0.36f)
                .setResponseCurve(EasingFunction.Predefined.EASE_OUT)
                .setResponseTimeMillis(26L)
                .build()
            val pressureSubtle = BrushBehavior.builder()
                .setSource(BrushBehavior.Source.NORMALIZED_PRESSURE)
                .setSourceValueRangeStart(0f)
                .setSourceValueRangeEnd(1f)
                .setTarget(BrushBehavior.Target.SIZE_MULTIPLIER)
                .setTargetModifierRangeStart(0.75f)
                .setTargetModifierRangeEnd(1.18f)
                .setResponseCurve(EasingFunction.Predefined.LINEAR)
                .build()
            val tip = BrushTip.builder()
                .setScaleX(1.0f)
                .setScaleY(1.0f)
                .setCornerRounding(1.0f)
                .setBehaviors(listOf(speedThinning, pressureSubtle, StockBrushes.predictionFadeOutBehavior))
                .build()
            BrushFamily(tip = tip, paint = BrushPaint(), clientBrushFamilyId = "pi-speed-v1")
        }.getOrNull()
    }

    @OptIn(ExperimentalInkCustomBrushApi::class)
    private val taperFamilyLazy: BrushFamily? by lazy {
        runCatching {
            val pressureExpressive = BrushBehavior.builder()
                .setSource(BrushBehavior.Source.NORMALIZED_PRESSURE)
                .setSourceValueRangeStart(0f)
                .setSourceValueRangeEnd(1f)
                .setTarget(BrushBehavior.Target.SIZE_MULTIPLIER)
                .setTargetModifierRangeStart(0.38f)
                .setTargetModifierRangeEnd(1.42f)
                .setResponseCurve(EasingFunction.Predefined.EASE_IN_OUT)
                .setResponseTimeMillis(14L)
                .build()
            val tailTaper = BrushBehavior.builder()
                .setSource(BrushBehavior.Source.DISTANCE_REMAINING_IN_MULTIPLES_OF_BRUSH_SIZE)
                .setSourceValueRangeStart(0f)
                .setSourceValueRangeEnd(4.5f)
                .setTarget(BrushBehavior.Target.SIZE_MULTIPLIER)
                .setTargetModifierRangeStart(0.18f)
                .setTargetModifierRangeEnd(1.0f)
                .setResponseCurve(EasingFunction.Predefined.EASE_OUT)
                .build()
            val tip = BrushTip.builder()
                .setScaleX(1.0f)
                .setScaleY(1.0f)
                .setCornerRounding(1.0f)
                .setBehaviors(listOf(pressureExpressive, tailTaper, StockBrushes.predictionFadeOutBehavior))
                .build()
            BrushFamily(tip = tip, paint = BrushPaint(), clientBrushFamilyId = "pi-taper-v1")
        }.getOrNull()
    }

    @OptIn(ExperimentalInkCustomBrushApi::class)
    private val rawLinearPenFamilyLazy: BrushFamily? by lazy {
        runCatching {
            val linearPressure = BrushBehavior.builder()
                .setSource(BrushBehavior.Source.NORMALIZED_PRESSURE)
                .setSourceValueRangeStart(0f)
                .setSourceValueRangeEnd(1f)
                .setTarget(BrushBehavior.Target.SIZE_MULTIPLIER)
                .setTargetModifierRangeStart(0.4f)
                .setTargetModifierRangeEnd(1.15f)
                .setResponseCurve(EasingFunction.Predefined.LINEAR)
                .build()
            val tip = BrushTip.builder()
                .setScaleX(1.0f)
                .setScaleY(1.0f)
                .setCornerRounding(1.0f)
                .setBehaviors(listOf(linearPressure))
                .build()
            BrushFamily(tip = tip, paint = BrushPaint(), clientBrushFamilyId = "pi-raw-pen-v1")
        }.getOrNull()
    }

    @OptIn(ExperimentalInkCustomBrushApi::class)
    private val rawHighlighterFamilyLazy: BrushFamily? by lazy {
        runCatching {
            val tip = BrushTip.builder()
                .setScaleX(0.25f)
                .setScaleY(1.0f)
                .setCornerRounding(0.2f)
                .setRotationDegrees(25f)
                .build()
            BrushFamily(tip = tip, paint = BrushPaint(), clientBrushFamilyId = "pi-raw-hl-v1")
        }.getOrNull()
    }

    fun resolveBrushFamily(tool: String, brushId: String?, rawInput: Boolean = false): BrushFamily {
        if (rawInput) {
            return if (tool == "highlighter") {
                rawHighlighterFamilyLazy ?: StockBrushes.highlighter()
            } else if (brushId == "dashed") {
                StockBrushes.dashedLine()
            } else {
                rawLinearPenFamilyLazy ?: StockBrushes.marker()
            }
        }
        if (tool == "highlighter") return StockBrushes.highlighter()
        return when (brushId) {
            "fountain" -> fountainFamilyLazy ?: StockBrushes.pressurePen()
            "speed" -> speedFamilyLazy ?: StockBrushes.pressurePen()
            "taper" -> taperFamilyLazy ?: StockBrushes.pressurePen()
            "fineliner" -> StockBrushes.marker()
            "dashed" -> StockBrushes.dashedLine()
            else -> StockBrushes.pressurePen()
        }
    }

    fun parseInkColor(raw: String, defaultInk: Color): Color {
        val trimmed = raw.trim()
        if (trimmed.isEmpty() || trimmed == "ink" || trimmed == "currentColor") return defaultInk
        return runCatching {
            Color(android.graphics.Color.parseColor(trimmed))
        }.getOrDefault(defaultInk)
    }

    fun createInkBrush(
        tool: String,
        brushId: String? = null,
        colorHex: String,
        size: Float,
        opacity: Float? = null,
        defaultInk: Color,
        rawInput: Boolean = false,
    ): Brush {
        val isHighlighter = tool == "highlighter"
        val baseColor = parseInkColor(colorHex, defaultInk)
        val alpha = opacity ?: if (isHighlighter) 0.34f else 1f
        val effectiveColor = baseColor.copy(alpha = alpha.coerceIn(0.05f, 1f))
        val safeSize = size.coerceIn(1f, 80f)
        val epsilon = min(0.12f, safeSize * 0.25f).coerceAtLeast(0.01f)
        val family = resolveBrushFamily(tool, brushId, rawInput = rawInput)
        return Brush.createWithComposeColor(
            family = family,
            color = effectiveColor,
            size = safeSize,
            epsilon = epsilon,
        )
    }

    /** Convert a wire `CanvasStroke` into an `androidx.ink.strokes.Stroke` (for freehand pen/highlighter). */
    fun wireToInkStroke(wire: CanvasStroke, defaultInk: Color): Stroke? {
        if (wire.tool != "pen" && wire.tool != "highlighter") return null
        if (wire.brush == "laser") return null
        if (wire.points.isEmpty()) return null

        val brush = try {
            createInkBrush(
                tool = wire.tool,
                brushId = wire.brush,
                colorHex = wire.color,
                size = wire.size.toFloat(),
                opacity = wire.opacity?.toFloat(),
                defaultInk = defaultInk,
                rawInput = wire.rawInput == true,
            )
        } catch (_: Throwable) {
            return null
        }
        val hasReal = wire.hasRealPressure == true && wire.tool == "pen" &&
            wire.brush != "fineliner" && wire.brush != "dashed"
        val batch = try {
            MutableStrokeInputBatch()
        } catch (_: Throwable) {
            return null
        }
        val toolType = if (hasReal) InputToolType.STYLUS else InputToolType.TOUCH
        var timeMs = 0L
        var lastX = Float.NaN
        var lastY = Float.NaN

        for (i in wire.points.indices) {
            val pt = wire.points[i]
            if (pt.size < 2) continue
            var x = pt[0].toFloat()
            var y = pt[1].toFloat()
            if (!x.isFinite() || !y.isFinite()) continue
            if (!lastX.isNaN() && x == lastX && y == lastY) {
                x += 0.05f
            }
            val pressure = if (hasReal) {
                pt.getOrElse(2) { 0.5 }.toFloat().coerceIn(0.02f, 1f)
            } else {
                StrokeInput.NO_PRESSURE
            }
            runCatching {
                batch.add(
                    type = toolType,
                    x = x,
                    y = y,
                    elapsedTimeMillis = timeMs,
                    strokeUnitLengthCm = 0.015875f,
                    pressure = pressure,
                    tiltRadians = StrokeInput.NO_TILT,
                    orientationRadians = StrokeInput.NO_ORIENTATION,
                )
                lastX = x
                lastY = y
                timeMs += 8L
            }
        }

        if (batch.isEmpty()) return null
        return try {
            Stroke(brush, batch)
        } catch (_: Throwable) {
            null
        }
    }

    /**
     * Sub-50-microsecond local-first extraction of raw coordinates + bounding box on the UI thread
     * (zero 4D RDP or ribbon tangent math on the UI thread; exact finished `Stroke` mesh is pinned directly!).
     */
    fun inkStrokeToFastLocalWire(
        id: String,
        stroke: Stroke,
        tool: String,
        brushId: String? = null,
        colorHex: String,
        size: Double,
        opacity: Double?,
        createdAt: Long = System.currentTimeMillis(),
    ): CanvasStroke {
        val inputs = stroke.inputs
        val hasPressure = inputs.hasPressure()
        val scratch = StrokeInput()
        val raw = ArrayList<List<Double>>(inputs.size)
        var minX = Double.POSITIVE_INFINITY
        var minY = Double.POSITIVE_INFINITY
        var maxX = Double.NEGATIVE_INFINITY
        var maxY = Double.NEGATIVE_INFINITY
        for (i in 0 until inputs.size) {
            inputs.populate(i, scratch)
            val x = scratch.x.toDouble()
            val y = scratch.y.toDouble()
            if (x < minX) minX = x
            if (y < minY) minY = y
            if (x > maxX) maxX = x
            if (y > maxY) maxY = y
            val p = if (hasPressure && scratch.pressure in 0f..1f) scratch.pressure.toDouble() else 0.5
            raw.add(listOf(x, y, p))
        }
        val pad = size * 0.65
        val bbox = if (minX.isFinite()) {
            CanvasStrokeBBox(minX - pad, minY - pad, maxX + pad, maxY + pad)
        } else null
        return CanvasStroke(
            id = id,
            tool = tool,
            color = colorHex,
            size = size,
            opacity = opacity,
            author = "user",
            layer = "ink",
            hasRealPressure = hasPressure,
            points = raw,
            bbox = bbox,
            createdAt = createdAt,
            brush = brushId,
        )
    }

    /** Run 4D width-aware corner-preserving RDP simplification off the UI thread (`Dispatchers.Default`) before network sync. */
    fun simplifyWireForSync(wire: CanvasStroke, drawScale: Double = 1.0): CanvasStroke {
        if (wire.rawInput == true || wire.points.size <= 10 || (wire.tool != "pen" && wire.tool != "highlighter") || wire.straight == true) {
            return wire
        }
        val simplified = if (wire.tool == "highlighter") {
            CanvasBoardReducer.compactPoints(wire.points, 0.45 * max(0.25, drawScale))
        } else {
            CanvasStrokeEngine.simplifyStrokePoints(
                points = wire.points,
                brush = wire.brush ?: "gel",
                size = wire.size,
                hasRealPressure = wire.hasRealPressure == true,
                scale = drawScale,
            )
        }
        return wire.copy(points = simplified)
    }

    /** Extract simplified world-space `CanvasStroke` points from a finished `androidx.ink.strokes.Stroke`. */
    fun inkStrokeToWire(
        id: String,
        stroke: Stroke,
        tool: String,
        brushId: String? = null,
        colorHex: String,
        size: Double,
        opacity: Double?,
        drawScale: Double = 1.0,
        createdAt: Long = System.currentTimeMillis(),
    ): CanvasStroke = simplifyWireForSync(
        inkStrokeToFastLocalWire(id, stroke, tool, brushId, colorHex, size, opacity, createdAt),
        drawScale,
    )

    /** Draw luminous transient laser pointer trail in world coordinates. */
    fun drawLaserTrailWorld(canvas: Canvas, points: List<List<Double>>, baseSize: Double, fadeAlpha: Float = 1f) {
        val pts = points.filter { it.size >= 2 }
        if (pts.isEmpty()) return
        val a = fadeAlpha.coerceIn(0f, 1f)
        if (a <= 0.01f) return

        if (pts.size == 1) {
            val x = pts[0][0].toFloat()
            val y = pts[0][1].toFloat()
            canvas.drawCircle(x, y, (baseSize * 1.8).toFloat(), Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = android.graphics.Color.argb((85 * a).roundToInt(), 244, 63, 94)
            })
            canvas.drawCircle(x, y, (baseSize * 0.7).toFloat(), Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = android.graphics.Color.argb((235 * a).roundToInt(), 225, 29, 72)
            })
            return
        }

        val path = Path().apply {
            moveTo(pts[0][0].toFloat(), pts[0][1].toFloat())
            for (i in 1 until pts.size) {
                val prev = pts[i - 1]
                val curr = pts[i]
                quadTo(
                    prev[0].toFloat(),
                    prev[1].toFloat(),
                    ((prev[0] + curr[0]) * 0.5).toFloat(),
                    ((prev[1] + curr[1]) * 0.5).toFloat(),
                )
            }
            val last = pts.last()
            lineTo(last[0].toFloat(), last[1].toFloat())
        }
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        // Outer crimson halo
        paint.strokeWidth = max(8f, (baseSize * 2.6).toFloat())
        paint.color = android.graphics.Color.argb((78 * a).roundToInt(), 244, 63, 94)
        canvas.drawPath(path, paint)
        // Bright laser body
        paint.strokeWidth = max(3f, baseSize.toFloat())
        paint.color = android.graphics.Color.argb((235 * a).roundToInt(), 225, 29, 72)
        canvas.drawPath(path, paint)
        // White-hot filament core
        paint.strokeWidth = max(1.2f, (baseSize * 0.38).toFloat())
        paint.color = android.graphics.Color.argb((225 * a).roundToInt(), 255, 241, 242)
        canvas.drawPath(path, paint)
    }

    /** Draw geometric non-freehand shapes (`line`, `arrow`, `rect`, `ellipse`) onto a native `android.graphics.Canvas` in world space. */
    fun drawGeometricShapeWorld(canvas: Canvas, stroke: CanvasStroke, defaultInkArgb: Int) {
        if (stroke.points.size < 2) return
        val a = stroke.points.first()
        val b = stroke.points.last()
        if (a.size < 2 || b.size < 2) return
        val x0 = a[0].toFloat()
        val y0 = a[1].toFloat()
        val x1 = b[0].toFloat()
        val y1 = b[1].toFloat()

        val baseColor = if (stroke.color.isBlank() || stroke.color == "ink" || stroke.color == "currentColor") {
            defaultInkArgb
        } else {
            runCatching { android.graphics.Color.parseColor(stroke.color) }.getOrDefault(defaultInkArgb)
        }
        val alpha = ((stroke.opacity ?: 1.0).coerceIn(0.05, 1.0) * 255.0).roundToInt()
        val dashEffect = if (stroke.brush == "dashed") {
            DashPathEffect(
                floatArrayOf(max(7f, (stroke.size * 2.8).toFloat()), max(5.5f, (stroke.size * 2.1).toFloat())),
                0f,
            )
        } else null
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = stroke.size.toFloat().coerceAtLeast(1f)
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
            color = (baseColor and 0x00FFFFFF) or (alpha shl 24)
            pathEffect = dashEffect
        }

        when (stroke.tool) {
            "line", "arrow" -> {
                canvas.drawLine(x0, y0, x1, y1, paint)
                if (stroke.tool == "arrow") {
                    paint.pathEffect = null
                    val ang = atan2((y1 - y0).toDouble(), (x1 - x0).toDouble())
                    val headLen = max(10.0, stroke.size * 3.4)
                    val spread = PI / 6.5
                    val hx1 = (x1 - headLen * cos(ang - spread)).toFloat()
                    val hy1 = (y1 - headLen * sin(ang - spread)).toFloat()
                    val hx2 = (x1 - headLen * cos(ang + spread)).toFloat()
                    val hy2 = (y1 - headLen * sin(ang + spread)).toFloat()
                    val path = Path().apply {
                        moveTo(hx1, hy1)
                        lineTo(x1, y1)
                        lineTo(hx2, hy2)
                    }
                    canvas.drawPath(path, paint)
                }
            }
            "rect" -> {
                val rect = RectF(min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1))
                canvas.drawRoundRect(rect, 6f, 6f, paint)
            }
            "ellipse" -> {
                val rect = RectF(min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1))
                canvas.drawOval(rect, paint)
            }
        }
    }

    /** Variable-width ribbon & dashed fallback when `libink.so` is absent (e.g. desktop JVM Robolectric tests). */
    fun drawFallbackFreehandWorld(canvas: Canvas, stroke: CanvasStroke, defaultInkArgb: Int) {
        if (stroke.points.isEmpty()) return
        if (stroke.brush == "laser") {
            drawLaserTrailWorld(canvas, stroke.points, stroke.size, (stroke.opacity ?: 1.0).toFloat())
            return
        }
        val baseColor = if (stroke.color.isBlank() || stroke.color == "ink" || stroke.color == "currentColor") {
            defaultInkArgb
        } else {
            runCatching { android.graphics.Color.parseColor(stroke.color) }.getOrDefault(defaultInkArgb)
        }
        val alphaPct = stroke.opacity ?: if (stroke.tool == "highlighter") 0.34 else 1.0
        val alpha = (alphaPct.coerceIn(0.05, 1.0) * 255.0).roundToInt()
        val resolvedArgb = (baseColor and 0x00FFFFFF) or (alpha shl 24)

        val pts = stroke.points.filter { it.size >= 2 }
        if (pts.isEmpty()) return
        if (pts.size == 1) {
            canvas.drawCircle(
                pts[0][0].toFloat(),
                pts[0][1].toFloat(),
                (stroke.size / 2.0).toFloat(),
                Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL; color = resolvedArgb },
            )
            return
        }

        if (stroke.brush == "dashed" || stroke.tool == "highlighter") {
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.STROKE
                strokeWidth = stroke.size.toFloat().coerceAtLeast(1f)
                strokeCap = if (stroke.tool == "highlighter") Paint.Cap.SQUARE else Paint.Cap.ROUND
                strokeJoin = Paint.Join.ROUND
                color = resolvedArgb
                if (stroke.brush == "dashed") {
                    pathEffect = DashPathEffect(
                        floatArrayOf(max(7f, (stroke.size * 2.8).toFloat()), max(5.5f, (stroke.size * 2.1).toFloat())),
                        0f,
                    )
                }
            }
            val path = Path().apply {
                moveTo(pts[0][0].toFloat(), pts[0][1].toFloat())
                for (i in 1 until pts.size) {
                    val prev = pts[i - 1]
                    val curr = pts[i]
                    if (stroke.straight == true) {
                        lineTo(curr[0].toFloat(), curr[1].toFloat())
                    } else {
                        quadTo(
                            prev[0].toFloat(),
                            prev[1].toFloat(),
                            ((prev[0] + curr[0]) / 2.0).toFloat(),
                            ((prev[1] + curr[1]) / 2.0).toFloat(),
                        )
                    }
                }
                lineTo(pts.last()[0].toFloat(), pts.last()[1].toFloat())
            }
            canvas.drawPath(path, paint)
            return
        }

        // Render authentic variable-width ribbon via shared `CanvasStrokeEngine.buildStrokeRibbon`
        val rib = CanvasStrokeEngine.buildStrokeRibbon(stroke, finished = true)
        val n = rib.pointCount
        if (n < 2) return
        val ribbonPath = Path().apply {
            moveTo(rib.leftRail[0], rib.leftRail[1])
            for (i in 1 until n) {
                val lx0 = rib.leftRail[2 * (i - 1)]
                val ly0 = rib.leftRail[2 * (i - 1) + 1]
                val lx1 = rib.leftRail[2 * i]
                val ly1 = rib.leftRail[2 * i + 1]
                quadTo(lx0, ly0, (lx0 + lx1) * 0.5f, (ly0 + ly1) * 0.5f)
            }
            lineTo(rib.leftRail[2 * (n - 1)], rib.leftRail[2 * (n - 1) + 1])
            lineTo(rib.rightRail[2 * (n - 1)], rib.rightRail[2 * (n - 1) + 1])
            for (i in n - 2 downTo 0) {
                val rx0 = rib.rightRail[2 * (i + 1)]
                val ry0 = rib.rightRail[2 * (i + 1) + 1]
                val rx1 = rib.rightRail[2 * i]
                val ry1 = rib.rightRail[2 * i + 1]
                quadTo(rx0, ry0, (rx0 + rx1) * 0.5f, (ry0 + ry1) * 0.5f)
            }
            close()
        }
        val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = resolvedArgb
        }
        canvas.drawPath(ribbonPath, fillPaint)
        canvas.drawCircle(rib.centerline[0], rib.centerline[1], rib.halfWidths[0], fillPaint)
        canvas.drawCircle(rib.centerline[2 * (n - 1)], rib.centerline[2 * (n - 1) + 1], rib.halfWidths[n - 1], fillPaint)
    }

    /** Compute tight world bounds covering all pages, cards, and visible strokes on a board. */
    fun computeBoardWorldBounds(board: CanvasBoardSnapshot, includeAiLayer: Boolean = true): CanvasStrokeBBox {
        var minX = Double.POSITIVE_INFINITY
        var minY = Double.POSITIVE_INFINITY
        var maxX = Double.NEGATIVE_INFINITY
        var maxY = Double.NEGATIVE_INFINITY

        board.pages?.forEach { p ->
            minX = min(minX, p.x.toDouble())
            minY = min(minY, p.y.toDouble())
            maxX = max(maxX, (p.x + p.w).toDouble())
            maxY = max(maxY, (p.y + p.h).toDouble())
        }
        board.nodes.forEach { n ->
            minX = min(minX, n.x.toDouble())
            minY = min(minY, n.y.toDouble())
            maxX = max(maxX, (n.x + n.w).toDouble())
            maxY = max(maxY, (n.y + n.h).toDouble())
        }
        board.strokes.forEach { s ->
            if (!includeAiLayer && (s.author == "ai" || s.layer == "grading")) return@forEach
            val b = s.bbox ?: CanvasBoardReducer.computeStrokeBounds(s)
            minX = min(minX, b.minX)
            minY = min(minY, b.minY)
            maxX = max(maxX, b.maxX)
            maxY = max(maxY, b.maxY)
        }

        if (!minX.isFinite()) {
            return CanvasStrokeBBox(0.0, 0.0, 840.0, 1188.0)
        }
        return CanvasStrokeBBox(minX, minY, max(minX + 160.0, maxX), max(minY + 160.0, maxY))
    }

    @Suppress("DEPRECATION")
    private fun webpLossyFormat(): Bitmap.CompressFormat =
        if (android.os.Build.VERSION.SDK_INT >= 30) Bitmap.CompressFormat.WEBP_LOSSY else Bitmap.CompressFormat.WEBP

    fun renderBoardRegionToPng(
        board: CanvasBoardSnapshot,
        assetBitmaps: Map<String, Bitmap>,
        region: CanvasStrokeBBox? = null,
        includeAiLayer: Boolean = board.hideGradingLayer != true,
        maxEdgePx: Int = 1800,
        useWebp: Boolean = false,
        quality: Int = 88,
    ): ByteArray {
        val target = region ?: computeBoardWorldBounds(board, includeAiLayer)
        val pad = 28.0
        val wx = (target.minX - pad).toFloat()
        val wy = (target.minY - pad).toFloat()
        val ww = max(160f, (target.maxX - target.minX + pad * 2.0).toFloat())
        val wh = max(160f, (target.maxY - target.minY + pad * 2.0).toFloat())

        val scale = min(2.0f, maxEdgePx.toFloat() / max(ww, wh)).coerceAtLeast(0.5f)
        val outW = (ww * scale).roundToInt().coerceIn(160, maxEdgePx)
        val outH = (wh * scale).roundToInt().coerceIn(160, maxEdgePx)

        val bmp = Bitmap.createBitmap(outW, outH, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        canvas.drawColor(android.graphics.Color.WHITE)

        val worldToBitmap = Matrix().apply {
            postTranslate(-wx, -wy)
            postScale(scale, scale)
        }

        val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 1.4f
            color = android.graphics.Color.argb(90, 110, 110, 120)
        }
        val cardFillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = android.graphics.Color.argb(245, 250, 250, 252)
        }
        val titlePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = android.graphics.Color.rgb(24, 24, 27)
            textSize = 13.5f
            isFakeBoldText = true
        }
        val bodyPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = android.graphics.Color.rgb(55, 55, 62)
            textSize = 12.2f
        }
        val bmpPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)

        canvas.withSave {
            concat(worldToBitmap)

            board.pages?.forEach { page ->
                val rect = RectF(page.x.toFloat(), page.y.toFloat(), (page.x + page.w).toFloat(), (page.y + page.h).toFloat())
                drawRoundRect(rect, 8f, 8f, borderPaint)
                page.backgroundFilePath?.let { path ->
                    assetBitmaps[path]?.let { pb ->
                        drawBitmap(pb, null, fitCenterRect(pb.width, pb.height, rect), bmpPaint)
                    }
                }
            }

            val nodesById = board.nodes.associateBy { it.id }
            val edgePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.STROKE
                strokeWidth = 1.8f
                color = android.graphics.Color.argb(165, 100, 100, 116)
            }
            board.edges.forEach { e ->
                val from = nodesById[e.from] ?: return@forEach
                val to = nodesById[e.to] ?: return@forEach
                drawLine(
                    from.x + from.w / 2f,
                    from.y + from.h / 2f,
                    to.x + to.w / 2f,
                    to.y + to.h / 2f,
                    edgePaint,
                )
            }

            board.nodes.forEach { node ->
                drawCardInWorld(this, node, assetBitmaps, cardFillPaint, borderPaint, titlePaint, bodyPaint, bmpPaint)
            }
        }

        val renderer = try {
            CanvasStrokeRenderer.create(NoOpTextureStore)
        } catch (_: Throwable) {
            null
        }
        val darkInkColor = Color(0xFF18181B)
        val darkInkArgb = darkInkColor.toArgb()
        val multiplyPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            if (Build.VERSION.SDK_INT >= 29) {
                blendMode = BlendMode.MULTIPLY
            }
        }

        board.strokes.forEach { s ->
            if (!includeAiLayer && (s.author == "ai" || s.layer == "grading")) return@forEach
            if (s.tool == "pen" || s.tool == "highlighter") {
                val ink = if (renderer != null) wireToInkStroke(s, darkInkColor) else null
                if (renderer != null && ink != null) {
                    if (s.tool == "highlighter") {
                        val layerId = canvas.saveLayer(0f, 0f, outW.toFloat(), outH.toFloat(), multiplyPaint)
                        canvas.withSave {
                            concat(worldToBitmap)
                            renderer.draw(canvas = this, stroke = ink, strokeToScreenTransform = worldToBitmap)
                        }
                        canvas.restoreToCount(layerId)
                    } else {
                        canvas.withSave {
                            concat(worldToBitmap)
                            renderer.draw(canvas = this, stroke = ink, strokeToScreenTransform = worldToBitmap)
                        }
                    }
                } else {
                    canvas.withSave {
                        concat(worldToBitmap)
                        drawFallbackFreehandWorld(this, s, darkInkArgb)
                    }
                }
            } else {
                canvas.withSave {
                    concat(worldToBitmap)
                    drawGeometricShapeWorld(this, s, darkInkArgb)
                }
            }
        }

        val out = ByteArrayOutputStream()
        if (useWebp) {
            bmp.compress(webpLossyFormat(), quality.coerceIn(60, 96), out)
        } else {
            bmp.compress(Bitmap.CompressFormat.PNG, 100, out)
        }
        bmp.recycle()
        return out.toByteArray()
    }

    private fun drawCardInWorld(
        canvas: Canvas,
        node: CanvasNodeWire,
        assetBitmaps: Map<String, Bitmap>,
        fillPaint: Paint,
        borderPaint: Paint,
        titlePaint: Paint,
        bodyPaint: Paint,
        bmpPaint: Paint,
    ) {
        val rect = RectF(node.x.toFloat(), node.y.toFloat(), (node.x + node.w).toFloat(), (node.y + node.h).toFloat())
        if (node.type != "group") {
            canvas.drawRoundRect(rect, 12f, 12f, fillPaint)
        }
        canvas.drawRoundRect(rect, 12f, 12f, borderPaint)
        val title = node.title ?: node.id
        canvas.withSave {
            clipRect(rect)
            drawText(title, rect.left + 14f, rect.top + 22f, titlePaint)
            val bitmap = node.filePath?.let { assetBitmaps[it] }
            if (bitmap != null) {
                val imgBox = RectF(rect.left + 10f, rect.top + 32f, rect.right - 10f, rect.bottom - 10f)
                if (imgBox.width() > 8f && imgBox.height() > 8f) {
                    drawBitmap(bitmap, null, fitCenterRect(bitmap.width, bitmap.height, imgBox), bmpPaint)
                }
            } else {
                val body = (node.markdown ?: node.caption ?: node.code).orEmpty()
                if (body.isNotBlank()) {
                    var y = rect.top + 44f
                    for (line in body.lines().take(18)) {
                        if (y > rect.bottom - 10f) break
                        drawText(line.take(90), rect.left + 14f, y, bodyPaint)
                        y += 17f
                    }
                }
            }
        }
    }

    private fun fitCenterRect(srcW: Int, srcH: Int, dst: RectF): RectF {
        if (srcW <= 0 || srcH <= 0) return dst
        val scale = min(dst.width() / srcW.toFloat(), dst.height() / srcH.toFloat())
        val w = srcW * scale
        val h = srcH * scale
        val cx = dst.centerX()
        val cy = dst.centerY()
        return RectF(cx - w / 2f, cy - h / 2f, cx + w / 2f, cy + h / 2f)
    }
}
