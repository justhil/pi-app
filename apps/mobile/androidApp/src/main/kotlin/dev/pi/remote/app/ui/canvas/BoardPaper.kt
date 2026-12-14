package dev.pi.remote.app.ui.canvas

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.sqrt

/** Match ink-engine.ts. Drop every other rule when zoomed out, never round the spacing
 * to integer pixels or the lattice walks away from the ink as the user pinches. */
internal fun paperStep(world: Int, zoom: Float, minimum: Float): Float {
    var step = world * zoom
    if (step <= 0f || !step.isFinite()) return minimum
    while (step < minimum) step *= 2f
    return step
}

internal fun darkPaper(tone: String?, dark: Boolean) = when (tone) {
    "blueprint", "slate" -> true
    "paper" -> false
    else -> dark
}

internal fun paperColor(tone: String?, dark: Boolean) = when (tone) {
    "paper" -> 0xFFFAF7F0.toInt()
    "slate" -> 0xFF181C22.toInt()
    "blueprint" -> 0xFF0F2440.toInt()
    else -> if (dark) 0xFF12151A.toInt() else 0xFFF8F9FB.toInt()
}

/** One reusable vertex buffer. At most two native draws, no new bitmaps during zoom. */
internal class BoardPaper {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private var vertices = FloatArray(1024)
    private var n = 0

    private fun point(x: Float, y: Float) {
        if (n == vertices.size) vertices = vertices.copyOf(n * 2)
        vertices[n++] = x
        vertices[n++] = y
    }

    private fun drawLines(c: Canvas, argb: Int) {
        if (n > 0) {
            paint.color = argb
            c.drawLines(vertices, 0, n, paint)
            n = 0
        }
    }

    fun draw(
        nc: Canvas, width: Float, height: Float, density: Float,
        viewport: CanvasViewport, pattern: String, isDark: Boolean, isBlueprint: Boolean,
    ) {
        if (pattern == "blank" || width <= 0 || height <= 0) return
        val x = viewport.panX
        val y = viewport.panY
        val z = viewport.zoom
        if (!x.isFinite() || !y.isFinite() || !z.isFinite() || z <= 0) return
        val base = when {
            isBlueprint -> Color.rgb(125, 211, 252)
            isDark -> Color.rgb(216, 229, 253)
            else -> Color.rgb(54, 76, 108)
        }
        fun tint(alpha: Int) = (base and 0xffffff) or (alpha shl 24)
        fun origin(offset: Float, step: Float) = offset - floor(offset / step) * step
        n = 0
        paint.strokeWidth = (.72f * density).coerceAtLeast(1f)
        paint.strokeCap = Paint.Cap.BUTT
        val light = tint(if (isBlueprint) 42 else 27)
        val strong = tint(if (isBlueprint) 78 else 48)
        when (pattern) {
            "ruled" -> {
                val step = paperStep(32, z, 18 * density)
                val first = origin(y, step)
                for (i in 0..ceil(height / step).toInt()) {
                    point(0f, first + i * step)
                    point(width, first + i * step)
                }
                drawLines(nc, strong)
            }
            "grid" -> {
                val step = paperStep(24, z, 12 * density)
                val left = origin(x, 4 * step)
                val top = origin(y, 4 * step)
                for (major in 0..1) {
                    for (i in -3..ceil(width / step).toInt()) if ((i % 4 == 0) == (major == 1)) {
                        point(left + i * step, 0f)
                        point(left + i * step, height)
                    }
                    for (i in -3..ceil(height / step).toInt()) if ((i % 4 == 0) == (major == 1)) {
                        point(0f, top + i * step)
                        point(width, top + i * step)
                    }
                    drawLines(nc, if (major == 1) strong else light)
                }
            }
            "isometric" -> {
                val step = paperStep(34, z, 20 * density)
                val slope = 1f / sqrt(3f)
                val dy = 2 * step * slope
                val left = origin(x, 2 * step)
                for (i in -1..ceil(width / step).toInt()) {
                    point(left + i * step, 0f)
                    point(left + i * step, height)
                }
                val rise = width * slope
                val top = origin(y, dy)
                val positive = origin(top - left * slope, dy)
                val negative = origin(top + left * slope, dy)
                val rows = ceil(height / dy).toInt()
                val extra = ceil(rise / dy).toInt()
                for (i in -extra - 1..rows) {
                    val start = positive + i * dy
                    point(0f, start)
                    point(width, start + rise)
                    val other = negative + (i + extra) * dy
                    point(0f, other)
                    point(width, other - rise)
                }
                drawLines(nc, if (isBlueprint) strong else tint(37))
            }
            else -> {
                val step = paperStep(24, z, 12 * density)
                val left = origin(x + 12 * z, step) - step
                val top = origin(y + 12 * z, step) - step
                val columns = ceil(width / step).toInt() + 1
                for (j in 0..ceil(height / step).toInt() + 1) {
                    val cy = top + j * step
                    for (i in 0..columns) point(left + i * step, cy)
                }
                paint.strokeCap = Paint.Cap.ROUND
                paint.strokeWidth = (2f * density).coerceAtLeast(1.8f)
                paint.color = tint(if (isBlueprint) 80 else 45)
                nc.drawPoints(vertices, 0, n, paint)
            }
        }
    }
}
