package dev.pi.remote.canvas

import dev.pi.remote.protocol.CanvasBoardSnapshot
import dev.pi.remote.protocol.CanvasEdgeWire
import dev.pi.remote.protocol.CanvasNodeWire
import dev.pi.remote.protocol.CanvasPageFrame
import dev.pi.remote.protocol.CanvasPatchBody
import dev.pi.remote.protocol.CanvasStroke
import dev.pi.remote.protocol.CanvasStrokeBBox
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.round

/**
 * Pure multiplatform state reducer, stroke decimator, lasso selector, and AI spatial context formatter
 * for shared `.canvas.json` boards.
 */
object CanvasBoardReducer {

    fun simplifyWireForSync(wire: CanvasStroke, drawScale: Double = 1.0): CanvasStroke {
        if (wire.rawInput == true || wire.points.size <= 10 || (wire.tool != "pen" && wire.tool != "highlighter") || wire.straight == true) {
            return wire
        }
        val simplified = if (wire.tool == "highlighter") {
            compactPoints(wire.points, 0.45 * max(0.25, drawScale))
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

    data class LassoSelection(
        val strokeIds: Set<String>,
        val nodeIds: Set<String>,
        val bounds: CanvasStrokeBBox?,
        val pageIds: Set<String> = emptySet(),
    ) {
        val hasObjects: Boolean
            get() = strokeIds.isNotEmpty() || nodeIds.isNotEmpty() || pageIds.isNotEmpty()

        val singleNodeId: String?
            get() = nodeIds.singleOrNull()?.takeIf { strokeIds.isEmpty() && pageIds.isEmpty() }

        val singlePageId: String?
            get() = pageIds.singleOrNull()?.takeIf { strokeIds.isEmpty() && nodeIds.isEmpty() }
    }

    data class SelectionTransformDiff(
        val beforeStrokes: List<CanvasStroke> = emptyList(),
        val afterStrokes: List<CanvasStroke> = emptyList(),
        val beforeNodes: List<CanvasNodeWire> = emptyList(),
        val afterNodes: List<CanvasNodeWire> = emptyList(),
        val afterEdges: List<CanvasEdgeWire> = emptyList(),
        val beforePages: List<CanvasPageFrame> = emptyList(),
        val afterPages: List<CanvasPageFrame> = emptyList(),
        val nextBounds: CanvasStrokeBBox? = null,
    ) {
        val changed: Boolean
            get() = afterStrokes.isNotEmpty() || afterNodes.isNotEmpty() || afterPages.isNotEmpty()
    }

    data class InkRegionCluster(
        val id: String,
        val author: String,
        val strokeCount: Int,
        val bounds: CanvasStrokeBBox,
        val nearNodeIds: List<String>,
    )

    private fun round1(v: Double): Double = round(v * 10.0) / 10.0
    private fun round3(v: Double): Double = round(v * 1000.0) / 1000.0

    /** Compact raw 240Hz stylus coordinates while preserving pressure & curve fidelity. */
    fun compactPoints(raw: List<List<Double>>, minDist: Double = 0.7): List<List<Double>> {
        val out = ArrayList<List<Double>>(raw.size)
        var lastX = Double.NaN
        var lastY = Double.NaN
        var lastP = Double.NaN
        for (i in raw.indices) {
            val pt = raw[i]
            val x = round1(pt.getOrElse(0) { 0.0 })
            val y = round1(pt.getOrElse(1) { 0.0 })
            val p = round3(pt.getOrElse(2) { 0.5 }.coerceIn(0.0, 1.0))
            val isEndpoint = i == 0 || i == raw.lastIndex
            if (!isEndpoint && !lastX.isNaN()) {
                val d = hypot(x - lastX, y - lastY)
                val dp = abs(p - lastP)
                if (d < minDist && dp < 0.06) continue
            }
            val tx = round(pt.getOrElse(3) { 0.0 })
            val ty = round(pt.getOrElse(4) { 0.0 })
            out.add(if (tx == 0.0 && ty == 0.0) listOf(x, y, p) else listOf(x, y, p, tx, ty))
            lastX = x
            lastY = y
            lastP = p
        }
        return out
    }

    fun computeStrokeBounds(stroke: CanvasStroke): CanvasStrokeBBox {
        if (stroke.points.isEmpty()) return CanvasStrokeBBox(0.0, 0.0, 0.0, 0.0)
        var minX = Double.POSITIVE_INFINITY
        var minY = Double.POSITIVE_INFINITY
        var maxX = Double.NEGATIVE_INFINITY
        var maxY = Double.NEGATIVE_INFINITY
        for (pt in stroke.points) {
            if (pt.size < 2) continue
            val x = pt[0]
            val y = pt[1]
            if (x < minX) minX = x
            if (y < minY) minY = y
            if (x > maxX) maxX = x
            if (y > maxY) maxY = y
        }
        if (!minX.isFinite()) return CanvasStrokeBBox(0.0, 0.0, 0.0, 0.0)
        if (stroke.tool == "arrow" && stroke.points.size >= 2) {
            for ((x, y) in CanvasStrokeEngine.arrowWings(stroke)) {
                minX = min(minX, x)
                maxX = max(maxX, x)
                minY = min(minY, y)
                maxY = max(maxY, y)
            }
        }
        val extra = max(2.0, stroke.size * 0.75)
        return CanvasStrokeBBox(
            minX = round1(minX - extra),
            minY = round1(minY - extra),
            maxX = round1(maxX + extra),
            maxY = round1(maxY + extra),
        )
    }

    /** Apply an incremental `CanvasPatchBody` cleanly onto an existing `CanvasBoardSnapshot`. */
    fun applyPatch(board: CanvasBoardSnapshot, patch: CanvasPatchBody, updatedAt: Long = board.updatedAt): CanvasBoardSnapshot {
        var nodes = board.nodes
        var edges = board.edges
        var strokes = board.strokes
        var pages = board.pages ?: emptyList()

        if (!patch.removeNodeIds.isNullOrEmpty()) {
            val rm = patch.removeNodeIds.toSet()
            nodes = nodes.filterNot { it.id in rm }
            edges = edges.filterNot { it.from in rm || it.to in rm }
        }
        if (!patch.upsertNodes.isNullOrEmpty()) {
            val byId = LinkedHashMap<String, CanvasNodeWire>(nodes.size + patch.upsertNodes.size)
            for (n in nodes) byId[n.id] = n
            for (inc in patch.upsertNodes) byId[inc.id] = inc
            nodes = byId.values.toList()
        }

        if (!patch.removeEdgeIds.isNullOrEmpty()) {
            val rm = patch.removeEdgeIds.toSet()
            edges = edges.filterNot { it.id in rm }
        }
        if (!patch.upsertEdges.isNullOrEmpty()) {
            val byId = LinkedHashMap<String, CanvasEdgeWire>(edges.size + patch.upsertEdges.size)
            for (e in edges) byId[e.id] = e
            for (inc in patch.upsertEdges) byId[inc.id] = inc
            edges = byId.values.toList()
        }

        if (patch.replaceStrokes != null) {
            strokes = patch.replaceStrokes.map { s ->
                if (s.bbox != null) s else s.copy(bbox = computeStrokeBounds(s))
            }
        } else {
            when (patch.clearAuthorStrokes) {
                "all" -> strokes = emptyList()
                "ai" -> strokes = strokes.filterNot { it.author == "ai" || it.layer == "grading" }
                "user" -> strokes = strokes.filter { it.author == "ai" || it.layer == "grading" }
            }
            if (!patch.removeStrokeIds.isNullOrEmpty()) {
                val rm = patch.removeStrokeIds.toSet()
                strokes = strokes.filterNot { it.id in rm }
            }
            if (!patch.upsertStrokes.isNullOrEmpty()) {
                val byId = LinkedHashMap<String, CanvasStroke>(strokes.size + patch.upsertStrokes.size)
                for (s in strokes) byId[s.id] = s
                for (inc in patch.upsertStrokes) {
                    val norm = if (inc.bbox != null) inc else inc.copy(bbox = computeStrokeBounds(inc))
                    byId[norm.id] = norm
                }
                strokes = byId.values.toList()
            }
        }

        if (!patch.removePageIds.isNullOrEmpty()) {
            val rm = patch.removePageIds.toSet()
            pages = pages.filterNot { it.id in rm }
        }
        if (!patch.upsertPages.isNullOrEmpty()) {
            val byId = LinkedHashMap<String, CanvasPageFrame>(pages.size + patch.upsertPages.size)
            for (p in pages) byId[p.id] = p
            for (inc in patch.upsertPages) byId[inc.id] = inc
            pages = byId.values.sortedBy { it.index }
        }

        val validNodeIds = nodes.map { it.id }.toSet()
        edges = edges.filter { it.from in validNodeIds && it.to in validNodeIds }

        return board.copy(
            title = patch.title ?: board.title,
            subtitle = patch.subtitle ?: board.subtitle,
            pinned = patch.pinned ?: board.pinned,
            nodes = nodes,
            edges = edges,
            strokes = strokes,
            pages = pages.takeIf { it.isNotEmpty() },
            background = if (patch.background != null) {
                val prev = board.background
                dev.pi.remote.protocol.CanvasBoardBg(
                    pattern = patch.background.pattern ?: prev?.pattern,
                    tone = patch.background.tone ?: prev?.tone,
                )
            } else {
                board.background
            },
            hideGradingLayer = patch.hideGradingLayer ?: board.hideGradingLayer,
            expandedNodeId = patch.expandedNodeId ?: board.expandedNodeId,
            updatedAt = updatedAt,
        )
    }

    /** Point-in-polygon ray casting for freehand lasso selection. */
    fun pointInPolygon(x: Double, y: Double, poly: List<Pair<Double, Double>>): Boolean {
        if (poly.size < 3) return false
        var inside = false
        var j = poly.lastIndex
        for (i in poly.indices) {
            val xi = poly[i].first
            val yi = poly[i].second
            val xj = poly[j].first
            val yj = poly[j].second
            val intersect = ((yi > y) != (yj > y)) &&
                (x < (xj - xi) * (y - yi) / ((yj - yi).let { if (abs(it) < 1e-9) 1e-9 else it }) + xi)
            if (intersect) inside = !inside
            j = i
        }
        return inside
    }

    fun computeSelectionBounds(
        board: CanvasBoardSnapshot,
        strokeIds: Set<String>,
        nodeIds: Set<String>,
        pageIds: Set<String> = emptySet(),
    ): CanvasStrokeBBox? {
        var bMinX = Double.POSITIVE_INFINITY
        var bMinY = Double.POSITIVE_INFINITY
        var bMaxX = Double.NEGATIVE_INFINITY
        var bMaxY = Double.NEGATIVE_INFINITY

        if (strokeIds.isNotEmpty()) {
            for (s in board.strokes) {
                if (s.id !in strokeIds) continue
                val sb = s.bbox ?: computeStrokeBounds(s)
                bMinX = min(bMinX, sb.minX)
                bMinY = min(bMinY, sb.minY)
                bMaxX = max(bMaxX, sb.maxX)
                bMaxY = max(bMaxY, sb.maxY)
            }
        }
        if (nodeIds.isNotEmpty()) {
            for (n in board.nodes) {
                if (n.id !in nodeIds) continue
                bMinX = min(bMinX, n.x.toDouble())
                bMinY = min(bMinY, n.y.toDouble())
                bMaxX = max(bMaxX, (n.x + n.w).toDouble())
                bMaxY = max(bMaxY, (n.y + n.h).toDouble())
            }
        }
        if (pageIds.isNotEmpty()) {
            for (p in board.pages.orEmpty()) {
                if (p.id !in pageIds) continue
                bMinX = min(bMinX, p.x.toDouble())
                bMinY = min(bMinY, p.y.toDouble())
                bMaxX = max(bMaxX, (p.x + p.w).toDouble())
                bMaxY = max(bMaxY, (p.y + p.h).toDouble())
            }
        }
        return if (bMinX.isFinite()) {
            CanvasStrokeBBox(round1(bMinX), round1(bMinY), round1(bMaxX), round1(bMaxY))
        } else null
    }

    /**
     * Single-tap object hit test in visual z-order:
     * 1. Topmost stroke within [toleranceWorld] (so handwriting written ON TOP of a card/page can still be tapped!)
     * 2. Topmost non-group card (`note`, `image`, `diagram`, etc.)
     * 3. Group container header/border
     * 4. Imported PDF/sheet page frame (or its header band `[p.y - 32 .. p.y]`)
     */
    fun hitTestPoint(
        board: CanvasBoardSnapshot,
        wx: Double,
        wy: Double,
        toleranceWorld: Double = 12.0,
        includeAiLayer: Boolean = true,
    ): LassoSelection? {
        for (i in board.strokes.indices.reversed()) {
            val s = board.strokes[i]
            if (!includeAiLayer && (s.author == "ai" || s.layer == "grading")) continue
            if (CanvasStrokeEngine.strokeTouchesPoint(s, wx, wy, toleranceWorld)) {
                val sb = s.bbox ?: computeStrokeBounds(s)
                return LassoSelection(strokeIds = setOf(s.id), nodeIds = emptySet(), bounds = sb)
            }
        }

        for (i in board.nodes.indices.reversed()) {
            val n = board.nodes[i]
            if (n.type == "group") continue
            if (wx >= n.x && wx <= n.x + n.w && wy >= n.y && wy <= n.y + n.h) {
                return LassoSelection(
                    strokeIds = emptySet(),
                    nodeIds = setOf(n.id),
                    bounds = CanvasStrokeBBox(n.x.toDouble(), n.y.toDouble(), (n.x + n.w).toDouble(), (n.y + n.h).toDouble()),
                )
            }
        }

        for (i in board.nodes.indices.reversed()) {
            val g = board.nodes[i]
            if (g.type != "group") continue
            val inOuter = wx >= g.x - toleranceWorld && wx <= g.x + g.w + toleranceWorld &&
                wy >= g.y - toleranceWorld && wy <= g.y + g.h + toleranceWorld
            if (!inOuter) continue
            val onHeader = wy <= g.y + 34.0
            val onEdge = abs(wx - g.x) <= toleranceWorld || abs(wx - (g.x + g.w)) <= toleranceWorld ||
                abs(wy - (g.y + g.h)) <= toleranceWorld
            if (onHeader || onEdge) {
                return LassoSelection(
                    strokeIds = emptySet(),
                    nodeIds = setOf(g.id),
                    bounds = CanvasStrokeBBox(g.x.toDouble(), g.y.toDouble(), (g.x + g.w).toDouble(), (g.y + g.h).toDouble()),
                )
            }
        }

        val pages = board.pages.orEmpty()
        for (i in pages.indices.reversed()) {
            val p = pages[i]
            val inBody = wx >= p.x && wx <= p.x + p.w && wy >= p.y - 32.0 && wy <= p.y + p.h
            if (inBody) {
                return LassoSelection(
                    strokeIds = emptySet(),
                    nodeIds = emptySet(),
                    pageIds = setOf(p.id),
                    bounds = CanvasStrokeBBox(p.x.toDouble(), p.y.toDouble(), (p.x + p.w).toDouble(), (p.y + p.h).toDouble()),
                )
            }
        }
        return null
    }

    /**
     * Rectangular marquee box selection: selects strokes & cards intersecting the box, and selects
     * background PDF pages only when the marquee encloses the page center or >= 45% of page area
     * (so selecting equations written on top of a PDF page never accidentally grabs the whole page).
     */
    fun hitTestMarquee(
        board: CanvasBoardSnapshot,
        x0: Double,
        y0: Double,
        x1: Double,
        y1: Double,
        includeAiLayer: Boolean = true,
    ): LassoSelection {
        val minX = min(x0, x1)
        val minY = min(y0, y1)
        val maxX = max(x0, x1)
        val maxY = max(y0, y1)
        if (maxX - minX < 6.0 && maxY - minY < 6.0) return LassoSelection(emptySet(), emptySet(), null)

        val hitStrokes = LinkedHashSet<String>()
        val hitNodes = LinkedHashSet<String>()
        val hitPages = LinkedHashSet<String>()

        for (s in board.strokes) {
            if (!includeAiLayer && (s.author == "ai" || s.layer == "grading")) continue
            val sb = s.bbox ?: computeStrokeBounds(s)
            if (sb.maxX < minX || sb.minX > maxX || sb.maxY < minY || sb.minY > maxY) continue
            val ptInside = s.points.any { pt -> pt.size >= 2 && pt[0] in minX..maxX && pt[1] in minY..maxY }
            val boxEnclosed = sb.minX >= minX && sb.maxX <= maxX && sb.minY >= minY && sb.maxY <= maxY
            if (ptInside || boxEnclosed) hitStrokes.add(s.id)
        }

        for (n in board.nodes) {
            if (n.type == "group") {
                if (n.x >= minX && n.x + n.w <= maxX && n.y >= minY && n.y + n.h <= maxY) hitNodes.add(n.id)
                continue
            }
            val ix = min(maxX, (n.x + n.w).toDouble()) - max(minX, n.x.toDouble())
            val iy = min(maxY, (n.y + n.h).toDouble()) - max(minY, n.y.toDouble())
            if (ix > 4.0 && iy > 4.0) hitNodes.add(n.id)
        }

        for (p in board.pages.orEmpty()) {
            val cx = p.x + p.w / 2.0
            val cy = p.y + p.h / 2.0
            val ix = (min(maxX, (p.x + p.w).toDouble()) - max(minX, p.x.toDouble())).coerceAtLeast(0.0)
            val iy = (min(maxY, (p.y + p.h).toDouble()) - max(minY, p.y.toDouble())).coerceAtLeast(0.0)
            val areaFrac = (ix * iy) / max(1.0, p.w.toDouble() * p.h.toDouble())
            if ((cx in minX..maxX && cy in minY..maxY && areaFrac >= 0.25) || areaFrac >= 0.45) {
                hitPages.add(p.id)
            }
        }

        val objBounds = computeSelectionBounds(board, hitStrokes, hitNodes, hitPages)
        val finalBounds = objBounds ?: if ((maxX - minX) >= 24.0 && (maxY - minY) >= 24.0) {
            CanvasStrokeBBox(round1(minX), round1(minY), round1(maxX), round1(maxY))
        } else null
        return LassoSelection(hitStrokes, hitNodes, finalBounds, hitPages)
    }

    fun hitTestLasso(
        strokes: List<CanvasStroke>,
        nodes: List<CanvasNodeWire>,
        polygon: List<Pair<Double, Double>>,
        includeAiLayer: Boolean = true,
        pages: List<CanvasPageFrame> = emptyList(),
    ): LassoSelection {
        if (polygon.size < 3) return LassoSelection(emptySet(), emptySet(), null)
        var polyMinX = Double.POSITIVE_INFINITY
        var polyMinY = Double.POSITIVE_INFINITY
        var polyMaxX = Double.NEGATIVE_INFINITY
        var polyMaxY = Double.NEGATIVE_INFINITY
        for ((x, y) in polygon) {
            if (x < polyMinX) polyMinX = x
            if (y < polyMinY) polyMinY = y
            if (x > polyMaxX) polyMaxX = x
            if (y > polyMaxY) polyMaxY = y
        }

        val hitStrokes = LinkedHashSet<String>()
        val hitNodes = LinkedHashSet<String>()
        val hitPages = LinkedHashSet<String>()
        var bMinX = Double.POSITIVE_INFINITY
        var bMinY = Double.POSITIVE_INFINITY
        var bMaxX = Double.NEGATIVE_INFINITY
        var bMaxY = Double.NEGATIVE_INFINITY

        for (s in strokes) {
            if (!includeAiLayer && (s.author == "ai" || s.layer == "grading")) continue
            val sb = s.bbox ?: computeStrokeBounds(s)
            if (sb.maxX < polyMinX || sb.minX > polyMaxX || sb.maxY < polyMinY || sb.minY > polyMaxY) continue
            val hit = s.points.any { pt -> pt.size >= 2 && pointInPolygon(pt[0], pt[1], polygon) }
            if (hit) {
                hitStrokes.add(s.id)
                bMinX = min(bMinX, sb.minX)
                bMinY = min(bMinY, sb.minY)
                bMaxX = max(bMaxX, sb.maxX)
                bMaxY = max(bMaxY, sb.maxY)
            }
        }

        for (n in nodes) {
            if (n.type == "group") continue
            val cx = n.x + n.w / 2.0
            val cy = n.y + n.h / 2.0
            if (pointInPolygon(cx, cy, polygon)) {
                hitNodes.add(n.id)
                bMinX = min(bMinX, n.x.toDouble())
                bMinY = min(bMinY, n.y.toDouble())
                bMaxX = max(bMaxX, (n.x + n.w).toDouble())
                bMaxY = max(bMaxY, (n.y + n.h).toDouble())
            }
        }

        for (p in pages) {
            val cornersInside = listOf(
                p.x.toDouble() to p.y.toDouble(),
                (p.x + p.w).toDouble() to p.y.toDouble(),
                p.x.toDouble() to (p.y + p.h).toDouble(),
                (p.x + p.w).toDouble() to (p.y + p.h).toDouble(),
            ).count { (cx, cy) -> pointInPolygon(cx, cy, polygon) }
            if (cornersInside >= 3) {
                hitPages.add(p.id)
                bMinX = min(bMinX, p.x.toDouble())
                bMinY = min(bMinY, p.y.toDouble())
                bMaxX = max(bMaxX, (p.x + p.w).toDouble())
                bMaxY = max(bMaxY, (p.y + p.h).toDouble())
            }
        }

        val bounds = if (bMinX.isFinite()) {
            CanvasStrokeBBox(round1(bMinX), round1(bMinY), round1(bMaxX), round1(bMaxY))
        } else if (hitStrokes.isEmpty() && hitNodes.isEmpty() && hitPages.isEmpty() && (polyMaxX - polyMinX) >= 24.0 && (polyMaxY - polyMinY) >= 24.0) {
            CanvasStrokeBBox(round1(polyMinX), round1(polyMinY), round1(polyMaxX), round1(polyMaxY))
        } else {
            null
        }
        return LassoSelection(hitStrokes, hitNodes, bounds, hitPages)
    }

    fun translateSelection(
        board: CanvasBoardSnapshot,
        selection: LassoSelection,
        dx: Double,
        dy: Double,
    ): SelectionTransformDiff {
        if (!selection.hasObjects || (abs(dx) < 0.5 && abs(dy) < 0.5)) return SelectionTransformDiff()
        val beforeStrokes = board.strokes.filter { it.id in selection.strokeIds }
        val afterStrokes = translateStrokes(beforeStrokes, selection.strokeIds, dx, dy)

        val idxDx = round(dx).toInt()
        val idxDy = round(dy).toInt()
        val beforeNodes = board.nodes.filter { it.id in selection.nodeIds }
        val afterNodes = if (idxDx != 0 || idxDy != 0) {
            beforeNodes.map { it.copy(x = it.x + idxDx, y = it.y + idxDy) }
        } else emptyList()

        val beforePages = board.pages.orEmpty().filter { it.id in selection.pageIds }
        val afterPages = if (idxDx != 0 || idxDy != 0) {
            beforePages.map { it.copy(x = it.x + idxDx, y = it.y + idxDy) }
        } else emptyList()

        val nextBounds = selection.bounds?.let { b ->
            CanvasStrokeBBox(round1(b.minX + dx), round1(b.minY + dy), round1(b.maxX + dx), round1(b.maxY + dy))
        }
        return SelectionTransformDiff(
            beforeStrokes = if (afterStrokes.isNotEmpty()) beforeStrokes else emptyList(),
            afterStrokes = afterStrokes,
            beforeNodes = if (afterNodes.isNotEmpty()) beforeNodes else emptyList(),
            afterNodes = afterNodes,
            beforePages = if (afterPages.isNotEmpty()) beforePages else emptyList(),
            afterPages = afterPages,
            nextBounds = nextBounds,
        )
    }

    /**
     * Scales selected strokes, cards, and pages linearly from [oldBounds] into [newBounds]
     * (driven by dragging any of the 4 corner resize handles).
     */
    fun scaleSelection(
        board: CanvasBoardSnapshot,
        selection: LassoSelection,
        oldBounds: CanvasStrokeBBox,
        newBounds: CanvasStrokeBBox,
    ): SelectionTransformDiff {
        val oldW = (oldBounds.maxX - oldBounds.minX).coerceAtLeast(8.0)
        val oldH = (oldBounds.maxY - oldBounds.minY).coerceAtLeast(8.0)
        val newW = (newBounds.maxX - newBounds.minX).coerceAtLeast(24.0)
        val newH = (newBounds.maxY - newBounds.minY).coerceAtLeast(24.0)
        val sx = newW / oldW
        val sy = newH / oldH
        if (!selection.hasObjects || (abs(sx - 1.0) < 0.01 && abs(sy - 1.0) < 0.01)) return SelectionTransformDiff()

        fun mapX(x: Double): Double = newBounds.minX + (x - oldBounds.minX) * sx
        fun mapY(y: Double): Double = newBounds.minY + (y - oldBounds.minY) * sy
        val sizeScale = kotlin.math.sqrt(sx * sy).coerceIn(0.35, 3.5)

        val beforeStrokes = board.strokes.filter { it.id in selection.strokeIds }
        val afterStrokes = beforeStrokes.map { s ->
            val scaledPts = s.points.map { pt ->
                if (pt.size >= 2) {
                    val rest = if (pt.size > 2) pt.subList(2, pt.size) else listOf(0.5)
                    listOf(round1(mapX(pt[0])), round1(mapY(pt[1]))) + rest
                } else pt
            }
            val nextSize = (round1(s.size * sizeScale)).coerceIn(1.0, 96.0)
            val updated = s.copy(points = scaledPts, size = nextSize)
            updated.copy(bbox = computeStrokeBounds(updated))
        }

        val beforeNodes = board.nodes.filter { it.id in selection.nodeIds }
        val afterNodes = beforeNodes.map { n ->
            val nx0 = mapX(n.x.toDouble())
            val ny0 = mapY(n.y.toDouble())
            val nw = max(96, round(n.w * sx).toInt())
            val nh = max(64, round(n.h * sy).toInt())
            n.copy(x = round(nx0).toInt(), y = round(ny0).toInt(), w = nw, h = nh)
        }

        val beforePages = board.pages.orEmpty().filter { it.id in selection.pageIds }
        val afterPages = beforePages.map { p ->
            val px0 = mapX(p.x.toDouble())
            val py0 = mapY(p.y.toDouble())
            val pw = max(180, round(p.w * sx).toInt())
            val ph = max(180, round(p.h * sy).toInt())
            p.copy(x = round(px0).toInt(), y = round(py0).toInt(), w = pw, h = ph)
        }

        return SelectionTransformDiff(
            beforeStrokes = beforeStrokes,
            afterStrokes = afterStrokes,
            beforeNodes = beforeNodes,
            afterNodes = afterNodes,
            beforePages = beforePages,
            afterPages = afterPages,
            nextBounds = CanvasStrokeBBox(
                round1(newBounds.minX),
                round1(newBounds.minY),
                round1(newBounds.minX + newW),
                round1(newBounds.minY + newH),
            ),
        )
    }

    fun duplicateSelection(
        board: CanvasBoardSnapshot,
        selection: LassoSelection,
        offset: Double = 28.0,
        idSeed: String,
    ): Pair<SelectionTransformDiff, LassoSelection> {
        var seq = 0
        val newStrokeIds = LinkedHashSet<String>()
        val addedStrokes = board.strokes.filter { it.id in selection.strokeIds }.map { s ->
            val nid = "st-$idSeed-${++seq}"
            newStrokeIds.add(nid)
            val movedPts = s.points.map { pt ->
                if (pt.size >= 2) {
                    val rest = if (pt.size > 2) pt.subList(2, pt.size) else listOf(0.5)
                    listOf(round1(pt[0] + offset), round1(pt[1] + offset)) + rest
                } else pt
            }
            val copy = s.copy(id = nid, points = movedPts)
            copy.copy(bbox = computeStrokeBounds(copy))
        }

        val nodes = board.nodes.filter { it.id in selection.nodeIds }
        val remap = nodes.associate { it.id to "${it.type}-$idSeed-${++seq}" }
        val newNodeIds = remap.values.toSet()
        val offInt = round(offset).toInt()
        val addedNodes = nodes.map { n ->
            n.copy(id = remap.getValue(n.id), x = n.x + offInt, y = n.y + offInt, groupId = remap[n.groupId] ?: n.groupId)
        }
        val addedEdges = board.edges.mapNotNull { edge ->
            val from = remap[edge.from] ?: return@mapNotNull null
            val to = remap[edge.to] ?: return@mapNotNull null
            edge.copy(id = "link-$idSeed-${++seq}", from = from, to = to)
        }

        val newPageIds = LinkedHashSet<String>()
        val basePageCount = (board.pages.orEmpty().maxOfOrNull { it.index } ?: -1) + 1
        val addedPages = board.pages.orEmpty().filter { it.id in selection.pageIds }.mapIndexed { idx, p ->
            val pid = "page-$idSeed-${++seq}"
            newPageIds.add(pid)
            p.copy(id = pid, index = basePageCount + idx, x = p.x + offInt, y = p.y + offInt)
        }

        val nextBounds = selection.bounds?.let { b ->
            CanvasStrokeBBox(round1(b.minX + offset), round1(b.minY + offset), round1(b.maxX + offset), round1(b.maxY + offset))
        }
        val diff = SelectionTransformDiff(
            afterStrokes = addedStrokes,
            afterNodes = addedNodes,
            afterEdges = addedEdges,
            afterPages = addedPages,
            nextBounds = nextBounds,
        )
        return diff to LassoSelection(newStrokeIds, newNodeIds, nextBounds, newPageIds)
    }

    fun translateStrokes(strokes: List<CanvasStroke>, ids: Set<String>, dx: Double, dy: Double): List<CanvasStroke> {
        if (ids.isEmpty() || (dx == 0.0 && dy == 0.0)) return strokes
        return strokes.map { s ->
            if (s.id !in ids) s
            else {
                val movedPts = s.points.map { pt ->
                    if (pt.size >= 2) {
                        val rest = if (pt.size > 2) pt.subList(2, pt.size) else listOf(0.5)
                        listOf(round1(pt[0] + dx), round1(pt[1] + dy)) + rest
                    } else pt
                }
                val moved = s.copy(points = movedPts)
                moved.copy(bbox = computeStrokeBounds(moved))
            }
        }
    }

    fun summarizeInkRegions(
        strokes: List<CanvasStroke>,
        nodes: List<CanvasNodeWire>,
        mergeGapPx: Double = 90.0,
    ): List<InkRegionCluster> {
        if (strokes.isEmpty()) return emptyList()
        class MutCluster(
            val author: String,
            var count: Int,
            var minX: Double,
            var minY: Double,
            var maxX: Double,
            var maxY: Double,
        )
        val clusters = ArrayList<MutCluster>()
        for (s in strokes) {
            val b = s.bbox ?: computeStrokeBounds(s)
            val author = if (s.author == "ai") "ai" else "user"
            val hit = clusters.firstOrNull { c ->
                c.author == author &&
                    !(b.maxX + mergeGapPx < c.minX || b.minX - mergeGapPx > c.maxX) &&
                    !(b.maxY + mergeGapPx < c.minY || b.minY - mergeGapPx > c.maxY)
            }
            if (hit != null) {
                hit.minX = min(hit.minX, b.minX)
                hit.minY = min(hit.minY, b.minY)
                hit.maxX = max(hit.maxX, b.maxX)
                hit.maxY = max(hit.maxY, b.maxY)
                hit.count++
            } else {
                clusters.add(MutCluster(author, 1, b.minX, b.minY, b.maxX, b.maxY))
            }
        }
        return clusters.mapIndexed { idx, c ->
            val near = nodes.filter { n ->
                n.type != "group" &&
                    !(n.x + n.w + 120 < c.minX || n.x - 120 > c.maxX || n.y + n.h + 120 < c.minY || n.y - 120 > c.maxY)
            }.map { it.id }
            InkRegionCluster(
                id = "ink-region-${idx + 1}",
                author = c.author,
                strokeCount = c.count,
                bounds = CanvasStrokeBBox(round1(c.minX), round1(c.minY), round1(c.maxX), round1(c.maxY)),
                nearNodeIds = near,
            )
        }
    }

    /**
     * The live canvas is the source of truth. Supply a reference and a bounded selection,
     * not a second board dump. New cards are placed by the desktop.
     */
    fun buildAiBoardContextPrompt(
        board: CanvasBoardSnapshot,
        region: CanvasStrokeBBox? = null,
        focusNodeIds: List<String> = emptyList(),
        page: CanvasPageFrame? = null,
        instruction: String,
        includeAiLayer: Boolean = board.hideGradingLayer != true,
    ): String = buildString {
        fun quoted(id: String) = "\"" + id.replace("\\", "\\\\").replace("\"", "\\\"")
            .replace("\r", " ").replace("\n", " ") + "\""
        fun box(b: CanvasStrokeBBox) =
            "${b.minX.toInt()},${b.minY.toInt()}..${b.maxX.toInt()},${b.maxY.toInt()}"

        appendLine(instruction.trim())
        appendLine()
        append(CanvasQuote.PREFIX).append(quoted(board.id))
        board.version?.let { append(" v$it") }
        page?.let { append(" page=${it.index + 1}") }
        region?.let { append(" region=${box(it)}") }
        if (focusNodeIds.isNotEmpty()) {
            val ids = focusNodeIds.take(8).filter { it.length <= 64 }
            if (ids.isNotEmpty()) append(" cards=" + ids.joinToString(",") { quoted(it) })
            if (ids.size < focusNodeIds.size) append(" (${focusNodeIds.size} selected)")
        }
        // Only a crop needs extra handwriting anchors. Bound clustering even on long PDFs.
        if (region != null && board.strokes.isNotEmpty()) {
            val local = board.strokes.asSequence().filter { stroke ->
                if (!includeAiLayer && (stroke.author == "ai" || stroke.layer == "grading")) return@filter false
                val b = stroke.bbox ?: computeStrokeBounds(stroke)
                b.minX <= region.maxX && b.minY <= region.maxY && b.maxX >= region.minX && b.maxY >= region.minY
            }.take(48).toList()
            val hints = summarizeInkRegions(local, emptyList()).take(3)
            if (hints.isNotEmpty()) append("\ninkRegions: " + hints.joinToString(" ") { "${it.id}=${box(it.bounds)}" })
        }
        append("\n").append(CanvasQuote.HINT)
    }
}
