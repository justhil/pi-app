package dev.pi.remote.app.ui.piui

import java.math.BigDecimal
import dev.pi.remote.text.ChartMath
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneOffset
import kotlin.math.max
import kotlin.math.roundToInt
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject

internal data class ChartSeries(
    val name: String, val data: List<Double?>, val type: String?, val right: Boolean, val index: Int,
    val unit: String?,
) {
    fun kind(chart: String): String = when (chart) {
        "scatter" -> "line"
        "horizontal-bar" -> "bar"
        else -> type ?: if (chart == "area" || chart == "bar") chart else "line"
    }

    fun label() = if (unit.isNullOrBlank() || name.endsWith(unit)) name else "$name · $unit"

    fun value(row: Int): String {
        val number = data.getOrNull(row) ?: return ""
        val text = number.toString().removeSuffix(".0")
        return when {
            unit.isNullOrBlank() -> text
            unit == "%" -> "$text%"
            else -> "$text $unit"
        }
    }
}

internal class ReportChart(props: JsonObject) {
    val kind = props.str("type") ?: "bar"
    val stacked = props.bool("stacked") == true
    private val percent = stacked && props.bool("percent") == true
    val unit = if (percent) "%" else props.str("unit")
    val x = props.arr("x").take(500).mapIndexed { i, v -> v.display().ifBlank { (i + 1).toString() } }
    val series: List<ChartSeries>
    val length: Int

    init {
        val raw = props.objs("series").take(12).mapIndexed { i, s ->
            val right = s.str("axis") == "right"
            ChartSeries(
                s.str("name")?.takeIf { it.isNotBlank() } ?: "#${i + 1}",
                s.arr("data").take(500).map { it.asNumber() },
                s.str("type")?.takeIf { it == "line" || it == "bar" || it == "area" },
                right, i, if (right && !percent) props.str("rightUnit") ?: unit else unit,
            )
        }
        length = max(x.size, raw.maxOfOrNull { it.data.size } ?: 0)
        // Normalize once, before hiding series. Filters must not change the denominator.
        series = if (!percent) raw else {
            val totals = DoubleArray(length) { i -> raw.sumOf { max(0.0, it.data.getOrNull(i) ?: 0.0) } }
            raw.map { s ->
                s.copy(data = s.data.mapIndexed { i, value ->
                    if (value == null) null else if (totals[i] == 0.0) 0.0
                    else (max(0.0, value) / totals[i] * 1000.0).roundToInt() / 10.0
                })
            }
        }
    }

    fun visible(hidden: Int) = series.filter { hidden and (1 shl it.index) == 0 }.ifEmpty { series }
    fun toggle(hidden: Int, index: Int): Int {
        val next = hidden xor (1 shl index)
        return if (next == (1 shl series.size) - 1) hidden else next
    }

    fun table(): ReportTable {
        val columns = listOf(ReportColumn("#")) + series.map { ReportColumn(it.name, "number") }
        return ReportTable(columns, length) { row, col ->
            if (col == 0) ReportCell(x.getOrNull(row) ?: (row + 1).toString())
            else series[col - 1].let { ReportCell(it.value(row), it.data.getOrNull(row)?.toString()) }
        }
    }
}

/** A bar and an area never share an offset. In particular a right-axis value cannot
 * be added to a left-axis value just because both are bars. */
internal class SeriesLayout(kind: String, visible: List<ChartSeries>, stacked: Boolean) {
    val lines = visible.filter { it.kind(kind) == "line" }
    val bars = visible.filter { it.kind(kind) == "bar" }
    val areas = visible.filter { it.kind(kind) == "area" }
    val barGroups = if (stacked) bars.groupBy { it.right }.values.toList() else bars.map { listOf(it) }
    private val stacks = if (stacked) buildMap<Int, List<Pair<Double, Double>?>> {
        for (shape in listOf(bars, areas)) for (axis in shape.groupBy { it.right }.values) {
            val offsets = ChartMath.stackSeries(axis.map { it.data })
            axis.forEachIndexed { i, s -> put(s.index, offsets[i]) }
        }
    } else emptyMap()

