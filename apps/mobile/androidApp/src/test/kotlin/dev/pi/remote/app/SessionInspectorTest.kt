package dev.pi.remote.app

import androidx.compose.ui.graphics.Color
import dev.pi.remote.app.ui.session.UsagePeriods
import dev.pi.remote.app.ui.session.historyAvailable
import dev.pi.remote.app.ui.session.sessionFacts
import dev.pi.remote.app.ui.session.visibleBranches
import dev.pi.remote.protocol.BranchInfo
import dev.pi.remote.protocol.UsageSummaryResult
import dev.pi.remote.sync.SessionTimeline
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionInspectorTest {
    private val summary = UsageSummaryResult(30, 100, 21, 10, 2, 1, 3, .5, byModel = emptyList(), byDay = emptyList())

    @Test fun noOtherPeriodCanBorrowTheCachedMonthOnFailureOrMismatch() = runBlocking {
        val periods = UsagePeriods(summary)
        assertEquals(100, periods[30]?.calls)
        assertNull(periods[7])
        assertFalse(periods.request(7) { Result.success(summary) })
        assertNull(periods[7])
        assertTrue(periods.request(7) { Result.success(summary.copy(days = 7, calls = 12)) })
        assertFalse(periods.request(7) { Result.failure(IllegalStateException()) })
        assertEquals(12, periods[7]?.calls)
        assertEquals(100, periods[30]?.calls)
        assertNull(periods[0])
    }

    @Test fun sessionChangesRequireAnIdleSessionAndAnActiveOperator() {
        val idle = SessionTimeline("s")
        assertFalse(historyAvailable(true, true, null))
        assertFalse(historyAvailable(false, true, idle))
        assertFalse(historyAvailable(true, false, idle))
        assertFalse(historyAvailable(true, true, Samples.timeline))
        assertFalse(historyAvailable(true, true, Samples.timeline.copy(state = idle.state)))
        assertTrue(historyAvailable(true, true, idle))
        val facts = sessionFacts("t", "p", "idle", Color.Black, Samples.timeline.copy(hasOlder = true), 3)
        assertTrue(facts.hasOlder)
        assertEquals(3, facts.turns)
        assertEquals(1, facts.queued)
    }

    @Test fun activeBranchFirstWithoutSortingAwayTheOrderOfOtherBranches() {
        val other = BranchInfo("other", "Catalog", 4, false, reply = "first draft")
        val here = BranchInfo("here", "Release", 2, true, divergedAt = "Catalog")
        val both = listOf(other, here)
        assertEquals(listOf(here, other), visibleBranches(both, "catalog"))
        assertEquals(listOf(other), visibleBranches(both, " DRAFT  "))
        assertEquals(listOf(here), visibleBranches(both, "Release"))
    }
}
