package dev.pi.remote.app

import dev.pi.remote.app.data.InboxState
import dev.pi.remote.app.data.CanvasReading
import dev.pi.remote.app.ui.inbox.canvasEntries
import dev.pi.remote.app.ui.inbox.InboxIndex
import dev.pi.remote.app.ui.inbox.InboxLens
import dev.pi.remote.app.ui.inbox.TEMPORARY
import dev.pi.remote.app.ui.inbox.compactPreview
import dev.pi.remote.protocol.ProjectInfo
import dev.pi.remote.protocol.SessionSummary
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class InboxIndexTest {
    private fun entry(key: String, state: String = "idle", parent: String? = null, project: String = "workspace") =
        SessionSummary(key, project, key, state, 1700L, parentSessionKey = parent)

    private val data = InboxState(
        sessions = listOf(entry("root"), entry("A", "running", "root"), entry("B", "needsInput", "A"),
            entry("C", "failed", "unknown", "temporary"), entry("D", "newer-state", project = "other")),
        projects = listOf(ProjectInfo("workspace", "动力模块", branch = "enclosure-v3"), ProjectInfo("temporary", "Scratch", temporary = true)),
        loaded = true,
    )
    private val index = InboxIndex(data, setOf("B"), mapOf("D" to "update connector geometry"))

    @Test fun attentionFlowsUpToTheParentButFiltersReachTheActualTask() {
        val all = index.list(null, "", InboxLens.ALL)
        assertEquals(2, all.needs.size)
        assertEquals(1, all.recent.size)
        assertEquals(1, all.unread)
        assertEquals(listOf("A", "B"), all.needs.first().children.map { it.sessionKey })
        assertEquals("B", index.list(null, "", InboxLens.UNREAD).needs.single().session.sessionKey)
        assertEquals("A", index.list(null, "", InboxLens.RUNNING).running.single().session.sessionKey)
        assertEquals("D", index.list(null, "", InboxLens.DRAFTS).recent.single().session.sessionKey)
        assertEquals("C", index.list(TEMPORARY, "", InboxLens.NEEDS).needs.single().session.sessionKey)
    }

    @Test fun searchIncludesProjectBranchesAndDraftsAndRespectsTheSelectedProject() {
        assertEquals(3, index.list(null, "动力", InboxLens.ALL).size)
        assertEquals(3, index.list(null, "Enclosure-V3", InboxLens.ALL).size)
        assertEquals(1, index.list(null, "Geometry", InboxLens.ALL).size)
        assertEquals(0, index.list("workspace", "Geometry", InboxLens.ALL).size)
        assertEquals(listOf("other"), index.unlisted)
    }

    @Test fun duplicateAndCyclicAncestryCannotDropAllRowsOrCreateDuplicateKeys() {
        val cyclic = data.copy(sessions = listOf(entry("p", parent = "q"), entry("q", parent = "p"), entry("p")))
        val rows = InboxIndex(cyclic, emptySet(), emptyMap()).list(null, "", InboxLens.ALL).recent
        assertEquals(1, rows.size)
        assertEquals(setOf("p", "q"), setOf(rows.single().session.sessionKey, rows.single().children.single().sessionKey))
    }

    @Test fun recentCanvasListKeepsWaitingWorkFirstAndRespectsTheProjectFilter() {
        val book = CanvasReading("board", 3.0, 4.0, 1f, title = "新版尺寸", openedAt = 20)
        val saved = mapOf("B" to book, "A" to book.copy(openedAt = 10), "missing" to book)
        val rows = canvasEntries(index, saved, setOf("root", "C"), setOf("C"), null, "")
        assertEquals(listOf("C", "root", "B", "A", "D"), rows.map { it.session.sessionKey })
        assertEquals(listOf("B", "A"), canvasEntries(index, saved, emptySet(), emptySet(), "workspace", "尺寸")
            .map { it.session.sessionKey })
        assertTrue(canvasEntries(index, saved, emptySet(), emptySet(), "other", "尺寸").isEmpty())
    }

    @Test fun previewsPreservePricesAndStripOnlyPresentationMarkup() {
        assertEquals("Read spec now", compactPreview("# Read **[spec](file.txt)**\nnow"))
        assertEquals("Cost $5 or $10", compactPreview("Cost $5 or $10"))
        assertEquals("x × y", compactPreview("\$x \\times y\$"))
        assertTrue(compactPreview("#".repeat(2_000)).length <= 900)
    }
}
