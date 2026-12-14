package dev.pi.remote.app

import android.graphics.BitmapFactory
import androidx.compose.ui.graphics.Color
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.pi.remote.app.data.CanvasOutboxEntry
import dev.pi.remote.app.data.canvasBatch
import dev.pi.remote.app.ui.canvas.CanvasBoardFeed
import dev.pi.remote.app.ui.canvas.withPending
import dev.pi.remote.protocol.CanvasOpenResult
import dev.pi.remote.protocol.CanvasSequencedPatchWire
import dev.pi.remote.protocol.CanvasPatchBody
import dev.pi.remote.app.ui.canvas.BoardPaper
import dev.pi.remote.app.ui.canvas.paperStep
import dev.pi.remote.app.ui.canvas.CanvasViewport
import dev.pi.remote.app.ui.canvas.InkInterop
import dev.pi.remote.protocol.CanvasBoardSnapshot
import dev.pi.remote.protocol.CanvasNodeWire
import dev.pi.remote.protocol.CanvasPageFrame
import dev.pi.remote.protocol.CanvasStroke
import dev.pi.remote.protocol.CanvasStrokeBBox
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35])
class CanvasInkInteropTest {
    @Test
    fun isometricDiagonalsIntersectTheSameVerticalRulesDuringZoomAndPan() {
        val paper = BoardPaper()
        val bitmap = android.graphics.Bitmap.createBitmap(900, 780, android.graphics.Bitmap.Config.ARGB_8888)
        val target = android.graphics.Canvas(bitmap)
        try {
            for (z in listOf(.375f, .614f, 1f, 1.585f, 2.8f)) {
                bitmap.eraseColor(android.graphics.Color.TRANSPARENT)
                val x = -147.2f
                val y = 365.3f
                paper.draw(target, 900f, 780f, 1f, CanvasViewport(x, y, z), "isometric", true, true)
                val gap = paperStep(34, z, 20f)
                fun visible(px: Float, py: Float): Boolean {
                    for (dx in -1..1) for (dy in -1..1) {
                        if (bitmap.getPixel(px.toInt() + dx, py.toInt() + dy) ushr 24 > 12) return true
                    }
                    return false
                }
                for (i in 0..60) {
                    val u = x + i * gap
                    if (u !in 4f..(894f - gap)) continue
                    val v = y + (i % 2) * gap / kotlin.math.sqrt(3f)
                    val d = gap * .5f
                    assertTrue(visible(u, v + gap / 3))
                    assertTrue(visible(u + d, v + d / kotlin.math.sqrt(3f)))
                    assertTrue(visible(u + d, v - d / kotlin.math.sqrt(3f)))
                    assertTrue(!visible(u + d, v))
                }
            }
        } finally {
            bitmap.recycle()
        }
    }

    @Test
    fun longCanvasCapturesBothEndsAndTightSelectionDoesNotLeakNeighbours() {
        val board = CanvasBoardSnapshot("wide", "Drawing", source = "user", pinned = false, layout = "free",
            nodes = emptyList(), edges = emptyList(), updatedAt = 0,
            strokes = listOf(0.0, 6_000.0).map { y ->
                CanvasStroke("s$y", "line", "#FF0000", 40.0,
                    points = listOf(listOf(0.0, y, .5), listOf(600.0, y, .5)))
            })
        fun render(region: CanvasStrokeBBox?) = InkInterop.renderBoardRegionToPng(board, emptyMap(), region, maxEdgePx = 600)
            .let { BitmapFactory.decodeByteArray(it, 0, it.size) }
        val all = render(null)
        fun redCount(start: Int, until: Int): Int =
            (start until until).sumOf { y -> (0 until all.width).count { x ->
                val px = all.getPixel(x, y)
                android.graphics.Color.red(px) > 160 && android.graphics.Color.green(px) < 100
            } }
        assertTrue(redCount(0, 40) > 0)
        assertTrue(redCount(all.height - 40, all.height) > 0)
        val crop = render(CanvasStrokeBBox(180.0, 23.0, 198.0, 33.0))
        assertEquals(160, crop.height)
        assertTrue((0 until crop.height).all { y ->
            (0 until crop.width).all { x -> crop.getPixel(x, y) == android.graphics.Color.WHITE }
        })
    }


