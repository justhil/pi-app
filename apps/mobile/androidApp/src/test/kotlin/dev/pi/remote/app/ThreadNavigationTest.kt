package dev.pi.remote.app

import dev.pi.remote.app.ui.session.ThreadSlots
import dev.pi.remote.app.ui.session.EarlierSearch
import dev.pi.remote.app.ui.session.threadHit
import dev.pi.remote.app.ui.session.threadPrompt
import dev.pi.remote.protocol.TurnUser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ThreadNavigationTest {
    @Test fun searchStopsOnFirstNewHitStalledCursorOrPageBudget() {
        val start = EarlierSearch(2, null)
        val once = requireNotNull(start.advance("a", 2))
        assertNull(once.advance("a", 2))
        assertNull(once.advance(null, 2))
        assertNull(once.advance("b", 3))
        var progress = start
        repeat(8) { progress = requireNotNull(progress.advance("turn$it", 2)) }
        assertNull(progress.advance("oldest", 2))
    }

    @Test fun slotsAccountForThePendingBubbleAndPaddingInReverseLayout() {
        for (pending in listOf(false, true)) {
            val slots = ThreadSlots(32, pending)
            assertEquals(31, slots.index(0))
            assertEquals(31, slots.index(1))
            assertEquals(if (pending) 33 else 32, slots.slot(0))
            for (i in 0 until 32) assertEquals(i, slots.index(slots.slot(i)))
            assertEquals(0, slots.index(40))
        }
    }

    @Test fun searchFindsLateAnswersAndFilenamesWithoutExposingAttachmentPaths() {
        val prompt = "请核对\n\"D:/cache/pi-clipboard-a4bb53e9-Spec drawing.PDF\""
        assertEquals("请核对 · Spec drawing.PDF", threadPrompt(prompt))
        val turn = Samples.timeline.turns.first().copy(
            user = TurnUser(prompt), answer = "中".repeat(2000) + "Final RESULT",
        )
        assertNull(threadHit(turn, "cache"))
        assertEquals(turn.id, threadHit(turn, "DRAWING.pdf")?.id)
        val result = requireNotNull(threadHit(turn, "final"))
        assertTrue(result.excerpt.startsWith("…"))
        assertTrue(result.excerpt.endsWith("RESULT"))
        assertTrue(result.excerpt.length < 100)
    }
}
