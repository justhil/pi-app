package dev.pi.remote.app.ui.canvas

import android.os.Build
import android.view.InputDevice
import android.view.MotionEvent
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.pow

internal fun MotionEvent.penAt(index: Int): Boolean = when (getToolType(index)) {
    MotionEvent.TOOL_TYPE_STYLUS, MotionEvent.TOOL_TYPE_ERASER -> true
    MotionEvent.TOOL_TYPE_UNKNOWN -> isFromSource(InputDevice.SOURCE_STYLUS)
    else -> false
}

internal fun MotionEvent.rejectedContact() = actionMasked == MotionEvent.ACTION_CANCEL ||
    (Build.VERSION.SDK_INT >= 33 && flags and MotionEvent.FLAG_CANCELED != 0)

internal fun inkPressure(pressure: Float, gamma: Float): Float {
    val p = pressure.coerceIn(.02f, 1f)
    return if (gamma in .98f..1.02f) p else p.pow(gamma).coerceIn(.02f, 1f)
}

/** Pin a stroke to its actual tip. A palm may arrive first, remain on the display after
 * pen-up, or take pointer index zero. Linear, one-pointer input stays untouched. A non-linear
 * pen curve is applied once before both preview and commit, including historical samples. */
internal class InkContact {
    private var owner = MotionEvent.INVALID_POINTER_ID
    private var pen = false
    private var gamma = 1f
    private var ignoreRest = false
    private var start = 0L
    private val props = arrayOf(MotionEvent.PointerProperties())
    private val coords = arrayOf(MotionEvent.PointerCoords())

    fun keepDrawing(id: Int, downTime: Long) {
        owner = id
        start = downTime
    }

    fun dispatch(event: MotionEvent, pressureGamma: Float, accept: (MotionEvent) -> Boolean): Boolean {
        val action = event.actionMasked
        val changed = event.actionIndex
        if (action == MotionEvent.ACTION_DOWN) {
            owner = MotionEvent.INVALID_POINTER_ID
            pen = false
            gamma = 1f
            ignoreRest = false
        }
        if (action == MotionEvent.ACTION_DOWN || action == MotionEvent.ACTION_POINTER_DOWN) {
            if (!pen && event.penAt(changed)) {
                if (action == MotionEvent.ACTION_POINTER_DOWN && !ignoreRest) {
                    // Cancel the pending finger gesture before starting the pen, never commit it.
                    val previous = event.findPointerIndex(owner).takeIf { it >= 0 } ?: if (changed == 0) 1 else 0
                    single(event, previous, MotionEvent.ACTION_CANCEL, event.downTime, accept)
                }
                ignoreRest = false
                pen = true
                gamma = pressureGamma
                owner = event.getPointerId(changed)
                start = event.eventTime
                if (action == MotionEvent.ACTION_POINTER_DOWN) {
                    return single(event, changed, MotionEvent.ACTION_DOWN, start, accept)
                }
            } else if (owner != MotionEvent.INVALID_POINTER_ID) return true
        }
        if (ignoreRest) return true
        if (owner == MotionEvent.INVALID_POINTER_ID) return accept(event)
        val index = event.findPointerIndex(owner)
        if (index < 0) {
            // Parent views can synthesize CANCEL with a placeholder pointer id.
            if (action != MotionEvent.ACTION_CANCEL) return true
            owner = MotionEvent.INVALID_POINTER_ID
            ignoreRest = true
            pen = false
            return accept(event)
        }
        if (action == MotionEvent.ACTION_POINTER_UP && changed != index) return true
        val end = action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_POINTER_UP || action == MotionEvent.ACTION_CANCEL
        val normalized = when {
            event.rejectedContact() -> MotionEvent.ACTION_CANCEL
            end -> MotionEvent.ACTION_UP
            else -> action
        }
        if (end) {
            ignoreRest = true
            owner = MotionEvent.INVALID_POINTER_ID
            pen = false
        }
        return if (gamma in .98f..1.02f && event.pointerCount == 1 && event.downTime == start && normalized == action) accept(event)
        else single(event, index, normalized, start, accept)
    }

    private fun applyCurve() {
        if (coords[0].pressure > 0f && gamma !in .98f..1.02f) coords[0].pressure = inkPressure(coords[0].pressure, gamma)
    }

    private fun single(event: MotionEvent, index: Int, action: Int, start: Long, accept: (MotionEvent) -> Boolean): Boolean {
        event.getPointerProperties(index, props[0])
        val history = if (action == MotionEvent.ACTION_MOVE) event.historySize else 0
        if (history > 0) event.getHistoricalPointerCoords(index, 0, coords[0]) else event.getPointerCoords(index, coords[0])
        applyCurve()
        val sample = MotionEvent.obtain(
            start, if (history > 0) event.getHistoricalEventTime(0) else event.eventTime, action,
            1, props, coords, event.metaState, event.buttonState, event.xPrecision, event.yPrecision,
            event.deviceId, event.edgeFlags, event.source, event.flags,
        )
        try {
            if (history > 0) {
                for (i in 1 until history) {
                    event.getHistoricalPointerCoords(index, i, coords[0])
                    applyCurve()
                    sample.addBatch(event.getHistoricalEventTime(i), coords, event.metaState)
                }
                event.getPointerCoords(index, coords[0])
                applyCurve()
                sample.addBatch(event.eventTime, coords, event.metaState)
            }
            return accept(sample)
        } finally {
            sample.recycle()
        }
    }
}

/** Finger separation is not travel. Measure each contact from its own origin, including
 * the final position in a batched or up event. */
internal class FingerTravel {
    private val x = FloatArray(32)
    private val y = FloatArray(32)
    var distance = 0f
        private set
    var rejected = false
        private set

    fun observe(event: MotionEvent) {
        if (event.actionMasked == MotionEvent.ACTION_DOWN) {
            distance = 0f
            rejected = false
        }
        if (event.rejectedContact()) rejected = true
        for (i in 0 until event.pointerCount) {
            val id = event.getPointerId(i)
            if (id !in x.indices) {
                rejected = true
                continue
            }
            if ((event.actionMasked == MotionEvent.ACTION_DOWN || event.actionMasked == MotionEvent.ACTION_POINTER_DOWN) && i == event.actionIndex) {
                x[id] = event.getX(i)
                y[id] = event.getY(i)
            }
            for (p in 0 until event.historySize) {
                distance = max(distance, hypot(event.getHistoricalX(i, p) - x[id], event.getHistoricalY(i, p) - y[id]))
            }
            distance = max(distance, hypot(event.getX(i) - x[id], event.getY(i) - y[id]))
        }
    }
}
