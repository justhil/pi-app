package dev.pi.remote.canvas

import dev.pi.remote.protocol.CanvasStroke
import dev.pi.remote.protocol.CanvasStrokeBBox
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.acos
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.round
import kotlin.math.sign
import kotlin.math.sqrt

/**
 * Scale- and zoom-independent freehand geometric shape recognizer ("280ms hold to snap").
 * Adapted from `shardulvs/xnotes-android` (`ShapeRecognizer.kt`, MIT License), mirrored 1:1
 * with `packages/shared/canvas-shape-recognizer.ts` so desktop and mobile snap identically.
 */
object CanvasShapeRecognizer {

    data class Pt(val x: Double, val y: Double)

    enum class Kind { LINE, ARROW, RECT, ELLIPSE, POLYLINE, CURVE }

    data class RecognizedShape(
        val kind: Kind,
        val tool: String,
        val start: Pt,
        val end: Pt,
        val vertices: List<Pt>? = null,
    )

    private const val MIN_POINTS = 8
    private const val MIN_DIAGONAL = 24.0
    private const val CLOSED_GAP_FRAC = 0.22
    private const val LINE_DEV_FRAC = 0.08
    private const val RESAMPLE_N = 64
    private const val FINE_RESAMPLE_N = 128
    private val FINE_CORNER_K = intArrayOf(5, 3, 2)
    private const val FINE_MAX_VERTS = 6
    private const val ELLIPSE_RESIDUAL_FRAC = 0.11
    private val CORNER_ANGLE_RAD = 50.0 * PI / 180.0
    private val SHARP_CORNER_RAD = 42.0 * PI / 180.0
    private const val CIRCLE_ASPECT_MIN = 0.80
    private const val RECT_CORNER_FRAC = 0.14
    private const val RECT_CORNER_SHORT_FRAC = 0.36
    private val AXIS_SNAP_RAD = 8.0 * PI / 180.0
    private const val EDGE_DEV_FRAC = 0.065
    private const val EDGE_DEV_SHORT_FRAC = 0.25
    private const val CORNER_FIT_TRIM = 0.22
    private const val MAX_POLY_VERTS = 8

    private fun round1(v: Double): Double = round(v * 10.0) / 10.0

    private fun dist(a: Pt, b: Pt): Double = hypot(b.x - a.x, b.y - a.y)

