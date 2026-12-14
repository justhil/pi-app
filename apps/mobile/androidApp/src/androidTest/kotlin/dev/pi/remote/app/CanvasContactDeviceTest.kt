package dev.pi.remote.app

import android.os.Build
import android.os.SystemClock
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.mutableStateOf
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.pi.remote.app.theme.PiTheme
import dev.pi.remote.app.ui.canvas.CanvasViewport
import dev.pi.remote.app.ui.canvas.InkContact
import dev.pi.remote.app.ui.canvas.MobileCanvasTool
import dev.pi.remote.app.ui.canvas.NativeInkStage
import dev.pi.remote.app.ui.canvas.StylusHardwareBridge
import dev.pi.remote.app.ui.canvas.StylusHardwareBridge.Surface
import dev.pi.remote.app.ui.canvas.StylusPrefs
import dev.pi.remote.app.ui.canvas.looksLikePen
import dev.pi.remote.protocol.CanvasBoardSnapshot
import dev.pi.remote.protocol.CanvasStroke
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class CanvasContactDeviceTest {
    private data class Tip(val id: Int, val x: Float, val y: Float, val pen: Boolean = false)
    private val palm = Tip(2, 72f, 460f)
    private val finger = Tip(0, 252f, 460f)
    private val third = Tip(3, 160f, 480f)
    private val pen = Tip(5, 144f, 260f, pen = true)
    private val start = SystemClock.uptimeMillis() - 1200L
    private var time = start
    private var down = time
    private var receive: (MotionEvent) -> Unit = {}

    private fun event(action: Int, vararg tips: Tip, index: Int = 0, flags: Int = 0, batch: Boolean = false) {
        if (action == MotionEvent.ACTION_DOWN) down = time
        val props = tips.map { tip ->
            MotionEvent.PointerProperties().apply {
                id = tip.id
                toolType = if (tip.pen) MotionEvent.TOOL_TYPE_STYLUS else MotionEvent.TOOL_TYPE_FINGER
            }
        }.toTypedArray()
        val coords = tips.map { tip ->
            MotionEvent.PointerCoords().apply { x = tip.x; y = tip.y; pressure = .25f; size = .03f }
        }.toTypedArray()
        val ev = MotionEvent.obtain(down, time, action or (index shl MotionEvent.ACTION_POINTER_INDEX_SHIFT),
            tips.size, props, coords, 0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, flags)
        try {
            if (batch) {
                coords.last().x += 2
                coords.last().pressure = .6f
                ev.addBatch(time + 3, coords, 0)
            }
            receive(ev)
        } finally {
            ev.recycle()
        }
        time += 12
    }

    @Test fun customButtonRequiresConfirmationAndIsLimitedToTheActiveSurface() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val prefs = StylusPrefs(context)
        val original = prefs.customRecordedKeyCode.value
        val bridge = StylusHardwareBridge(context, prefs)
        fun button(code: Int, action: Int = KeyEvent.ACTION_DOWN) = bridge.onActivityKeyEvent(KeyEvent(action, code))
        try {
            val key = KeyEvent.KEYCODE_F8
            prefs.setCustomRecordedKeyCode(-1)
            bridge.record(true)
            assertNull(bridge.keyCandidate.value)
            assertFalse(button(KeyEvent.KEYCODE_STYLUS_BUTTON_PRIMARY))
            bridge.enter(Surface.SETTINGS)
            bridge.record(true)
            listOf(KeyEvent.KEYCODE_A, KeyEvent.KEYCODE_SPACE, KeyEvent.KEYCODE_DEL, KeyEvent.KEYCODE_ENTER,
                KeyEvent.KEYCODE_BACK, KeyEvent.KEYCODE_ESCAPE, KeyEvent.KEYCODE_VOLUME_UP).forEach {
                assertFalse(button(it))
            }
            assertEquals(KeyEvent.KEYCODE_UNKNOWN, bridge.keyCandidate.value)
            assertTrue(button(key))
            assertEquals(-1, prefs.customRecordedKeyCode.value)
            bridge.leave(Surface.SETTINGS)
            bridge.confirmButton()
            assertEquals(-1, prefs.customRecordedKeyCode.value)
            bridge.enter(Surface.SETTINGS)
            bridge.record(true)
            assertTrue(button(key))
            assertTrue(button(key, KeyEvent.ACTION_UP))
            assertEquals(key, bridge.keyCandidate.value)
            bridge.confirmButton()
            assertEquals(key, prefs.customRecordedKeyCode.value)
            bridge.enter(Surface.CANVAS)
            bridge.leave(Surface.SETTINGS)
            assertTrue(button(key))
            assertTrue(button(KeyEvent.KEYCODE_STYLUS_BUTTON_PRIMARY))
            assertTrue(bridge.isSideButtonHeld)
            bridge.leave(Surface.CANVAS)
            assertFalse(bridge.isSideButtonHeld)
            assertFalse(button(key))
            assertTrue(looksLikePen("Lenovo Tab Pen Pro"))
            assertTrue(looksLikePen("S-Pen"))
            assertFalse(looksLikePen("OpenControl Keyboard"))
        } finally {
            prefs.setCustomRecordedKeyCode(original)
            bridge.surface?.let(bridge::leave)
        }
    }

    @Test fun pointerIndexCanChangeAndTheLastPalmUpIsNeverAnotherStroke() {
        val stream = InkContact()
        val seen = mutableListOf<Pair<Int, Int>>()
        receive = { ev ->
            stream.dispatch(ev, .72f) { sample ->
                assertEquals(1, sample.pointerCount)
                seen += sample.actionMasked to sample.getPointerId(0)
                if (sample.actionMasked == MotionEvent.ACTION_MOVE) {
                    assertEquals(1, sample.historySize)
                    assertEquals(144f, sample.getHistoricalX(0), .01f)
                    assertEquals(146f, sample.x, .01f)
                    assertEquals(.3686f, sample.getHistoricalPressure(0), .001f)
                    assertTrue(sample.pressure in .691f.. .694f)
                }
                true
            }
        }
        event(MotionEvent.ACTION_DOWN, palm)
        event(MotionEvent.ACTION_POINTER_DOWN, palm, pen, index = 1)
        event(MotionEvent.ACTION_MOVE, palm, pen, batch = true)
        event(MotionEvent.ACTION_POINTER_UP, palm, pen, index = 0)
        event(MotionEvent.ACTION_POINTER_DOWN, pen, finger, index = 1)
        event(MotionEvent.ACTION_POINTER_UP, pen, finger, index = 0)
        event(MotionEvent.ACTION_UP, finger)
        assertEquals(listOf(
            MotionEvent.ACTION_DOWN to 2, MotionEvent.ACTION_CANCEL to 2,
            MotionEvent.ACTION_DOWN to 5, MotionEvent.ACTION_MOVE to 5, MotionEvent.ACTION_UP to 5,
        ), seen)
    }

    @Test fun onTheStagePenUpCommitsWhilePalmRemainsAndPinchesNeverUndo() {
        val viewport = mutableStateOf(CanvasViewport())
        val ink = CanvasStroke("a", "pen", "#0033FF", 8.0, points = listOf(listOf(40.0, 300.0, .5), listOf(260.0, 300.0, .5)))
        val board = CanvasBoardSnapshot("original", "Sheet", source = "user", pinned = false, layout = "free",
            nodes = emptyList(), edges = emptyList(), strokes = listOf(ink), updatedAt = 0L)
        val erased = mutableListOf<Set<String>>()
        var undo = 0
        var redo = 0
        var active = false
        ActivityScenario.launch(ComponentActivity::class.java).use { scene ->
            scene.onActivity { activity ->
                activity.setContent {
                    PiTheme(dark = false) {
                        NativeInkStage(board, viewport, { viewport.value = it }, MobileCanvasTool.ERASER,
                            selection = null, onSelectionChange = {}, inkColorHex = "#18181B", strokeSize = 3f,
                            onActiveGestureChanged = { active = it },
                            penOnlyDraw = true, showGradingLayer = true, canWrite = true, assetBitmaps = emptyMap(),
                            remoteEphemeral = emptyMap(), activePeerCount = 1, onCommitStroke = { _, _, _ -> },
                            onEraseStrokeIds = { erased.add(it) }, onTransformSelection = {}, onDuplicateSelection = {},
                            onDeleteSelection = {}, onInspectOrEditNode = {}, onFitWorldBox = {},
                            onUndo = { undo++ }, onRedo = { redo++ }, onPublishEphemeral = {},
                            onSubmitRegionToAi = { _, _, _, _ -> })
                    }
                }
            }
            InstrumentationRegistry.getInstrumentation().waitForIdleSync()
            scene.onActivity { activity ->
                val surface = activity.findViewById<View>(android.R.id.content)
                receive = {
                    val consumed = surface.dispatchTouchEvent(it)
                    if (it.actionMasked != MotionEvent.ACTION_CANCEL) assertTrue("unconsumed ${it.actionMasked}", consumed)
                }
                event(MotionEvent.ACTION_DOWN, palm)
                event(MotionEvent.ACTION_POINTER_DOWN, palm, pen, index = 1)
                event(MotionEvent.ACTION_MOVE, palm, pen.copy(y = 330f))
                event(MotionEvent.ACTION_POINTER_UP, palm, pen.copy(y = 330f), index = 1)
                assertEquals(listOf(setOf("a")), erased)
                event(MotionEvent.ACTION_UP, palm)
                event(MotionEvent.ACTION_DOWN, pen)
                event(MotionEvent.ACTION_POINTER_DOWN, pen, palm, index = 1)
                event(MotionEvent.ACTION_MOVE, pen.copy(y = 330f), palm)
                assertTrue(active)
                event(MotionEvent.ACTION_CANCEL, pen.copy(y = 330f), palm)
                assertTrue(!active)
                assertEquals(1, erased.size)

                fun tap(count: Int, move: Float, flags: Int = 0) {
                    val moved = finger.copy(x = finger.x + move)
                    event(MotionEvent.ACTION_DOWN, palm)
                    event(MotionEvent.ACTION_POINTER_DOWN, palm, finger, index = 1)
                    event(MotionEvent.ACTION_MOVE, palm, moved)
                    if (count == 3) {
                        event(MotionEvent.ACTION_POINTER_DOWN, palm, moved, third, index = 2)
                        event(MotionEvent.ACTION_POINTER_UP, palm, moved, third, index = 2)
                    }
                    event(MotionEvent.ACTION_POINTER_UP, palm, moved, index = 1, flags = flags)
                    event(MotionEvent.ACTION_UP, palm)
                }
                tap(2, 1f)
                tap(3, 2f)
                assertEquals(CanvasViewport(), viewport.value)
                if (Build.VERSION.SDK_INT >= 33) tap(2, 1f, MotionEvent.FLAG_CANCELED)
                tap(2, 84f)
                assertTrue(viewport.value.zoom > 1f)
                assertEquals(1, undo)
                assertEquals(1, redo)
            }
        }
    }
}
