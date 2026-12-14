package dev.pi.remote.app.ui.session

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.stateDescription
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.copyText
import kotlinx.coroutines.launch
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.protocol.TodoItem
import dev.pi.remote.protocol.TodoState

/** Cancelled work is distinct from a completed item. Only actionable work belongs in the denominator. */
internal class TodoProgress(val items: List<TodoItem>) {
    val done = items.count { it.status == "completed" }
    val cancelled = items.count { it.status == "cancelled" }
    val total = items.size - cancelled
    val active = items.filter { it.status == "in_progress" || it.status == "pending" }
    val current = active.firstOrNull { it.status == "in_progress" } ?: active.firstOrNull()

    fun text(title: String) = (listOf(title) + items.map { item ->
        when (item.status) {
            "cancelled" -> "- ~~${item.text}~~"
            "completed" -> "- [x] ${item.text}"
            else -> "- [ ] ${item.text}"
        }
    }).joinToString("\n")
}

@Composable
internal fun TodoTray(todo: TodoState, onOpen: () -> Unit) {
    val progress = remember(todo) { TodoProgress(todo.items) }
    val current = progress.current
    val title = todo.title.ifBlank { stringResource(R.string.todo_fallback) }
    val focus = when {
        progress.total == 0 -> stringResource(R.string.todo_cancelled)
        current == null -> stringResource(R.string.todo_complete)
        current.status == "pending" -> stringResource(R.string.todo_next, current.text)
        else -> current.text
    }
    val count = if (progress.total > 0) "${progress.done}/${progress.total}" else ""
    val desc = "$title $count $focus"
    Hairline()
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).background(Pi.c.bg)
            .clickable(role = Role.Button, onClick = onOpen).padding(horizontal = 16.dp, vertical = 6.dp)
            .semantics { contentDescription = desc },
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp),
    ) {
        when {
            progress.total == 0 -> StatusMark("cancelled")
            current == null -> PiIcon(PiIcons.Check, Pi.c.ok, 16.dp)
            else -> ProgressRing(progress.done, progress.total)
        }
        if (count.isNotEmpty()) Text(count, style = Pi.t.monoSmall, color = Pi.c.fg2)
        Text(focus, style = Pi.t.secondary, color = Pi.c.fg, maxLines = 1, overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f))
        PiIcon(PiIcons.ChevronDown, Pi.c.fg2, 16.dp)
    }
}

@Composable
internal fun TodoList(todo: TodoState, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val progress = remember(todo) { TodoProgress(todo.items) }
    val title = todo.title.ifBlank { stringResource(R.string.todo_fallback) }
    val long = todo.items.size > 7
    var remaining by rememberSaveable { mutableStateOf(false) }
    val filter = remaining && progress.active.isNotEmpty()
    val rows = if (filter) progress.active else todo.items
    val current = progress.current?.let { rows.indexOf(it) } ?: -1
    val summary = listOfNotNull(
        stringResource(R.string.todo_finished, progress.done),
        if (progress.active.isNotEmpty()) stringResource(R.string.todo_left, progress.active.size) else null,
        if (progress.cancelled != 0) stringResource(R.string.todo_excluded, progress.cancelled) else null,
    ).joinToString(" · ")
    PiSheet(onDismiss) {
        val scope = rememberCoroutineScope()
        val list = rememberLazyListState(initialFirstVisibleItemIndex = (current - 1).coerceAtLeast(0))
        Column((if (long) Modifier.fillMaxHeight() else Modifier).fillMaxWidth().padding(bottom = 14.dp)) {
            Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 6.dp, bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically) {
                ReaderTitle(title, summary, Modifier.weight(1f))
                IconAction(PiIcons.Copy, stringResource(R.string.todo_copy), { context.copyText(progress.text(title)) })
            }
            if (long && current >= 0) Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp),
                horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                QuietButton(stringResource(if (filter) R.string.inbox_all else R.string.todo_actionable), {
                    remaining = !filter
                    scope.launch { list.scrollToItem(0) }
                }, color = Pi.c.blue)
                QuietButton(stringResource(R.string.todo_current), { scope.launch { list.scrollToItem(current) } }, icon = PiIcons.Pointer)
            }
            Hairline()
            SelectionContainer(Modifier.weight(1f, fill = false)) {
                LazyColumn(Modifier.fillMaxWidth(), state = list) {
                    items(rows.size) { i -> TodoRow(rows[i]) }
                }
            }
        }
    }
}

