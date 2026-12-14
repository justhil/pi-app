package dev.pi.remote.canvas

import dev.pi.remote.protocol.CanvasBoardSnapshot
import dev.pi.remote.protocol.CanvasSequencedPatchWire
import dev.pi.remote.protocol.RemoteJson
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject

/** Captured and verified by canvas-remote.test.ts against both live events and cursor replay. */
class CanvasReplayTest {
    @Test
    fun gatewayDeltasMatchEveryFreshSnapshot() {
        val dir = System.getProperty("pi.remote.fixtures") ?: "../../../packages/shared/remote/fixtures"
        val vectors = RemoteJson.parseToJsonElement(File(dir, "canvas-replay.json").readText()).jsonObject
        var state = RemoteJson.decodeFromJsonElement(CanvasBoardSnapshot.serializer(), vectors.getValue("initial"))
        val steps = vectors.getValue("steps").jsonArray
        assertTrue(steps.isNotEmpty())
        for (step in steps) {
            val delta = RemoteJson.decodeFromJsonElement(CanvasSequencedPatchWire.serializer(), step.jsonObject.getValue("delta"))
            val expected = RemoteJson.decodeFromJsonElement(CanvasBoardSnapshot.serializer(), step.jsonObject.getValue("expected"))
            state = CanvasBoardReducer.applyPatch(state, delta.patch, delta.updatedAt)
            assertEquals(expected, state, "after patch ${delta.seq}")
        }
    }
}
