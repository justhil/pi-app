package dev.pi.remote.app

import dev.pi.remote.app.ui.rich.FileTarget
import dev.pi.remote.app.ui.session.CodePan
import dev.pi.remote.app.ui.session.ProjectFiles
import dev.pi.remote.app.ui.session.ReviewSelection
import dev.pi.remote.app.ui.session.SourceText
import dev.pi.remote.protocol.FileEntry
import dev.pi.remote.protocol.FileListResult
import dev.pi.remote.protocol.FileReadResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FileReaderTest {
    @Test fun horizontalScrollingUsesOneMeasuredExtentAndConsumesOnlyWhatMoved() {
        val pan = CodePan(false)
        assertEquals(0f, pan.scroll(-20f))
        pan.include(130)
        pan.include(8)
        assertEquals(-80f, pan.scroll(-80f))
        assertEquals(-50f, pan.scroll(-120f))
        assertEquals(130f, pan.offset)
        assertEquals(110f, pan.scroll(110f))
        assertEquals(20f, pan.offset)
        pan.reset()
        assertEquals(0f, pan.scroll(50f))
        assertEquals(0f, CodePan(true).apply { include(123) }.scroll(-30f))
    }

    @Test fun crlfLongLinesAndSupplementaryCharactersKeepTheirTrueCoordinates() {
        val split = "a".repeat(511) + "🍎" + "b".repeat(510) + "ZeRo"
        val long = "x".repeat(128 * 512)
        val doc = SourceText("a\r\nb\rc\n\n$split\n$long\r\nlast\n")
        assertEquals(7, doc.lineCount)
        assertEquals("b\rc\n", doc.text(2..4))
        assertEquals(listOf("c", "", split), doc.quote(3..5))
        assertEquals("a".repeat(511), doc.row(4).text)
        assertEquals("🍎" + "b".repeat(510), doc.row(5).text)
        assertTrue(doc.row(5).continuation)
        assertEquals(5, doc.row(6).number)
        assertEquals(long, doc.text(6..6))
        assertEquals(135, doc.rowFor(7))
        assertEquals(136, doc.rowCount)
        assertEquals("last", doc.row(135).text)
        assertEquals(listOf(4), doc.search("aa🍎bb"))
        assertEquals(listOf(6), doc.search("zero"))
        assertEquals(listOf(7), doc.search("x"))
        assertEquals(listOf(135), doc.search("#L7"))
        assertEquals(listOf(7), doc.search("#6"))
        assertTrue(doc.search("#8").isEmpty())
        assertEquals(ReviewSelection(4, 5), doc.selection(FileTarget("p", 4, 5)))
        assertNull(doc.selection(FileTarget("p", 8)))
        assertNull(doc.selection(FileTarget("p", 7, 15)))
        assertNull(doc.selection(FileTarget("p", 7, 1)))
    }

    @Test fun highLineCountAndSingleLineFilesHaveBoundedRowsAndNoInventedLastLine() {
        assertEquals(0, SourceText("").lineCount)
        assertEquals(1, SourceText("\n").lineCount)
        val many = SourceText("x\n".repeat(200_000))
        assertEquals(199_999, many.rowFor(200_000))
        assertEquals(200_000, many.rowCount)
        assertEquals(SourceText.MAX_HITS + 1, many.search("X").size)
        val compact = SourceText("m".repeat(8 * 1024 * 1024))
        assertEquals(1, compact.lineCount)
        assertEquals(16_384, compact.rowCount)
        assertEquals(512, compact.row(compact.rowCount - 1).text.length)
        assertEquals(2049, compact.quote(1..1).single().length)
    }

    @Test fun staleOrCancelledReadsNeverReplaceAnotherPreview() = runBlocking {
        val book = ProjectFiles()
        fun result(path: String) = Result.success(FileReadResult(path, "sample", 6, false))
        val resume = CompletableDeferred<Unit>()
        book.show(FileTarget("a", 1))
        val old = launch(start = CoroutineStart.UNDISPATCHED) {
            book.read(book.readRevision) { resume.await(); result(it) }
        }
        book.show(FileTarget("b", 2))
        book.read(book.readRevision) { result("other") }
        assertTrue(book.unavailable)
        book.read(book.readRevision) { result(it) }
        resume.complete(Unit)
        old.join()
        assertTrue(book.missingLine)
        assertNull(book.selection)
        assertFalse(book.unavailable)
        assertEquals("b", book.document?.path)
    }

    @Test fun browsingAndPreviewSelectionsSurviveUntilAnAcknowledgedInsertion() = runBlocking {
        val book = ProjectFiles()
        book.browsing = true
        book.folder("src")
        book.toggle("src/path")
        book.find("pattern")
        book.fetch(book.revision, { error("should search") }, { null })
        assertTrue(book.failed)
        book.refresh()
        val file = FileEntry("readme.md", "docs/readme.md", false)
        book.fetch(book.revision, { error("should search") }, { listOf(file) })
        assertEquals(FileListResult(listOf(file), false), book.listing)
        assertFalse(book.failed)
        book.show(FileTarget(file.path))
        book.cite("quote") { false }
        assertEquals(file.path, book.preview?.path)
        book.cite("quote") { true }
        assertNull(book.preview)
        assertTrue(book.browsing)
        assertTrue(book.inserted)
        book.insert { false }
        assertEquals(listOf("src/path"), book.picked)
        val inserts = mutableListOf<String>()
        repeat(2) { book.insert { inserts.addAll(it) } }
        assertEquals(listOf("src/path"), inserts)
        assertFalse(book.browsing)
        assertTrue(book.picked.isEmpty())
    }
}