@Composable
private fun TodoRow(item: TodoItem) {
    val current = item.status == "in_progress"
    val color = when (item.status) {
        "in_progress" -> Pi.c.fg
        "pending" -> Pi.c.fg2
        else -> Pi.c.fg3
    }
    val label = stringResource(when (item.status) {
        "completed" -> R.string.todo_done
        "cancelled" -> R.string.todo_cancelled
        "in_progress" -> R.string.todo_in_progress
        else -> R.string.todo_pending
    })
    Row(Modifier.fillMaxWidth().background(if (current) Pi.c.blue.copy(alpha = .07f) else Pi.c.bg)
        .heightIn(min = 48.dp).semantics(mergeDescendants = true) { stateDescription = label }
        .padding(horizontal = 18.dp, vertical = 13.dp), verticalAlignment = Alignment.Top) {
        Box(Modifier.padding(top = 2.dp).size(13.dp), contentAlignment = Alignment.Center) { StatusMark(item.status) }
        Spacer(Modifier.width(8.dp))
        Text(
            item.text,
            style = Pi.t.body.copy(
                color = color,
                fontWeight = if (current) FontWeight.Medium else FontWeight.Normal,
                textDecoration = if (item.status == "cancelled") TextDecoration.LineThrough else null,
            ),
            modifier = Modifier.weight(1f),
        )
        item.priority?.let { p ->
            val tone = when (p) {
                "high" -> Pi.c.warn
                "medium" -> Pi.c.fg2
                else -> Pi.c.fg3
            }
            Row(Modifier.padding(start = 8.dp, top = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(5.dp).clip(CircleShape).background(tone))
                Spacer(Modifier.width(4.dp))
                Text(stringResource(when (p) { "high" -> R.string.todo_high; "medium" -> R.string.todo_medium; else -> R.string.todo_low }), style = Pi.t.small.copy(color = tone))
            }
        }
    }
}

/** Desktop icons: hollow circle (pending), half-filled (in progress), check (completed), cross (cancelled). */
@Composable
private fun StatusMark(status: String) {
    val ok = Pi.c.ok
    val muted = Pi.c.fg3
    val blue = Pi.c.blue
    Canvas(Modifier.size(12.dp)) {
        val r = size.minDimension / 2 - 0.8.dp.toPx()
        val c = Offset(size.width / 2, size.height / 2)
        val sw = 1.4.dp.toPx()
        when (status) {
            "in_progress" -> {
                drawCircle(blue, r, c, style = Stroke(sw))
                drawArc(blue, -90f, 180f, true, Offset(c.x - r * 0.62f, c.y - r * 0.62f), Size(r * 1.24f, r * 1.24f))
            }
            "completed" -> {
                drawCircle(ok, r, c, style = Stroke(sw))
                val p = Path().apply { moveTo(c.x - r * 0.45f, c.y); lineTo(c.x - r * 0.1f, c.y + r * 0.38f); lineTo(c.x + r * 0.5f, c.y - r * 0.35f) }
                drawPath(p, ok, style = Stroke(sw, cap = StrokeCap.Round))
            }
            "cancelled" -> {
                drawCircle(muted, r, c, style = Stroke(sw))
                drawLine(muted, Offset(c.x - r * 0.4f, c.y - r * 0.4f), Offset(c.x + r * 0.4f, c.y + r * 0.4f), sw, StrokeCap.Round)
                drawLine(muted, Offset(c.x + r * 0.4f, c.y - r * 0.4f), Offset(c.x - r * 0.4f, c.y + r * 0.4f), sw, StrokeCap.Round)
            }
            else -> drawCircle(muted.copy(alpha = 0.8f), r, c, style = Stroke(sw))
        }
    }
}

@Composable
private fun ProgressRing(done: Int, total: Int) {
    val track = Pi.c.fg.copy(alpha = 0.12f)
    val value = Pi.c.blue
    val fraction = if (total > 0) done / total.toFloat() else 0f
    val ratio = if (dev.pi.remote.app.ui.reducedMotion()) fraction else animateFloatAsState(fraction, label = "ring").value
    Canvas(Modifier.size(14.dp)) {
        val sw = 1.8.dp.toPx()
        val inset = sw / 2 + 1.dp.toPx()
        val sz = Size(size.width - inset * 2, size.height - inset * 2)
        drawArc(track, 0f, 360f, false, Offset(inset, inset), sz, style = Stroke(sw))
        drawArc(value, -90f, 360f * ratio, false, Offset(inset, inset), sz, style = Stroke(sw, cap = StrokeCap.Round))
    }
}
