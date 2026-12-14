package dev.pi.remote.app

import dev.pi.remote.app.data.CanvasOutboxEntry
import dev.pi.remote.app.data.CanvasReading
import dev.pi.remote.app.ui.canvas.CanvasHistory
import dev.pi.remote.app.ui.canvas.BoardHistoryEdit
import dev.pi.remote.app.ui.canvas.displayTitle
import dev.pi.remote.app.data.TimelineCache
import dev.pi.remote.app.data.asRecoveredCopy
import dev.pi.remote.app.data.canvasBatch
import dev.pi.remote.app.data.expiredFiles
import dev.pi.remote.app.data.withRestoredFiles
import dev.pi.remote.net.HostConnection
import kotlinx.coroutines.runBlocking
import dev.pi.remote.app.data.creationLog
import dev.pi.remote.app.data.forTransport
import dev.pi.remote.canvas.CanvasBoardReducer
import dev.pi.remote.app.data.emptyBase
import dev.pi.remote.app.data.holdBoard
import dev.pi.remote.app.data.isHeld
import dev.pi.remote.app.ui.canvas.BoardCameras
import dev.pi.remote.app.ui.canvas.BoardWindow
import dev.pi.remote.app.ui.canvas.paperStep
import dev.pi.remote.app.ui.canvas.zoomPercent
import dev.pi.remote.app.ui.canvas.cachedWithEdits
import dev.pi.remote.app.ui.canvas.mergeBoardRows
import dev.pi.remote.app.ui.canvas.summary
import dev.pi.remote.app.ui.canvas.canvasShelfRows
import dev.pi.remote.app.ui.canvas.noteKey
import dev.pi.remote.app.ui.canvas.CardInspection
import dev.pi.remote.app.ui.canvas.placeCard
import dev.pi.remote.app.ui.canvas.appendPages
import dev.pi.remote.app.ui.canvas.PdfPageImporter
import dev.pi.remote.app.ui.canvas.AiAskRequest
import dev.pi.remote.app.ui.canvas.AskScope
import dev.pi.remote.app.ui.canvas.CanvasQuestions
import dev.pi.remote.app.ui.canvas.defaultImage
import dev.pi.remote.app.ui.canvas.needsAssets
import dev.pi.remote.app.ui.canvas.canvasSampleSize
import dev.pi.remote.protocol.CanvasStrokeBBox
import dev.pi.remote.protocol.CanvasPageFrame
import androidx.compose.ui.unit.IntSize
import dev.pi.remote.app.ui.canvas.withPending
import dev.pi.remote.protocol.CanvasEdgeWire
import dev.pi.remote.protocol.CanvasNodeWire
import dev.pi.remote.protocol.CanvasPatchBody
import dev.pi.remote.protocol.CanvasStroke
import dev.pi.remote.protocol.RemoteJson
import java.nio.file.Files
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CanvasContinuityTest {
    @Test fun redoRestoresOnlyTheMatchingFilesOfThisEditAndOnlyOnce() = runBlocking {
        val prefix = "ba7816bf8f01cfea"
        val path = "canvas-asset://s-abcd/$prefix-drawing.webp"
        val page = CanvasPageFrame("p1", 1, x = 0, y = 0, w = 20, h = 40, backgroundFilePath = path)
        val node = CanvasNodeWire("n", "image", 1, 2, 30, 40, filePath = "/private/original", compareFilePath = path)
        val patch = CanvasPatchBody(opId = "retry", upsertPages = listOf(page, page.copy(id = "p2")), upsertNodes = listOf(node))
        val conflict = HostConnection.CallException("conflict", "canvas_upload_required:$prefix", false)
        assertTrue(patch.expiredFiles("canvas_upload_required:1122334455667788").isEmpty())
        assertTrue(patch.expiredFiles("canvas_upload_required:$prefix,1122334455667788").isEmpty())
        assertTrue(patch.expiredFiles("conflict").isEmpty())
        var calls = 0
        var uploads = 0
        patch.withRestoredFiles(restore = { asset ->
            uploads++
            assertEquals("image/webp", asset.mime)
            assertEquals(path, asset.path)
            assertFalse(asset.matches("different".toByteArray()))
            asset.matches("abc".toByteArray())
        }) {
            if (++calls == 1) throw conflict
        }
        assertEquals(2, calls)
        assertEquals(1, uploads)
        calls = 0
        val failed = runCatching { patch.withRestoredFiles({ true }) { calls++; throw conflict } }
        assertEquals(conflict, failed.exceptionOrNull())
        assertEquals(2, calls)
        calls = 0
        val missing = runCatching { patch.withRestoredFiles({ false }) { calls++; throw conflict } }
        assertEquals(conflict, missing.exceptionOrNull())
        assertEquals(1, calls)
    }

    private val edit = CanvasOutboxEntry(
        "op", "session", "rev:1", CanvasPatchBody(upsertStrokes = listOf(stroke("ink"))), 100L,
    )
    private val board = edit.emptyBase("Board").copy(version = 2, filePath = "original")
    private fun stroke(id: String) = CanvasStroke(id, "pen", "ink", 2.0, points = listOf(listOf(0.0, 1.0, 0.5)))

    @Test
    fun blockedBoardDoesNotStopAnotherSessionOrRevision() {
        val queue = listOf(edit, edit.copy(id = "b", sessionKey = "elsewhere"), edit.copy(id = "c", boardId = "rev:2"),
            edit.copy(id = "d")).holdBoard("session", "rev:1")
        assertEquals(listOf("op", "d"), queue.filter { it.needsRecovery }.map { it.id })
        assertFalse(queue.isHeld("elsewhere", "rev:1"))
        assertFalse(queue.isHeld("session", "rev:2"))
        assertTrue(queue.isHeld("session", "rev:1"))
        assertEquals(1, listOf(edit, queue.first()).canvasBatch().size)
        assertFalse(RemoteJson.decodeFromString(CanvasOutboxEntry.serializer(),
            RemoteJson.encodeToString(CanvasOutboxEntry.serializer(), edit)).needsRecovery)
    }

    @Test
    fun saveAsRebuildsLargeBoardsInOrderWithoutLinkingTheSourceFile() {
        val original = board.copy(
            nodes = (0..264).map { CanvasNodeWire("n$it", "note", it, 0, 50, 50) },
            edges = (0..528).map { CanvasEdgeWire("e$it", "n0", "n1") },
            strokes = (0..4097).map { stroke("s$it") },
        )
        val copy = original.asRecoveredCopy("A · restored")
        assertNotEquals(original.id, copy.id)
        assertEquals(null, copy.filePath)
        assertEquals(null, copy.version)
        val log = copy.creationLog("session")
        assertEquals(1, log.count { it.createTitle != null })
        assertTrue(log.all { it.patch.upsertNodes.orEmpty().size <= 256 && it.patch.upsertEdges.orEmpty().size <= 512 })
        val restored = log.first().emptyBase("Fallback").withPending("session", log)
        assertEquals(copy.title, restored.title)
        assertEquals(copy.edges, restored.edges)
        assertEquals(copy.nodes, restored.nodes)
        assertEquals(copy.strokes.map { it.id }, restored.strokes.map { it.id })
    }

    @Test
    fun cacheCleanupAndHostSwitchKeepPendingWorkAndDiscardCleanSessions() = withCache { root ->
        val cache = TimelineCache(root)
        val held = listOf(edit.copy(needsRecovery = true))
        for (key in listOf("session", "synced")) {
            cache.updateCanvasBoardMemoryOnly("a", key, board)
            cache.persistCanvasBoard("a", key, board)
            cache.writeCanvasAsset("a", key, "image", byteArrayOf(1, 2))
        }
        cache.stagePendingWork("a", mapOf("session" to "draft A"), emptyList(), held)
        cache.stagePendingWork("b", mapOf("session" to "draft B"), emptyList(), emptyList())
        assertEquals(held, cache.loadMeta("a").canvasOutbox)
        cache.flushPendingWork("b")
        cache.clearCachedContent()
        cache.flushPendingWork("a")
        val afterRestart = TimelineCache(root)
        assertEquals("draft B", afterRestart.loadMeta("b").drafts["session"])
        assertTrue(afterRestart.loadMeta("b").canvasOutbox.isEmpty())
        assertEquals("draft A", afterRestart.loadMeta("a").drafts["session"])
        assertEquals(held, afterRestart.loadMeta("a").canvasOutbox)
        assertEquals(listOf(board), afterRestart.loadCanvasBoards("a", "session"))
        assertTrue(afterRestart.loadCanvasBoards("a", "synced").isEmpty())
        assertTrue(cache.peekCanvasBoardsMemory("a", "synced").isEmpty())
        assertTrue(afterRestart.readCanvasAsset("a", "session", "image")!!.contentEquals(byteArrayOf(1, 2)))
        assertEquals(null, afterRestart.readCanvasAsset("a", "synced", "image"))
        assertEquals(null, afterRestart.readCanvasAsset("b", "session", "image"))
        cache.clearHost("a")
        assertEquals(null, afterRestart.readCanvasAsset("a", "session", "image"))
        cache.persistCanvasBoard("a", "session", board)
        assertTrue(afterRestart.loadMeta("a").canvasOutbox.isEmpty())
        assertTrue(TimelineCache(root).loadCanvasBoards("a", "session").isEmpty())
    }

    @Test
    fun lateSavesAndSanitizedIdentifierCollisionsCannotOverwriteInk() = withCache { root ->
        val cache = TimelineCache(root)
        val newer = board.withPending("session", listOf(edit))
        val other = board.copy(id = "rev/1")
        for (b in listOf(board, newer, other)) cache.updateCanvasBoardMemoryOnly("pc", "session", b)
        for (b in listOf(other, newer, board)) cache.persistCanvasBoard("pc", "session", b)
        cache.removeCanvasBoard("pc", "session", board.id, expected = board)
        assertEquals(setOf(newer, other), cache.peekCanvasBoardsMemory("pc", "session").toSet())
        assertEquals(setOf(newer, other), TimelineCache(root).loadCanvasBoards("pc", "session").toSet())
        cache.removeCanvasBoard("pc", "session", board.id)
        cache.persistCanvasBoard("pc", "session", newer)
        assertEquals(listOf(other), TimelineCache(root).loadCanvasBoards("pc", "session"))
    }

    @Test
    fun clearAndUndoDoNotExceedWireLimitsOrLoseLinks() {
        val nodes = (0..260).map { CanvasNodeWire("n$it", "note", it, 10, 60, 150) }
        val edges = (1..260).map { CanvasEdgeWire("e$it", "n0", "n$it") }
        val strokes = (0..4099).map { stroke("s$it") }
        val clear = CanvasPatchBody(removeNodeIds = nodes.map { it.id }, removeEdgeIds = edges.map { it.id },
            removeStrokeIds = strokes.map { it.id }).forTransport()
        val original = board.copy(nodes = nodes, edges = edges, strokes = strokes)
        val cleared = clear.fold(original) { b, p -> CanvasBoardReducer.applyPatch(b, p) }
        assertTrue(clear.all { it.removeStrokeIds.orEmpty().size <= 4096 && it.removeNodeIds.orEmpty().size <= 256 })
        assertTrue(cleared.nodes.isEmpty() && cleared.edges.isEmpty() && cleared.strokes.isEmpty())
        val undo = CanvasPatchBody(upsertNodes = nodes, upsertEdges = edges, upsertStrokes = strokes).forTransport()
        val restored = undo.fold(cleared) { b, p -> CanvasBoardReducer.applyPatch(b, p) }
        assertTrue(undo.all { it.upsertStrokes.orEmpty().size <= 2048 })
        assertEquals(edges, restored.edges)
        assertEquals(strokes.map { it.id }, restored.strokes.map { it.id })
        val selection = CanvasBoardReducer.LassoSelection(emptySet(), setOf("n0", "n4"), null)
        val (duplicate, selected) = CanvasBoardReducer.duplicateSelection(original, selection, idSeed = "copy")
        assertEquals(selected.nodeIds, setOf(duplicate.afterEdges.single().from, duplicate.afterEdges.single().to))
        val long = stroke("ink").copy(points = List(16384) { listOf(1.0, 2.0, 0.5) })
        val edits = CanvasPatchBody(upsertStrokes = List(8) { long.copy(id = "st$it") }).forTransport()
        assertEquals(listOf(3, 3, 2), edits.map { it.upsertStrokes!!.size })
        assertEquals(1, edits.map { edit.copy(patch = it) }.canvasBatch().size)
    }

    @Test
    fun paperAndActualSizeAreDensityIndependentAndOverviewIncludesLongDocuments() {
        for (density in listOf(1f, 1.5f, 2f, 2.75f, 4f)) {
            val window = BoardWindow(IntSize((390 * density).toInt(), (670 * density).toInt()), density, (60 * density).toInt())
            assertEquals(100, zoomPercent(window.empty().zoom, density))
            assertEquals(24 * density, paperStep(24, density, 12 * density))
            assertEquals(18 * density, paperStep(24, .375f * density, 12 * density))
            assertEquals(24 * density, paperStep(32, .375f * density, 18 * density))
            val whole = window.fit(CanvasStrokeBBox(40.0, 10.0, 1000.0, 78_000.0))
            val first = whole.worldToScreen(40.0, 10.0)
            val last = whole.worldToScreen(1000.0, 78_000.0)
            assertTrue(first.x >= 0 && first.y >= 61 * density)
            assertTrue(last.x < 390 * density && last.y <= 591 * density)
        }
    }

    @Test
    fun changedNotesAndRetainedReaderAreIsolatedFromTheNextBoard() {
        assertEquals("Aa".hashCode(), "BB".hashCode())
        assertTrue(!noteKey("a", "Aa", "blue").contentEquals(noteKey("a", "BB", "blue")))
        assertTrue(!noteKey("a", "bc", "blue").contentEquals(noteKey("ab", "c", "blue")))
        val node = CanvasNodeWire("shared-id", "note", 0, 0, 320, 180, title = "Card", markdown = "Aa")
        val reader = CardInspection()
        reader.open("one", node)
        assertTrue(reader.reading("one"))
        assertTrue(!reader.reading("two"))
        assertEquals("Aa", reader.node?.markdown)
        reader.close()
        assertTrue(!reader.reading("one"))
        assertEquals(null, reader.node)
    }

    @Test
    fun canvasShelfKeepsReadingAndRecoveryWithinReachAcrossABatch() {
        val items = listOf("old", "new1", "reading", "new2", "held").map { id ->
            board.summary().copy(id = id, title = "Plate A", subtitle = if (id == "reading") "定位孔 17" else null)
        }
        fun rows(query: String) = canvasShelfRows(items, "reading", setOf("held"), setOf("new1", "new2"), query).map { it.id }
        assertEquals(listOf("reading", "held", "new1", "new2", "old"), rows("  pLAtE "))
        assertEquals(listOf("reading"), rows("孔  a 17"))
        assertTrue(rows("original").isEmpty())
        assertTrue(rows("new1").isEmpty())
    }

    @Test
    fun cropChoicesFollowThePhysicalBoardAndNeverLeakAnEarlierPreview() {
        val saved = androidx.lifecycle.SavedStateHandle()
        val book = CanvasQuestions(saved)
        val box = CanvasStrokeBBox(20.0, 40.0, 80.0, 140.0)
        val other = board.copy(id = "another")
        val ink = board.copy(strokes = listOf(stroke("a").copy(author = "ai")))
        assertTrue(!AiAskRequest().defaultImage(ink, false))
        assertTrue(AiAskRequest().defaultImage(ink, true))
        assertTrue(!AiAskRequest(box).defaultImage(ink, true))
        book.open(board, AiAskRequest(box), box, false)
        val question = checkNotNull(book.current)
        assertEquals(AskScope.FOCUS, question.scope)
        assertTrue(question.matches(board, false))
        assertTrue(!question.matches(other, false))
        assertTrue(!question.matches(board.copy(updatedAt = board.updatedAt + 1), false))
        assertTrue(!question.matches(board, true))
        question.prepared = question.request to byteArrayOf(1)
        question.select(AskScope.ALL)
        assertEquals(null, question.prepared)
        question.setAttachment(false)
        book.edit("keep my scope")
        book.open(board, AiAskRequest(), box, true)
        assertEquals(false, book.current?.imageChoice)
        book.dismiss()
        book.open(other, AiAskRequest(), box, true)
        assertEquals("", book.current?.text)
        book.edit("separate question")
        book.attach(false)
        book.open(board, AiAskRequest(), box, true)
        assertEquals("keep my scope", book.current?.text)
        assertEquals(false, book.current?.imageChoice)
        val restored = CanvasQuestions(saved)
        restored.open(other, AiAskRequest(), box, true)
        assertEquals("separate question", restored.current?.text)
        assertEquals(false, restored.current?.imageChoice)
    }

    @Test
    fun imagesAreScopedToTheCaptureAndDecodeWithinBudget() {
        val image = CanvasNodeWire("a", "image", 12, 20, 400, 340, filePath = "a", imageMode = "compare", compareFilePath = "b")
        val source = board.copy(
            nodes = listOf(image, image.copy(id = "cad", type = "file", filePath = "large.brd")),
            pages = (0 until 16).map { CanvasPageFrame("p$it", it, x = 0, y = 2000 * (it + 1),
                w = 840, h = 1100, backgroundFilePath = "sheet$it") },
        )
        assertEquals(setOf("a", "b"), AiAskRequest(CanvasStrokeBBox(0.0, 0.0, 50.0, 80.0)).needsAssets(source))
        assertEquals(setOf("sheet15"), AiAskRequest(CanvasStrokeBBox(0.0, 32000.0, 100.0, 32500.0)).needsAssets(source))
        assertEquals(18, AiAskRequest().needsAssets(source).size)
        assertTrue(!AiAskRequest().defaultImage(source, true))
        assertTrue(AiAskRequest(CanvasStrokeBBox(0.0, 32000.0, 100.0, 32500.0)).defaultImage(source, true))
        assertEquals(0, canvasSampleSize(0, 1, 32))
        assertEquals(1, canvasSampleSize(640, 480, 640L * 480))
        assertEquals(2, canvasSampleSize(641, 480, 640L * 480))
        assertEquals(8, canvasSampleSize(4096, 4096, 300_000))
        assertEquals(0, canvasSampleSize(Int.MAX_VALUE, Int.MAX_VALUE, 1))
    }

    @Test
    fun importsKeepSourcePageNumbersAndAvoidNotesAndInk() {
        assertEquals(null, PdfPageImporter.range(0, 3, 4))
        assertEquals(null, PdfPageImporter.range(5, 4, 6))
        assertEquals(null, PdfPageImporter.range(1, 17, 17))
        assertEquals(null, PdfPageImporter.range(15, 24, 20))
        assertEquals(13..28, PdfPageImporter.range(13, 28, 38))
        val note = CanvasNodeWire("a", "note", 40, 40, 300, 240)
        val frame = CanvasPageFrame("p", 12, "P13", x = 48, y = 0, w = 840, h = 1040)
        val source = board.copy(nodes = listOf(note), strokes = listOf(stroke("ink").copy(
            bbox = CanvasStrokeBBox(350.0, 60.0, 480.0, 640.0),
        )))
        val placed = source.placeCard(note.copy(id = "b"))
        assertTrue(placed.y >= 308 || placed.y + placed.h <= 12 || placed.x + placed.w <= 12 || placed.x >= 508)
        val pages = source.appendPages(listOf(frame, frame.copy(id = "p2", title = "P14")))
        assertEquals(712, pages.first().y)
        assertEquals(listOf("P13", "P14"), pages.map { it.title })
        assertEquals(1824, pages.last().y)
        val last = source.copy(pages = listOf(frame)).appendPages(listOf(frame.copy(id = "p2"))).single()
        assertEquals(13, last.index)
        assertEquals(1112, last.y)
    }

    @Test
    fun recentBoardsReadSmallBookmarksOnlyAndDoNotResurrectClosedBoards() = withCache { root ->
        val cache = TimelineCache(root)
        val position = CanvasReading("board", 1.0, 2.0, 3f, title = "孔位", pages = 16, openedAt = 100L)
        cache.stageReading("pc", "chat", position)
        assertEquals(mapOf("chat" to position), cache.recentReadings("pc", setOf("chat", "other")))
        cache.persistReading("pc", "chat", position)
        val restart = TimelineCache(root)
        assertTrue(restart.recentReadings("pc", setOf("other")).isEmpty())
        assertTrue(restart.recentReadings("another", setOf("chat")).isEmpty())
        assertEquals(position, restart.recentReadings("pc", setOf("chat"))["chat"])
        TimelineCache(root).removeCanvasBoard("pc", "chat", "board")
        assertTrue(TimelineCache(root).recentReadings("pc", setOf("chat")).isEmpty())
    }

    @Test
    fun lastReadingRestoresOnlyForThatComputerAndChat() = withCache { root ->
        val cache = TimelineCache(root)
        val reading = CanvasReading("board", 22.0, 87.0, .85f, "page13")
        val newer = reading.copy(item = "page14")
        assertTrue(cache.stageReading("pc", "session", reading))
        assertTrue(cache.stageReading("pc", "session", newer))
        cache.persistReading("pc", "session", newer)
        cache.persistReading("pc", "session", reading)
        val restart = TimelineCache(root)
        assertEquals(null, restart.loadReading("pc", "other"))
        assertEquals(null, restart.loadReading("other", "session"))
        val cameras = BoardCameras()
        cameras.resume(restart.loadReading("pc", "session"))
        assertEquals("board", cameras.lastBoard)
        assertEquals(newer, cameras.lastPosition("board"))
        assertEquals(null, cameras.lastPosition("another revision"))
        restart.clearCachedContent()
        assertEquals(null, restart.peekReading("pc", "session"))
        assertEquals(null, TimelineCache(root).loadReading("pc", "session"))
    }

    @Test
    fun undoStacksSurviveTabSwitchesWithoutCrossingDocuments() {
        val history = CanvasHistory()
        val line = BoardHistoryEdit(addedStrokes = listOf(stroke("s")))
        history.forBoard("a").first.add(line)
        assertTrue(history.forBoard("b").first.isEmpty())
        assertEquals(line, history.forBoard("a").first.single())
        history.discard("a")
        assertTrue(history.forBoard("a").first.isEmpty())
        val frame = CanvasPageFrame("source", 1, "Drawing · P31", x = 0, y = 0, w = 840, h = 1132)
        assertEquals("P31 · Drawing", frame.displayTitle())
    }

    @Test
    fun coldStartWaitsForTheUnderlyingBoardBeforeReplayingOfflineInk() {
        val log = listOf(edit.copy(needsRecovery = true))
        val original = board.copy(nodes = listOf(CanvasNodeWire("a", "note", 100, 40, 380, 160)))
        assertTrue(cachedWithEdits("session", emptyList(), log, "fallback", diskLoaded = false).isEmpty())
        val replay = cachedWithEdits("session", listOf(original), log, "fallback").single()
        assertEquals(original.nodes, replay.nodes)
        assertEquals(original.version, replay.version)
        assertEquals("ink", replay.strokes.single().id)
        val current = original.copy(id = "v3", version = 3)
        val rows = mergeBoardRows(listOf(current.summary()), listOf(replay.summary()), log, "session", "fallback")
        assertEquals(listOf(original.id, current.id), rows.map { it.id })
        assertEquals(listOf(current.summary()), mergeBoardRows(listOf(current.summary()), rows, emptyList(), "session", "fallback"))
        assertTrue(cachedWithEdits("session", listOf(current), log, "fallback").first { it.id == current.id }.strokes.isEmpty())
    }

    @Test
    fun viewportHasSeparateCamerasAndKeepsTheWorldCentreAcrossRotation() {
        val portrait = BoardWindow(IntSize(720, 1350), 2f, 128)
        val landscape = BoardWindow(IntSize(1480, 530), 2f, 102)
        val cameras = BoardCameras()
        val empty = BoardWindow(IntSize.Zero, 2f, 0)
        cameras.capture("unmeasured", empty.centered(0.0, 0.0, .05f), empty, item = "card")
        assertEquals(null, cameras.restore("unmeasured", portrait))
        cameras.capture("map", portrait.centered(200.0, 300.0, 1f), portrait, overview = true)
        assertTrue(cameras.overview("map"))
        cameras.capture("drawing", portrait.centered(510.0, 260.0, 2.25f), portrait)
        cameras.capture("notes", portrait.centered(-44.0, 42.0, .85f), portrait, item = "card")
        assertEquals("card", cameras.focused("notes"))
        val rotated = checkNotNull(cameras.restore("drawing", landscape))
        assertEquals(2.25f, rotated.zoom)
        val (x, y) = rotated.screenToWorld(landscape.cx, landscape.cy)
        assertEquals(510.0, x, .01)
        assertEquals(260.0, y, .01)
        cameras.reset("notes")
        assertEquals(null, cameras.restore("notes", portrait))
        assertTrue(cameras.restore("drawing", portrait) != null)
    }

    private fun withCache(block: (java.io.File) -> Unit) {
        val dir = Files.createTempDirectory("pi-ink-recovery").toFile()
        try { block(dir) } finally { dir.deleteRecursively() }
    }
}
