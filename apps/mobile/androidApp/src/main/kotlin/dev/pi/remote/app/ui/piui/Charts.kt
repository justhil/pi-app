package dev.pi.remote.app.ui.piui

import androidx.compose.foundation.background
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.animation.core.tween
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.BlockCard
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.SearchInput
import dev.pi.remote.app.ui.SheetTitle
import dev.pi.remote.app.ui.copyText
import dev.pi.remote.app.ui.reducedMotion
import dev.pi.remote.app.ui.session.ReaderDialog
import dev.pi.remote.app.ui.session.ReaderTitle
import kotlinx.serialization.json.JsonObject
import kotlin.math.roundToInt
import kotlinx.coroutines.launch

@Composable
fun DataTable(props: JsonObject) {
    val data = remember(props) { ReportTable.from(props) }
    if (data == null) {
        Fallback(stringResource(R.string.report_limit), props.toString())
        return
    }
    BlockCard {
        Column {
            ReportGrid(data, props.str("title"), props.num("pageSize")?.toInt() ?: 8)
        }
    }
}

/** Bounded pages in the timeline. The expanded view shares the filter and order, with a
 * pinned header and only the visible rows composed. A tap reveals the unabridged row. */
@Composable
internal fun ReportGrid(
    table: ReportTable, title: String?, pageSize: Int = 8,
    fromChart: Boolean = false,
) {
    var sort by rememberSaveable(table) { mutableIntStateOf(-1) }
    var desc by rememberSaveable(table) { mutableStateOf(false) }
    var query by rememberSaveable(table) { mutableStateOf("") }
    var page by rememberSaveable(table) { mutableIntStateOf(0) }
    var expanded by rememberSaveable(table) { mutableStateOf(false) }
    var selected by rememberSaveable(table) { mutableIntStateOf(-1) }
    // Limit each viewport to a finite pixel width even for very wide model output.
    val fontScale = LocalDensity.current.fontScale.coerceIn(1f, 1.4f)
    val window = (6000f / (LocalDensity.current.density * 128 * fontScale)).toInt().coerceIn(4, 14)
    var first by rememberSaveable(table) { mutableIntStateOf(0) }
    val start = first.coerceIn(0, (table.columns.size - 1).coerceAtLeast(0)) / window * window
    val block = start until minOf(start + window, table.columns.size)
    val cols = if (start == 0) block.toList() else listOf(0) + block.toList()
    val rows = remember(table, query, sort, desc) { table.matching(query, sort, desc) }
    val size = pageSize.coerceIn(5, 10)
    val lastPage = (rows.size - 1).coerceAtLeast(0) / size
    val current = page.coerceIn(0, lastPage)
    val name = title?.takeIf { it.isNotBlank() } ?: stringResource(R.string.report_table)
    val onSort: (Int) -> Unit = { col ->
        when {
            sort != col -> { sort = col; desc = false }
            !desc -> desc = true
            else -> { sort = -1; desc = false }
        }
        page = 0
    }

    val grid = @Composable { full: Boolean, modifier: Modifier ->
        if (cols.isEmpty() || rows.isEmpty()) {
            Text(stringResource(if (query.isBlank()) R.string.report_empty else R.string.report_none),
                style = Pi.t.secondary, color = Pi.c.fg2, modifier = modifier.padding(16.dp))
        } else {
            key(start) {
                BoxWithConstraints(modifier) {
                    val showHeader = !full || maxHeight >= 108.dp
                    val widths = cols.map { col ->
                        val column = table.columns[col]
                        val base = if (column.numeric || column.label == "#") 100 else 126
                        val normal = (base * fontScale).dp
                        if (col == 0 && cols.size > 1) minOf(maxWidth * .38f, normal) else normal
                    }
                    val wide = widths.fold(0.dp) { a, b -> a + b } > maxWidth
                    val pan = rememberScrollState()
                    val frozen = if (wide && maxWidth >= 196.dp) pan else null
                    val cells = if (wide) {
                        // Rest the viewport on whole columns. Half a cell can hide a minus sign.
                        val density = LocalDensity.current
                        val pinned = if (frozen != null) 1 else 0
                        val available = (maxWidth - if (pinned == 1) widths.first() else 0.dp)
                        val minimum = widths.drop(pinned).max()
                        val fit = (available.value / (minimum.value * .93f)).toInt().coerceIn(1, cols.size - pinned)
                        val step = with(density) { (available.roundToPx() / fit).coerceAtLeast(1) }
                        val leading = with(density) { (maxWidth.roundToPx() - step * fit).coerceAtLeast(0).toDp() }
                        SnapColumns(pan, step)
                        cols.mapIndexed { i, col ->
                            ReportSlot(col, if (i < pinned) leading else with(density) { step.toDp() })
                        }
                    } else {
                        val extra = ((maxWidth - widths.fold(0.dp) { a, b -> a + b }) / cols.count()).coerceAtLeast(0.dp)
                        widths.mapIndexed { i, w -> ReportSlot(cols[i], w + extra) }
                    }
                    val hint = stringResource(R.string.report_columns)
                    Column(Modifier.horizontalScroll(pan).width(cells.fold(0.dp) { a, b -> a + b.width })
                        .semantics { if (wide) stateDescription = hint }) {
                        if (showHeader) ReportHeader(table, cells, frozen, sort, desc, onSort)
                        if (full) {
                            key(query, sort, desc) {
                                val state = rememberLazyListState(current * size)
                                LazyColumn(Modifier.fillMaxSize(), state = state) {
                                    items(rows.size, key = { rows[it] }) { i ->
                                        ReportRow(table, rows[i], cells, frozen) { selected = it }
                                    }
                                }
                            }
                        } else {
                            rows.drop(current * size).take(size).forEach { row ->
                                ReportRow(table, row, cells, frozen) { selected = it }
                            }
                        }
                    }
                }
            }
        }
    }

    val step = @Composable {
        if (table.columns.size > window) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.report_column_range, start + 1, cols.last() + 1, table.columns.size),
                    style = Pi.t.meta, color = Pi.c.fg2, modifier = Modifier.weight(1f))
                IconAction(PiIcons.ChevronLeft, stringResource(R.string.report_column_prev),
                    { first = start - window }, size = 16.dp, enabled = start > 0)
                IconAction(PiIcons.ChevronRight, stringResource(R.string.report_column_next),
                    { first = start + window }, size = 16.dp, enabled = cols.last() < table.columns.lastIndex)
            }
        }
    }
    if (fromChart) {
        BlockHeader(name) {
            QuietButton(stringResource(R.string.report_table), { expanded = true }, color = Pi.c.blue, icon = PiIcons.Expand)
        }
    } else {
        BlockHeader(name) {
            IconAction(PiIcons.Expand, stringResource(R.string.report_expand), { expanded = true }, size = 17.dp)
        }
        if (query.isNotEmpty()) {
            Row(Modifier.fillMaxWidth().padding(start = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(query, style = Pi.t.secondary, color = Pi.c.blue, modifier = Modifier.weight(1f),
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
                IconAction(PiIcons.X, stringResource(R.string.search_clear), { query = ""; page = 0 }, size = 16.dp)
            }
        }
        step()
        grid(false, Modifier.fillMaxWidth())
        if (lastPage > 0) {
            Row(Modifier.fillMaxWidth().padding(start = 12.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.report_range, current * size + 1, minOf(rows.size, (current + 1) * size), rows.size),
                    color = Pi.c.fg2, style = Pi.t.meta, modifier = Modifier.weight(1f))
                IconAction(PiIcons.ChevronLeft, stringResource(R.string.detail_prev), { page = current - 1 },
                    size = 16.dp, enabled = current > 0)
                IconAction(PiIcons.ChevronRight, stringResource(R.string.detail_next), { page = current + 1 },
                    size = 16.dp, enabled = current < lastPage)
            }
        }
    }
    if (expanded) {
        ReaderDialog({ expanded = false }) {
            BoxWithConstraints(Modifier.fillMaxSize()) {
                val tight = maxHeight < 290.dp
                Column(Modifier.fillMaxSize()) {
                    if (!tight) ReaderTitle(name, stringResource(R.string.report_count, rows.size, table.count),
                        Modifier.fillMaxWidth().padding(start = 16.dp, top = 4.dp))
                    Row(Modifier.fillMaxWidth().padding(start = 4.dp, end = 12.dp, bottom = if (tight) 0.dp else 8.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        IconAction(PiIcons.ChevronLeft, stringResource(R.string.back), { expanded = false })
                        SearchInput(query, { query = it; page = 0 }, stringResource(R.string.report_find), Modifier.weight(1f))
                        if (tight) Text("${rows.size} / ${table.count}", style = Pi.t.meta, color = Pi.c.fg2,
                            modifier = Modifier.padding(start = 10.dp))
                    }
                    if (!tight) step()
                    grid(true, Modifier.fillMaxWidth().weight(1f))
                }
            }
            if (selected in 0 until table.count) ReportDetails(table, selected) { selected = -1 }
        }
    } else if (selected in 0 until table.count) ReportDetails(table, selected) { selected = -1 }
}

@Composable
private fun SnapColumns(pan: ScrollState, step: Int) {
    val still = reducedMotion()
    LaunchedEffect(pan, step, still) {
        snapshotFlow { if (pan.isScrollInProgress) null else pan.value }.collect { offset ->
            if (offset == null) return@collect
            val target = ((offset.toFloat() / step).roundToInt() * step).coerceAtMost(pan.maxValue)
            if (target != offset) launch {
                if (still) pan.scrollTo(target) else pan.animateScrollTo(target, tween(135))
            }
        }
    }
}

private data class ReportSlot(val index: Int, val width: Dp) {
    @Composable
    fun cell(pan: ScrollState?, heading: Boolean): Modifier {
        val height = maxOf(48.dp, with(LocalDensity.current) { 40.sp.toDp() + 8.dp })
        val size = Modifier.width(width).height(height)
        if (index != 0 || pan == null) return size
        return size.zIndex(1f).offset { IntOffset(pan.value, 0) }.background(if (heading) Pi.c.surface else Pi.c.card)
    }
}

@Composable
private fun ReportHeader(
    table: ReportTable, cells: List<ReportSlot>, frozen: ScrollState?, sort: Int, desc: Boolean, onSort: (Int) -> Unit,
) {
    val sorting = stringResource(if (desc) R.string.report_desc else R.string.report_asc)
    Row(Modifier.fillMaxWidth().background(Pi.c.surface), verticalAlignment = Alignment.CenterVertically) {
        cells.forEach { slot ->
            val index = slot.index
            val column = table.columns[index]
            val active = sort == index
            Row(
                slot.cell(frozen, true).clickable(role = Role.Button,
                    onClickLabel = stringResource(R.string.report_sort, column.label)) { onSort(index) }
                    .semantics { if (active) stateDescription = sorting }.padding(horizontal = 10.dp, vertical = 5.dp),
                horizontalArrangement = Arrangement.spacedBy(3.dp), verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(column.label, style = Pi.t.meta, color = if (active) Pi.c.blue else Pi.c.fg2,
                    textAlign = if (column.numeric) TextAlign.End else TextAlign.Start,
                    maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                if (active) Text(if (desc) "↓" else "↑", style = Pi.t.meta, color = Pi.c.blue)
            }
        }
    }
    Hairline()
}

@Composable
private fun ReportRow(table: ReportTable, row: Int, cells: List<ReportSlot>, frozen: ScrollState?, open: (Int) -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp)
        .clickable(role = Role.Button, onClickLabel = stringResource(R.string.report_open_row)) { open(row) },
        verticalAlignment = Alignment.CenterVertically) {
        cells.forEach { slot ->
            val text = if (table.columns[slot.index].type == "image" && table.cell(row, slot.index).text.isNotBlank()) {
                stringResource(R.string.gallery_open)
            } else table.cell(row, slot.index).text
            Box(slot.cell(frozen, false).padding(horizontal = 10.dp), contentAlignment = Alignment.CenterStart) {
                Text(text.ifBlank { "–" }, style = Pi.t.secondary, color = if (text.isBlank()) Pi.c.fg3 else Pi.c.fg,
                    textAlign = if (table.columns[slot.index].numeric) TextAlign.End else TextAlign.Start,
                    maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.fillMaxWidth())
            }
        }
    }
    Hairline()
}

@Composable
private fun ReportDetails(data: ReportTable, row: Int, close: () -> Unit) {
    val context = LocalContext.current
    PiSheet(close) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 18.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                SheetTitle(stringResource(R.string.report_row, row + 1), Modifier.weight(1f))
                IconAction(PiIcons.Copy, stringResource(R.string.report_copy_row), { context.copyText(data.rowText(row)) })
                IconAction(PiIcons.X, stringResource(R.string.close), close)
            }
            LazyColumn(Modifier.fillMaxWidth()) {
                items(data.columns.size) { column ->
                    val text = data.cell(row, column).text
                    Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f).padding(vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(data.columns[column].label, color = Pi.c.fg2, style = Pi.t.meta)
                            if (data.columns[column].type == "image" && text.isNotBlank()) {
                                PictureSlot(text, data.columns[column].label)
                            } else SelectionContainer { Text(text.ifBlank { "–" }, color = Pi.c.fg, style = Pi.t.body) }
                        }
                        IconAction(PiIcons.Copy, stringResource(R.string.copy), { context.copyText(text) }, size = 16.dp, enabled = text.isNotEmpty())
                    }
                    Hairline()
                }
            }
        }
    }
}