    private fun pointToSegmentDist(p: Pt, a: Pt, b: Pt): Double {
        val dx = b.x - a.x
        val dy = b.y - a.y
        val lenSq = dx * dx + dy * dy
        if (lenSq <= 1e-6) return dist(p, a)
        val t = (((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq).coerceIn(0.0, 1.0)
        return hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
    }

    fun resampleByArcLength(pts: List<Pt>, count: Int): List<Pt> {
        if (pts.size <= 1 || count <= 1) return pts.toList()
        val cum = DoubleArray(pts.size)
        for (i in 1 until pts.size) {
            cum[i] = cum[i - 1] + dist(pts[i - 1], pts[i])
        }
        val total = cum.last()
        if (total <= 1e-5) return pts.take(2)

        val out = ArrayList<Pt>(count)
        out.add(pts.first())
        var seg = 1
        for (k in 1 until count - 1) {
            val target = total * k.toDouble() / (count - 1).toDouble()
            while (seg < pts.size - 1 && cum[seg] < target) seg++
            val prevLen = cum[seg - 1]
            val span = max(1e-9, cum[seg] - prevLen)
            val t = (target - prevLen) / span
            out.add(
                Pt(
                    pts[seg - 1].x + (pts[seg].x - pts[seg - 1].x) * t,
                    pts[seg - 1].y + (pts[seg].y - pts[seg - 1].y) * t,
                ),
            )
        }
        out.add(pts.last())
        return out
    }

    fun snapAxisAligned(a: Pt, b: Pt): Pt {
        val dx = b.x - a.x
        val dy = b.y - a.y
        val len = hypot(dx, dy)
        if (len < 4.0) return b
        val ang = atan2(abs(dy), abs(dx))
        if (ang <= AXIS_SNAP_RAD) {
            val s = if (dx == 0.0) 1.0 else sign(dx)
            return Pt(round1(a.x + s * len), round1(a.y))
        }
        if (PI / 2.0 - ang <= AXIS_SNAP_RAD) {
            val s = if (dy == 0.0) 1.0 else sign(dy)
            return Pt(round1(a.x), round1(a.y + s * len))
        }
        return Pt(round1(b.x), round1(b.y))
    }

    private fun turnAngleAt(pts: List<Pt>, idx: Int, win: Int, closed: Boolean): Double {
        val n = pts.size
        fun getPt(i: Int): Pt {
            if (closed) {
                val m = n - 1
                return pts[((i % m) + m) % m]
            }
            return pts[i.coerceIn(0, n - 1)]
        }
        val prev = getPt(idx - win)
        val curr = getPt(idx)
        val next = getPt(idx + win)
        val v1x = curr.x - prev.x
        val v1y = curr.y - prev.y
        val v2x = next.x - curr.x
        val v2y = next.y - curr.y
        val l1 = hypot(v1x, v1y)
        val l2 = hypot(v2x, v2y)
        if (l1 < 1e-4 || l2 < 1e-4) return 0.0
        val cos = ((v1x * v2x + v1y * v2y) / (l1 * l2)).coerceIn(-1.0, 1.0)
        return acos(cos)
    }

    private fun detectCornerIndices(pts: List<Pt>, win: Int, closed: Boolean): List<Int> {
        val n = if (closed) pts.size - 1 else pts.size
        if (n < win * 2 + 1) return emptyList()
        val tightWin = max(2, win / 2)
        val scores = DoubleArray(n)
        val start = if (closed) 0 else win
        val end = if (closed) n else n - win
        for (i in start until end) {
            val broad = turnAngleAt(pts, i, win, closed)
            val tight = turnAngleAt(pts, i, tightWin, closed)
            if (broad >= CORNER_ANGLE_RAD && tight >= SHARP_CORNER_RAD) {
                scores[i] = broad
            }
        }
        val picks = ArrayList<Int>()
        for (i in 0 until n) {
            if (scores[i] <= 0.0) continue
            var isPeak = true
            for (d in -win..win) {
                if (d == 0) continue
                val j = if (closed) ((i + d) % n + n) % n else i + d
                if (j !in 0 until n) continue
                if (scores[j] > scores[i] || (scores[j] == scores[i] && d < 0)) {
                    isPeak = false
                    break
                }
            }
            if (isPeak) picks.add(i)
        }
        return picks
    }

    private fun validateStraightEdges(pts: List<Pt>, corners: List<Int>, closed: Boolean, maxDev: Double): Boolean {
        val mod = pts.size - if (closed) 1 else 0
        val seq = if (closed) corners + (corners.first() + mod) else listOf(0) + corners + (pts.size - 1)
        if (seq.size < 2) return false
        for (s in 0 until seq.size - 1) {
            val i0 = seq[s]
            val i1 = seq[s + 1]
            if (i1 - i0 < 2) continue
            val a = pts[i0 % mod]
            val b = if (closed) pts[i1 % mod] else pts[min(pts.size - 1, i1)]
            for (k in i0 + 1 until i1) {
                val p = if (closed) pts[k % mod] else pts[k]
                if (pointToSegmentDist(p, a, b) > maxDev) return false
            }
        }
        return true
    }

    private fun refinePolygonVertices(pts: List<Pt>, corners: List<Int>, closed: Boolean): List<Pt> {
        val n = pts.size - if (closed) 1 else 0
        fun ptAt(idx: Int): Pt = if (closed) pts[((idx % n) + n) % n] else pts[idx.coerceIn(0, pts.size - 1)]
        val rawVerts = corners.map { ptAt(it) }
        if (!closed || corners.size < 3) return rawVerts

        val k = corners.size
        data class EdgeLine(val p: Pt, val dx: Double, val dy: Double)
        val edges = ArrayList<EdgeLine>(k)
        for (e in 0 until k) {
            val i0 = corners[e]
            val i1 = if (e + 1 < k) corners[e + 1] else corners[0] + n
            val span = i1 - i0
            val trim = max(1, (span * CORNER_FIT_TRIM).toInt())
            val a = ptAt(i0 + trim)
            val b = ptAt(max(i0 + trim + 1, i1 - trim))
            edges.add(EdgeLine(a, b.x - a.x, b.y - a.y))
        }

        return rawVerts.mapIndexed { i, orig ->
            val prev = edges[(i - 1 + k) % k]
            val next = edges[i]
            val det = prev.dx * next.dy - prev.dy * next.dx
            val l1 = hypot(prev.dx, prev.dy)
            val l2 = hypot(next.dx, next.dy)
            if (l1 < 1e-3 || l2 < 1e-3 || abs(det) / (l1 * l2) < 0.25) {
                orig
            } else {
                val dx = next.p.x - prev.p.x
                val dy = next.p.y - prev.p.y
                val t = (dx * next.dy - dy * next.dx) / det
                val hit = Pt(prev.p.x + prev.dx * t, prev.p.y + prev.dy * t)
                if (dist(orig, hit) <= min(l1, l2) * 0.45) hit else orig
            }
        }
    }

    private fun tryClassifyUprightRect(
        verts: List<Pt>,
        minX: Double,
        minY: Double,
        maxX: Double,
        maxY: Double,
        diag: Double,
        shortSide: Double,
    ): Pair<Pt, Pt>? {
        if (verts.size != 4) return null
        val tol = min(diag * RECT_CORNER_FRAC, shortSide * RECT_CORNER_SHORT_FRAC)
        val targets = listOf(Pt(minX, minY), Pt(maxX, minY), Pt(maxX, maxY), Pt(minX, maxY))
        val matched = HashSet<Int>()
        for (v in verts) {
            var bestIdx = -1
            var bestD = Double.POSITIVE_INFINITY
            for (t in 0..3) {
                if (t in matched) continue
                val d = dist(v, targets[t])
                if (d <= tol && d < bestD) {
                    bestD = d
                    bestIdx = t
                }
            }
            if (bestIdx < 0) return null
            matched.add(bestIdx)
        }
        return Pt(round1(minX), round1(minY)) to Pt(round1(maxX), round1(maxY))
    }

    private fun tryDetectSingleStrokeArrow(pts: List<Pt>, diag: Double): Pair<Pt, Pt>? {
        if (pts.size < 12) return null
        val splitStart = (pts.size * 0.72).toInt()
        val splitEnd = (pts.size * 0.92).toInt()
        for (tipIdx in splitEnd downTo splitStart) {
            val start = pts.first()
            val tip = pts[tipIdx]
            val shaftLen = dist(start, tip)
            if (shaftLen < diag * 0.65) continue
            var maxShaftDev = 0.0
            for (i in 1 until tipIdx) {
                maxShaftDev = max(maxShaftDev, pointToSegmentDist(pts[i], start, tip))
            }
            if (maxShaftDev > shaftLen * LINE_DEV_FRAC) continue

            val tailEnd = pts.last()
            val hookLen = dist(tip, tailEnd)
            if (hookLen < shaftLen * 0.08 || hookLen > shaftLen * 0.42) continue
            val sx = tip.x - start.x
            val sy = tip.y - start.y
            val hx = tailEnd.x - tip.x
            val hy = tailEnd.y - tip.y
            val cos = (sx * hx + sy * hy) / (shaftLen * hookLen)
            if (cos < -0.35) {
                return Pt(round1(start.x), round1(start.y)) to snapAxisAligned(start, tip)
            }
        }
        return null
    }

    fun recognize(rawPoints: List<List<Double>>): RecognizedShape? {
        if (rawPoints.size < MIN_POINTS) return null
        val pts = rawPoints.mapNotNull { p -> if (p.size >= 2) Pt(p[0], p[1]) else null }
        if (pts.size < MIN_POINTS) return null

        var minX = Double.POSITIVE_INFINITY
        var minY = Double.POSITIVE_INFINITY
        var maxX = Double.NEGATIVE_INFINITY
        var maxY = Double.NEGATIVE_INFINITY
        for (p in pts) {
            if (p.x < minX) minX = p.x
            if (p.y < minY) minY = p.y
            if (p.x > maxX) maxX = p.x
            if (p.y > maxY) maxY = p.y
        }
        val w = maxX - minX
        val h = maxY - minY
        val diag = hypot(w, h)
        if (diag < MIN_DIAGONAL) return null
        val shortSide = max(1.0, min(w, h))

        val resampled = resampleByArcLength(pts, RESAMPLE_N)
        val first = resampled.first()
        val last = resampled.last()
        val gap = dist(first, last)

        if (gap > diag * 0.45) {
            var maxLineDev = 0.0
            for (i in 1 until resampled.size - 1) {
                maxLineDev = max(maxLineDev, pointToSegmentDist(resampled[i], first, last))
            }
            if (maxLineDev <= gap * LINE_DEV_FRAC) {
                return RecognizedShape(
                    kind = Kind.LINE,
                    tool = "line",
                    start = Pt(round1(first.x), round1(first.y)),
                    end = snapAxisAligned(first, last),
                )
            }
            val arrow = tryDetectSingleStrokeArrow(resampled, diag)
            if (arrow != null) {
                return RecognizedShape(
                    kind = Kind.ARROW,
                    tool = "arrow",
                    start = arrow.first,
                    end = arrow.second,
                )
            }
        }

        val closed = gap <= diag * CLOSED_GAP_FRAC
        val edgeMaxDev = min(diag * EDGE_DEV_FRAC, max(4.0, shortSide * EDGE_DEV_SHORT_FRAC))

        if (closed) {
            fun tryClosedPolygon(sampled: List<Pt>, win: Int, maxVerts: Int): RecognizedShape? {
                val corners = detectCornerIndices(sampled, win, closed = true)
                if (corners.size !in 3..maxVerts) return null
                if (!validateStraightEdges(sampled, corners, closed = true, maxDev = edgeMaxDev)) return null
                val verts = refinePolygonVertices(sampled, corners, closed = true)
                val rect = tryClassifyUprightRect(verts, minX, minY, maxX, maxY, diag, shortSide)
                if (rect != null) {
                    return RecognizedShape(Kind.RECT, "rect", rect.first, rect.second)
                }
                val snapped = verts.map { Pt(round1(it.x), round1(it.y)) }.toMutableList()
                for (i in 1 until snapped.size) {
                    snapped[i] = snapAxisAligned(snapped[i - 1], snapped[i])
                }
                snapped.add(snapped.first())
                return RecognizedShape(Kind.POLYLINE, "pen", snapped.first(), snapped.last(), snapped)
            }

            tryClosedPolygon(resampled, 5, MAX_POLY_VERTS)?.let { return it }

            val coarseCorners = detectCornerIndices(resampled, 4, closed = true)
            if (coarseCorners.size <= 1 && shortSide >= diag * 0.14) {
                val cx = (minX + maxX) / 2.0
                val cy = (minY + maxY) / 2.0
                val rx = max(4.0, w / 2.0)
                val ry = max(4.0, h / 2.0)
                var sumSq = 0.0
                for (p in resampled) {
                    val nr = hypot((p.x - cx) / rx, (p.y - cy) / ry) - 1.0
                    sumSq += nr * nr
                }
                val rms = sqrt(sumSq / resampled.size.toDouble())
                if (rms <= ELLIPSE_RESIDUAL_FRAC) {
                    val aspect = min(rx, ry) / max(rx, ry)
                    return if (aspect >= CIRCLE_ASPECT_MIN) {
                        val r = (rx + ry) / 2.0
                        RecognizedShape(
                            Kind.ELLIPSE,
                            "ellipse",
                            Pt(round1(cx - r), round1(cy - r)),
                            Pt(round1(cx + r), round1(cy + r)),
                        )
                    } else {
                        RecognizedShape(
                            Kind.ELLIPSE,
                            "ellipse",
                            Pt(round1(minX), round1(minY)),
                            Pt(round1(maxX), round1(maxY)),
                        )
                    }
                }
            }

            val fine = resampleByArcLength(pts, FINE_RESAMPLE_N)
            for (k in FINE_CORNER_K) {
                tryClosedPolygon(fine, k, FINE_MAX_VERTS)?.let { return it }
            }
            return null
        }

        val openCorners = detectCornerIndices(resampled, 5, closed = false)
        if (openCorners.size in 1..4 && validateStraightEdges(resampled, openCorners, closed = false, maxDev = edgeMaxDev)) {
            val rawVerts = ArrayList<Pt>(openCorners.size + 2)
            rawVerts.add(Pt(round1(first.x), round1(first.y)))
            for (idx in openCorners) {
                rawVerts.add(Pt(round1(resampled[idx].x), round1(resampled[idx].y)))
            }
            rawVerts.add(Pt(round1(last.x), round1(last.y)))
            for (i in 1 until rawVerts.size) {
                rawVerts[i] = snapAxisAligned(rawVerts[i - 1], rawVerts[i])
            }
            return RecognizedShape(Kind.POLYLINE, "pen", rawVerts.first(), rawVerts.last(), rawVerts)
        }

        // 4. Single mathematical cubic Bézier arc (`CubicFit.kt`, Schneider 1990)
        if (openCorners.size <= 1) {
            val fitted = CanvasStrokeEngine.fitSingleCubicSampled(resampled, max(3.5, diag * 0.045), 32)
            if (fitted != null && fitted.size >= 4) {
                val rounded = fitted.map { Pt(round1(it.x), round1(it.y)) }
                return RecognizedShape(Kind.CURVE, "pen", rounded.first(), rounded.last(), rounded)
            }
        }
        return null
    }

    fun toCanvasStroke(
        id: String,
        tool: String = "pen",
        brush: String? = null,
        color: String,
        size: Double,
        opacity: Double? = null,
        author: String = "user",
        layer: String = "ink",
        createdAt: Long? = null,
        shape: RecognizedShape,
    ): CanvasStroke {
        if (tool == "highlighter") {
            return traceHighlighterShape(id, brush, color, size, opacity, author, layer, createdAt, shape)
        }
        if (shape.kind == Kind.CURVE && !shape.vertices.isNullOrEmpty() && shape.vertices.size >= 2) {
            val s = CanvasStroke(
                id = id,
                tool = "pen",
                brush = brush,
                color = color,
                size = size,
                opacity = opacity,
                author = author,
                layer = layer,
                hasRealPressure = true,
                straight = true,
                points = shape.vertices.map { listOf(round1(it.x), round1(it.y), 0.52) },
                createdAt = createdAt,
            )
            return s.copy(bbox = CanvasBoardReducer.computeStrokeBounds(s))
        }
        if (shape.kind == Kind.POLYLINE && !shape.vertices.isNullOrEmpty() && shape.vertices.size >= 2) {
            val pts = ArrayList<List<Double>>()
            val verts = shape.vertices
            for (i in verts.indices) {
                val v = verts[i]
                if (i > 0) {
                    val prev = verts[i - 1]
                    val segLen = dist(prev, v)
                    val steps = ceil(segLen / 12.0).toInt().coerceIn(2, 24)
                    for (k in 1 until steps) {
                        val t = k.toDouble() / steps.toDouble()
                        pts.add(listOf(round1(prev.x + (v.x - prev.x) * t), round1(prev.y + (v.y - prev.y) * t), 0.5))
                    }
                }
                pts.add(listOf(round1(v.x), round1(v.y), 0.5))
            }
            val s = CanvasStroke(
                id = id,
                tool = "pen",
                brush = brush,
                color = color,
                size = size,
                opacity = opacity,
                author = author,
                layer = layer,
                hasRealPressure = true,
                straight = true,
                points = pts,
                createdAt = createdAt,
            )
            return s.copy(bbox = CanvasBoardReducer.computeStrokeBounds(s))
        }

        val s = CanvasStroke(
            id = id,
            tool = shape.tool,
            brush = brush,
            color = color,
            size = size,
            opacity = opacity,
            author = author,
            layer = layer,
            hasRealPressure = false,
            straight = true,
            points = listOf(
                listOf(round1(shape.start.x), round1(shape.start.y), 0.5),
                listOf(round1(shape.end.x), round1(shape.end.y), 0.5),
            ),
            createdAt = createdAt,
        )
        return s.copy(bbox = CanvasBoardReducer.computeStrokeBounds(s))
    }

    private fun traceHighlighterShape(
        id: String,
        brush: String?,
        color: String,
        size: Double,
        opacity: Double?,
        author: String,
        layer: String,
        createdAt: Long?,
        shape: RecognizedShape,
    ): CanvasStroke {
        val pts: List<List<Double>> = when (shape.kind) {
            Kind.RECT -> {
                val x0 = min(shape.start.x, shape.end.x)
                val y0 = min(shape.start.y, shape.end.y)
                val x1 = max(shape.start.x, shape.end.x)
                val y1 = max(shape.start.y, shape.end.y)
                listOf(
                    listOf(round1(x0), round1(y0), 0.7),
                    listOf(round1(x1), round1(y0), 0.7),
                    listOf(round1(x1), round1(y1), 0.7),
                    listOf(round1(x0), round1(y1), 0.7),
                    listOf(round1(x0), round1(y0), 0.7),
                )
            }
            Kind.ELLIPSE -> {
                val cx = (shape.start.x + shape.end.x) / 2.0
                val cy = (shape.start.y + shape.end.y) / 2.0
                val rx = abs(shape.end.x - shape.start.x) / 2.0
                val ry = abs(shape.end.y - shape.start.y) / 2.0
                List(37) { i ->
                    val a = (i.toDouble() / 36.0) * 2.0 * PI
                    listOf(round1(cx + kotlin.math.cos(a) * rx), round1(cy + kotlin.math.sin(a) * ry), 0.7)
                }
            }
            else -> if (!shape.vertices.isNullOrEmpty() && shape.vertices.size >= 2) {
                shape.vertices.map { listOf(round1(it.x), round1(it.y), 0.7) }
            } else {
                listOf(
                    listOf(round1(shape.start.x), round1(shape.start.y), 0.7),
                    listOf(round1(shape.end.x), round1(shape.end.y), 0.7),
                )
            }
        }
        val s = CanvasStroke(
            id = id,
            tool = "highlighter",
            brush = brush,
            color = color,
            size = size,
            opacity = opacity ?: 0.34,
            author = author,
            layer = layer,
            hasRealPressure = true,
            straight = true,
            points = pts,
            createdAt = createdAt,
        )
        return s.copy(bbox = CanvasBoardReducer.computeStrokeBounds(s))
    }
}
