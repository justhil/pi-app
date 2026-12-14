package dev.pi.remote.app

import dev.pi.remote.app.data.Attachment
import dev.pi.remote.app.data.DeliveryIssue
import dev.pi.remote.app.data.MAX_PROMPT_CHARS
import dev.pi.remote.app.data.OutboxEntry
import dev.pi.remote.app.data.TimelineCache
import dev.pi.remote.app.data.body
import dev.pi.remote.app.data.composeMessage
import dev.pi.remote.app.data.forDispatch
import dev.pi.remote.app.data.nextForDispatch
import dev.pi.remote.app.data.restoreBeforeDraft
import dev.pi.remote.app.data.retry
import dev.pi.remote.protocol.RemoteJson
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MessageDeliveryTest {
    private val photo = Attachment("file", null, "note one.png", true,
        status = Attachment.Status.Ready, path = "/d/pi-clipboard-1aff457e-note one.png")
    private val original = "    run()\n    finish()"
    private val head = OutboxEntry("first", "a", composeMessage(original, listOf(photo))!!, "prompt",
        createdAt = 1, files = listOf(photo.stored()!!))

    @Test fun aHeldQuestionCanBeEditedWithoutReusingAnObsoleteReferenceOrLosingTheScreenshot() {
        val ask = "What changed?"
        val prompt = ask + "\n\n[Canvas] boardId: \"plan\" v4 page=3\n" +
            "Use canvas_read if needed. For edits use canvas_update on this board, omit new card coordinates."
        val held = head.copy(text = composeMessage(prompt, listOf(photo))!!,
            canvasBoardId = "plan", issue = DeliveryIssue.CANVAS_CHANGED)
        val roundTrip = RemoteJson.decodeFromString(OutboxEntry.serializer(),
            RemoteJson.encodeToString(OutboxEntry.serializer(), held))
        assertEquals(ask, roundTrip.body())
        assertEquals("plan", roundTrip.canvasBoardId)
        assertEquals(listOf(photo.stored()!!), roundTrip.files)
        assertEquals(prompt, roundTrip.copy(canvasBoardId = null).body())
        assertNull(listOf(roundTrip, head.copy(id = "next")).nextForDispatch())
        assertEquals(held.copy(issue = null), listOf(roundTrip).retry(head.id).single())
    }

    @Test fun neverSendPartialSelectionsOrOutOfRangePayloads() {
        assertNull(composeMessage("", emptyList()))
        assertNull(composeMessage("check", listOf(photo.copy(status = Attachment.Status.Failed))))
        assertNull(composeMessage("check", listOf(photo.copy(status = Attachment.Status.Uploading))))
        assertNull(composeMessage("check", listOf(photo.copy(path = null))))
        val max = "a".repeat(MAX_PROMPT_CHARS)
        assertEquals(max, composeMessage(max, emptyList()))
        assertNull(composeMessage(max, listOf(photo)))
        assertEquals("", head.copy(text = composeMessage("", listOf(photo))!!).body())
        assertTrue(head.text.contains("\"/d/pi-clipboard-1aff457e-note one.png\""))
        assertEquals(original, head.body())
    }

    @Test fun editingAndRestoringDoNotClobberANewerDraft() {
        val draft = "   already writing\n  "
        assertEquals("$original\n$draft", restoreBeforeDraft(listOf(head.body()), draft))
        assertEquals(draft, restoreBeforeDraft(listOf(""), draft))
    }

    @Test fun replayRequiresSameRuntimeAndARejectedMessageOnlyHoldsItsOwnChat() {
        val attempted = head.forDispatch("boot1")
        assertEquals(head.id, attempted.id)
        assertEquals(attempted, attempted.forDispatch("boot1"))
        val held = attempted.forDispatch("boot2")
        assertEquals(DeliveryIssue.UNCERTAIN, held.issue)
        assertEquals(held, held.forDispatch("boot2"))
        val following = head.copy(id = "next")
        val other = head.copy(id = "other", sessionKey = "b")
        val queue = listOf(held, following, other)
        assertEquals(other, queue.nextForDispatch())
        assertNull(queue.take(2).nextForDispatch())
        assertEquals(head, queue.retry(held.id).nextForDispatch())
        assertEquals(queue, queue.retry(other.id))
        assertEquals(other, listOf(held.copy(issue = DeliveryIssue.REJECTED), other).nextForDispatch())
    }

    @Test fun unsentFilesAndRejectedMessagesSurviveCacheMaintenanceWithoutMixingComputers() {
        val root = Files.createTempDirectory("pi-delivery").toFile()
        try {
            val held = head.copy(issue = DeliveryIssue.REJECTED, attemptedEpoch = "previous")
            val cache = TimelineCache(root)
            cache.stagePendingWork("desk", mapOf("a" to "new draft"), listOf(held), emptyList(), mapOf("a" to head.files))
            cache.stagePendingWork("other", emptyMap(), emptyList(), emptyList(), mapOf("b" to head.files))
            cache.flushPendingWork("other")
            cache.clearCachedContent()
            cache.flushPendingWork("desk")
            val reopened = TimelineCache(root)
            assertEquals(listOf(held), reopened.loadMeta("desk").outbox)
            assertEquals(head.files, reopened.loadMeta("desk").attachmentDrafts["a"])
            assertEquals("new draft", reopened.loadMeta("desk").drafts["a"])
            assertEquals(head.files, reopened.loadMeta("other").attachmentDrafts["b"])
            assertTrue(reopened.loadMeta("other").outbox.isEmpty())
            assertNull(reopened.loadMeta("other").attachmentDrafts["a"])
        } finally {
            root.deleteRecursively()
        }
    }

    @Test fun messagesFromEarlierInstallsStayDeliverable() {
        val encoded = """{"id":"offline1","sessionKey":"a","text":"legacy","mode":"prompt","createdAt":123}"""
        val old = RemoteJson.decodeFromString(OutboxEntry.serializer(), encoded)
        assertEquals(old, listOf(old).nextForDispatch())
        assertEquals("legacy", old.body())
        assertEquals(null, old.forDispatch("current").issue)
    }
}
