package dev.pi.remote.app

import dev.pi.remote.app.ui.session.ReviewBook
import dev.pi.remote.app.ui.session.ReviewSelection
import dev.pi.remote.app.ui.session.ReviewTarget
import dev.pi.remote.app.ui.session.codeQuote
import dev.pi.remote.app.ui.session.lineRangeLabel
import dev.pi.remote.protocol.DiffFileLines
import dev.pi.remote.protocol.DiffLine
import dev.pi.remote.protocol.ReviewDiffResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ReviewBookTest {
    private val source = ReviewTarget("turn", "t1", "src/a.ts")
    private val lines = listOf(
        DiffLine("del", o = 31, s = "old"),
        DiffLine("add", n = 15, s = "new"),
        DiffLine("gap", s = "…"),
        DiffLine("ctx", o = 35, n = 16, s = "return"),
    )
    private fun result(path: String? = source.path) = Result.success(ReviewDiffResult(
        true, files = emptyList(), file = path?.let { DiffFileLines(it, lines, false) },
    ))
    private suspend fun ReviewBook.ready() {
        open(source)
        fetch(revision) { _, _, path -> result(path) }
    }

    @Test fun tapAndExtendEitherWaySkipsOmittedLinesAndKeepsOriginalSnapshot() = runBlocking {
        val book = ReviewBook()
        book.ready()
        book.select(2, false)
        assertNull(book.selection)
        book.select(3, false)
        book.select(0, false)
        book.write()
        book.draft = "Reconsider"
        book.visit("git", "src/a.ts")
        book.close()
        assertEquals(source, book.target)
        assertEquals("Reconsider", book.draft)
        book.save()
        book.save()
        val note = book.comments.single()
        assertEquals("15-16", note.label)
        assertEquals(listOf("old", "new", "return"), note.quote)
        assertTrue(note.matches(source, lines))
        assertFalse(note.matches(source.copy(turnId = "t2"), lines))
        assertFalse(note.matches(ReviewTarget("git", path = note.path), lines))
        assertFalse(note.matches(source, lines.map { it.copy(s = it.s + "2") }))
        assertFalse(note.matches(source, lines.dropLast(1)))
        assertTrue(ReviewSelection(-1, 2).pick(lines).isEmpty())
        assertEquals("31", lineRangeLabel(lines.take(1)))
    }

    @Test fun editOrCancelWhileReviewIsOpenAndOnlyClearAfterHandoff() = runBlocking {
        val book = ReviewBook()
        book.ready()
        book.select(1, true)
        book.write()
        book.draft = "First"
        book.save()
        book.close()
        assertNull(book.detail)
        book.ready()
        book.change(book.comments.single())
        book.draft = "Discard"
        book.cancelEdit()
        assertEquals("First", book.comments.single().text)
        book.change(book.comments.single())
        book.draft = "Check this"
        book.save()
        book.insert { false }
        assertEquals("Check this", book.comments.single().text)
        val texts = mutableListOf<String>()
        repeat(2) { book.insert { texts.add(it) } }
        assertEquals("- src/a.ts:15: Check this\n  > new", texts.single())
        assertTrue(book.comments.isEmpty())
        assertNull(book.target)
    }

    @Test fun switchingScopeRejectsLateResponsesAndOldPaths() = runBlocking {
        val book = ReviewBook()
        book.open(source)
        val pending = CompletableDeferred<Unit>()
        val stale = launch(start = CoroutineStart.UNDISPATCHED) {
            book.fetch(book.revision) { _, _, _ -> pending.await(); result() }
        }
        book.visit("git", "next")
        assertNull(book.here.turnId)
        book.fetch(book.revision) { _, _, _ -> result("other") }
        assertTrue(book.failed)
        assertNull(book.detail)
        book.refresh()
        book.fetch(book.revision) { _, _, path -> result(path) }
        pending.complete(Unit)
        stale.join()
        assertEquals("next", book.detail?.file?.path)
        assertFalse(book.failed)
    }

    @Test fun boundedQuoteDoesNotSplitSupplementaryCharacters() {
        val short = "x".repeat(2047)
        assertEquals(listOf(short + "…"), codeQuote(listOf(short + "🍎")))
        assertEquals(13, codeQuote(List(3000) { "short" }).size)
    }
}
