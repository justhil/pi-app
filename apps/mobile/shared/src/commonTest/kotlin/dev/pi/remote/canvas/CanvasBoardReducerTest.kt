package dev.pi.remote.canvas

import dev.pi.remote.protocol.CanvasBoardSnapshot
import dev.pi.remote.protocol.CanvasNodeWire
import dev.pi.remote.protocol.CanvasPageFrame
import dev.pi.remote.protocol.CanvasPatchBody
import dev.pi.remote.protocol.CanvasStroke
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class CanvasBoardReducerTest {

    @Test
    fun mergesConcurrentUserAndAiGradingStrokesAndClearsByAuthor() {
        val initial = CanvasBoardSnapshot(
            id = "exam-1",
            title = "线性代数演算",
            source = "user",
            pinned = false,
            layout = "free",
            nodes = listOf(
                CanvasNodeWire(id = "q1", type = "note", x = 40, y = 40, w = 360, h = 200, title = "第一题"),
            ),
            edges = emptyList(),
            strokes = emptyList(),
            updatedAt = 1000L,
        )

        val userStroke = CanvasStroke(
            id = "u-1",
            tool = "pen",
            color = "ink",
            size = 3.5,
            author = "user",
            layer = "ink",
            points = listOf(listOf(60.0, 280.0, 0.5), listOf(180.0, 282.0, 0.7)),
        )
        val afterUser = CanvasBoardReducer.applyPatch(
            initial,
            CanvasPatchBody(actor = "mobile", upsertStrokes = listOf(userStroke)),
            updatedAt = 2000L,
        )
        assertEquals(1, afterUser.strokes.size)
        assertNotNull(afterUser.strokes.single().bbox)

        val aiCheck = CanvasStroke(
            id = "ai-1",
            tool = "pen",
            color = "#e11d48",
            size = 4.0,
            author = "ai",
            layer = "grading",
            points = listOf(listOf(195.0, 280.0, 0.6), listOf(210.0, 294.0, 0.8), listOf(240.0, 260.0, 0.5)),
        )
        val afterAi = CanvasBoardReducer.applyPatch(
            afterUser,
            CanvasPatchBody(actor = "ai", upsertStrokes = listOf(aiCheck)),
            updatedAt = 3000L,
        )
        assertEquals(2, afterAi.strokes.size)

        // Clearing AI grading marks keeps user derivation intact
        val clearedAi = CanvasBoardReducer.applyPatch(
            afterAi,
            CanvasPatchBody(clearAuthorStrokes = "ai"),
            updatedAt = 4000L,
        )
        assertEquals(listOf("u-1"), clearedAi.strokes.map { it.id })
    }

    @Test
    fun recognizesLinesBoxesCirclesAndRejectsOrganicHandwriting() {
        val linePts = (0..24).map { i ->
            val t = i / 24.0
            listOf(100.0 + 220.0 * t, 200.0 + 10.0 * t + sin(t * PI * 2) * 1.2, 0.5)
        }
        val line = CanvasShapeRecognizer.recognize(linePts)
        assertNotNull(line)
        assertEquals(CanvasShapeRecognizer.Kind.LINE, line.kind)
        assertEquals(200.0, line.end.y, 0.5)

        val circlePts = (0..40).map { i ->
            val a = (i / 40.0) * PI * 2.0
            listOf(200.0 + cos(a) * 78.0, 200.0 + sin(a) * 74.0, 0.5)
        }
        val circle = CanvasShapeRecognizer.recognize(circlePts)
        assertNotNull(circle)
        assertEquals(CanvasShapeRecognizer.Kind.ELLIPSE, circle.kind)

        val cursivePts = (0..60).map { i ->
            listOf(40.0 + i * 4.0, 120.0 + sin(i * 0.65) * 28.0 + cos(i * 0.23) * 14.0, 0.5)
        }
        assertNull(CanvasShapeRecognizer.recognize(cursivePts))
    }

    @Test
    fun lassoSelectsStrokesOrBlankPdfRegionAndBuildsSpatialContext() {
        val stroke = CanvasStroke(
            id = "s-1",
            tool = "pen",
            color = "ink",
            size = 3.5,
            points = listOf(listOf(120.0, 150.0, 0.5), listOf(160.0, 155.0, 0.6)),
        )
        val poly = listOf(100.0 to 100.0, 220.0 to 100.0, 220.0 to 220.0, 100.0 to 220.0)
        val hit = CanvasBoardReducer.hitTestLasso(listOf(stroke), emptyList(), poly)
        assertEquals(setOf("s-1"), hit.strokeIds)
        assertNotNull(hit.bounds)

        // Lasso over a pure PDF page image (no strokes yet) still yields region bounds for AI crop!
        val blankCrop = CanvasBoardReducer.hitTestLasso(emptyList(), emptyList(), poly)
        assertTrue(blankCrop.strokeIds.isEmpty())
        assertNotNull(blankCrop.bounds)

        val board = CanvasBoardSnapshot(
            id = "calc-1",
            title = "高数第一讲",
            source = "user",
            pinned = false,
            layout = "free",
            nodes = emptyList(),
            edges = emptyList(),
            strokes = listOf(stroke),
            pages = listOf(CanvasPageFrame(id = "p1", index = 0, title = "习题页", x = 48, y = 48, w = 840, h = 1188)),
            updatedAt = 5000L,
        )
        val prompt = CanvasBoardReducer.buildAiBoardContextPrompt(
            board = board,
            region = hit.bounds,
            page = board.pages!!.first(),
            instruction = "请批改这一步推导",
        )
        assertTrue(prompt.contains("boardId: \"calc-1\""))
        assertTrue(prompt.contains("inkRegions: ink-region-1"))
        assertTrue(prompt.contains("请批改这一步推导"))
    }
}
