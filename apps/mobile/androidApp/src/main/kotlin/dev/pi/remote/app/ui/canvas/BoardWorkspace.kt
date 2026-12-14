package dev.pi.remote.app.ui.canvas

import androidx.compose.runtime.saveable.listSaver
import androidx.compose.ui.unit.IntSize
import dev.pi.remote.app.data.CanvasOutboxEntry
import dev.pi.remote.app.data.CanvasReading
import dev.pi.remote.app.data.emptyBase
import dev.pi.remote.canvas.CanvasBoardReducer
import dev.pi.remote.protocol.CanvasBoardSnapshot
import dev.pi.remote.protocol.CanvasNodeWire
import dev.pi.remote.protocol.CanvasPageFrame
import dev.pi.remote.protocol.CanvasStrokeBBox
import dev.pi.remote.protocol.CanvasSummary
import kotlin.math.min

internal fun CanvasBoardSnapshot.summary(peers: Int = 1) = CanvasSummary(
    id = id, title = title, subtitle = subtitle, source = source, pinned = pinned,
    nodeCount = nodes.size, strokeCount = strokes.size, pageCount = pages.orEmpty().size,
    activePeerCount = peers, updatedAt = updatedAt, filePath = filePath, version = version,
)

internal fun cachedWithEdits(
    session: String, snapshots: List<CanvasBoardSnapshot>, pending: List<CanvasOutboxEntry>, fallbackTitle: String,
    diskLoaded: Boolean = true,
): List<CanvasBoardSnapshot> {
    val byId = pending.filter { it.sessionKey == session }.groupBy { it.boardId }
    if (byId.isEmpty()) return snapshots
    val bases = snapshots.associateByTo(linkedMapOf()) { it.id }
    for ((id, ops) in byId) {
        val cached = bases[id]
        // Before the first disk read an empty memory cache does not imply an empty board.
        // Synthesizing it now would let automatic saves replace the original with only the last stroke.
        if (cached == null && !diskLoaded) continue
        val base = cached ?: ops.first().emptyBase(fallbackTitle)
        bases[id] = base.withPending(session, ops, fromCache = cached != null)
    }
    return bases.values.sortedByDescending { it.updatedAt }
}

/** The host owns the connected list. The only extra rows are our unsent boards.
 * A removed board with pending ink stays selectable and is never applied to a successor. */
internal fun mergeBoardRows(
    remote: List<CanvasSummary>, local: List<CanvasSummary>, pending: List<CanvasOutboxEntry>,
    session: String, fallbackTitle: String,
): List<CanvasSummary> {
    val own = pending.filter { it.sessionKey == session }.distinctBy { it.boardId }
    if (own.isEmpty()) return remote
    val cached = local.associateBy { it.id }
    val pendingIds = own.mapTo(hashSetOf()) { it.boardId }
    val serverIds = remote.mapTo(hashSetOf()) { it.id }
    val pendingOnly = own.filterNot { it.boardId in serverIds }.map {
        cached[it.boardId] ?: it.emptyBase(fallbackTitle).summary()
    }
    return pendingOnly + remote.map { row ->
        if (row.id in pendingIds) cached[row.id]?.copy(activePeerCount = row.activePeerCount) ?: row else row
    }
}

/** Keep the page being read within reach when the desktop adds a batch. A title
 * search also covers the subtitle, but never a private file path or an internal id. */
internal fun canvasShelfRows(
    rows: List<CanvasSummary>, current: String?, held: Set<String>, added: Set<String>, query: String,
): List<CanvasSummary> {
    val terms = query.trim().split(' ').filter { it.isNotEmpty() }
    return rows.filter { item ->
        terms.all { term ->
            item.title.contains(term, ignoreCase = true) || item.subtitle?.contains(term, ignoreCase = true) == true
        }
    }.sortedBy {
        when (it.id) {
            current -> 0
            in held -> 1
            in added -> 2
            else -> 3
        }
    }
}

internal fun CanvasPageFrame.bounds() =
    CanvasStrokeBBox(x.toDouble(), y.toDouble(), x.toDouble() + w, y.toDouble() + h)

internal fun CanvasNodeWire.bounds() =
    CanvasStrokeBBox(x.toDouble(), y.toDouble(), x.toDouble() + w, y.toDouble() + h)

private fun CanvasBoardSnapshot.obstacles(): List<CanvasStrokeBBox> = buildList {
    nodes.forEach { add(it.bounds()) }
    pages.orEmpty().forEach { add(it.bounds()) }
    strokes.forEach { add(it.bbox ?: CanvasBoardReducer.computeStrokeBounds(it)) }
}

/** Respect the chosen centre when it is clear. Prefer a neighbouring slot over covering handwriting. */
internal fun CanvasBoardSnapshot.placeCard(node: CanvasNodeWire): CanvasNodeWire {
    val boxes = obstacles()
    val gap = 28
    fun clear(x: Int, y: Int) = boxes.none {
        x - gap < it.maxX && x + node.w + gap > it.minX && y - gap < it.maxY && y + node.h + gap > it.minY
    }
    if (clear(node.x, node.y)) return node
    val strideX = node.w + gap
    val strideY = node.h + gap
    for (ring in 1..4) {
        for (i in 0 until ring) {
            val dx = (ring - i) * strideX
            val dy = i * strideY
            val candidates = listOf(node.x + dx to node.y + dy, node.x - i * strideX to node.y + (ring - i) * strideY,
                node.x - dx to node.y - dy, node.x + i * strideX to node.y - (ring - i) * strideY)
            for ((x, y) in candidates) if (clear(x, y)) return node.copy(x = x, y = y)
        }
    }
    return node.copy(x = kotlin.math.ceil(boxes.maxOf { it.maxX }).toInt() + gap)
}

