package dev.pi.remote.protocol

import kotlinx.serialization.Serializable

/** Mirrors packages/shared/remote/canvas.ts. */

@Serializable
data class CanvasStrokeBBox(
    val minX: Double,
    val minY: Double,
    val maxX: Double,
    val maxY: Double,
)

@Serializable
data class CanvasStroke(
    val id: String,
    val tool: String,
    val color: String,
    val size: Double,
    val opacity: Double? = null,
    val author: String? = null,
    val layer: String? = null,
    val hasRealPressure: Boolean? = null,
    val points: List<List<Double>>,
    val bbox: CanvasStrokeBBox? = null,
    val createdAt: Long? = null,
    val brush: String? = null,
    val straight: Boolean? = null,
    val rawInput: Boolean? = null,
)

@Serializable
data class CanvasPageFrame(
    val id: String,
    val index: Int,
    val title: String? = null,
    val preset: String? = null,
    val x: Int,
    val y: Int,
    val w: Int,
    val h: Int,
    val backgroundFilePath: String? = null,
    val invertInDark: Boolean? = null,
)

@Serializable
data class CanvasBoardBg(
    val pattern: String? = null,
    val tone: String? = null,
)

@Serializable
data class CanvasNodeWire(
    val id: String,
    val type: String,
    val x: Int,
    val y: Int,
    val w: Int,
    val h: Int,
    val title: String? = null,
    val caption: String? = null,
    val tone: String? = null,
    val groupId: String? = null,
    val locked: Boolean? = null,
    val markdown: String? = null,
    val noteStyle: String? = null,
    val diagramFormat: String? = null,
    val code: String? = null,
    val filePath: String? = null,
    val src: String? = null,
    val alt: String? = null,
    val imageMode: String? = null,
    val compareFilePath: String? = null,
    val compareSrc: String? = null,
    val leftLabel: String? = null,
    val rightLabel: String? = null,
    val strokes: List<CanvasStroke>? = null,
)

@Serializable
data class CanvasEdgeWire(
    val id: String,
    val from: String,
    val to: String,
    val label: String? = null,
    val style: String? = null,
    val arrow: String? = null,
    val tone: String? = null,
)

@Serializable
data class CanvasSummary(
    val id: String,
    val title: String,
    val subtitle: String? = null,
    val source: String,
    val pinned: Boolean,
    val nodeCount: Int,
    val strokeCount: Int,
    val pageCount: Int,
    val activePeerCount: Int,
    val updatedAt: Long,
    val filePath: String? = null,
    val version: Int? = null,
)

@Serializable
data class CanvasBoardSnapshot(
    val id: String,
    val title: String,
    val subtitle: String? = null,
    val source: String,
    val pinned: Boolean,
    val layout: String,
    val nodes: List<CanvasNodeWire>,
    val edges: List<CanvasEdgeWire>,
    val strokes: List<CanvasStroke>,
    val pages: List<CanvasPageFrame>? = null,
    val background: CanvasBoardBg? = null,
    val hideGradingLayer: Boolean? = null,
    val expandedNodeId: String? = null,
    val filePath: String? = null,
    val updatedAt: Long,
    val version: Int? = null,
)

@Serializable
data class CanvasPatchBody(
    val opId: String? = null,
    val actor: String? = null,
    val title: String? = null,
    val subtitle: String? = null,
    val pinned: Boolean? = null,
    val upsertNodes: List<CanvasNodeWire>? = null,
    val removeNodeIds: List<String>? = null,
    val upsertEdges: List<CanvasEdgeWire>? = null,
    val removeEdgeIds: List<String>? = null,
    val upsertStrokes: List<CanvasStroke>? = null,
    val removeStrokeIds: List<String>? = null,
    val clearAuthorStrokes: String? = null,
    val replaceStrokes: List<CanvasStroke>? = null,
    val upsertPages: List<CanvasPageFrame>? = null,
    val removePageIds: List<String>? = null,
    val background: CanvasBoardBg? = null,
    val hideGradingLayer: Boolean? = null,
    val expandedNodeId: String? = null,
    val focus: Boolean? = null,
)

