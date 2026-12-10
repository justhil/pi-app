package dev.pi.remote.canvas

import dev.pi.remote.protocol.CanvasStroke
import dev.pi.remote.protocol.CanvasStrokeBBox
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.sin
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

class CanvasStrokeEngineTest {

    @Test
    fun oneEuroStabilizerDampsSlowTremorAndOpensOnFastSweep() {
        val stab = CanvasStrokeEngine.OneEuroStabilizer.forPreset(
            CanvasStrokeEngine.StabilizePreset.BALANCED,
            speedScale = 1.0,
        )
        assertNotNull(stab)
        stab.start(100.0, 100.0, 0.0)

        var maxTremor = 0.0
        for (i in 1..10) {
            val jy = 100.0 + if (i % 2 == 0) 1.5 else -1.5
            val r = stab.step(100.0 + i * 0.2, jy, i * 16.0)
            maxTremor = maxOf(maxTremor, abs(r.y - 100.0))
        }
        assertTrue(maxTremor < 0.55, "Expected tremor < 0.55px, got $maxTremor")

        for (i in 1..8) {
            stab.step(102.0 + i * 50.0, 100.0, 160.0 + i * 8.0)
        }
        assertTrue(stab.lagMs < 20.0, "Expected fast sweep lag < 20ms, got ${stab.lagMs}")
    }

    @Test
    fun multiBrushRibbonProducesCalligraphicTaperAndUniformProfiles() {
        val dx = sin(35.0 * PI / 180.0)
        val dy = cos(35.0 * PI / 180.0)
        val broadPts = (0..24).map { i -> listOf(i * 4.0 * dx, i * 4.0 * dy, 0.65) }
        val thinPts = (0..24).map { i -> listOf(i * 4.0 * dy, -i * 4.0 * dx, 0.65) }

        val broadRib = CanvasStrokeEngine.buildStrokeRibbon(
            CanvasStroke("f1", "pen", "ink", 6.0, hasRealPressure = true, points = broadPts, brush = "fountain"),
        )
        val thinRib = CanvasStrokeEngine.buildStrokeRibbon(
            CanvasStroke("f2", "pen", "ink", 6.0, hasRealPressure = true, points = thinPts, brush = "fountain"),
        )
        assertTrue(broadRib.halfWidths[18] > thinRib.halfWidths[18] * 1.6f)

        val taperRib = CanvasStrokeEngine.buildStrokeRibbon(
            CanvasStroke("t1", "pen", "ink", 8.0, hasRealPressure = true, points = broadPts, brush = "taper"),
        )
        assertTrue(taperRib.halfWidths[2] > taperRib.halfWidths[22] * 2.2f)
    }

    @Test
    fun recognizesCubicCurveAndScribbleToEraseAndPartialAreaEraser() {
        val parabola = (-20..20).map { i -> listOf(200.0 + i * 6.0, 120.0 + 0.22 * i * i, 0.5) }
        val rec = CanvasShapeRecognizer.recognize(parabola)
        assertNotNull(rec)
        assertEquals(CanvasShapeRecognizer.Kind.CURVE, rec.kind)

        val target = CanvasStroke(
            id = "line-target",
            tool = "pen",
            color = "ink",
            size = 3.5,
            points = listOf(listOf(80.0, 200.0, 0.5), listOf(260.0, 200.0, 0.5)),
            bbox = CanvasStrokeBBox(78.0, 198.0, 262.0, 202.0),
        )

        // Partial area eraser sweeping vertically across x = 170 splits target into 2 vector fragments!
        val diff = CanvasStrokeEngine.partialEraseAlongSegment(
            strokes = listOf(target),
            ax = 170.0,
            ay = 180.0,
            bx = 170.0,
            by = 220.0,
            radius = 12.0,
            idSeed = "t1",
        )
        assertTrue(diff.changed)
        assertEquals(1, diff.removedStrokes.size)
        assertEquals(2, diff.addedFragments.size)

        // 6-pass sharp scribble across target erases it
        val anchors = listOf(
            110.0 to 182.0,
            130.0 to 218.0,
            145.0 to 182.0,
            165.0 to 218.0,
            180.0 to 182.0,
            200.0 to 218.0,
            215.0 to 182.0,
        )
        val scribblePts = ArrayList<List<Double>>()
        for (s in 0 until anchors.lastIndex) {
            val (ax, ay) = anchors[s]
            val (bx, by) = anchors[s + 1]
            for (k in 0 until 10) {
                val t = k / 10.0
                scribblePts.add(listOf(ax + (bx - ax) * t, ay + (by - ay) * t, 0.5))
            }
        }
        scribblePts.add(listOf(215.0, 182.0, 0.5))
        val erased = CanvasStrokeEngine.detectScribbleErasedStrokeIds(scribblePts, 3.5, listOf(target), 1.0)
        assertEquals(setOf("line-target"), erased)
    }
}
