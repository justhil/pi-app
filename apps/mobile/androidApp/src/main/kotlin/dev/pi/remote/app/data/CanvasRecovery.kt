package dev.pi.remote.app.data

import dev.pi.remote.protocol.CanvasBoardSnapshot
import dev.pi.remote.protocol.CanvasNodeWire
import dev.pi.remote.protocol.CanvasStroke
import dev.pi.remote.protocol.CanvasPatchBody
import java.util.UUID

/** A permanent rejection affects exactly one physical board. Later edits to it
 * must stay in order and must not leak into a different desktop revision. */
internal fun List<CanvasOutboxEntry>.holdBoard(sessionKey: String, boardId: String): List<CanvasOutboxEntry> =
    map { if (it.sessionKey == sessionKey && it.boardId == boardId) it.copy(needsRecovery = true) else it }

internal fun List<CanvasOutboxEntry>.isHeld(sessionKey: String, boardId: String): Boolean =
    any { it.needsRecovery && it.sessionKey == sessionKey && it.boardId == boardId }

/** Even if a snapshot hasn't reached disk the edit log can recreate newly drawn content. */
internal fun CanvasOutboxEntry.emptyBase(title: String): CanvasBoardSnapshot = CanvasBoardSnapshot(
    id = boardId, title = createTitle ?: title, source = "user", pinned = false, layout = "free",
    nodes = emptyList(), edges = emptyList(), strokes = emptyList(), background = createBackground,
    updatedAt = createdAt,
)

internal fun CanvasBoardSnapshot.asRecoveredCopy(title: String): CanvasBoardSnapshot =
    copy(
        id = "board-${UUID.randomUUID()}", title = title.take(256).trimEnd(), source = "user",
        pinned = false, layout = "free", filePath = null, version = null, updatedAt = System.currentTimeMillis(),
    )

// A transport frame is capped at 16 MiB before compression. Reserve room for the envelope,
// string escaping and point metadata as well as the per-array limits in remote/canvas.ts.
internal const val CANVAS_BATCH_POINTS = 64_000
private const val MAX_CARD_CHARS = 1_000_000

private fun CanvasNodeWire.contentCost(): Long =
    markdown.orEmpty().length.toLong() + code.orEmpty().length + src.orEmpty().length + compareSrc.orEmpty().length +
        filePath.orEmpty().length + compareFilePath.orEmpty().length + strokes.orEmpty().sumOf { it.points.size * 24L } + 1024L

private inline fun <T> List<T>.partitionByCost(count: Int, budget: Int, cost: (T) -> Long): List<List<T>> {
    if (isEmpty()) return emptyList()
    val result = mutableListOf<List<T>>()
    var start = 0
    var sum = 0L
    for ((i, item) in withIndex()) {
        val weight = cost(item)
        if (i > start && (i - start == count || sum + weight > budget)) {
            result.add(subList(start, i))
            sum = 0
            start = i
        }
        sum += weight
    }
    result.add(subList(start, size))
    return result
}

private fun List<CanvasNodeWire>.cardBatches() = partitionByCost(256, MAX_CARD_CHARS) { it.contentCost() }
private fun List<CanvasStroke>.inkBatches(maxCount: Int) = partitionByCost(maxCount, CANVAS_BATCH_POINTS) { it.points.size.toLong() }

/** Preserve a single local undo entry. All chunks enter the durable queue together, with links after endpoints. */
internal fun CanvasPatchBody.forTransport(): List<CanvasPatchBody> {
    val nodes = upsertNodes.orEmpty().cardBatches()
    val strokes = upsertStrokes.orEmpty().inkBatches(2048)
    if (nodes.size <= 1 && strokes.size <= 1 && upsertEdges.orEmpty().size <= 512 && upsertPages.orEmpty().size <= 256 &&
        removeNodeIds.orEmpty().size <= 256 && removePageIds.orEmpty().size <= 256 &&
        removeEdgeIds.orEmpty().size <= 512 && removeStrokeIds.orEmpty().size <= 4096) return listOf(this)
    val meta = copy(opId = null, actor = null, upsertNodes = null, upsertEdges = null, upsertPages = null, upsertStrokes = null,
        removeNodeIds = null, removeEdgeIds = null, removePageIds = null, removeStrokeIds = null)
    return buildList {
        if (meta != CanvasPatchBody()) add(meta)
        removeEdgeIds.orEmpty().chunked(512).forEach { add(CanvasPatchBody(removeEdgeIds = it)) }
        removeNodeIds.orEmpty().chunked(256).forEach { add(CanvasPatchBody(removeNodeIds = it)) }
        removePageIds.orEmpty().chunked(256).forEach { add(CanvasPatchBody(removePageIds = it)) }
        removeStrokeIds.orEmpty().chunked(4096).forEach { add(CanvasPatchBody(removeStrokeIds = it)) }
        upsertPages.orEmpty().chunked(256).forEach { add(CanvasPatchBody(upsertPages = it)) }
        nodes.forEach { add(CanvasPatchBody(upsertNodes = it)) }
        upsertEdges.orEmpty().chunked(512).forEach { add(CanvasPatchBody(upsertEdges = it)) }
        strokes.forEach { add(CanvasPatchBody(upsertStrokes = it)) }
    }
}

/** canvas.create cannot carry edges. Queue a complete, ordered reconstruction
 * under a fresh identity. The queue itself remains sufficient after a crash. */
internal fun CanvasBoardSnapshot.creationLog(sessionKey: String): List<CanvasOutboxEntry> = buildList {
    val board = this@creationLog
    fun append(patch: CanvasPatchBody, first: Boolean = false) {
        val op = "mob-${UUID.randomUUID()}"
        add(CanvasOutboxEntry(
            id = op, sessionKey = sessionKey, boardId = board.id,
            patch = patch.copy(opId = op, actor = "mobile"), createdAt = board.updatedAt,
            createTitle = if (first) board.title else null,
            createBackground = if (first) board.background else null,
        ))
    }
    val pages = board.pages.orEmpty()
    val nodes = board.nodes.cardBatches()
    val ink = board.strokes.inkBatches(256)
    append(CanvasPatchBody(
        title = board.title, background = board.background,
        upsertPages = pages.take(256).ifEmpty { null },
        upsertNodes = nodes.firstOrNull(),
        upsertStrokes = ink.firstOrNull(),
    ), first = true)
    pages.drop(256).chunked(256).forEach { append(CanvasPatchBody(upsertPages = it)) }
    nodes.drop(1).forEach { append(CanvasPatchBody(upsertNodes = it)) }
    board.edges.chunked(512).forEach { append(CanvasPatchBody(upsertEdges = it)) }
    ink.drop(1).forEach { append(CanvasPatchBody(upsertStrokes = it)) }
    if (board.subtitle != null || board.hideGradingLayer != null || board.expandedNodeId != null) {
        append(CanvasPatchBody(
            subtitle = board.subtitle?.take(512), hideGradingLayer = board.hideGradingLayer,
            expandedNodeId = board.expandedNodeId,
        ))
    }
}
