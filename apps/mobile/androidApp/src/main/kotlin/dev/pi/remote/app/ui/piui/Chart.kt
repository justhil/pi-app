package dev.pi.remote.app.ui.piui

import android.icu.text.CompactDecimalFormat
import android.icu.text.NumberFormat
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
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
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.BlockCard
import dev.pi.remote.text.ChartMath
import kotlinx.serialization.json.JsonObject
import java.util.Locale
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

/*
 * pi-ui `chart`, ported from the desktop's ui-blocks/components/chart.tsx: same scales
 * (ChartMath = chart-math.ts), series typing, bar/line/area/scatter geometry, dual axis, stacking,
 * horizontal bars, pie/donut with a value legend, legend toggles and the 8-colour palette. Desktop
 * pixels are used as dp; hover becomes tap or horizontal drag.
 */

private val LIGHT = listOf(0xFF5B6FD8, 0xFF14A085, 0xFFEC8A3A, 0xFFD8547B, 0xFF8A6BD4, 0xFF2F9DD6, 0xFFB3981F, 0xFF6C7A90, 0xFF408753, 0xFFB15132, 0xFFA352BA, 0xFF267C95)
private val DARK = listOf(0xFF8B9CF4, 0xFF3CC9A7, 0xFFF3A35F, 0xFFEE7B9B, 0xFFAB93EE, 0xFF5CBCEC, 0xFFD6BD4F, 0xFF98A6BB, 0xFF93D277, 0xFFFC856A, 0xFFDE91EB, 0xFF70DDE8)

/** Desktop `--uib-c1…8` plus distinct colours through the 12th series. */
@Composable
fun uibColor(i: Int): Color = Color((if (Pi.c.dark) DARK else LIGHT)[((i % LIGHT.size) + LIGHT.size) % LIGHT.size])

private val compact: CompactDecimalFormat by lazy {
    CompactDecimalFormat.getInstance(Locale.getDefault(), CompactDecimalFormat.CompactStyle.SHORT).apply { maximumFractionDigits = 1 }
}
private val full: NumberFormat by lazy { NumberFormat.getInstance(Locale.getDefault()).apply { maximumFractionDigits = 2 } }

/** Desktop `formatCompact`: compact notation from 100k, otherwise grouped with ≤2 decimals. */
fun formatCompact(v: Double): String = if (abs(v) >= 100_000) compact.format(v) else full.format(v)

/** Desktop `formatFull`: `12.5 ms`, but `12.5%`. */
fun formatFull(v: Double, unit: String?): String {
    val t = full.format(v)
    return when {
        unit.isNullOrEmpty() -> t
        unit == "%" -> "$t%"
        else -> "$t $unit"
    }
}