    fun span(s: ChartSeries, i: Int): Pair<Double, Double>? =
        stacks[s.index]?.getOrNull(i) ?: s.data.getOrNull(i)?.let { 0.0 to it }

    fun scale(right: Boolean, ticks: Int): ChartMath.NiceScale? {
        var min = Double.POSITIVE_INFINITY
        var max = Double.NEGATIVE_INFINITY
        for (series in lines + bars + areas) {
            if (series.right != right) continue
            val zero = series !in lines
            for (i in series.data.indices) {
                val (base, top) = span(series, i) ?: continue
                min = if (zero) minOf(min, base, top) else minOf(min, top)
                max = if (zero) maxOf(max, base, top) else maxOf(max, top)
            }
        }
        return if (min > max) null else ChartMath.niceScale(min, max, ticks)
    }
}

internal data class ReportColumn(val label: String, val type: String? = null) {
    val numeric get() = type == "number"
}
internal data class ReportCell(val text: String, val sortValue: String? = text)

private val numberDecorations = Regex("[,\\s%$¥€£]")
private fun String.decimal(): BigDecimal? = if (length > 256) null else
    replace(numberDecorations, "").toBigDecimalOrNull()

private fun String.dateKey(): BigDecimal? = runCatching {
    when {
        length == 10 -> LocalDate.parse(this).atStartOfDay().toInstant(ZoneOffset.UTC)
        endsWith("Z") || indexOf('+', startIndex = 10) >= 0 || lastIndexOf('-') > 9 -> Instant.parse(this)
        else -> LocalDateTime.parse(this).toInstant(ZoneOffset.UTC)
    }.toEpochMilli().toBigDecimal()
}.getOrNull()

private data class SortCell(val row: Int, val text: String, val number: BigDecimal?, val group: Int)

/** Row indices retain the source position through filtering, paging and stable sorting.
 * Compute a single typed key per cell so mixed inputs cannot violate comparator transitivity. */
internal class ReportTable(
    val columns: List<ReportColumn>,
    val count: Int,
    val cell: (row: Int, column: Int) -> ReportCell,
) {
    fun matching(query: String, sort: Int, descending: Boolean): List<Int> {
        val term = query.trim()
        val rows = (0 until count).filter { row ->
            term.isEmpty() || columns.indices.any { cell(row, it).text.contains(term, ignoreCase = true) }
        }
        val column = columns.getOrNull(sort) ?: return rows
        val typed = column.numeric || column.type == "date"
        return rows.map { row ->
            val raw = cell(row, sort).sortValue.orEmpty()
            val value = when (column.type) {
                "number" -> raw.decimal()
                "date" -> raw.dateKey()
                else -> null
            }
            SortCell(row, raw, value, when {
                raw.isBlank() -> 2
                typed && value == null -> 1
                else -> 0
            })
        }.sortedWith { a, b ->
            if (a.group != b.group) a.group.compareTo(b.group)
            else {
                val order = if (a.number != null && b.number != null) a.number.compareTo(b.number)
                else a.text.compareTo(b.text, ignoreCase = true)
                if (descending) -order else order
            }
        }.map { it.row }
    }

    fun rowText(row: Int) = columns.indices.joinToString("\n") { "${columns[it].label}\t${cell(row, it).text}" }

    companion object {
        fun from(props: JsonObject): ReportTable? {
            val rows = props.objs("rows")
            val declared = props.objs("columns")
            if (rows.size > 2000 || declared.size > 128) return null
            val keys = if (declared.isEmpty()) {
                val all = linkedSetOf<String>()
                for (row in rows) {
                    all += row.keys
                    if (all.size > 128) return null
                }
                all.toList()
            } else declared.map { it.str("key") ?: return null }
            val columns = keys.mapIndexed { i, key ->
                val field = declared.getOrNull(i)
                val type = field?.str("type") ?: if (rows.all { row ->
                    val v = row[key]
                    v == null || v == JsonNull || v.display().isBlank() || v.display().decimal() != null
                }) "number" else null
                ReportColumn(field?.str("label")?.takeIf { it.isNotBlank() } ?: key, type)
            }
            return ReportTable(columns, rows.size) { row, col -> ReportCell(rows[row][keys[col]].display()) }
        }
    }
}
