package dev.pi.remote.app.ui.piui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.rememberScrollableState
import androidx.compose.foundation.gestures.scrollable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.BlockCard
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.OptionAction
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.SearchInput
import dev.pi.remote.app.ui.Segmented
import dev.pi.remote.app.ui.copyText
import dev.pi.remote.app.ui.session.ReaderDialog
import dev.pi.remote.app.ui.session.ReaderTitle
import dev.pi.remote.text.GanttMath
import dev.pi.remote.text.GanttMath.Row.Group
import dev.pi.remote.text.GanttMath.Row.TaskRow
import dev.pi.remote.text.GanttMath.Scale
import dev.pi.remote.text.GanttMath.Task
import dev.pi.remote.text.GanttMath.Window
import kotlin.math.roundToInt
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

private fun resolveSchedule(props: JsonObject) = GanttMath.resolveTasks(props.objs("tasks").take(200).map { t ->
    val deps = when (val d = t["dependsOn"]) {
        is JsonArray -> d.mapNotNull { (it as? JsonPrimitive)?.content }
        is JsonPrimitive -> listOf(d.content)
        else -> emptyList()
    }
    GanttMath.TaskInput(t.str("id"), t.str("name").orEmpty(), t.str("start").orEmpty(), t.str("end"),
        t.num("duration"), t.num("progress"), t.str("group"), deps, t.bool("milestone") == true)
})

private fun calendarDate(day: Int) = GanttMath.dayParts(day).let {
    "${it.year}-${(it.month + 1).toString().padStart(2, '0')}-${it.date.toString().padStart(2, '0')}"
}

@Composable
private fun taskDates(task: Task): String = if (task.milestone) {
    "${calendarDate(task.start)} · ${stringResource(R.string.piui_milestone)}"
} else {
    stringResource(R.string.schedule_dates, calendarDate(task.start), calendarDate(task.end - 1)) +
        " · " + stringResource(R.string.piui_days, task.end - task.start)
}