private const val CHAR_W = 6.4f

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ChartBlock(props: JsonObject) {
    val report = remember(props) { ReportChart(props) }
    val type = report.kind
    val series = report.series
    if (props.arr("x").size > 500 || props.arr("series").size > 12 ||
        props.objs("series").any { it.arr("data").size > 500 }) {
        Fallback(stringResource(R.string.report_limit), props.toString())
        return
    }
    if (series.isEmpty() || report.length == 0) {
        Fallback(stringResource(R.string.piui_invalid), props.toString())
        return
    }
    var hidden by rememberSaveable(props) { mutableStateOf(0) }
    val visible = remember(report, hidden) { report.visible(hidden) }
    val pie = type == "pie" || type == "donut"
    val stages = type == "funnel" || type == "radial"
    BlockCard {
        Column {
            ReportGrid(remember(report) { report.table() },
                props.str("title") ?: stringResource(R.string.piui_chart), fromChart = true)
            if (!pie && !stages && (series.size > 1 || !series.first().unit.isNullOrBlank())) {
                FlowRow(Modifier.fillMaxWidth().padding(horizontal = 6.dp), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                    series.forEach { s ->
                        val on = s in visible
                        val toggle = if (series.size == 1) Modifier else Modifier.toggleable(
                            value = on, enabled = !on || visible.size > 1, role = Role.Checkbox,
                        ) { hidden = report.toggle(hidden, s.index) }
                        Row(
                            Modifier.heightIn(min = if (series.size == 1) 32.dp else 48.dp)
                                .clip(RoundedCornerShape(8.dp)).then(toggle).padding(horizontal = 7.dp).alpha(if (on) 1f else 0.55f),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Box(Modifier.size(8.dp).clip(RoundedCornerShape(2.dp)).background(if (on) uibColor(s.index) else Pi.c.fg3))
                            Spacer(Modifier.width(6.dp))
                            val name = if (series.any { it.right } && series.any { !it.right }) {
                                if (s.right) "${s.label()} →" else "← ${s.label()}"
                            } else s.label()
                            Text(name, style = Pi.t.meta, color = Pi.c.fg, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }
            val desc = stringResource(R.string.report_chart_summary, visible.size, report.length)
            Box(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = 6.dp, bottom = 12.dp)
                .semantics { contentDescription = desc }) {
                when {
                    pie -> PieChart(type == "donut", report.x, series, report.unit)
                    stages -> StagesChart(report, type == "radial")
                    type == "radar" -> RadarChart(report, visible)
                    type == "horizontal-bar" -> HorizontalBars(report.x, visible, report.stacked)
                    type == "scatter" || type == "bar" || type == "area" || type == "line" -> CartesianChart(type, report.x, visible, report.stacked,
                        (props.num("height") ?: 220.0).roundToInt().coerceIn(160, 420))
                    else -> Text(stringResource(R.string.piui_unsupported, type), style = Pi.t.secondary, color = Pi.c.fg2)
                }
            }
        }
    }
}

internal fun DrawScope.text(
    tm: TextMeasurer, s: String, x: Float, y: Float, style: TextStyle, align: TextAlign = TextAlign.Start,
    limit: Float = size.width,
) {
    val layout = tm.measure(s.take(160), style, overflow = TextOverflow.Ellipsis, maxLines = 1, softWrap = false,
        constraints = Constraints(maxWidth = limit.toInt().coerceIn(1, 8192)))
    val dx = when (align) {
        TextAlign.Center -> -layout.size.width / 2f
        TextAlign.End -> -layout.size.width.toFloat()
        else -> 0f
    }
    drawText(layout, topLeft = Offset((x + dx).coerceIn(0f, (size.width - layout.size.width).coerceAtLeast(0f)),
        (y - layout.size.height / 2f).coerceIn(0f, (size.height - layout.size.height).coerceAtLeast(0f))))
}

private val gridDash = PathEffect.dashPathEffect(floatArrayOf(2f * 2.6f, 3f * 2.6f))

/** A stable readout below the plot keeps values visible under a finger, even with large fonts. */
@Composable
internal fun ChartReadout(label: String, row: Int, visible: List<ChartSeries>) {
    Row(Modifier.fillMaxWidth().heightIn(min = 40.dp).horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(14.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(label, style = Pi.t.meta, color = Pi.c.fg2, maxLines = 1, overflow = TextOverflow.Ellipsis,
            modifier = Modifier.widthIn(max = 156.dp))
        visible.forEach { series ->
            val value = series.value(row).ifEmpty { "–" }
            val color = uibColor(series.index)
            Row(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.semantics { contentDescription = "${series.name} $value" }) {
                Box(Modifier.size(7.dp).clip(CircleShape).background(color))
                Text(value, style = Pi.t.secondary, color = Pi.c.fg, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.widthIn(max = 210.dp))
            }
        }
    }
}

@Composable
private fun CartesianChart(chartType: String, x: List<String>, visible: List<ChartSeries>, stacked: Boolean, heightDp: Int) {
    val tm = rememberTextMeasurer()
    val c = Pi.c
    val font = LocalDensity.current.fontScale.coerceIn(1f, 2f)
    val axis = TextStyle(fontSize = 10.5.sp, color = c.fg2)
    val colors = (0 until 12).map { uibColor(it) }
    val count = max(1, max(x.size, visible.maxOf { it.data.size }))
    val labels = remember(count, x) { List(count) { x.getOrNull(it) ?: "${it + 1}" } }
    val layout = remember(visible, chartType, stacked) { SeriesLayout(chartType, visible, stacked) }
    val scatter = chartType == "scatter"
    var selected by rememberSaveable(visible, x) { mutableStateOf<Int?>(null) }
    val hover = selected?.takeIf { it in labels.indices }
    val hasBars = layout.bars.isNotEmpty()
    Column(Modifier.fillMaxWidth()) {
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val width = maxWidth.value
            val geometry = remember(layout, width, heightDp, labels, font) {
                val ticks = max(2, (heightDp / (46f * font)).roundToInt())
                val right = layout.scale(true, ticks)
                val left = layout.scale(false, ticks) ?: right ?: ChartMath.niceScale(0.0, 1.0)
                val secondary = right?.takeUnless { it === left }
                fun tickW(t: List<Double>) = (t.maxOf { formatCompact(it).length } * CHAR_W * font + 10)
                    .coerceIn(25f, max(25f, width * .29f))
                val ml = tickW(left.ticks)
                val mr = secondary?.let { tickW(it.ticks) } ?: 10f
                val plotW = max(1f, width - ml - mr)
                val top = 11f * font
                val bottom = max(top + 1f, heightDp - 24f * font)
                val yLeft = ChartMath.linear(left.min, left.max, bottom.toDouble(), top.toDouble())
                val yRight = secondary?.let { ChartMath.linear(it.min, it.max, bottom.toDouble(), top.toDouble()) } ?: yLeft
                val scatterX = if (scatter) labels.mapIndexed { i, label ->
                    label.toDoubleOrNull()?.takeIf { it.isFinite() } ?: i.toDouble()
                } else emptyList()
                val xs = if (scatter) ChartMath.niceScale(scatterX.min(), scatterX.max(), max(2, (plotW / (80 * font)).toInt())) else null
                val sx = xs?.let { ChartMath.linear(it.min, it.max, ml.toDouble(), (ml + plotW).toDouble()) }
                val band = plotW / count
                val step = ChartMath.labelStep(labels, plotW.toDouble(), CHAR_W * font.toDouble())
                object {
                    val l = left
                    val r = secondary
                    val scatterScale = xs
                    val labelStep = step
                    val start = ml
                    val end = ml + plotW
                    val bandWidth = band
                    val y0 = top
                    val y1 = bottom
                    fun scatterPos(v: Double) = sx?.invoke(v)?.toFloat() ?: 0f
                    fun x(i: Int) = when {
                        scatter -> scatterPos(scatterX[i])
                        hasBars || count == 1 -> ml + band * (i + .5f)
                        else -> ml + 6 + (plotW - 12) * i / (count - 1)
                    }
                    fun y(right: Boolean, v: Double) = (if (right) yRight else yLeft)(v).toFloat()
                    fun nearest(px: Float, py: Float): Int {
                        if (!scatter) {
                            val idx = if (hasBars || count == 1) ((px - ml) / band).toInt()
                            else ((px - ml - 6) / max(1f, plotW - 12) * (count - 1)).roundToInt()
                            return idx.coerceIn(0, count - 1)
                        }
                        var best = Float.POSITIVE_INFINITY
                        var index = 0
                        for (s in visible) for (i in s.data.indices) {
                            val v = s.data[i] ?: continue
                            val dx = px - x(i)
                            val dy = py - y(s.right, v)
                            val d = dx * dx + dy * dy
                            if (d < best) { best = d; index = i }
                        }
                        return index
                    }
                }
            }
            Canvas(Modifier.fillMaxWidth().height(heightDp.dp)
                .pointerInput(geometry) {
                    detectTapGestures { p ->
                        selected = geometry.nearest(p.x / density, p.y / density).takeUnless { it == selected }
                    }
                }
                .pointerInput(geometry) {
                    detectHorizontalDragGestures { change, _ ->
                        selected = geometry.nearest(change.position.x / density, change.position.y / density)
                        change.consume()
                    }
                }) {
                val u = density
                val g = geometry
                val ml = g.start * u
                val end = g.end * u
                fun px(i: Int) = g.x(i) * u
                fun py(series: ChartSeries, v: Double) = g.y(series.right, v) * u
                for (tick in g.l.ticks) {
                    val y = g.y(false, tick) * u
                    drawLine(c.line, Offset(ml, y), Offset(end, y), 1f, pathEffect = gridDash)
                    text(tm, formatCompact(tick), ml - 5 * u, y, axis, TextAlign.End, ml - 4 * u)
                }
                g.r?.ticks?.forEach { tick ->
                    text(tm, formatCompact(tick), end + 5 * u, g.y(true, tick) * u, axis, limit = size.width - end - 4 * u)
                }
                if (g.l.min < 0 && g.l.max > 0) {
                    val y = g.y(false, 0.0) * u
                    drawLine(c.fg2.copy(alpha = .45f), Offset(ml, y), Offset(end, y), 1f)
                }
                val labelY = size.height - 10 * u * font
                if (scatter) {
                    g.scatterScale?.ticks?.forEach {
                        text(tm, formatCompact(it), g.scatterPos(it) * u, labelY, axis, TextAlign.Center)
                    }
                } else {
                    val maxLabel = max(32 * u, g.labelStep * g.bandWidth * u - 3 * u)
                    for (i in 0 until count step g.labelStep) {
                        text(tm, labels[i], px(i), labelY, axis, TextAlign.Center, maxLabel)
                    }
                }
                val groupW = g.bandWidth * .72f * u
                val barW = min(36 * u, groupW / max(1, layout.barGroups.size))
                layout.barGroups.forEachIndexed { group, bars ->
                    for (s in bars) for (i in s.data.indices) {
                        val (a, b) = layout.span(s, i) ?: continue
                        if (a == b) continue
                        val y0 = py(s, a)
                        val y1 = py(s, b)
                        val bx = px(i) - barW * layout.barGroups.size / 2 + group * barW
                        drawRoundRect(colors[s.index].copy(alpha = if (hover != null && hover != i) .44f else 1f),
                            Offset(bx + min(.5f * u, barW * .05f), min(y0, y1)),
                            Size(max(.5f, barW - min(u, barW * .1f)), max(1f, abs(y1 - y0))),
                            CornerRadius(if (stacked) 0f else min(3 * u, barW / 4)))
                    }
                }
                (layout.areas + layout.lines).forEach { s ->
                    val color = colors[s.index]
                    val area = s in layout.areas
                    val line = Path()
                    var open = false
                    var start = 0
                    for (i in 0..s.data.size) {
                        val span = layout.span(s, i)
                        if (span == null) {
                            if (open && area && i - start > 1) {
                                val fill = Path().apply {
                                    moveTo(px(start), py(s, layout.span(s, start)!!.second))
                                    for (j in start + 1 until i) lineTo(px(j), py(s, layout.span(s, j)!!.second))
                                    for (j in i - 1 downTo start) lineTo(px(j), py(s, layout.span(s, j)!!.first))
                                    close()
                                }
                                drawPath(fill, color.copy(alpha = .14f))
                            }
                            open = false
                            continue
                        }
                        val point = Offset(px(i), py(s, span.second))
                        if (open) line.lineTo(point.x, point.y) else { line.moveTo(point.x, point.y); start = i }
                        open = true
                        if (scatter || count <= 24 || (!area && s.data.getOrNull(i - 1) == null && s.data.getOrNull(i + 1) == null)) {
                            drawCircle(color, (if (scatter) 3.5f else 2.5f) * u, point)
                        }
                    }
                    if (!scatter) {
                        if (hasBars) drawPath(line, c.card.copy(alpha = .56f),
                            style = Stroke(4 * u, cap = StrokeCap.Round, join = StrokeJoin.Round))
                        drawPath(line, color, style = Stroke(2 * u, cap = StrokeCap.Round, join = StrokeJoin.Round))
                    }
                }
                if (hover != null) {
                    val hx = px(hover)
                    drawLine(c.fg2.copy(alpha = .6f), Offset(hx, g.y0 * u), Offset(hx, g.y1 * u), u, pathEffect = gridDash)
                    (layout.lines + layout.areas).forEach { s ->
                        val value = layout.span(s, hover)?.second ?: return@forEach
                        val p = Offset(hx, py(s, value))
                        drawCircle(colors[s.index], 4 * u, p)
                        drawCircle(c.bg, 4 * u, p, style = Stroke(2 * u))
                    }
                }
            }
        }
        val focus = hover ?: labels.lastIndex
        ChartReadout(labels[focus], focus, visible)
    }
}

// ── horizontal bars ──

@Composable
private fun HorizontalBars(x: List<String>, visible: List<ChartSeries>, stacked: Boolean) {
    val count = max(1, max(x.size, visible.maxOf { it.data.size }))
    val perPage = (360 / (if (stacked) 36 else max(36, visible.size * 11 + 12))).coerceIn(2, 10)
    val labels = remember(x, count) { List(count) { x.getOrNull(it) ?: "${it + 1}" } }
    var page by rememberSaveable(visible, x) { mutableStateOf(0) }
    val first = (page.coerceIn(0, (count - 1) / perPage)) * perPage
    val last = minOf(count, first + perPage)
    Column {
        HorizontalBarChart(labels.subList(first, last), remember(visible, first, last) {
            visible.map { it.copy(data = it.data.drop(first).take(perPage)) }
        }, stacked, remember(visible, stacked) { ChartMath.seriesExtent(visible.map { it.data }, stacked, true) })
        ChartPager(first, last, count) { page = first / perPage + it }
    }
}

@Composable
internal fun ChartPager(first: Int, end: Int, total: Int, move: (Int) -> Unit) {
    if (first == 0 && end == total) return
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(R.string.report_range, first + 1, end, total), style = Pi.t.meta,
            color = Pi.c.fg2, modifier = Modifier.weight(1f))
        IconAction(PiIcons.ChevronLeft, stringResource(R.string.detail_prev), { move(-1) }, enabled = first > 0)
        IconAction(PiIcons.ChevronRight, stringResource(R.string.detail_next), { move(1) }, enabled = end < total)
    }
}

@Composable
private fun HorizontalBarChart(x: List<String>, visible: List<ChartSeries>, stacked: Boolean, extent: Pair<Double, Double>) {
    val tm = rememberTextMeasurer()
    val c = Pi.c
    val axis = TextStyle(fontSize = 10.5.sp, color = c.fg2)
    val strong = TextStyle(fontSize = 11.5.sp, color = c.fg)
    val colors = (0 until 12).map { uibColor(it) }
    var selected by rememberSaveable(visible, x) { mutableStateOf<Int?>(null) }
    val hover = selected?.takeIf { it in x.indices }
    val count = x.size
    val labels = x
    val rowH = if (visible.size > 1 && !stacked) max(36, visible.size * 11 + 12) else 36
    val mTop = 4
    val mBottom = 24
    val mRight = if (visible.size == 1) 46 else 12
    val heightDp = mTop + count * rowH + mBottom
    val stacks = remember(visible, stacked) { if (stacked) ChartMath.stackSeries(visible.map { it.data }) else null }
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val widthDp = maxWidth.value
        val labelW = (labels.maxOf { it.length } * CHAR_W + 14).coerceIn(38f, max(38f, widthDp * .37f))
        val plotW = max(1f, widthDp - labelW - mRight)
        val (e0, e1) = extent
        val scale = ChartMath.niceScale(e0, e1, max(2, (plotW / 90).roundToInt()))
        val thickness = if (stacked) min(18, rowH - 8).toFloat() else min(16f, (rowH - 8f) / max(1, visible.size))
        Canvas(
            Modifier.fillMaxWidth().height(heightDp.dp).pointerInput(count, rowH) {
                detectTapGestures { p ->
                    val row = ((p.y / density - mTop) / rowH).toInt().coerceIn(0, count - 1)
                    selected = row.takeUnless { it == selected }
                }
            },
        ) {
            val u = density
            val ml = labelW * u
            val sx = ChartMath.linear(scale.min, scale.max, ml.toDouble(), (ml + plotW * u).toDouble())
            for (t in scale.ticks) {
                val tx = sx(t).toFloat()
                drawLine(c.line.copy(alpha = 0.8f), Offset(tx, mTop * u), Offset(tx, size.height - mBottom * u), 1f, pathEffect = gridDash)
                text(tm, formatCompact(t), tx, size.height - 10 * u, axis, TextAlign.Center)
            }
            labels.forEachIndexed { row, label ->
                val cy = (mTop + row * rowH + rowH / 2f) * u
                val dim = hover != null && hover != row
                text(tm, label, ml - 8 * u, cy, strong.copy(color = if (dim) c.fg.copy(alpha = 0.42f) else c.fg),
                    TextAlign.End, ml - 8 * u)
                visible.forEachIndexed { si, s ->
                    val v = s.data.getOrNull(row) ?: return@forEachIndexed
                    val span = stacks?.getOrNull(si)?.getOrNull(row) ?: (0.0 to v)
                    val x0 = min(sx(span.first), sx(span.second)).toFloat()
                    val w = max(1f, abs(sx(span.second) - sx(span.first)).toFloat())
                    val t = thickness * u
                    val y = if (stacked) cy - t / 2 else cy - t * visible.size / 2 + si * t
                    drawRoundRect(colors[s.index].copy(alpha = if (dim) 0.42f else 1f), Offset(x0, y + 0.5f * u), Size(w, max(1f, t - 1 * u)), CornerRadius(min(3 * u, t / 4)))
                    if (visible.size == 1) text(tm, formatCompact(v), x0 + w + 6 * u, cy, axis)
                }
            }
        }
    }
    val active = hover ?: 0
    ChartReadout(labels[active], active, visible)
}

