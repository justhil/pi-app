package dev.pi.remote.app.ui.piui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.sin

@Composable
internal fun RadarChart(report: ReportChart, visible: List<ChartSeries>) {
    val labels = remember(report) { List(max(3, report.length)) { report.x.getOrNull(it) ?: "#${it + 1}" } }
    val peak = remember(visible) { visible.maxOf { it.data.filterNotNull().maxOrNull() ?: 0.0 }.takeIf { it > 0 } ?: 1.0 }
    val tm = rememberTextMeasurer()
    val colors = visible.map { uibColor(it.index) }
    val c = Pi.c
    val n = labels.size
    var selected by rememberSaveable(report) { mutableIntStateOf(0) }
    val focus = selected.coerceIn(labels.indices)
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        BoxWithConstraints(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
            val width = minOf(maxWidth, 390.dp)
            Canvas(Modifier.size(width, width * .79f).pointerInput(n) {
                detectTapGestures { point ->
                    val angle = atan2((point.x - size.width * .5f).toDouble(), (size.height * .5f - point.y).toDouble())
                    selected = ((angle / (2 * PI) * n).roundToInt() + n) % n
                }
            }) {
                val r = size.height * .37f
                val axis = TextStyle(fontSize = 11.sp, color = c.fg2)
                fun point(i: Int, radius: Float): Offset {
                    val angle = 2 * PI * i / n
                    return center + Offset(sin(angle).toFloat() * radius, -cos(angle).toFloat() * radius)
                }
                fun polygon(radius: (Int) -> Float) = Path().apply {
                    for (i in labels.indices) {
                        val p = point(i, radius(i))
                        if (i == 0) moveTo(p.x, p.y) else lineTo(p.x, p.y)
                    }
                    close()
                }
                for (ring in 1..4) drawPath(polygon { r * ring / 4 }, c.line, style = Stroke(1.dp.toPx()))
                val step = (n + 9) / 10
                for (i in labels.indices step step) {
                    drawLine(c.line, center, point(i, r), 1.dp.toPx())
                    val p = point(i, r + 16.dp.toPx())
                    text(tm, labels[i], p.x, p.y, axis, TextAlign.Center, size.width * .23f)
                }
                drawLine(c.fg3, center, point(focus, r), 1.dp.toPx())
                visible.forEachIndexed { index, series ->
                    val color = colors[index]
                    fun radius(i: Int) = (((series.data.getOrNull(i) ?: 0.0) / peak).coerceIn(0.0, 1.0) * r).toFloat()
                    val path = polygon(::radius)
                    drawPath(path, color.copy(alpha = .10f))
                    drawPath(path, color, style = Stroke(2.dp.toPx()))
                    if (series.data.getOrNull(focus) != null) {
                        val p = point(focus, radius(focus))
                        drawCircle(c.card, 5.dp.toPx(), p)
                        drawCircle(color, 3.dp.toPx(), p)
                    }
                }
            }
        }
        ChartReadout(labels[focus], focus, visible)
    }
}

private data class Stage(val name: String, val value: Double, val unit: String?)

@Composable
internal fun StagesChart(report: ReportChart, rings: Boolean) {
    val stages = remember(report) {
        if (report.series.size > 1 && report.series.all { it.data.size <= 1 }) {
            report.series.map { Stage(it.name, max(0.0, it.data.firstOrNull() ?: 0.0), it.unit) }
        } else report.series[0].data.mapIndexed { i, value ->
            Stage(report.x.getOrNull(i) ?: "#${i + 1}", max(0.0, value ?: 0.0), report.series[0].unit)
        }
    }
    if (stages.isEmpty()) {
        Text(stringResource(R.string.report_empty), color = Pi.c.fg2, style = Pi.t.secondary)
        return
    }
    val peak = max(if (rings) 100.0 else 1.0, stages.maxOf { it.value })
    var selected by rememberSaveable(report) { mutableIntStateOf(0) }
    val focus = selected.coerceIn(stages.indices)
    val first = focus / 8 * 8
    val end = minOf(first + 8, stages.size)
    val colors = (first until end).map { uibColor(it) }
    val c = Pi.c
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        if (rings) {
            val tm = rememberTextMeasurer()
            Canvas(Modifier.size(174.dp).pointerInput(first, end) {
                detectTapGestures { p ->
                    val r = hypot(p.x - size.width / 2, p.y - size.height / 2)
                    val hit = ((size.width / 2f - r) / (size.width * .31f / (end - first))).toInt()
                    if (hit in colors.indices) selected = first + hit
                }
            }) {
                val step = size.width * .31f / (end - first)
                val stroke = Stroke(minOf(step * .72f, 12.dp.toPx()), cap = StrokeCap.Round)
                for (i in first until end) {
                    val padding = step * (i - first + .5f)
                    val start = Offset(padding, padding)
                    val extent = Size(size.width - 2 * padding, size.height - 2 * padding)
                    drawArc(c.line.copy(alpha = .62f), -90f, 360f, false, start, extent, style = stroke)
                    val sweep = (stages[i].value / peak * 360).toFloat()
                    if (sweep > 0) drawArc(colors[i - first], -90f, sweep, false, start, extent, style = stroke)
                }
                text(tm, formatCompact(stages[focus].value), center.x, center.y, TextStyle(fontSize = 15.sp, color = c.fg),
                    TextAlign.Center, size.width * .36f)
            }
        }
        for (i in first until end) {
            val stage = stages[i]
            val color = colors[i - first]
            Row(Modifier.fillMaxWidth().heightIn(min = 50.dp).clip(RoundedCornerShape(8.dp))
                .background(if (focus == i) c.surface else c.card)
                .clickable(role = Role.Button) { selected = i }.padding(horizontal = 8.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                if (rings) Box(Modifier.size(8.dp).clip(CircleShape).background(color))
                else Canvas(Modifier.size(82.dp, 46.dp)) {
                    val width = (stage.value / peak * size.width / 2).toFloat()
                    val bottom = ((stages.getOrNull(i + 1)?.value ?: stage.value) / peak * size.width / 2).toFloat()
                    drawPath(Path().apply {
                        moveTo(center.x - width, 0f)
                        lineTo(center.x + width, 0f)
                        lineTo(center.x + bottom, size.height)
                        lineTo(center.x - bottom, size.height)
                        close()
                    }, color)
                }
                Text(stage.name, style = Pi.t.secondary, color = c.fg, maxLines = if (i == focus) 4 else 2,
                    overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f).padding(vertical = 6.dp))
                Column(Modifier.widthIn(max = 116.dp), horizontalAlignment = Alignment.End) {
                    Text(formatFull(stage.value, stage.unit), color = c.fg, style = Pi.t.secondary,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (!rings && stages.first().value > 0) {
                        val ratio = stage.value / stages.first().value * 100
                        Text(formatFull(ratio, "%"), color = c.fg2, style = Pi.t.meta)
                    }
                }
            }
        }
        ChartPager(first, end, stages.size) { selected = first + it * 8 }
    }
}