@Composable
fun Gantt(props: JsonObject) {
    val tasks = remember(props) { resolveSchedule(props) }
    if (tasks.isEmpty() || tasks.size != props.arr("tasks").size) {
        Fallback(stringResource(if (props.arr("tasks").size > 200) R.string.report_limit else R.string.schedule_invalid), props.toString())
        return
    }
    val title = props.str("title") ?: stringResource(R.string.schedule_title)
    val (min, max) = remember(tasks) { GanttMath.taskExtent(tasks) }
    val today = GanttMath.parseDay(props.str("today")) ?: run {
        val now = System.currentTimeMillis()
        Math.floorDiv(now + java.util.TimeZone.getDefault().getOffset(now), 86_400_000L).toInt()
    }
    var scale by rememberSaveable(props) {
        val specified = Scale.entries.firstOrNull { it.name.equals(props.str("scale"), ignoreCase = true) }
        mutableStateOf(specified ?: when {
            max - min <= 14 -> Scale.Day
            max - min <= 120 -> Scale.Week
            else -> Scale.Month
        })
    }
    val groups = remember(tasks) { tasks.mapNotNull { it.group }.distinct() }
    var folded by rememberSaveable(props) { mutableStateOf(intArrayOf()) }
    var selected by rememberSaveable(props) { mutableIntStateOf(-1) }
    var inspect by rememberSaveable(props) { mutableStateOf(false) }
    var full by rememberSaveable(props) { mutableStateOf(false) }
    var anchor by rememberSaveable(props) { mutableDoubleStateOf(min.toDouble()) }
    var anchorRow by rememberSaveable(props) { mutableIntStateOf(0) }
    var reveal by rememberSaveable(props) { mutableIntStateOf(-1) }
    var query by rememberSaveable(props) { mutableStateOf("") }
    var searching by rememberSaveable(props) { mutableStateOf(false) }
    val task = tasks.getOrNull(selected)
    val chain = remember(task, tasks) { task?.let { GanttMath.dependencyChain(tasks, it.key) } }
    val rows = remember(tasks, folded) {
        GanttMath.buildRows(tasks, folded.map { groups.getOrNull(it) }.filterNotNull().toSet())
    }
    val filtered = remember(rows, tasks, query) {
        if (query.isBlank()) rows else {
            val term = query.trim()
            tasks.filter { t ->
                t.name.contains(term, true) || t.group?.contains(term, true) == true || t.key.contains(term, true)
            }.map { TaskRow(it, grouped = false) }
        }
    }
    LaunchedEffect(query) {
        if (query.isNotBlank()) {
            val match = (filtered.firstOrNull() as? TaskRow)?.task
            if (match != null) anchor = match.start + .5
        }
    }
    val domain = GanttMath.scaleDomain(min, max, scale)
    fun focus(t: Task) {
        selected = t.index
        anchor = t.start + .5
        folded = folded.filterNot { groups.getOrNull(it) == t.group }.toIntArray()
        query = ""
        searching = false
        reveal = t.index
        inspect = false
    }
    val act: (GanttMath.Row) -> Unit = { entry ->
        when (entry) {
            is Group -> {
                val index = groups.indexOf(entry.name)
                if (full && searching) { query = ""; searching = false }
                folded = if (index in folded) folded.filterNot { it == index }.toIntArray() else folded + index
            }
            is TaskRow -> {
                selected = entry.task.index
                anchor = entry.task.start + .5
                inspect = true
            }
        }
    }
    val details = @Composable {
        if (inspect && task != null) TaskDetails(task, tasks, ::focus) { inspect = false }
    }
    val controls = @Composable {
        Segmented(
            listOf(Scale.Day.name to stringResource(R.string.piui_day), Scale.Week.name to stringResource(R.string.piui_week),
                Scale.Month.name to stringResource(R.string.piui_month)), scale.name,
            { scale = Scale.valueOf(it) }, Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 4.dp), fill = true,
        )
    }
    val visible = if (full) filtered else rows
    val first = (anchorRow.coerceIn(rows.indices) / 6) * 6
    val end = minOf(first + 6, rows.size)
    val onPan: (Double) -> Unit = { anchor = it }
    val bounds = @Composable {
        Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            IconAction(PiIcons.ChevronLeft, stringResource(R.string.schedule_start), { anchor = min.toDouble() }, size = 16.dp)
            Text("${calendarDate(min)} – ${calendarDate(max - 1)}", style = Pi.t.meta, color = Pi.c.fg2,
                modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (task != null) IconAction(PiIcons.X, stringResource(R.string.schedule_clear), { selected = -1 }, size = 16.dp)
            if (today in min until max) QuietButton(stringResource(R.string.piui_today), { anchor = today + .5 }, color = Pi.c.blue)
        }
    }
    BlockCard {
        Column(Modifier.fillMaxWidth()) {
            BlockHeader(title) {
                IconAction(PiIcons.Expand, stringResource(R.string.schedule_open), {
                    full = true
                    reveal = selected
                }, size = 17.dp)
            }
            controls()
            ScheduleGrid(rows.subList(first, end), domain, scale, today, anchor, task, chain, onPan, act,
                full = false, reveal = -1, onReveal = {})
            if (rows.size > 6) Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp)) {
                ChartPager(first, end, rows.size) { anchorRow = first + 6 * it }
            }
            else bounds()
        }
    }
    if (reveal >= 0) LaunchedEffect(reveal, rows, full) {
        val at = rows.indexOfFirst { it is TaskRow && it.task.index == reveal }
        if (at >= 0) anchorRow = at
        if (!full) reveal = -1
    }
    if (full) {
        val close = { full = false; searching = false; query = "" }
        ReaderDialog(close) {
            BoxWithConstraints(Modifier.fillMaxSize()) {
                val short = maxHeight < 410.dp
                Column(Modifier.fillMaxSize()) {
                    Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        IconAction(PiIcons.ChevronLeft, stringResource(R.string.back), close)
                        if (searching) {
                            SearchInput(query, { query = it }, stringResource(R.string.schedule_find), Modifier.weight(1f), focus = true)
                            IconAction(PiIcons.X, stringResource(R.string.close), { searching = false; query = "" })
                        } else {
                            ReaderTitle(title, stringResource(R.string.schedule_size, tasks.size), Modifier.weight(1f))
                            IconAction(PiIcons.Search, stringResource(R.string.schedule_find), { searching = true })
                        }
                    }
                    if (!searching) controls()
                    if (visible.isEmpty()) {
                        Text(stringResource(R.string.schedule_none), style = Pi.t.secondary, color = Pi.c.fg2, modifier = Modifier.padding(16.dp))
                    } else {
                        ScheduleGrid(visible, domain, scale, today, anchor, task, chain, onPan, act,
                            full = true, reveal = reveal, onReveal = { reveal = -1 }, modifier = Modifier.weight(1f))
                    }
                    if (!short && !searching) bounds()
                }
            }
            details()
        }
    } else details()
}