@Serializable
data class CanvasSequencedPatchWire(
    val seq: Long,
    val updatedAt: Long,
    val patch: CanvasPatchBody,
)

@Serializable
data class CanvasListParams(
    val sessionKey: String,
    val allSessions: Boolean? = null,
)

@Serializable
data class CanvasListResult(
    val epoch: String,
    val seq: Long,
    val activeBoardId: String? = null,
    val boards: List<CanvasSummary>,
)

@Serializable
data class CanvasOpenParams(
    val sessionKey: String,
    val boardId: String,
    val cursor: Cursor? = null,
)

@Serializable
data class CanvasOpenResult(
    val boardId: String,
    val epoch: String,
    val seq: Long,
    val kind: String,
    val resync: String? = null,
    val board: CanvasBoardSnapshot? = null,
    val patches: List<CanvasSequencedPatchWire>? = null,
    val activePeerCount: Int,
)

@Serializable
data class CanvasUnwatchParams(
    val boardId: String? = null,
)

@Serializable
data class CanvasCreateParams(
    val sessionKey: String,
    val boardId: String? = null,
    val title: String,
    val subtitle: String? = null,
    val pinned: Boolean? = null,
    val background: CanvasBoardBg? = null,
    val nodes: List<CanvasNodeWire>? = null,
    val pages: List<CanvasPageFrame>? = null,
    val strokes: List<CanvasStroke>? = null,
    val watch: Boolean? = null,
)

@Serializable
data class CanvasCreateResult(
    val epoch: String,
    val seq: Long,
    val board: CanvasBoardSnapshot,
)

@Serializable
data class CanvasPatchParams(
    val sessionKey: String,
    val boardId: String,
    val patch: CanvasPatchBody,
)

@Serializable
data class CanvasPatchResult(
    val epoch: String,
    val seq: Long,
    val updatedAt: Long,
    val duplicate: Boolean? = null,
)

@Serializable
data class CanvasCloseParams(
    val sessionKey: String,
    val boardId: String? = null,
    val clearNonPinned: Boolean? = null,
)

@Serializable
data class CanvasCloseResult(
    val removed: List<String>,
)

@Serializable
data class CanvasAssetUploadParams(
    val sessionKey: String,
    val name: String,
    val mime: String,
    val data: String,
)

@Serializable
data class CanvasAssetUploadResult(
    val assetPath: String,
    val sha256: String,
    val size: Long,
    val mime: String,
)

@Serializable
data class CanvasAssetGetParams(
    val sessionKey: String,
    val path: String,
)

@Serializable
data class CanvasAssetGetResult(
    val mime: String,
    val data: String,
)

@Serializable
data class CanvasEphemeralFrame(
    val boardId: String,
    val actorId: String,
    val strokeId: String,
    val tool: String,
    val color: String,
    val size: Double,
    val opacity: Double? = null,
    val author: String? = null,
    val layer: String? = null,
    val points: List<List<Double>>,
    val ended: Boolean? = null,
    val at: Long,
    val brush: String? = null,
    val straight: Boolean? = null,
)

@Serializable
data class CanvasCaptureRespondParams(
    val requestId: String,
    val mime: String? = null,
    val data: String? = null,
)

@Serializable
data class CanvasListChangedEvent(
    val epoch: String,
    val seq: Long,
    val sessionKey: String? = null,
    val removedIds: List<String>? = null,
)

@Serializable
data class CanvasPatchEvent(
    val epoch: String,
    val seq: Long,
    val boardId: String,
    val updatedAt: Long,
    val activePeerCount: Int,
    val patch: CanvasPatchBody,
    val board: CanvasBoardSnapshot? = null,
)

@Serializable
data class CanvasCaptureRequestEvent(
    val requestId: String,
    val boardId: String,
)
