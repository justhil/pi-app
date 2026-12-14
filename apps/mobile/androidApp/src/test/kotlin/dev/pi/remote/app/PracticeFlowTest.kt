package dev.pi.remote.app

import dev.pi.remote.app.ui.piui.Attempt
import dev.pi.remote.app.ui.piui.Decisions
import dev.pi.remote.app.ui.piui.PracticeFlow
import dev.pi.remote.protocol.RemoteJson
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PracticeFlowTest {
    private fun obj(raw: String) = RemoteJson.parseToJsonElement(raw).jsonObject

    @Test fun branchingUsesRichOptionsAndNeverScoresUnvisitedQuestions() {
        val flow = checkNotNull(PracticeFlow.parse(obj("""{"mode":"list","questions":[
           {"question":"A?","options":["A. Left",{"text":"B. Right","next":"q3","explanation":"go right"}],"answer":"b)"},
           {"question":"Skipped","options":["Left","Right"],"answer":1},
           {"id":"q3","question":"B?","options":["M","N","T"],"answer":["M","C."],"next":"end"}
        ]}""")))
        assertTrue(flow.step)
        assertEquals("Right", flow.questions[0].options[1].text)
        assertEquals("go right", flow.questions[0].explanationFor(setOf(1)))
        val before = Attempt().pick(flow, 0, 1).check(0).advance(flow).pick(flow, 2, 0)
        assertEquals(listOf(0, 2), before.trail)
        val restored = Attempt.restore(flow, before.save())
        assertEquals(before, restored)
        assertEquals(before, restored.advance(flow))
        val done = restored.pick(flow, 2, 2).check(2).advance(flow)
        assertTrue(done.done)
        assertEquals(2 to 2, done.score(flow))
        assertEquals(done, done.pick(flow, 2, 1))
        assertEquals(0, done.back().back().current)
        val other = done.back().back().edit(0).pick(flow, 0, 0).check(0).advance(flow)
        assertEquals(1, other.current)
        assertEquals(0 to 1, other.score(flow))
    }

    @Test fun mixedInputNeverProducesPhantomAnswersOrInfiniteRoutes() {
        val flow = checkNotNull(PracticeFlow.parse(obj("""{"questions":[
           {"id":"a","question":"A?","options":["X","Y"],"answer":[0,7],"next":"a"}
        ]}""")))
        assertNull(flow.questions.single().solution)
        val selection = Attempt().pick(flow, 0, 0).check(0)
        assertEquals(selection, selection.advance(flow))
        assertFalse(selection.done)
        assertEquals(Attempt(), Attempt.restore(flow, intArrayOf(1, 2)))
        assertNull(PracticeFlow.parse(obj("""{"questions":[{"question":"Q","options":["X","Y"],"next":"bad"}]}""")))
    }

    @Test fun decisionsValidateReferencesAndRespectStart() {
        val tree = checkNotNull(Decisions.parse(obj("""{"start":"pick","nodes":[
            {"id":"yes","text":"Ready"},{"id":"pick","text":"Ok?","options":[{"label":"Yes","next":"yes"}]}]}""")))
        assertEquals(1, tree.start)
        assertEquals(0, tree.nodes[1].links.single())
        assertNull(Decisions.parse(obj("""{"nodes":[{"id":"q","text":"?","options":[{"label":"yes","next":"other"}]}]}""")))
    }
}
