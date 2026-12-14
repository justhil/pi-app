package dev.pi.remote.app.ui.piui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.ui.BlockCard
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.PiSheet
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.JsonObject

// ── stat-grid ──

@Composable
fun StatGrid(props: JsonObject) {
    val items = props.objs("items")
    if (items.size !in 1..24) return Fallback(stringResource(R.string.piui_invalid), props.toString())
    val periods = props.arr("periods")
    BlockCard {
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val capacity = (maxWidth.value / (142f * LocalDensity.current.fontScale.coerceAtLeast(1f))).toInt()
            val columns = capacity.coerceIn(1, minOf(4, items.size))
            Column(Modifier.fillMaxWidth()) {
                props.str("title")?.let { BlockHeader(it) }
                items.chunked(columns).forEachIndexed { row, cells ->
                    if (row > 0) Hairline()
                    Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
                        cells.forEachIndexed { i, item ->
                            if (i > 0) Box(Modifier.width(1.dp).fillMaxHeight().background(Pi.c.line))
                            StatCell(item, JsonArray(periods), Modifier.weight(1f))
                        }
                    }
                }
            }
        }
    }
}

internal data class StatDelta(val direction: String, val tone: String, val text: String) {
    companion object {
        fun read(item: JsonObject): StatDelta {
            val raw = item["delta"].display().trim()
            // Older reports used trend as sentiment. Keep explicit +/- signs authoritative.
            val direction = when (raw.firstOrNull()) {
                '-', '−', '↓', '▼' -> "down"
                '+', '↑', '▲' -> "up"
                else -> item.str("trend") ?: "flat"
            }
            val tone = item.str("tone") ?: when (item.str("trend") ?: direction) {
                "up" -> "positive"
                "down" -> "negative"
                else -> "neutral"
            }
            val arrow = when (direction) { "up" -> "↑"; "down" -> "↓"; else -> "→" }
            val value = raw.trimStart(' ', '+', '-', '−', '↑', '↓', '▲', '▼')
            return StatDelta(direction, tone, if (value.isBlank()) "" else "$arrow $value")
        }
    }
}

@Composable
private fun StatCell(item: JsonObject, periods: JsonArray, modifier: Modifier) {
    val label = item.str("label").orEmpty()
    val delta = StatDelta.read(item)
    val color = when (delta.tone) {
        "positive" -> Pi.c.ok
        "negative" -> Pi.c.bad
        else -> Pi.c.fg2
    }
    val values = item.arr("history")
    val history = remember(values) { values.mapNotNull { it.asNumber() } }
    var show by rememberSaveable(item) { mutableStateOf(false) }
    val open = if (history.size < 2) Modifier else Modifier.clickable(role = Role.Button,
        onClickLabel = stringResource(R.string.report_history)) { show = true }
    Column(modifier.then(open).padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(label, style = Pi.t.meta, color = Pi.c.fg2)
        val unit = item.str("unit").orEmpty()
        val suffix = if (unit.isEmpty() || unit == "%") unit else " $unit"
        Text(item["value"].display() + suffix, style = Pi.t.title.copy(fontSize = Pi.t.title.fontSize * 1.2f), color = Pi.c.fg)
        if (delta.text.isNotEmpty() || history.size >= 2) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(delta.text, style = Pi.t.meta, color = color, modifier = Modifier.weight(1f))
                if (history.size >= 2) Sparkline(history, color, Modifier.size(width = 48.dp, height = 18.dp))
            }
        }
        item.str("note")?.let { Text(it, style = Pi.t.meta, color = Pi.c.fg2) }
    }
    if (show) PiSheet({ show = false }) {
        val chart = remember(item, periods) {
            JsonObject(mapOf(
                "title" to JsonPrimitive(label), "type" to JsonPrimitive("line"), "x" to periods,
                "unit" to JsonPrimitive(item.str("unit").orEmpty()),
                "series" to JsonArray(listOf(JsonObject(mapOf("name" to JsonPrimitive(label), "data" to JsonArray(values))))),
            ))
        }
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(14.dp)) { ChartBlock(chart) }
    }
}

@Composable
fun Sparkline(values: List<Double>, color: Color, modifier: Modifier) {
    if (values.size < 2) return
    Canvas(modifier) {
        val min = values.min()
        val span = (values.max() - min).takeIf { it > 0 } ?: 1.0
        val path = Path()
        values.forEachIndexed { i, v ->
            val x = i * size.width / (values.size - 1)
            val y = size.height - ((v - min) / span * (size.height - 2) + 1).toFloat()
            if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
        }
        drawPath(path, color, style = Stroke(width = 1.4.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
    }
}