// ── pie / donut ──

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PieChart(donut: Boolean, x: List<String>, series: List<ChartSeries>, unit: String?) {
    val tm = rememberTextMeasurer()
    val c = Pi.c
    val perSeries = series.size > 1 && series.all { it.data.size <= 1 }
    val raw = if (perSeries) series.map { it.name to (it.data.firstOrNull() ?: 0.0) } else series[0].data.mapIndexed { i, v -> (x.getOrNull(i) ?: "${i + 1}") to (v ?: 0.0) }
    val slices = raw.mapIndexed { i, (l, v) -> Triple(l, v, uibColor(i)) }.filter { it.second > 0 }
    if (slices.isEmpty()) {
        Text(stringResource(R.string.report_empty), style = Pi.t.secondary, color = c.fg2)
        return
    }
    var selected by rememberSaveable(series, x) { mutableStateOf<Int?>(null) }
    val hover = selected?.takeIf { it in slices.indices }
    var page by rememberSaveable(series, x) { mutableStateOf(0) }
    val first = page.coerceIn(0, slices.lastIndex / 6) * 6
    val end = minOf(first + 6, slices.size)
    val total = slices.sumOf { it.second }.takeIf { it > 0 } ?: 1.0
    val totalLabel = stringResource(R.string.piui_total)
    val bigStyle = TextStyle(fontSize = 18.sp, fontWeight = FontWeight.SemiBold, color = c.fg)
    val axis = TextStyle(fontSize = 10.5.sp, color = c.fg2)
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val sizeDp = (maxWidth.value * 0.42f).coerceIn(140f, 220f)
        val pie = @Composable {
            Canvas(
                Modifier.size(sizeDp.dp).pointerInput(slices) {
                    detectTapGestures { p ->
                        val cx = size.width / 2f
                        val cy = size.height / 2f
                        val r = hypot(p.x - cx, p.y - cy)
                        val outer = size.width / 2f - 6 * density
                        if (r > outer + 6 * density || (donut && r < outer * 0.62f)) { selected = null; return@detectTapGestures }
                        // 0 = 12 o'clock, clockwise, like the desktop's arcPath.
                        val ang = ((atan2((p.x - cx).toDouble(), -(p.y - cy).toDouble()) + 2 * PI) % (2 * PI))
                        var acc = 0.0
                        val hit = slices.indexOfFirst { acc += it.second / total * 2 * PI; ang <= acc }
                        selected = hit.takeIf { it >= 0 && it != selected }
                        if (hit >= 0) page = hit / 6
                    }
                },
            ) {
                val u = density
                val outer = size.width / 2 - 6 * u
                val inner = if (donut) outer * 0.62f else 0f
                val ctr = Offset(size.width / 2, size.height / 2)
                var start = 0.0
                slices.forEachIndexed { i, (_, v, col) ->
                    val sweep = v / total * 2 * PI
                    val mid = start + sweep / 2
                    val shift = if (hover == i) Offset((sin(mid) * 5 * u).toFloat(), (-cos(mid) * 5 * u).toFloat()) else Offset.Zero
                    val dim = hover != null && hover != i
                    val startDeg = (start * 180 / PI).toFloat() - 90f
                    val sweepDeg = (sweep * 180 / PI).toFloat().coerceAtMost(359.99f)
                    val w = outer - inner
                    if (donut) {
                        drawArc(col.copy(alpha = if (dim) 0.42f else 1f), startDeg, sweepDeg, false, ctr + shift - Offset(outer - w / 2, outer - w / 2), Size((outer - w / 2) * 2, (outer - w / 2) * 2), style = Stroke(w))
                    } else {
                        drawArc(col.copy(alpha = if (dim) 0.42f else 1f), startDeg, sweepDeg, true, ctr + shift - Offset(outer, outer), Size(outer * 2, outer * 2))
                    }
                    // Slice separator in the surface colour (desktop: stroke 1.5).
                    rotate((start * 180 / PI).toFloat(), ctr) { drawLine(c.bg, ctr + Offset(0f, -inner), ctr + Offset(0f, -outer - 1), 1.5f * u) }
                    start += sweep
                }
                if (donut) {
                    val h = hover
                    text(tm, formatCompact(if (h != null) slices[h].second else total), ctr.x, ctr.y - 8 * u, bigStyle, TextAlign.Center, inner * 1.8f)
                    text(tm, if (h != null) slices[h].first else totalLabel, ctr.x, ctr.y + 14 * u, axis, TextAlign.Center, inner * 1.7f)
                }
            }
        }
        val legend = @Composable { mod: Modifier ->
            Column(mod, verticalArrangement = Arrangement.spacedBy(1.dp)) {
                for (i in first until end) {
                    val (l, v, col) = slices[i]
                    val dim = hover != null && hover != i
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 48.dp).clip(RoundedCornerShape(6.dp)).clickable { selected = if (selected == i) null else i }.padding(horizontal = 6.dp).alpha(if (dim) 0.42f else 1f),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(Modifier.size(8.dp).clip(CircleShape).background(col))
                        Spacer(Modifier.width(8.dp))
                        Text(l, style = Pi.t.meta.copy(color = Pi.c.fg), maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                        Spacer(Modifier.width(8.dp))
                        Text(formatFull(v, unit), style = Pi.t.meta, color = Pi.c.fg, maxLines = 1,
                            overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 112.dp))
                        Text("${"%.${if (v / total < 0.1) 1 else 0}f".format(v / total * 100)}%", style = Pi.t.meta.copy(color = Pi.c.fg3), textAlign = TextAlign.End, modifier = Modifier.width(44.dp))
                    }
                }
                ChartPager(first, end, slices.size) { selected = null; page = first / 6 + it }
            }
        }
        // Desktop: pie and legend side by side, wrapping below when narrower than pie + 24 + 180.
        if (maxWidth.value >= sizeDp + 24 + 180) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                pie()
                Spacer(Modifier.width(24.dp))
                legend(Modifier.weight(1f))
            }
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { pie() }
                legend(Modifier.fillMaxWidth())
            }
        }
    }
}
