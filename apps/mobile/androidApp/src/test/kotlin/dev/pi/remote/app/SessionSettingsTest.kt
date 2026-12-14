package dev.pi.remote.app

import dev.pi.remote.app.data.HostMetaCache
import dev.pi.remote.app.data.SessionSettings
import dev.pi.remote.app.ui.session.QuestionBook
import dev.pi.remote.app.ui.session.thinkingChoices
import dev.pi.remote.protocol.ModelListResult
import dev.pi.remote.protocol.PurgeSessionState
import dev.pi.remote.protocol.PurgeStateResult
import dev.pi.remote.protocol.SessionState
import dev.pi.remote.protocol.UiEditor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionSettingsTest {
    @Test fun cacheDoesNotAdvertiseAnotherConversationsSettings() {
        val list = ModelListResult(emptyList(), "a", "high", listOf("high"))
        val persona = PurgeStateResult("one", "replace", emptyList(), PurgeSessionState("on", "one"))
        val previous = HostMetaCache(models = list, purge = persona, drafts = mapOf("a" to "keep me"))
        val b = SessionSettings.cached(previous, "b", SessionState(false, "b", "low"))
        assertEquals("b", b.models?.current)
        assertEquals("low", b.models?.thinking)
        assertNull(b.purge?.session)
        val cached = SessionSettings(models = list, purge = persona).rememberIn(previous, "a")
        assertEquals(previous.drafts, cached.drafts)
        assertNull(cached.purge?.session)
        assertNull(cached.models?.current)
        assertNull(cached.models?.thinking)
        assertTrue(cached.models!!.availableThinking.isEmpty())
    }

    @Test fun stopsAreDistinctAndHonourFutureModels() {
        assertEquals(listOf("off", "medium", "high", "adaptive"),
            thinkingChoices(listOf("high", "off", "adaptive", "medium", "off")))
    }

    @Test fun deferredEditorKeepsItsAnswerUntilTheRequestGoesAway() {
        val req = UiEditor("id", "a", method = "editor", title = "change", prefill = "start")
        val book = QuestionBook()
        book.draft(req).text = "reply"
        book.later(req.id)
        book.retain(listOf(req))
        assertTrue(req.id in book.deferred)
        book.resume()
        assertEquals("reply", book.draft(req.copy()).text)
        assertEquals("start", book.draft(req.copy(sessionKey = "b")).text)
        book.draft(req).text = "new reply"
        book.retain(emptyList())
        assertEquals("start", book.draft(req).text)
    }
}