    @Test
    fun creationAndNonCommutingEditsAreBoundariesEvenAfterCompaction() {
        val stroke = CanvasStroke("s", "pen", "ink", 2.0, points = listOf(listOf(0.0, 0.0, 0.5)))
        val create = CanvasOutboxEntry("create", "session", "board", CanvasPatchBody(title = "A"), 0L, createTitle = "A")
        val rename = create.copy(id = "rename", createTitle = null, patch = CanvasPatchBody(title = "B"))
        val draw = rename.copy(id = "draw", patch = CanvasPatchBody(upsertStrokes = listOf(stroke)))
        val clear = rename.copy(id = "clear", patch = CanvasPatchBody(clearAuthorStrokes = "ai"))
        val page = rename.copy(id = "page", patch = CanvasPatchBody(removePageIds = listOf("p")))
        for (boundary in listOf(create, clear, page, draw.copy(boardId = "other"), draw.copy(sessionKey = "other"))) {
            val queue = listOf(draw, rename, boundary, draw)
            assertEquals(listOf(draw, rename), queue.canvasBatch())
            assertEquals(listOf(boundary), queue.canvasBatch(2))
        }
        // No offline run may grow past the actual canvas.patch array limits or the 64-entry flush cap.
        for (size in listOf(1, 31, 32, 33, 511, 1024, 2047, 2048)) {
            val many = draw.copy(patch = CanvasPatchBody(upsertStrokes = List(size) { stroke.copy(id = "s$it") }))
            assertEquals(minOf(64, 2048 / size), List(65) { many }.canvasBatch().size)
        }
        val erase = rename.copy(patch = CanvasPatchBody(removeStrokeIds = List(2049) { "s$it" }))
        assertEquals(1, listOf(erase, erase).canvasBatch().size)
    }

    @Test
    fun pendingOperationsStayInGestureOrderAcrossSnapshotChanges() {
        val random = kotlin.random.Random(0x5702)
        val base = CanvasBoardSnapshot("page", "Sheet", source = "user", pinned = false, layout = "free",
            nodes = emptyList(), edges = emptyList(), strokes = emptyList(), updatedAt = 0L)
        val pending = mutableListOf<CanvasOutboxEntry>()
        val ids = linkedSetOf<String>()
        repeat(100) { i ->
            val id = random.nextInt(9).toString()
            val add = random.nextBoolean()
            val sid = if (i % 5 == 1) "other" else "s"
            val bid = if (i % 4 == 1) "elsewhere" else base.id
            val stroke = CanvasStroke(id, "pen", "ink", 2.0, points = listOf(listOf(i.toDouble(), 2.0, 0.5)))
            val patch = if (add) CanvasPatchBody(upsertStrokes = listOf(stroke)) else CanvasPatchBody(removeStrokeIds = listOf(id))
            if (sid == "s" && bid == base.id) { if (add) ids.add(id) else ids.remove(id) }
            pending.add(CanvasOutboxEntry("op-$i", sid, bid, patch, i.toLong()))
            val next = base.withPending("s", pending)
            assertEquals(ids.toList(), next.strokes.map { it.id })
            assertEquals(next, next.withPending("s", pending, fromCache = true))
        }
    }

    @Test
    fun replayExtendsTheDeferredLivePrefixAndSnapshotsRestorePaintOrder() {
        val feed = CanvasBoardFeed()
        val blank = CanvasBoardSnapshot("page", "Sheet", source = "user", pinned = false, layout = "free",
            nodes = emptyList(), edges = emptyList(), strokes = emptyList(), updatedAt = 0L)
        fun stroke(id: String) = CanvasStroke(id, "pen", "ink", 2.0, points = listOf(listOf(1.0, 2.0, 0.5)))
        fun patch(id: String) = CanvasPatchBody(opId = id, upsertStrokes = listOf(stroke(id)))
        val pending = listOf(CanvasOutboxEntry("next", "s", blank.id, patch("next"), 200L))
        val local = blank.copy(strokes = listOf(stroke("mine")))
        feed.markLocal("mine")
        val random = kotlin.random.Random(0x5702)
        repeat(100) {
            val count = random.nextInt(2, 16)
            val split = random.nextInt(1, count + 1)
            val ids = List(count) { "peer-$it" }
            val deferred = local.copy(strokes = local.strokes + ids.take(split).map(::stroke))
            // A local echo can be simplified: never replace a pinned stroke with it.
            val echo = patch("mine").copy(upsertStrokes = listOf(stroke("mine").copy(size = 7.0)))
            val suffix = ids.drop(split).map(::patch).toMutableList()
            suffix.add(random.nextInt(suffix.size + 1), echo)
            val replay = CanvasOpenResult(blank.id, "epoch", 101, "replay", activePeerCount = 2,
                patches = suffix.mapIndexed { i, p -> CanvasSequencedPatchWire(10L + i * 2, 10L + i, p) })
            fun apply(open: CanvasOpenResult, held: CanvasBoardSnapshot?) =
                feed.resolve(open, local, held, "s", pending)!!.strokes
            val next = apply(replay, deferred)
            assertEquals(listOf("mine") + ids + "next", next.map { it.id })
            assertEquals(2.0, next.first().size, 0.0)
            assertEquals(listOf("mine") + ids.drop(split) + "next",
                apply(replay, deferred.copy(id = "unrelated")).map { it.id })
            val authoritative = blank.copy(strokes = ids.map(::stroke) + local.strokes)
            val snapshot = replay.copy(kind = "snapshot", board = authoritative, patches = null)
            assertEquals(ids + listOf("mine", "next"), apply(snapshot, deferred).map { it.id })
        }
        repeat(256) { feed.markLocal("id-$it") }
        assertTrue(!feed.isEcho(patch("mine")))
        assertTrue(feed.isEcho(patch("id-0")))
    }

