package dev.pi.remote.app

import android.graphics.Bitmap
import android.graphics.Color
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.pi.remote.app.theme.PiTheme
import dev.pi.remote.app.ui.canvas.CanvasViewport
import dev.pi.remote.app.ui.canvas.MobileCanvasTool
import dev.pi.remote.app.ui.canvas.NativeInkStage
import dev.pi.remote.app.ui.canvas.CanvasBoardFeed
import dev.pi.remote.app.ui.canvas.rememberCanvasBoardFeed
import dev.pi.remote.protocol.CanvasPatchBody
import dev.pi.remote.protocol.CanvasBoardBg
import dev.pi.remote.protocol.CanvasBoardSnapshot
import dev.pi.remote.protocol.CanvasStroke
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/** Needs the real Ink JNI and window compositor, not Robolectric's software bitmap. */
@RunWith(AndroidJUnit4::class)
class CanvasInkDeviceTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val origin = IntArray(2)

    private fun awaitPixels(label: String, check: (Bitmap) -> Boolean) {
        val until = SystemClock.uptimeMillis() + 5000
        do {
            instrumentation.waitForIdleSync()
            val image = instrumentation.uiAutomation.takeScreenshot() ?: continue
            try {
                if (check(image)) return
            } finally {
                image.recycle()
            }
        } while (SystemClock.uptimeMillis() < until)
        error("No matching frame: $label")
    }

    @Test fun sessionCollectorSeesCurrentBoardNotTheFirstBoard() {
        val active = mutableStateOf("a")
        val patch = CanvasPatchBody(opId = "mine")
        lateinit var readCollector: () -> CanvasBoardFeed
        val commits = LinkedBlockingQueue<Pair<String, CanvasBoardFeed>>()
        var starts = 0
        ActivityScenario.launch(ComponentActivity::class.java).use { scene ->
            scene.onActivity { activity ->
                activity.setContent {
                    val id = active.value
                    val feed by rememberCanvasBoardFeed("session", id)
                    LaunchedEffect("session") {
                        starts++
                        readCollector = { feed }
                    }
                    LaunchedEffect(id) { commits.add(id to feed) }
                }
            }
            for (id in listOf("a", "b", "c", "a")) {
                scene.onActivity { active.value = id }
                // An idle main looper need not have committed the requested board yet.
                val (shown, rendered) = checkNotNull(commits.poll(5, TimeUnit.SECONDS)) { "No composition for $id" }
                assertEquals(id, shown)
                scene.onActivity {
                    assertEquals(1, starts)
                    assertTrue("Collector still reading a previous board at $id", rendered === readCollector())
                    assertTrue(!readCollector().isEcho(patch))
                    rendered.markLocal("mine")
                    assertTrue(readCollector().isEcho(patch))
                    assertTrue(rendered.tips === readCollector().tips)
                }
            }
        }
    }

    @Test fun hydratedBoardsEraseBeforeReleaseAndBlendOnlyInsideTheMarker() {
        val blank = CanvasBoardSnapshot("pending", "Sheet", source = "user", pinned = false, layout = "free",
            nodes = emptyList(), edges = emptyList(), strokes = emptyList(), updatedAt = 0L)
        val board = mutableStateOf(blank)
        val viewport = mutableStateOf(CanvasViewport())
        val commits = mutableListOf<Set<String>>()
        ActivityScenario.launch(ComponentActivity::class.java).use { scene ->
            scene.onActivity { activity ->
                activity.setContent {
                    PiTheme(dark = false) {
                        NativeInkStage(board.value, viewport, { viewport.value = it }, MobileCanvasTool.ERASER,
                            selection = null, onSelectionChange = {}, inkColorHex = "#18181B", strokeSize = 3f,
                            penOnlyDraw = false, showGradingLayer = true, canWrite = true, assetBitmaps = emptyMap(),
                            remoteEphemeral = emptyMap(), activePeerCount = 1, onCommitStroke = { _, _, _ -> },
                            onEraseStrokeIds = { ids ->
                                commits.add(ids)
                                board.value = board.value.copy(strokes = board.value.strokes.filterNot { it.id in ids })
                            },
                            onTransformSelection = {}, onDuplicateSelection = {}, onDeleteSelection = {},
                            onInspectOrEditNode = {}, onFitWorldBox = {}, onUndo = {}, onRedo = {},
                            onPublishEphemeral = {}, onSubmitRegionToAi = { _, _, _, _ -> })
                    }
                }
            }
            instrumentation.waitForIdleSync()
            scene.onActivity { it.findViewById<View>(android.R.id.content).getLocationOnScreen(origin) }
            fun Bitmap.at(x: Int, y: Int) = getPixel(origin[0] + x, origin[1] + y)
            fun red(c: Int) = Color.red(c) > 180 && Color.green(c) < 80 && Color.blue(c) < 80
            val random = kotlin.random.Random(0x5702)
            for (i in 0 until 6) {
                val dark = i % 2 == 1
                val zoom = listOf(0.75f, 1f, 1.6f)[i / 2]
                val dx = random.nextInt(16, 60)
                val dy = random.nextInt(80, 140)
                val y = 360 + random.nextInt(-24, 24)
                fun stroke(id: String, tool: String, color: String, sy: Int) = CanvasStroke(id, tool, color,
                    (if (tool == "pen") 12.0 else 36.0) / zoom,
                    points = (0..24).map { listOf((80.0 + it * 12 - dx) / zoom, (sy.toDouble() - dy) / zoom, 0.5) })
                val pen = stroke("red-$i", "pen", "#FF0000", y)
                val marks = listOf(stroke("yellow", "highlighter", "#FFFF00", y + 120),
                    stroke("blue", "highlighter", "#00FFFF", y + 126))
                scene.onActivity {
                    viewport.value = CanvasViewport(dx.toFloat(), dy.toFloat(), zoom)
                    board.value = blank.copy(id = "b$i", background = CanvasBoardBg("blank", if (dark) "slate" else "paper"),
                        strokes = listOf(pen) + if (i == 2 || i == 3) marks.reversed() else marks)
                }
                // Probe away from the swipe trail. A transparent pixel in the marker layer must
                // preserve the exact paper colour; a marker must lighten slate or darken paper.
                val base = if (dark) 0x181C22 else 0xFAF7F0
                fun background(c: Int) = (c and 0xFFFFFF) == base
                fun valid(c: Int) = if (dark) Color.green(c) > 45 else
                    Color.green(c) > 160 && (Color.blue(c) < 235 || Color.red(c) < 235)
                awaitPixels("hydrated $i ($zoom)") { image ->
                    red(image.at(142, y)) && background(image.at(142, y - 70)) && valid(image.at(142, y + 123))
                }
                val down = SystemClock.uptimeMillis()
                fun send(action: Int, sy: Int) = scene.onActivity { activity ->
                    val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, 280f, sy.toFloat(), 0)
                    event.source = InputDevice.SOURCE_TOUCHSCREEN
                    try {
                        assertTrue(activity.findViewById<View>(android.R.id.content).dispatchTouchEvent(event))
                    } finally {
                        event.recycle()
                    }
                }
                send(MotionEvent.ACTION_DOWN, y - 64)
                awaitPixels("miss $i") { red(it.at(142, y)) }
                send(MotionEvent.ACTION_MOVE, y + 52)
                awaitPixels("before release $i") { background(it.at(142, y)) && valid(it.at(142, y + 123)) }
                scene.onActivity { assertEquals(i, commits.size) }
                send(MotionEvent.ACTION_UP, y + 52)
                scene.onActivity {
                    assertEquals(i + 1, commits.size)
                    assertEquals(setOf(pen.id), commits.last())
                }
                awaitPixels("after release $i") { background(it.at(142, y)) && valid(it.at(142, y + 123)) }
            }
        }
    }
}
