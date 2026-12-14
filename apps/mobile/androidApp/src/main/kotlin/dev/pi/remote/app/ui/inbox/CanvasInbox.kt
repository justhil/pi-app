package dev.pi.remote.app.ui.inbox

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.data.CanvasReading
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.SectionLabel
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.app.ui.formatAgo
import dev.pi.remote.protocol.SessionSummary

internal data class CanvasEntry(
    val session: SessionSummary, val reading: CanvasReading?, val pending: Boolean, val held: Boolean,
)

/** Rank only sessions this computer currently lists. A bookmark is a reading position, not
 * proof that the board or a particular version is still available on the desktop. */
internal fun canvasEntries(
    index: InboxIndex, readings: Map<String, CanvasReading>, pending: Set<String>, held: Set<String>,
    project: String?, query: String,
): List<CanvasEntry> {
    val term = query.trim()
    return index.sessions.mapNotNull { s ->
        if (!index.inProject(s, project)) return@mapNotNull null
        val key = s.sessionKey
        val reading = readings[key]
        if (!index.matches(s, term) && reading?.title?.contains(term, true) != true) return@mapNotNull null
        CanvasEntry(s, reading, key in pending, key in held)
    }.sortedWith(compareByDescending<CanvasEntry> { it.held }
        .thenByDescending { it.pending }.thenByDescending { it.reading != null }
        .thenByDescending { it.reading?.openedAt ?: it.session.updatedAt })
}

@Composable
internal fun CanvasInbox(
    index: InboxIndex, project: String?, query: String, pending: Set<String>, held: Set<String>,
    state: LazyListState, online: Boolean, now: Long, refreshing: Boolean,
    load: suspend (Set<String>) -> Map<String, CanvasReading>, onOpen: (String) -> Unit,
    empty: @Composable () -> Unit,
) {
    val keys = remember(index) { index.sessions.mapTo(mutableSetOf()) { it.sessionKey } }
    var readings by remember { mutableStateOf<Map<String, CanvasReading>?>(null) }
    LaunchedEffect(keys, refreshing, pending) {
        if (!refreshing) readings = load(keys)
    }
    val data = readings
    if (data == null) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Spinner() }
        return
    }
    val rows = remember(index, data, pending, held, project, query) {
        canvasEntries(index, data, pending, held, project, query)
    }
    LazyColumn(Modifier.fillMaxSize(), state = state, contentPadding = PaddingValues(bottom = 24.dp)) {
        if (rows.isEmpty()) item { Box(Modifier.fillParentMaxSize().padding(26.dp), contentAlignment = Alignment.Center) { empty() } }
        val groups = rows.groupBy { row -> when {
            row.held -> R.string.workspace_unlisted
            row.pending -> R.string.workspace_pending
            row.reading != null -> R.string.workspace_resume
            else -> R.string.workspace_other
        } }
        if (groups.size == 1 && groups.containsKey(R.string.workspace_other) && query.isBlank()) {
            item {
                Text(stringResource(if (online) R.string.workspace_choose else R.string.workspace_offline),
                    style = Pi.t.secondary, color = Pi.c.fg2, modifier = Modifier.padding(horizontal = 18.dp).padding(top = 18.dp))
            }
        }
        groups.forEach { (label, entries) ->
            item { SectionLabel(stringResource(label)) }
            items(entries, key = { it.session.sessionKey }) { item ->
                CanvasInboxRow(item, index.projectName(item.session.projectId), now, onOpen)
                Hairline(Modifier.padding(horizontal = 18.dp))
            }
        }
    }
}

@Composable
internal fun CanvasInboxRow(row: CanvasEntry, project: String, now: Long, onOpen: (String) -> Unit) {
    val s = row.session
    val reading = row.reading
    val accent = when {
        row.held -> Pi.c.warn
        reading != null || row.pending -> Pi.c.blue
        else -> Pi.c.fg2
    }
    Row(
        Modifier.fillMaxWidth().heightIn(min = 64.dp).clickable(role = Role.Button) { onOpen(s.sessionKey) }
            .padding(horizontal = 18.dp, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(Modifier.size(40.dp).clip(RoundedCornerShape(12.dp))
            .background(if (reading == null && !row.held) Pi.c.surface else accent.copy(alpha = .1f)), contentAlignment = Alignment.Center) {
            PiIcon(when {
                row.held -> PiIcons.Alert
                reading != null && reading.pages > 0 -> PiIcons.File
                reading != null && reading.strokes > 0 -> PiIcons.Pencil
                else -> PiIcons.Board
            }, accent, 19.dp)
        }
        val session = s.title.ifBlank { stringResource(R.string.session_untitled) }
        val title = reading?.title?.takeIf(String::isNotBlank)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title ?: session, style = Pi.t.bodyMedium, color = Pi.c.fg, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(listOfNotNull(project.takeIf(String::isNotBlank), session.takeIf { title != null && title != session })
                .joinToString(" · "), style = Pi.t.secondary, color = Pi.c.fg2, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (reading != null || row.held || row.pending) {
                val stats = buildList {
                    if (row.held) add(stringResource(R.string.chat_canvas_held))
                    else if (row.pending) add(stringResource(R.string.workspace_pending))
                    reading?.version?.takeIf { it > 1 }?.let { add(stringResource(R.string.canvas_version, it)) }
                    if (reading != null) {
                        if (reading.pages > 0) add(stringResource(R.string.canvas_pages, reading.pages))
                        if (reading.cards > 0) add(stringResource(R.string.canvas_cards, reading.cards))
                        if (reading.strokes > 0) add(stringResource(R.string.canvas_inks, reading.strokes))
                        if (reading.openedAt > 0) add(formatAgo(reading.openedAt, now))
                    }
                }
                if (stats.isNotEmpty()) Text(stats.joinToString(" · "), style = Pi.t.meta,
                    color = if (row.held || row.pending) accent else Pi.c.fg3, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
        }
        PiIcon(PiIcons.ChevronRight, Pi.c.fg3, 16.dp)
    }
}
