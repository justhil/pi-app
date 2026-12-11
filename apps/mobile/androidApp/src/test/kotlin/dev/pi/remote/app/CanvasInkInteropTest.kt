package dev.pi.remote.app

import android.graphics.BitmapFactory
import androidx.compose.ui.graphics.Color
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.pi.remote.app.ui.canvas.CanvasViewport
import dev.pi.remote.app.ui.canvas.InkInterop
import dev.pi.remote.protocol.CanvasBoardSnapshot
import dev.pi.remote.protocol.CanvasNodeWire
import dev.pi.remote.protocol.CanvasPageFrame
import dev.pi.remote.protocol.CanvasStroke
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
    fun viewportTransformsInvertCleanlyUnderZoomAndPan() {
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