    @Test
    fun viewportTransformsInvertCleanlyUnderZoomAndPan() {
        val random = kotlin.random.Random(0x5702)
        repeat(180) {
            val view = CanvasViewport(random.nextInt(-512, 512).toFloat(), random.nextInt(-512, 512).toFloat(),
                random.nextInt(25, 400) / 100f)
            val x = random.nextDouble(-4000.0, 4000.0)
            val y = random.nextDouble(-4000.0, 4000.0)
            val p = view.worldToScreen(x, y)
            val world = view.screenToWorld(p.x, p.y)
            assertEquals(x, world.first, 0.01)
            assertEquals(y, world.second, 0.01)
        }
        val vp = CanvasViewport(panX = -120f, panY = 64f, zoom = 1.75f)
        val screenPt = vp.worldToScreen(240.0, 480.0)
        val (wx, wy) = vp.screenToWorld(screenPt.x, screenPt.y)
        assertEquals(240.0, wx, 0.05)
        assertEquals(480.0, wy, 0.05)
    }

    @Test
    fun rasterizesBoardCardsPagesAndStrokesToCrispPng() {
        val board = CanvasBoardSnapshot(
            id = "calc-board",
            title = "微积分演算板",
            source = "user",
            pinned = false,
            layout = "free",
            nodes = listOf(
                CanvasNodeWire(
                    id = "q1",
                    type = "note",
                    x = 64,
                    y = 64,
                    w = 380,
                    h = 180,
                    title = "第一题",
                    markdown = "求定积分 $\\int_0^1 x^2 dx$",
                ),
            ),
            edges = emptyList(),
            strokes = listOf(
                CanvasStroke(
                    id = "s-pen",
                    tool = "pen",
                    color = "ink",
                    size = 3.5,
                    author = "user",
                    layer = "ink",
                    points = listOf(
                        listOf(90.0, 260.0, 0.45),
                        listOf(140.0, 264.0, 0.72),
                        listOf(210.0, 262.0, 0.58),
                    ),
                    brush = "fountain",
                ),
                CanvasStroke(
                    id = "s-taper",
                    tool = "pen",
                    color = "#16A34A",
                    size = 5.0,
                    author = "user",
                    layer = "ink",
                    hasRealPressure = true,
                    points = (0..12).map { i -> listOf(90.0 + i * 12.0, 300.0 + i * 2.0, 0.7) },
                    brush = "taper",
                ),
                CanvasStroke(
                    id = "s-dashed-pen",
                    tool = "pen",
                    color = "#9333EA",
                    size = 2.6,
                    author = "user",
                    layer = "ink",
                    points = listOf(listOf(90.0, 340.0, 0.5), listOf(180.0, 345.0, 0.5), listOf(260.0, 340.0, 0.5)),
                    brush = "dashed",
                ),
                CanvasStroke(
                    id = "s-rect",
                    tool = "rect",
                    color = "#2563EB",
                    size = 3.2,
                    author = "user",
                    layer = "ink",
                    points = listOf(listOf(80.0, 280.0, 0.5), listOf(300.0, 360.0, 0.5)),
                    brush = "dashed",
                ),
                CanvasStroke(
                    id = "s-arrow",
                    tool = "arrow",
                    color = "#E11D48",
                    size = 4.0,
                    author = "ai",
                    layer = "grading",
                    points = listOf(listOf(340.0, 320.0, 0.5), listOf(308.0, 320.0, 0.5)),
                ),
            ),
            pages = listOf(
                CanvasPageFrame(
                    id = "p1",
                    index = 0,
                    title = "第 1 页",
                    preset = "a4-portrait",
                    x = 48,
                    y = 48,
                    w = 840,
                    h = 1188,
                ),
            ),
            updatedAt = 1760000000000L,
        )

        val pngBytes = InkInterop.renderBoardRegionToPng(
            board = board,
            assetBitmaps = emptyMap(),
            includeAiLayer = true,
            maxEdgePx = 1200,
        )
        assertTrue("PNG should be non-empty", pngBytes.size > 512)

        val decoded = BitmapFactory.decodeByteArray(pngBytes, 0, pngBytes.size)
        assertNotNull(decoded)
        assertTrue(decoded.width >= 300)
        assertTrue(decoded.height >= 400)

        // Adaptive WebP mode shrinks wire size dramatically while decoding cleanly
        val webpBytes = InkInterop.renderBoardRegionToPng(
            board = board,
            assetBitmaps = emptyMap(),
            includeAiLayer = true,
            maxEdgePx = 1080,
            useWebp = true,
            quality = 78,
        )
        assertTrue("WebP should be non-empty", webpBytes.isNotEmpty())
        assertTrue("WebP (${webpBytes.size}B) should be smaller than PNG (${pngBytes.size}B)", webpBytes.size < pngBytes.size)
        val decodedWebp = BitmapFactory.decodeByteArray(webpBytes, 0, webpBytes.size)
        assertNotNull(decodedWebp)
    }

