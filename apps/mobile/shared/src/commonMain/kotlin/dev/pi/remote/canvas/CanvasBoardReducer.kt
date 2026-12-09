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

    data class LassoSelection(
        val strokeIds: Set<String>,
        val nodeIds: Set<String>,
        val bounds: CanvasStrokeBBox?,
    )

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
        if (raw.size <= 2) {
            return raw.map { pt ->
                val x = round1(pt.getOrElse(0) { 0.0 })
                val y = round1(pt.getOrElse(1) { 0.0 })
                val p = round3(pt.getOrElse(2) { 0.5 }.coerceIn(0.0, 1.0))
                listOf(x, y, p)
            }
        }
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
            out.add(listOf(x, y, p))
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
        val extra = if (stroke.tool == "arrow") max(2.0, stroke.size * 2.4) else max(2.0, stroke.size * 0.75)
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

    fun hitTestLasso(
        strokes: List<CanvasStroke>,
        nodes: List<CanvasNodeWire>,
        polygon: List<Pair<Double, Double>>,
        includeAiLayer: Boolean = true,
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

        val bounds = if (bMinX.isFinite()) {
            CanvasStrokeBBox(round1(bMinX), round1(bMinY), round1(bMaxX), round1(bMaxY))
        } else if (hitStrokes.isEmpty() && hitNodes.isEmpty() && (polyMaxX - polyMinX) >= 24.0 && (polyMaxY - polyMinY) >= 24.0) {
            // Even when lassoing over a PDF/photo page background with no vector strokes yet, return region bounds so user can crop & ask AI!
            CanvasStrokeBBox(round1(polyMinX), round1(polyMinY), round1(polyMaxX), round1(polyMaxY))
        } else {
            null
        }
        return LassoSelection(hitStrokes, hitNodes, bounds)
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
     * Build the structured `[Canvas Spatial Context]` prompt block matching desktop `spatial-board-surface.tsx`
     * so the AI knows exact board ID, page/card coordinates, and `inkRegions` occupied by user handwriting.
     */
    fun buildAiBoardContextPrompt(
        board: CanvasBoardSnapshot,
        region: CanvasStrokeBBox? = null,
        focusNodeIds: List<String> = emptyList(),
        page: CanvasPageFrame? = null,
        instruction: String,
    ): String {
        val inkRegions = summarizeInkRegions(board.strokes, board.nodes)
        val lines = ArrayList<String>()
        lines.add("[Canvas Spatial Context]")
        lines.add("- boardId: \"${board.id}\" (title: \"${board.title}\")")
        if (board.filePath != null) lines.add("- filePath: \"${board.filePath}\"")
        if (page != null) {
            lines.add("- pageFrame: P${page.index + 1} (${page.title ?: page.id}) at (${page.x}, ${page.y}) ${page.w}x${page.h}")
        }
        if (region != null) {
            val rw = (region.maxX - region.minX).toInt()
            val rh = (region.maxY - region.minY).toInt()
            lines.add("- selectedRegion: x=${region.minX.toInt()}..${region.maxX.toInt()}, y=${region.minY.toInt()}..${region.maxY.toInt()} (${rw}x${rh}px)")
        }
        if (focusNodeIds.isNotEmpty()) {
            lines.add("- focusNodeIds: ${focusNodeIds.joinToString(", ")}")
        }
        if (board.nodes.isNotEmpty()) {
            val nodeBriefs = board.nodes.take(16).joinToString("; ") { n ->
                "${n.id}[${n.type}]@(${n.x},${n.y},${n.w}x${n.h})" + (n.title?.let { " \"$it\"" } ?: "")
            }
            lines.add("- cards (${board.nodes.size}): $nodeBriefs")
        }
        if (inkRegions.isNotEmpty()) {
            val inkBriefs = inkRegions.take(12).joinToString("; ") { r ->
                "${r.id}(${r.author}, ${r.strokeCount} strokes)@[${r.bounds.minX.toInt()},${r.bounds.minY.toInt()}..${r.bounds.maxX.toInt()},${r.bounds.maxY.toInt()}]" +
                    if (r.nearNodeIds.isNotEmpty()) " near:${r.nearNodeIds.joinToString(",")}" else ""
            }
            lines.add("- inkRegions: $inkBriefs")
        }
        lines.add("- Write visual feedback or generated cards directly back onto board \"${board.id}\" via canvas_update (use author=\"ai\", layer=\"grading\" for checkmarks/annotations and avoid overlapping user inkRegions).")
        lines.add("")
        lines.add(instruction.trim())
        return lines.joinToString("\n")
    }
}
