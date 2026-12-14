package dev.pi.remote.app

import dev.pi.remote.app.data.TimelineCache
import dev.pi.remote.app.data.HostMetaCache
import dev.pi.remote.app.data.DraftFile
import dev.pi.remote.app.data.OutboxEntry
import dev.pi.remote.app.data.pendingSessions
import org.junit.Rule
import org.junit.rules.TemporaryFolder
import dev.pi.remote.app.data.InboxRefresh
import dev.pi.remote.app.data.forInbox
import dev.pi.remote.protocol.SessionSummary
import dev.pi.remote.protocol.SessionsUpdate
import org.junit.Assert.assertEquals
import org.junit.Test

class InboxRefreshTest {
    @get:Rule val temp = TemporaryFolder()

    @Test fun fastSwitchAndSlowOldWritesCannotRegressOrRecreateInbox() {
        val dir = temp.newFolder()
        val cache = TimelineCache(dir)
        cache.stageInbox("qa", listOf(parent, deleted))
        cache.stageInbox("qa", listOf(parent))
        assertEquals(listOf(parent), cache.loadInbox("qa"))
        cache.flushInbox("qa")
        cache.flushInbox("qa")
        assertEquals(listOf(parent), TimelineCache(dir).loadInbox("qa"))
        cache.stageInbox("qa", listOf(deleted))
        cache.clearHost("qa")
        cache.flushInbox("qa")
        assertEquals(emptyList<SessionSummary>(), TimelineCache(dir).loadInbox("qa"))
    }

    @Test fun countsAffectedChatsInsteadOfFilesOrPatchesBeforeRemovingAComputer() {
        val file = DraftFile("1", "sample", false, "example")
        val meta = HostMetaCache(drafts = mapOf("a" to "draft", "b" to " "),
            attachmentDrafts = mapOf("a" to listOf(file), "c" to listOf(file)),
            outbox = listOf(OutboxEntry("id", "d", "waiting", "prompt", createdAt = 1)))
        assertEquals(setOf("a", "c", "d"), meta.pendingSessions())
    }

    private val parent = SessionSummary("C:\\project\\p", "proj", "review", "running", 33)
    private val deleted = SessionSummary("C:\\project\\old", "proj", "expired", "idle", 24)

    @Test fun aLateSnapshotCannotEraseANewQuestionOrResurrectADeletedSession() {
        val request = InboxRefresh()
        val known = listOf(parent, deleted)
        val incoming = SessionsUpdate(
            listOf(parent.copy(sessionKey = "c:/project/p", status = "needsInput", updatedAt = 55)),
            listOf("c:/project/old"),
        ).forInbox(known.map { it.sessionKey })
        request.record(incoming)
        assertEquals(listOf(deleted.sessionKey), incoming.removed)
        assertEquals(listOf(parent.copy(status = "needsInput", updatedAt = 55)), request.merge(known, known))
    }

    @Test fun newRowsAndTheirParentReferencesKeepOneNavigationAndCacheKey() {
        val request = InboxRefresh()
        val row = deleted.copy(sessionKey = "C:/project/old", parentSessionKey = "c:/project/p",
            forkedFromSessionKey = "C:/project/p", updatedAt = 50)
        request.record(SessionsUpdate(emptyList(), listOf(deleted.sessionKey)))
        request.record(SessionsUpdate(listOf(row)))
        val expected = row.copy(sessionKey = deleted.sessionKey, parentSessionKey = parent.sessionKey,
            forkedFromSessionKey = parent.sessionKey)
        val result = request.merge(listOf(parent, deleted), listOf(parent, deleted))
        assertEquals(listOf(expected, parent), result)
        assertEquals(listOf(expected), SessionsUpdate(listOf(row)).forInbox(result.map { it.sessionKey }).sessions)
        assertEquals(listOf(parent), InboxRefresh().merge(listOf(parent), result))
    }
}
