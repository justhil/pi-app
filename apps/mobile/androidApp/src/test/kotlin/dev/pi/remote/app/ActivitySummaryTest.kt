package dev.pi.remote.app

import dev.pi.remote.app.data.ActivitySummary
import dev.pi.remote.app.data.ActivityTarget
import dev.pi.remote.app.data.AlertChange
import dev.pi.remote.app.data.alertChange
import dev.pi.remote.app.data.surfaceLabel
import dev.pi.remote.protocol.SessionSummary
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ActivitySummaryTest {
    private fun row(key: String, status: String, updated: Long, child: Boolean = false) =
        SessionSummary(key, "C:\\dev\\test project\\", "$key\n title", status, updated,
            parentSessionKey = "main".takeIf { child }, liveCategory = "edit",
            preview = "private message", live = "private command")

    @Test fun stableIdentityForSameNamedSessionsAndHashCollisions() {
        assertEquals("Aa".hashCode(), "BB".hashCode())
        val one = ActivityTarget.id("computer", "Aa")
        assertNotEquals(one, ActivityTarget.id("computer", "BB"))
        assertNotEquals(one, ActivityTarget.id("second", "Aa"))
        assertEquals(one, ActivityTarget.id("computer", "Aa"))
        assertEquals(4, setOf(one, ActivityTarget.id("computer", "canvas"),
            ActivityTarget.id("computer", null), ActivityTarget.id("computer", null, canvas = true)).size)
        assertFalse(ActivityTarget.id("computer", "C:\\user\\session name").contains("user"))
    }

    @Test fun aWaitingChildSurvivesAndRecentlyFinishedChildrenDontFloodTheWidget() {
        val messages = listOf(row("main", "idle", 20), row("waiting", "needsInput", 2, true),
            row("writing", "running", 1, true), row("done", "idle", 30, true))
        val summary = ActivitySummary.of("id", "device", true, messages, setOf("main"), true)
        assertEquals(1, summary.needs)
        assertEquals(1, summary.running)
        assertEquals(1, summary.unread)
        assertEquals(listOf("waiting", "writing"), summary.rows.map { it.sessionKey })
        assertEquals("test project", summary.rows.first().project)
        assertEquals("edit", summary.rows.last().step)
        assertEquals("writing title", summary.rows.last().title)
        assertFalse(summary.toString().contains("private"))
        val settled = ActivitySummary.of("id", "device", false,
            messages.filter { it.status == "idle" }, emptySet(), true)
        assertFalse(settled.ready)
        assertEquals(listOf("main"), settled.rows.map { it.sessionKey })
    }

    @Test fun privacyHidesNamesAndSpendingButMaintainsDestinationsAndStatus() {
        val rows = listOf(row("main", "idle", 100), row("child", "running", 1, true))
        val hidden = ActivitySummary.of("one", "host", true, rows, emptySet(), false, 12.40, 90, 0.82)
        assertEquals("", hidden.computer)
        assertTrue(hidden.rows.all { it.title.isEmpty() && it.project.isEmpty() && it.step == null })
        assertEquals("child", hidden.rows.first().sessionKey)
        assertEquals("running", hidden.rows.first().status)
        assertEquals(null, hidden.cost)
        assertEquals(null, hidden.hit)
        assertEquals(0, hidden.calls)
        val forgotten = ActivitySummary.of(null, "host", true, rows, setOf("child"), true, 12.40, 90, 0.82)
        assertFalse(forgotten.paired || forgotten.ready)
        assertEquals(null, forgotten.cost)
        assertEquals(0, forgotten.running + forgotten.unread + forgotten.rows.size)
    }

    @Test fun noticesArePostedOnceAndSupersededStatusesClearThem() {
        assertEquals(AlertChange.POST, alertChange("running", "needsInput"))
        assertEquals(AlertChange.POST, alertChange(null, "needsInput"))
        assertEquals(AlertChange.NONE, alertChange("needsInput", "needsInput"))
        assertEquals(AlertChange.CLEAR, alertChange("needsInput", "running"))
        assertEquals(AlertChange.CLEAR, alertChange("needsInput", "idle"))
        assertEquals(AlertChange.POST, alertChange("running", "failed"))
        assertEquals(AlertChange.POST, alertChange("running", "idle"))
        assertEquals(AlertChange.NONE, alertChange("idle", "idle"))
        assertEquals(AlertChange.NONE, alertChange(null, "idle"))
    }

    @Test fun titleIsSingleLineAndDoesNotSplitSurrogatePairs() {
        assertEquals("hello world", surfaceLabel(" \u202Ehello\n\tworld   "))
        assertEquals("ab…", surfaceLabel("ab🙂cd", 4))
    }
}
