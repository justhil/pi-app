package dev.pi.remote.app.ui.hosts

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.unit.dp
import dev.pi.remote.app.theme.Pi

@Composable
internal fun PiMark() {
    val c = Pi.c
    Box(Modifier.size(30.dp).background(c.fg, RoundedCornerShape(9.dp)), contentAlignment = Alignment.Center) {
        Canvas(Modifier.size(20.dp)) {
            val step = size.width / 20f
            val symbol = Path().apply {
                moveTo(2f, 4f)
                lineTo(18f, 4f)
                moveTo(6.4f, 4f)
                lineTo(6.4f, 16f)
                moveTo(13.5f, 4f)
                lineTo(13.5f, 14.5f)
                quadraticTo(13.5f, 16f, 15.4f, 16f)
            }
            scale(step, step, pivot = Offset.Zero) {
                drawPath(symbol, c.bg, style = Stroke(2.25f, cap = StrokeCap.Round))
            }
        }
    }
}

/** The same two connected objects on a desktop canvas and a phone. All dimensions are artwork coordinates. */
@Composable
internal fun PairingArt(modifier: Modifier = Modifier) {
    val c = Pi.c
    Canvas(modifier.aspectRatio(320f / 186f)) {
        val edge = if (c.dark) Color(0xFFABBDD6) else Color(0xFF33435B)
        val quiet = if (c.dark) Color(0xFF53617A) else Color(0xFFC9D5E5)
        val selected = if (c.dark) Color(0xFF263F63) else Color(0xFFE4EEFE)
        val ink = c.blue
        fun line(x: Float, y: Float, x2: Float, y2: Float, color: Color, width: Float = 1.6f) =
            drawLine(color, Offset(x, y), Offset(x2, y2), strokeWidth = width, cap = StrokeCap.Round)
        fun panel(x: Float, y: Float, w: Float, h: Float, r: Float, bg: Color, border: Color, stroke: Float = 1.5f) {
            drawRoundRect(bg, Offset(x, y), Size(w, h), CornerRadius(r))
            drawRoundRect(border, Offset(x, y), Size(w, h), CornerRadius(r), style = Stroke(stroke))
        }
        fun check(x: Float, y: Float, factor: Float) {
            val p = Path().apply {
                moveTo(x - 4f * factor, y)
                lineTo(x - factor, y + 3f * factor)
                lineTo(x + 5f * factor, y - 3f * factor)
            }
            drawPath(p, c.bg, style = Stroke(2f * factor, cap = StrokeCap.Round, join = StrokeJoin.Round))
        }
        fun diagram(x: Float, y: Float, unit: Float) {
            val right = x + unit * 69f
            val bottom = y + unit * 36f
            val connector = Path().apply {
                moveTo(x + 35f * unit, y + 12f * unit)
                cubicTo(x + 82f * unit, y + 12f * unit, x + 28f * unit, bottom + 10f * unit, right, bottom + 10f * unit)
            }
            drawPath(connector, ink, style = Stroke(1.6f))
            panel(x, y, unit * 38f, unit * 24f, 4f * unit, selected, ink, 1.4f)
            panel(right, bottom, unit * 34f, unit * 20f, 4f * unit, c.bg, edge, 1.4f)
            line(x + 8f * unit, y + 9f * unit, x + 29f * unit, y + 9f * unit, ink, 2.4f * unit)
            line(x + 8f * unit, y + 15f * unit, x + 21f * unit, y + 15f * unit, ink, 1.7f * unit)
            drawCircle(ink, 2.5f * unit, Offset(x + unit * 38f, y + 12f * unit))
            drawCircle(ink, 2.5f * unit, Offset(right, bottom + 10f * unit))
        }
        val factor = size.width / 320f
        scale(factor, factor, pivot = Offset.Zero) {
            for (i in 0..24) for (j in 0..12) {
                if ((i - 12) * (i - 12) * .29 + (j - 6) * (j - 6) < 48) {
                    drawCircle(quiet, .78f, Offset(16f + 12f * i, 18f + 12f * j))
                }
            }
            panel(35f, 28f, 196f, 119f, 9f, c.surface, edge, 2f)
            panel(42f, 35f, 182f, 105f, 4f, c.bg, quiet, 1f)
            line(42f, 48f, 224f, 48f, quiet, 1f)
            repeat(3) { drawCircle(if (it == 0) ink else quiet, 1.8f, Offset(50f + 6f * it, 41.5f)) }
            drawRect(c.surface, Offset(43f, 49f), Size(43f, 90f))
            line(86f, 49f, 86f, 139f, quiet, 1f)
            repeat(5) {
                val y = 60f + 12f * it
                if (it == 1) drawRoundRect(selected, Offset(47f, y - 5f), Size(35f, 10f), CornerRadius(3f))
                line(52f, y, 76f - (it % 3) * 4f, y, if (it == 1) ink else quiet, 2f)
            }
            diagram(102f, 64f, 1f)
            panel(18f, 146f, 230f, 8f, 4f, c.surface, edge)
            line(113f, 149f, 151f, 149f, quiet, 2f)

            panel(209f, 56f, 73f, 119f, 13f, c.bg, edge, 2.5f)
            line(237f, 63f, 254f, 63f, edge, 2.8f)
            line(219f, 79f, 248f, 79f, edge, 3f)
            line(219f, 85f, 238f, 85f, quiet, 2f)
            diagram(219f, 101f, .51f)
            panel(216f, 144f, 59f, 14f, 5f, c.surface, quiet, .8f)
            line(222f, 151f, 246f, 151f, quiet, 2f)
            drawCircle(ink, 4f, Offset(267f, 151f))
            line(236f, 168f, 255f, 168f, edge, 1.8f)

            drawCircle(c.bg, 15f, Offset(263f, 29f))
            drawCircle(ink, 12f, Offset(263f, 29f))
            check(263f, 29f, 1.25f)
            repeat(3) { drawCircle(ink, 1.3f, Offset(239f + 5f * it, 29f)) }
            repeat(2) { drawCircle(ink, 1.3f, Offset(263f, 46f + 5f * it)) }
        }
    }
}