    @Test
    fun highlighterMultiplySaveLayerPreservesWhitePaperWithoutBlackout() {
        val board = CanvasBoardSnapshot(
            id = "hl-board",
            title = "荧光笔防黑屏回归",
            source = "user",
            pinned = false,
            layout = "free",
            nodes = emptyList(),
            edges = emptyList(),
            strokes = listOf(
                CanvasStroke(
                    id = "s-hl-yellow",
                    tool = "highlighter",
                    color = "#FACC15",
                    size = 22.0,
                    opacity = 0.34,
                    author = "user",
                    layer = "ink",
                    points = listOf(
                        listOf(120.0, 180.0, 0.5),
                        listOf(220.0, 182.0, 0.5),
                        listOf(320.0, 180.0, 0.5),
                    ),
                ),
            ),
            updatedAt = 1760000000000L,
        )

        val pngBytes = InkInterop.renderBoardRegionToPng(
            board = board,
            assetBitmaps = emptyMap(),
            includeAiLayer = true,
            maxEdgePx = 640,
        )
        val decoded = BitmapFactory.decodeByteArray(pngBytes, 0, pngBytes.size)
        assertNotNull(decoded)

        // Corner background pixel outside the highlighter stroke MUST remain opaque white (never wiped to transparent/black by kModulate!)
        val cornerPixel = decoded.getPixel(4, 4)
        val a = android.graphics.Color.alpha(cornerPixel)
        val r = android.graphics.Color.red(cornerPixel)
        val g = android.graphics.Color.green(cornerPixel)
        val b = android.graphics.Color.blue(cornerPixel)
        assertEquals("Background alpha must stay 255", 255, a)
        assertTrue("Background red ($r) must stay bright white (>240)", r > 240)
        assertTrue("Background green ($g) must stay bright white (>240)", g > 240)
        assertTrue("Background blue ($b) must stay bright white (>240)", b > 240)

        //Also directly test the NativeInkStage BlendMode.MULTIPLY saveLayer pattern on native Skia Canvas
        val stageBmp = android.graphics.Bitmap.createBitmap(200, 200, android.graphics.Bitmap.Config.ARGB_8888)
        val stageCanvas = android.graphics.Canvas(stageBmp)
        stageCanvas.drawColor(android.graphics.Color.WHITE)
        val hlPaint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
            blendMode = android.graphics.BlendMode.MULTIPLY
        }
        val layer = stageCanvas.saveLayer(0f, 0f, 200f, 200f, hlPaint)
        val strokePaint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
            color = android.graphics.Color.argb(87, 250, 204, 21)
            style = android.graphics.Paint.Style.STROKE
            strokeWidth = 24f
        }
        stageCanvas.drawLine(30f, 100f, 170f, 100f, strokePaint)
        stageCanvas.restoreToCount(layer)

        val bgPx = stageBmp.getPixel(10, 10)
        assertEquals(255, android.graphics.Color.alpha(bgPx))
        assertEquals(255, android.graphics.Color.red(bgPx))
        val hlPx = stageBmp.getPixel(100, 100)
        assertEquals(255, android.graphics.Color.alpha(hlPx))
        assertTrue("Highlighter center red should stay bright", android.graphics.Color.red(hlPx) > 235)
        assertTrue("Highlighter center blue should be tinted yellow (<200)", android.graphics.Color.blue(hlPx) < 200)
    }
}
