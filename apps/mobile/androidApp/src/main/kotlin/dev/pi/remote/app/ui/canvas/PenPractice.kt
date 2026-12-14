package dev.pi.remote.app.ui.canvas

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.view.MotionEvent
import android.view.View
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.canvas.CanvasStrokeEngine
import kotlin.math.PI
import kotlin.math.roundToInt
import kotlin.math.sin

private data class Reading(val tool: Int, val pressure: Float)

/** A local scratch surface. No session, undo log, uploads or permanent samples. */
@Composable
internal fun PenPractice(
    bridge: StylusHardwareBridge, gamma: Float, smoothing: Int, height: Dp,
    onPenDetected: () -> Unit,
) {
    var view by remember { mutableStateOf<InkSampleView?>(null) }
    var reading by remember { mutableStateOf<Reading?>(null) }
    val ink = Pi.c.fg.toArgb()
    val paper = Pi.c.surface
    val accent = Pi.c.blue.toArgb()
    val grid = Pi.c.fg3.copy(alpha = .23f).toArgb()
    val shape = RoundedCornerShape(16.dp)
    val help = stringResource(R.string.pen_practice_help)
    val last = reading
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(if (last == null) R.string.pen_practice else last.tool),
                style = Pi.t.bodyMedium, color = Pi.c.fg, modifier = Modifier.weight(1f))
            IconAction(PiIcons.Trash, stringResource(R.string.pen_clear), { view?.reset(); reading = null }, enabled = last != null, size = 17.dp)
        }
        AndroidView(
            factory = { context -> InkSampleView(context, bridge).also { view = it } },
            modifier = Modifier.fillMaxWidth().height(height).clip(shape).background(paper).border(1.dp, Pi.c.line, shape),
            update = { pad ->
                pad.contentDescription = help
                pad.read = { reading = it }
                pad.detect = onPenDetected
                pad.configure(ink, accent, grid, gamma, smoothing)
            },
            onRelease = { it.releasePad() },
        )
        if (last != null && last.tool != R.string.pen_finger) {
            val input = (last.pressure * 100).roundToInt()
            val output = (inkPressure(last.pressure, gamma) * 100).roundToInt()
            Text("${stringResource(R.string.pen_input)} $input%  ·  ${stringResource(R.string.pen_response)} $output%",
                style = Pi.t.secondary, color = Pi.c.blue)
        } else Text(help, style = Pi.t.secondary, color = Pi.c.fg2)
    }
}

@SuppressLint("ClickableViewAccessibility")
private class InkSampleView(context: Context, private val bridge: StylusHardwareBridge) : View(context) {
    private data class Dot(val x: Float, val y: Float, val pressure: Float, val tool: Int)
    private val pen = Paint(Paint.ANTI_ALIAS_FLAG).apply { strokeCap = Paint.Cap.ROUND }
    private val density = resources.displayMetrics.density
    private val lines = ArrayDeque<MutableList<Dot>>()
    private val contact = InkContact()
    private var total = 0
    private var gamma = 1f
    private var ink = 0
    private var accent = 0
    private var grid = 0
    private var smoothing = 0
    private var filter: CanvasStrokeEngine.OneEuroStabilizer? = null
    private var drawing = false
    private var tool = R.string.pen_down
    private var detected = false
    var read: (Reading?) -> Unit = {}
    var detect: () -> Unit = {}

    fun configure(color: Int, sample: Int, dots: Int, curve: Float, smooth: Int) {
        if (gamma == curve && ink == color && accent == sample && grid == dots && smoothing == smooth) return
        ink = color
        accent = sample
        grid = dots
        gamma = curve
        smoothing = smooth
        invalidate()
    }

    fun reset() {
        lines.clear()
        total = 0
        releasePad()
        invalidate()
    }

    fun releasePad() {
        if (drawing) bridge.haptics.stopContinuous()
        drawing = false
        filter = null
        parent?.requestDisallowInterceptTouchEvent(false)
    }

    override fun onHoverEvent(event: MotionEvent): Boolean {
        if (event.penAt(0)) bridge.onStylusHoverMotion(event)
        return super.onHoverEvent(event)
    }

    override fun onTouchEvent(event: MotionEvent) = contact.dispatch(event, 1f, handle)