@Composable
private fun ScheduleGrid(
    rows: List<GanttMath.Row>, domain: Pair<Int, Int>, scale: Scale, today: Int, anchor: Double,
    selected: Task?, chain: Set<String>?, pan: (Double) -> Unit, act: (GanttMath.Row) -> Unit,
    full: Boolean, reveal: Int, onReveal: () -> Unit, modifier: Modifier = Modifier,
) {
    val screen = LocalDensity.current
    val font = screen.fontScale.coerceIn(1f, 1.7f)
    val tm = rememberTextMeasurer()
    val c = Pi.c
    BoxWithConstraints(modifier.fillMaxWidth()) {
        val label = minOf(maxWidth * .39f, if (full) 213.dp else 140.dp)
        val ppd = when (scale) {
            Scale.Day -> 25.dp
            Scale.Week -> 10.dp
            Scale.Month -> 2.7.dp
        }
        val window = with(screen) { Window(domain, scale, (maxWidth - label).toPx().coerceAtLeast(1f), ppd.toPx() * font, anchor) }
        val grid = remember(scale, window.range) { GanttMath.bottomTier(window.range, scale) }
        val weekends = remember(scale, window.range) {
            if (scale == Scale.Month) emptyList() else GanttMath.weekendRuns(window.range)
        }
        val scroll = rememberScrollableState { delta ->
            val next = window.pan(delta)
            if (next != window.center) pan(next)
            ((window.center - next) * window.ppd).toFloat()
        }
        val compact = full && maxHeight < 112.dp
        val rowHeight = 48.dp * minOf(font, 1.5f)
        Column(Modifier.fillMaxWidth().scrollable(scroll, Orientation.Horizontal)) {
            if (!compact) {
                Row(Modifier.fillMaxWidth().background(c.surface), verticalAlignment = Alignment.CenterVertically) {
                    Row(Modifier.width(label), horizontalArrangement = Arrangement.SpaceEvenly, verticalAlignment = Alignment.CenterVertically) {
                        val delta = window.days * .85
                        IconAction(PiIcons.ChevronLeft, stringResource(R.string.schedule_previous),
                            { pan(window.center - delta) }, size = 16.dp, enabled = window.left > domain.first + .01)
                        IconAction(PiIcons.ChevronRight, stringResource(R.string.schedule_next),
                            { pan(window.center + delta) }, size = 16.dp, enabled = window.right < domain.second - .01)
                    }
                    Canvas(Modifier.weight(1f).height(rowHeight).clipToBounds()) {
                        val style = TextStyle(fontSize = 11.sp, color = c.fg2)
                        val p = GanttMath.dayParts(kotlin.math.floor(window.left).toInt())
                        val head = if (scale == Scale.Month) p.year.toString() else "${p.year} / ${p.month + 1}"
                        text(tm, head, 8.dp.toPx(), size.height * .27f, style)
                        for (cell in grid) {
                            val a = window.x(cell.start)
                            val b = window.x(cell.end)
                            val color = if (cell.start == today) c.blue else c.fg2
                            val mid = (a + b) / 2
                            if (mid < 0 || mid > size.width) continue
                            val day = GanttMath.dayParts(cell.start)
                            val value = when {
                                scale == Scale.Month && day.month == 0 -> "${day.year}/1"
                                scale == Scale.Day && day.date == 1 -> "${day.month + 1}/1"
                                else -> cell.label
                            }
                            text(tm, value, mid, size.height * .73f, style.copy(color = color), TextAlign.Center, b - a)
                        }
                    }
                }
                Hairline()
            }
            val display = @Composable { entry: GanttMath.Row ->
                val t = (entry as? TaskRow)?.task
                val group = entry as? Group
                val on = t != null && selected?.key == t.key
                val muted = chain != null && t != null && t.key !in chain
                val caption = if (t != null) "${t.name} · ${taskDates(t)}"
                    else stringResource(R.string.schedule_group, group!!.name, group.count)
                Row(
                    Modifier.fillMaxWidth().height(rowHeight)
                        .background(if (on) c.blue.copy(alpha = .09f) else c.bg.copy(alpha = 0f))
                        .clickable(role = Role.Button) { act(entry) }.semantics { contentDescription = caption },
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(Modifier.width(label).padding(horizontal = 10.dp), verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        if (group != null) PiIcon(PiIcons.ChevronDown, c.fg2, 14.dp, Modifier.rotate(if (group.collapsed) -90f else 0f))
                        else if ((entry as TaskRow).grouped) Spacer(Modifier.width(12.dp))
                        Text(t?.name ?: group!!.name, style = if (group != null) Pi.t.secondary else Pi.t.meta,
                            color = when { on -> c.blue; muted -> c.fg3; group != null -> c.fg; else -> c.fg2 },
                            maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                    Canvas(Modifier.weight(1f).height(rowHeight).clipToBounds()) {
                        val u = density
                        for (weekend in weekends) {
                            val x = window.x(weekend.first)
                            drawRect(c.surface.copy(alpha = .72f), Offset(x, 0f),
                                Size(window.ppd * (weekend.last - weekend.first + 1), size.height))
                        }
                        if (scale != Scale.Day) for (cell in grid) {
                            val x = window.x(cell.start)
                            drawLine(c.line, Offset(x, 0f), Offset(x, size.height), 1f)
                        }
                        drawLine(c.line, Offset.Zero, Offset(0f, size.height), u)
                        val start = t?.start ?: group!!.start
                        val end = t?.end ?: group!!.end
                        val a = window.x(start)
                        val b = window.x(maxOf(end, start + 1))
                        if (a > size.width || b < 0f) {
                            val earlier = b < 0f
                            val date = if (earlier) "← ${calendarDate(maxOf(start, end - 1))}" else "${calendarDate(start)} →"
                            text(tm, date, if (earlier) 10 * u else size.width - 10 * u, center.y,
                                TextStyle(fontSize = 11.sp, color = if (on) c.blue else c.fg2),
                                if (earlier) TextAlign.Start else TextAlign.End, size.width - 20 * u)
                        } else if (t?.milestone == true) {
                            val p = Offset((a + b) / 2, center.y)
                            rotate(45f, p) {
                                drawRoundRect(if (muted) c.fg3 else c.s2, p - Offset(6 * u, 6 * u),
                                    Size(12 * u, 12 * u), CornerRadius(2 * u))
                            }
                        } else if (a < size.width && b > 0) {
                            val height = (if (group != null) 5 else 16) * u
                            val left = a.coerceAtLeast(-8 * u)
                            val y = center.y - height / 2f
                            val length = maxOf(3 * u, minOf(size.width + 8 * u, b) - left)
                            val radius = CornerRadius(4 * u)
                            val color = if (muted || group != null) c.fg3 else c.s1
                            val alpha = if (muted) .15f else if (group != null) .48f else .26f
                            drawRoundRect(color.copy(alpha = alpha), Offset(left, y), Size(length, height), radius)
                            val fraction = t?.progress ?: group?.progress
                            if (fraction != null && fraction > 0) {
                                val progress = ((a + (b - a) * fraction).toFloat() - left).coerceIn(0f, length)
                                drawRoundRect(color.copy(alpha = if (muted) .35f else 1f),
                                    Offset(left, y), Size(progress, height), radius)
                            }
                            if (on) drawRoundRect(c.blue, Offset(left, y), Size(length, height), radius, style = Stroke(1.5f * u))
                        }
                        if (today >= window.left - 1 && today < window.right) {
                            val x = window.x(today) + window.ppd * .5f
                            drawLine(c.s2, Offset(x, 0f), Offset(x, size.height), u)
                        }
                    }
                }
            }
            if (full) {
                val list = rememberLazyListState()
                LaunchedEffect(label) {
                    if (selected != null && reveal < 0) {
                        val index = rows.indexOfFirst { it is TaskRow && it.task.index == selected.index }
                        if (index >= 0) list.scrollToItem(index)
                    }
                }
                LaunchedEffect(reveal, rows) {
                    if (reveal >= 0) {
                        val index = rows.indexOfFirst { it is TaskRow && it.task.index == reveal }
                        if (index >= 0) list.scrollToItem(index)
                        onReveal()
                    }
                }
                LazyColumn(Modifier.fillMaxSize(), state = list) {
                    items(rows.size, key = { i -> when (val row = rows[i]) {
                        is Group -> "g-${row.name}"
                        is TaskRow -> row.task.index
                    } }) { display(rows[it]) }
                }
            } else rows.forEach { display(it) }
        }
    }
}

@Composable
private fun TaskDetails(task: Task, tasks: List<Task>, focus: (Task) -> Unit, close: () -> Unit) {
    val context = LocalContext.current
    val dates = taskDates(task)
    val before = tasks.filter { it.key in task.deps }
    val after = tasks.filter { task.key in it.deps }
    val info = listOfNotNull(task.group, dates, task.progress?.let { "${(it * 100).roundToInt()}%" }).joinToString(" · ")
    PiSheet(close) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 18.dp, vertical = 6.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(task.name, style = Pi.t.bodyMedium, color = Pi.c.fg, modifier = Modifier.weight(1f))
                IconAction(PiIcons.Copy, stringResource(R.string.copy), { context.copyText("${task.name}\n$info") })
                IconAction(PiIcons.X, stringResource(R.string.close), close)
            }
            Text(info, style = Pi.t.secondary, color = Pi.c.fg2, modifier = Modifier.padding(bottom = 8.dp))
            OptionAction(PiIcons.Eye, stringResource(R.string.schedule_focus), { focus(task) }, tint = Pi.c.blue)
            if (before.isEmpty()) Text(stringResource(R.string.piui_no_deps), style = Pi.t.meta, color = Pi.c.fg2,
                modifier = Modifier.padding(vertical = 12.dp))
            for ((title, items) in listOf(R.string.schedule_prerequisites to before, R.string.schedule_after to after)) {
                if (items.isEmpty()) continue
                Hairline()
                Text(stringResource(title), style = Pi.t.meta, color = Pi.c.fg2, modifier = Modifier.padding(top = 12.dp))
                items.forEach { other ->
                    OptionAction(PiIcons.Branch, other.name, { focus(other) }, description = taskDates(other), navigate = true)
                }
            }
        }
    }
}
