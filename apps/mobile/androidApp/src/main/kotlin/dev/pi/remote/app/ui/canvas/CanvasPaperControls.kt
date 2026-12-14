package dev.pi.remote.app.ui.canvas

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.protocol.CanvasBoardBg

@Composable
internal fun PaperOptions(background: CanvasBoardBg, onChange: (CanvasBoardBg) -> Unit) {
    val tone = background.tone ?: "default"
    val pattern = background.pattern ?: "dots"
    Text(stringResource(R.string.canvas_paper), style = Pi.t.secondary, color = Pi.c.fg2)
    Samples(listOf(
        "dots" to R.string.canvas_pattern_dots, "grid" to R.string.canvas_pattern_grid,
        "ruled" to R.string.canvas_pattern_ruled, "isometric" to R.string.canvas_pattern_isometric,
        "blank" to R.string.canvas_pattern_blank,
    ), pattern, { background.copy(pattern = it) }, onChange)
    Text(stringResource(R.string.canvas_paper_tone), style = Pi.t.secondary, color = Pi.c.fg2)
    Samples(listOf(
        "default" to R.string.canvas_paper_auto, "paper" to R.string.canvas_paper_cream,
        "slate" to R.string.canvas_paper_slate, "blueprint" to R.string.canvas_paper_blueprint,
    ), tone, { background.copy(tone = it) }, onChange)
}

@Composable
private fun Samples(
    options: List<Pair<String, Int>>, selected: String,
    sample: (String) -> CanvasBoardBg, onChange: (CanvasBoardBg) -> Unit,
) {
    val dark = Pi.c.dark
    val scale = LocalDensity.current.fontScale
    val shape = RoundedCornerShape(10.dp)
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val available = (maxWidth - 8.dp * (options.size - 1)) / options.size
        val width = maxOf(available, 58.dp * scale.coerceIn(1f, 1.6f))
        Row(Modifier.horizontalScroll(rememberScrollState()).selectableGroup(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for ((value, label) in options) {
                val active = selected == value
                val paper = sample(value)
                val renderer = remember { BoardPaper() }
                val color = if (active) Pi.c.blue else Pi.c.fg2
                Column(Modifier.width(width).clip(shape).selectable(active, role = Role.RadioButton) {
                    if (!active) onChange(paper)
                }, horizontalAlignment = Alignment.CenterHorizontally) {
                    Canvas(Modifier.fillMaxWidth().height(40.dp).clip(shape)
                        .background(Color(paperColor(paper.tone, dark)))
                        .border(if (active) 2.dp else 1.dp, if (active) color else Pi.c.line, shape)) {
                        renderer.draw(drawContext.canvas.nativeCanvas, size.width, size.height, density,
                            CanvasViewport(0f, 0f, density * .62f), paper.pattern ?: "dots",
                            darkPaper(paper.tone, dark), paper.tone == "blueprint")
                    }
                    Text(stringResource(label), Modifier.padding(vertical = 5.dp), style = Pi.t.meta,
                        color = color, textAlign = TextAlign.Center)
                }
            }
        }
    }
}

/** The centre is part of the writing surface. Only the strip just above the dock is interactive. */
@Composable
internal fun FirstStrokeHint(penOnly: Boolean, undo: Boolean, modifier: Modifier = Modifier) {
    val accent = Pi.c.blue
    val ink = Pi.c.fg2
    Column(modifier.padding(horizontal = 24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Canvas(Modifier.size(110.dp, 56.dp)) {
            scale(size.width / 110f, size.width / 110f, pivot = Offset.Zero) {
                val gesture = Path().apply {
                    moveTo(5f, 42f)
                    cubicTo(22f, 41f, 56f, 7f, 45f, 6f)
                    cubicTo(33f, 4f, 15f, 57f, 34f, 46f)
                    cubicTo(42f, 41f, 55f, 18f, 58f, 20f)
                    cubicTo(61f, 22f, 50f, 39f, 56f, 37f)
                    cubicTo(75f, 21f, 65f, 41f, 80f, 33f)
                    quadraticTo(89f, 28f, 100f, 29f)
                }
                drawPath(gesture, accent, style = Stroke(2.5f, cap = StrokeCap.Round))
                drawCircle(accent, 4.3f, Offset(101f, 29f))
                drawCircle(accent.copy(alpha = .12f), 9f, Offset(101f, 29f))
            }
        }
        Spacer(Modifier.height(12.dp))
        Text(stringResource(if (penOnly) R.string.canvas_start_pen else R.string.canvas_start_draw),
            style = Pi.t.title, color = Pi.c.fg, textAlign = TextAlign.Center)
        Spacer(Modifier.height(5.dp))
        Text(stringResource(when {
            penOnly -> R.string.canvas_start_move
            undo -> R.string.canvas_start_undo
            else -> R.string.canvas_start_pan
        }), style = Pi.t.secondary, color = ink, textAlign = TextAlign.Center)
    }
}

@Composable
internal fun CanvasQuickAdd(
    ready: Boolean, note: () -> Unit, camera: () -> Unit, photo: () -> Unit,
    pdf: () -> Unit, modifier: Modifier = Modifier,
) {
    val shape = RoundedCornerShape(15.dp)
    Row(modifier.widthIn(max = 324.dp).clip(shape).background(Pi.c.bg.copy(alpha = .97f)).border(1.dp, Pi.c.line, shape),
        horizontalArrangement = Arrangement.Center) {
        @Composable
        fun Action(icon: ImageVector, title: Int, onClick: () -> Unit) {
            Column(Modifier.weight(1f, fill = false).widthIn(min = 64.dp).heightIn(min = 60.dp)
                .clip(shape).clickable(role = Role.Button, onClick = onClick).padding(horizontal = 5.dp, vertical = 5.dp),
                horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                PiIcon(icon, Pi.c.fg2, 19.dp)
                Spacer(Modifier.height(5.dp))
                Text(stringResource(title), style = Pi.t.meta, color = Pi.c.fg, textAlign = TextAlign.Center)
            }
        }
        Action(PiIcons.Note, R.string.canvas_start_note, note)
        if (ready) {
            Action(PiIcons.Camera, R.string.canvas_start_camera, camera)
            Action(PiIcons.Image, R.string.canvas_start_photo, photo)
            Action(PiIcons.File, R.string.canvas_new_pdf, pdf)
        }
    }
}