    private val handle: (MotionEvent) -> Boolean = { ev ->
        bridge.onStylusTouchMotion(ev)
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                val stylus = ev.penAt(0)
                tool = when {
                    !stylus -> R.string.pen_finger
                    ev.getToolType(0) == MotionEvent.TOOL_TYPE_ERASER -> R.string.pen_tail
                    bridge.isSideButtonHeldForMotion(ev) -> R.string.pen_side
                    else -> R.string.pen_down
                }
                if (stylus && !detected) { detected = true; detect() }
                parent?.requestDisallowInterceptTouchEvent(true)
                val prefs = bridge.prefs
                if (stylus && prefs.hapticsEnabled.value && prefs.writingFrictionHaptics.value) {
                    bridge.haptics.startWritingContinuous("pen", "gel", prefs.hapticLevel.value, prefs.writingFrictionSound.value)
                }
                drawing = true
                filter = CanvasStrokeEngine.OneEuroStabilizer.forPreset(
                    CanvasStrokeEngine.StabilizePreset.fromLevel(smoothing), 1.0 / density,
                )?.also { it.start(ev.x.toDouble(), ev.y.toDouble(), ev.eventTime.toDouble()) }
                lines.addLast(mutableListOf())
                append(ev.x, ev.y, ev.pressure, ev.eventTime)
            }
            MotionEvent.ACTION_MOVE -> if (drawing) {
                for (i in 0 until ev.historySize) {
                    append(ev.getHistoricalX(i), ev.getHistoricalY(i), ev.getHistoricalPressure(i), ev.getHistoricalEventTime(i))
                }
                append(ev.x, ev.y, ev.pressure, ev.eventTime)
            }
            MotionEvent.ACTION_POINTER_DOWN, MotionEvent.ACTION_CANCEL -> {
                // A second finger is not another test stroke. Also drop interrupted palm traces.
                if (drawing && lines.isNotEmpty()) total -= lines.removeLast().size
                read(lines.lastOrNull()?.lastOrNull()?.let { Reading(it.tool, it.pressure) })
                releasePad()
            }
            MotionEvent.ACTION_UP -> releasePad()
        }
        if (drawing && lines.isNotEmpty()) read(Reading(tool, lines.last().last().pressure))
        invalidate()
        true
    }

    private fun append(x: Float, y: Float, p: Float, time: Long) {
        if (total >= 4096) {
            if (lines.size == 1) {
                lines.addLast(mutableListOf(lines.last().last()))
                total++
            }
            total -= lines.removeFirst().size
        }
        val point = filter?.step(x.toDouble(), y.toDouble(), time.toDouble())
        lines.last().add(Dot(point?.x?.toFloat() ?: x, point?.y?.toFloat() ?: y, p.coerceIn(.02f, 1f), tool))
        total++
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        pen.color = grid
        pen.strokeWidth = density * 1.6f
        val gap = 20 * density
        var y = (height % gap + gap) / 2f
        while (y < height) {
            var x = (width % gap + gap) / 2f
            while (x < width) {
                canvas.drawPoint(x, y, pen)
                x += gap
            }
            y += gap
        }
        if (lines.isEmpty()) {
            // A light-to-heavy pressure reference. Moving the slider changes its thickness.
            pen.color = accent
            var prevX = 0f
            var prevY = 0f
            for (i in 0..220) {
                val t = i / 220f
                val x = width * (.11f + .78f * t)
                val y1 = height * (.5f + .235f * sin(4 * PI * t).toFloat())
                pen.strokeWidth = density * (1f + 10f * inkPressure(t, gamma))
                if (i > 0) canvas.drawLine(prevX, prevY, x, y1, pen)
                prevX = x
                prevY = y1
            }
        }
        pen.color = ink
        for (line in lines) {
            var last = line.firstOrNull() ?: continue
            for (dot in line) {
                pen.strokeWidth = density * if (dot.tool == R.string.pen_finger) 4f else 1f + 9f * inkPressure(dot.pressure, gamma)
                if (last === dot) canvas.drawPoint(dot.x, dot.y, pen)
                else canvas.drawLine(last.x, last.y, dot.x, dot.y, pen)
                last = dot
            }
        }
    }
}