/** Rebase the whole batch at commit time. A remote page can arrive while the PDF is uploading. */
internal fun CanvasBoardSnapshot.appendPages(batch: List<CanvasPageFrame>): List<CanvasPageFrame> {
    val last = pages.orEmpty().maxByOrNull { it.index }
    val x = last?.x ?: 48
    val width = batch.maxOfOrNull { it.w } ?: return emptyList()
    val bottom = obstacles().filter { it.minX < x + width + 28 && it.maxX > x - 28 }.maxOfOrNull { it.maxY }
    var y = maxOf(48, kotlin.math.ceil(bottom ?: -24.0).toInt() + 72)
    val first = (last?.index ?: -1) + 1
    return batch.mapIndexed { i, page ->
        page.copy(index = first + i, x = x, y = y).also { y += it.h + 72 }
    }
}

// Fit can go below the manual minimum for multi-page documents.
internal const val MIN_CANVAS_ZOOM = .001f
internal const val MAX_CANVAS_ZOOM = 32f

internal val CanvasBoardSnapshot.isEmptySheet: Boolean
    get() = strokes.isEmpty() && nodes.isEmpty() && pages.isNullOrEmpty()

internal fun zoomPercent(zoom: Float, density: Float): Int =
    kotlin.math.round(100f * zoom / density).toInt().coerceAtLeast(1)

/** In physical screen pixels, matching MotionEvent and NativeInkStage. */
internal class BoardWindow(val size: IntSize, val density: Float, dockHeight: Int) {
    val measured = size.width > 0 && size.height > 0
    // 100% maps one world unit to one dp, not one hardware pixel.
    val actualZoom = density.coerceIn(MIN_CANVAS_ZOOM, MAX_CANVAS_ZOOM)
    fun empty() = CanvasViewport(panX = 20f * density, panY = 60f * density, zoom = actualZoom)
    private val inset = min(16f * density, size.width * .12f)
    private val top = min(62f * density, size.height * .23f)
    private val bottom = min(dockHeight + 20f * density, size.height * .42f)
    val cx = size.width / 2f
    val cy = (size.height + top - bottom) / 2f
    private val width = (size.width - inset * 2).coerceAtLeast(1f)
    private val height = (size.height - top - bottom).coerceAtLeast(1f)

    fun centered(x: Double, y: Double, zoom: Float) =
        CanvasViewport(cx - x.toFloat() * zoom, cy - y.toFloat() * zoom, zoom)

    fun fit(box: CanvasStrokeBBox, page: Boolean = false): CanvasViewport {
        val w = (box.maxX - box.minX).toFloat().coerceAtLeast(1f)
        val h = (box.maxY - box.minY).toFloat().coerceAtLeast(1f)
        val zoom = (if (page) width / w else min(width / w, height / h))
            .coerceIn(MIN_CANVAS_ZOOM, min(MAX_CANVAS_ZOOM, density * 2.5f))
        val centered = centered((box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2, zoom)
        return if (page && h * zoom > height) centered.copy(panY = top - box.minY.toFloat() * zoom) else centered
    }
}

/** Store only world centres and scales, never snapshots or raw motion points in the Activity Bundle. */
internal class BoardCameras {
    private data class Camera(val x: Double, val y: Double, val zoom: Float, val item: String?, val overview: Boolean)
    private val views = linkedMapOf<String, Camera>()
    var lastBoard: String? = null

    fun capture(id: String, viewport: CanvasViewport, window: BoardWindow, item: String? = null, overview: Boolean = false) {
        if (!window.measured) return
        val (x, y) = viewport.screenToWorld(window.cx, window.cy)
        views.remove(id)
        views[id] = Camera(x, y, viewport.zoom, item, overview)
        if (views.size > 20) views.remove(views.keys.first())
    }

    fun restore(id: String, window: BoardWindow): CanvasViewport? =
        if (!window.measured) null else views[id]?.let { window.centered(it.x, it.y, it.zoom) }

    fun lastPosition(id: String): CanvasReading? = views[id]?.let {
        CanvasReading(id, it.x, it.y, it.zoom, it.item, it.overview)
    }

    fun resume(saved: CanvasReading?) {
        if (saved == null || lastBoard != null || saved.boardId.isBlank() ||
            saved.zoom !in MIN_CANVAS_ZOOM..MAX_CANVAS_ZOOM || !saved.x.isFinite() || !saved.y.isFinite()) return
        lastBoard = saved.boardId
        views[saved.boardId] = Camera(saved.x, saved.y, saved.zoom, saved.item, saved.overview)
    }

    fun focused(id: String) = views[id]?.item
    fun overview(id: String) = views[id]?.overview == true

    fun reset(id: String) { views.remove(id) }

    companion object {
        val Saver = listSaver<BoardCameras, Any>(
            save = { state ->
                buildList {
                    add(state.lastBoard.orEmpty())
                    for ((id, view) in state.views) {
                        add(id)
                        add(view.x)
                        add(view.y)
                        add(view.zoom)
                        add(view.item.orEmpty())
                        add(view.overview)
                    }
                }
            },
            restore = { saved ->
                BoardCameras().apply {
                    lastBoard = (saved[0] as String).ifEmpty { null }
                    for (i in 1 until saved.size step 6) {
                        views[saved[i] as String] = Camera(saved[i + 1] as Double, saved[i + 2] as Double,
                            saved[i + 3] as Float, (saved[i + 4] as String).ifEmpty { null }, saved[i + 5] as Boolean)
                    }
                }
            },
        )
    }
}
