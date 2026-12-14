package dev.pi.remote.net

import dev.pi.remote.canvas.CanvasBoardReducer
import dev.pi.remote.protocol.CanvasBoardBg
import dev.pi.remote.protocol.CanvasBoardSnapshot
import dev.pi.remote.protocol.CanvasEdgeWire
import dev.pi.remote.protocol.CanvasNodeWire
import dev.pi.remote.protocol.CanvasPatchBody
import dev.pi.remote.protocol.CanvasStroke
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

class LinkQualityEngineTest {

    @Test
    fun classifiesDirectLanVsTailscaleAndOverlayEndpoints() {
        assertTrue(LinkQualityEngine.isDirectLanEndpoint("ws://192.168.1.42:47900"))
        assertTrue(LinkQualityEngine.isDirectLanEndpoint("ws://10.0.0.8:47900"))
        assertTrue(LinkQualityEngine.isDirectLanEndpoint("ws://172.24.5.9:47900"))
        assertTrue(LinkQualityEngine.isDirectLanEndpoint("ws://127.0.0.1:47900"))

        assertFalse(LinkQualityEngine.isDirectLanEndpoint("ws://100.88.14.2:47900")) // Tailscale CGNAT
        assertFalse(LinkQualityEngine.isDirectLanEndpoint("ws://my-pc.tail1234.ts.net:47900")) // MagicDNS
        assertFalse(LinkQualityEngine.isDirectLanEndpoint("ws://172.32.0.1:47900")) // Public IPv4
    }

    @Test
    fun degradesFastUnderCongestionAndUpgradesSmoothlyWithHysteresis() {
        val engine = LinkQualityEngine(initialLan = true)
        engine.resetForEndpoint("ws://192.168.1.42:47900")
        assertEquals(LinkTier.TURBO, engine.snapshot.tier)
        assertEquals(16, engine.snapshot.tier.patchFlushMs)

        // Sudden 500 ms spike / packet loss immediately drops to SURVIVAL to protect link liveness
        assertTrue(engine.recordRttSample(540L, queuedFrames = 6))
        assertEquals(LinkTier.SURVIVAL, engine.snapshot.tier)
        assertFalse(engine.snapshot.tier.allowEphemeral)
        assertEquals(32 * 1024, engine.snapshot.tier.chunkBytes)

        // Single lucky low-RTT sample does NOT immediately oscillate back up (hysteresis)
        assertFalse(engine.recordRttSample(10L, queuedFrames = 0))

        // Sustained calm samples step smoothly up one tier at a time: SURVIVAL -> CONSTRAINED -> GOOD -> TURBO
        repeat(16) { engine.recordRttSample(8L, queuedFrames = 0) }
        assertEquals(LinkTier.TURBO, engine.snapshot.tier)
        assertTrue(engine.snapshot.tier.allowEphemeral)
        assertEquals(256 * 1024, engine.snapshot.tier.chunkBytes)
    }

    @Test
    fun batchingKeepsReinsertedInkInPaintOrder() {
        val random = kotlin.random.Random(0x5702)
        val ink = (0..7).map { i -> CanvasStroke("s$i", "pen", "ink", 3.0,
            author = if (i % 3 == 0) "ai" else "user", points = listOf(listOf(i.toDouble(), 0.0, 0.5))) }
        val base = CanvasBoardSnapshot("b", "B", source = "user", pinned = false, layout = "free",
            nodes = emptyList(), edges = emptyList(), strokes = ink.take(3), updatedAt = 1L)
        repeat(200) { i ->
            val commands = if (i == 0) listOf(CanvasPatchBody(removeStrokeIds = listOf("s0")),
                CanvasPatchBody(upsertStrokes = listOf(ink.first()))) else List(random.nextInt(2, 65)) {
                val s = ink.random(random)
                when (random.nextInt(10)) {
                    0 -> CanvasPatchBody(clearAuthorStrokes = listOf("ai", "user", "all").random(random))
                    1 -> CanvasPatchBody(replaceStrokes = ink.shuffled(random).take(random.nextInt(6)))
                    in 2..4 -> CanvasPatchBody(removeStrokeIds = listOf(s.id))
                    else -> CanvasPatchBody(upsertStrokes = listOf(s.copy(size = random.nextDouble(1.0, 18.0))))
                }
            }
            val expected = commands.fold(base) { board, p -> CanvasBoardReducer.applyPatch(board, p) }
            val batched = CanvasBoardReducer.applyPatch(base, assertNotNull(CanvasPatchCoalescer.merge(commands)))
            assertEquals(expected.strokes.map { it.id }, batched.strokes.map { it.id }, "case $i")
            assertEquals(expected, batched, "case $i")
        }
    }

    @Test
    fun batchingPreservesNodeRemovalSideEffectsAndPartialBackgroundEdits() {
        val a = CanvasNodeWire("a", "note", 0, 0, 80, 80)
        val b = a.copy(id = "b")
        val edge = CanvasEdgeWire("e", a.id, b.id)
        val base = CanvasBoardSnapshot("b", "B", source = "user", pinned = false, layout = "free",
            nodes = listOf(a, b), edges = listOf(edge), strokes = emptyList(), updatedAt = 1L)
        for (node in base.nodes) {
            val commands = listOf(
                CanvasPatchBody(upsertEdges = listOf(edge.copy(id = "new"))),
                CanvasPatchBody(removeNodeIds = listOf(node.id), background = CanvasBoardBg(pattern = "grid")),
                CanvasPatchBody(upsertNodes = listOf(node), background = CanvasBoardBg(tone = "paper")),
            )
            val batch = assertNotNull(CanvasPatchCoalescer.merge(commands))
            val expected = commands.fold(base) { board, p -> CanvasBoardReducer.applyPatch(board, p) }
            assertEquals(expected, CanvasBoardReducer.applyPatch(base, batch))
        }
    }

    @Test
    fun coalescesSequentialOfflineCanvasPatchesLosslessly() {
        val s1 = CanvasStroke("s1", "pen", "ink", 3.5, points = listOf(listOf(10.0, 20.0, 0.5), listOf(30.0, 40.0, 0.6)))
        val s2 = CanvasStroke("s2", "pen", "#2563EB", 3.5, points = listOf(listOf(50.0, 60.0, 0.5), listOf(70.0, 80.0, 0.6)))

        val p1 = CanvasPatchBody(opId = "op-1", upsertStrokes = listOf(s1))
        val p2 = CanvasPatchBody(opId = "op-2", upsertStrokes = listOf(s2))
        // User immediately erased s1 while still offline
        val p3 = CanvasPatchBody(opId = "op-3", removeStrokeIds = listOf("s1"), hideGradingLayer = true)

        val merged = CanvasPatchCoalescer.merge(listOf(p1, p2, p3), mergedOpId = "merged-op")
        assertNotNull(merged)
        assertEquals("merged-op", merged.opId)
        assertEquals(listOf("s2"), merged.upsertStrokes?.map { it.id })
        assertEquals(listOf("s1"), merged.removeStrokeIds)
        assertEquals(true, merged.hideGradingLayer)
    }
}
