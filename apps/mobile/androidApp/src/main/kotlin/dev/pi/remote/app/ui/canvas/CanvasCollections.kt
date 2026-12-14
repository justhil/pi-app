package dev.pi.remote.app.ui.canvas

import android.graphics.Bitmap
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.imePadding
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.key
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.SearchInput
import dev.pi.remote.protocol.CanvasPageFrame
import dev.pi.remote.protocol.CanvasNodeWire
import dev.pi.remote.protocol.CanvasSummary

/** The list stays the same height while its query changes. In landscape with the IME
 * visible, leave the full space below the search field for matches. */
@Composable
private fun CanvasListSheet(
    title: String, count: Int, query: String, onQuery: (String) -> Unit, hint: String,
    onDismiss: () -> Unit, actions: @Composable (Boolean) -> Unit = {},
    content: @Composable ColumnScope.(Boolean, Boolean) -> Unit,
) {
    val searchable = count > 6 || query.isNotEmpty()
    PiSheet(onDismiss) {
        BoxWithConstraints(Modifier.fillMaxWidth().imePadding().heightIn(max = 714.dp)) {
            val compact = maxHeight < 420.dp
            val showHeader = !searchable || maxHeight >= 204.dp
            Column(Modifier.fillMaxWidth()) {
                if (showHeader) {
                    Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 6.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically) {
                            Text(title, style = Pi.t.title, color = Pi.c.fg, modifier = Modifier.weight(1f, false),
                                maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(count.toString(), style = Pi.t.meta, color = Pi.c.fg2)
                        }
                        actions(compact)
                        IconAction(PiIcons.X, stringResource(R.string.close), onDismiss)
                    }
                }
                if (searchable) SearchInput(query, onQuery, hint, Modifier.padding(
                    horizontal = 16.dp, vertical = if (compact) 2.dp else 8.dp,
                ))
                content(compact, searchable)
            }
        }
    }
}

@Composable
internal fun CanvasShelf(
    rows: List<CanvasSummary>, active: String?, held: Set<String>, added: Set<String>,
    pending: Map<String, Int>, canWrite: Boolean,
    onDismiss: () -> Unit, onSelect: (String) -> Unit, onNew: () -> Unit, onSettings: () -> Unit,
    onRecover: (String) -> Unit, onClose: (CanvasSummary) -> Unit,
    onConversation: (() -> Unit)? = null,
) {
    var text by rememberSaveable { mutableStateOf("") }
    val matches = remember(rows, active, held, added, text) { canvasShelfRows(rows, active, held, added, text) }
    CanvasListSheet(
        stringResource(R.string.canvas_list), rows.size, text, { text = it },
        stringResource(R.string.canvas_shelf_query), onDismiss,
        actions = { compact ->
            if (compact) {
                if (active != null) IconAction(PiIcons.Sliders, stringResource(R.string.canvas_settings), onSettings)
                if (onConversation != null) IconAction(PiIcons.Comment, stringResource(R.string.workspace_go_chat), onConversation)
            }
            if (canWrite && !compact && androidx.compose.ui.platform.LocalDensity.current.fontScale < 1.3f) {
                QuietButton(stringResource(R.string.canvas_new_blank), onNew, icon = PiIcons.Plus, color = Pi.c.blue)
            } else if (canWrite) {
                IconAction(PiIcons.Plus, stringResource(R.string.canvas_new_blank), onNew, tint = Pi.c.blue)
            }
        },
    ) { compact, searchable ->
        key(text) {
            LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = searchable).padding(horizontal = 12.dp)) {
                if (matches.isEmpty()) item {
                    Text(stringResource(if (rows.isEmpty()) R.string.canvas_empty_hint else R.string.canvas_shelf_none),
                        style = Pi.t.secondary, color = Pi.c.fg2, modifier = Modifier.padding(16.dp))
                }
                items(matches, key = { it.id }) { row ->
                    CanvasShelfRow(row, row.id == active, row.id in held, row.id in added,
                        pending[row.id], canWrite, { onSelect(row.id) }, { onRecover(row.id) }, { onClose(row) })
                }
                if (compact) item { HistoryHint() }
            }
        }
        if (!compact) {
            Hairline(Modifier.padding(top = 6.dp, start = 16.dp, end = 16.dp))
            Row(Modifier.fillMaxWidth().padding(horizontal = 10.dp)) {
                if (active != null) QuietButton(stringResource(R.string.canvas_settings), onSettings,
                    Modifier.weight(1f), icon = PiIcons.Sliders)
                if (onConversation != null) QuietButton(stringResource(R.string.workspace_go_chat), onConversation,
                    Modifier.weight(1f), color = Pi.c.blue, icon = PiIcons.Comment)
            }
            HistoryHint()
        }
    }
}

@Composable
private fun HistoryHint() {
    Text(stringResource(R.string.canvas_history_hint), Modifier.padding(start = 20.dp, end = 20.dp, top = 4.dp, bottom = 16.dp),
        style = Pi.t.meta, color = Pi.c.fg2)
}

@Composable
private fun CanvasShelfRow(
    row: CanvasSummary, current: Boolean, recovering: Boolean, added: Boolean, pending: Int?, canWrite: Boolean,
    onSelect: () -> Unit, onRecover: () -> Unit, onClose: () -> Unit,
) {
    val stats = buildList {
        if (recovering) add(stringResource(R.string.canvas_held))
        else if (pending != null) add(stringResource(R.string.canvas_unsent, pending))
        row.version?.takeIf { it > 1 }?.let { add(stringResource(R.string.canvas_version, it)) }
        if (row.pageCount > 0) add(stringResource(R.string.canvas_pages, row.pageCount))
        if (row.nodeCount > 0) add(stringResource(R.string.canvas_cards, row.nodeCount))
        if (row.strokeCount > 0) add(stringResource(R.string.canvas_inks, row.strokeCount))
        if (isEmpty()) add(stringResource(R.string.canvas_blank))
    }
    Row(
        Modifier.fillMaxWidth().padding(vertical = 2.dp).clip(RoundedCornerShape(14.dp))
            .background(if (current) Pi.c.blue.copy(alpha = .08f) else Color.Transparent),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            Modifier.weight(1f).semantics { selected = current }.clickable(role = Role.Button, onClick = onSelect)
                .heightIn(min = 56.dp).padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            PiIcon(if (current) PiIcons.Check else PiIcons.Board, if (current) Pi.c.blue else Pi.c.fg2, 19.dp)
            Column {
                Text(row.title, style = Pi.t.bodyMedium, color = Pi.c.fg, maxLines = 2, overflow = TextOverflow.Ellipsis)
                row.subtitle?.takeIf { it.isNotBlank() }?.let {
                    Text(it, style = Pi.t.secondary, color = Pi.c.fg2, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (added) Text(stringResource(R.string.canvas_shelf_new), style = Pi.t.meta, color = Pi.c.blue)
                    Text(stats.joinToString(" · "), style = Pi.t.meta, color = if (recovering) Pi.c.warn else Pi.c.fg2)
                }
            }
        }
        if (recovering) QuietButton(stringResource(R.string.canvas_handle), onRecover, color = Pi.c.blue)
        else if (canWrite) IconAction(PiIcons.X, stringResource(R.string.canvas_close) + " " + row.title,
            onClose, tint = Pi.c.fg3, size = 17.dp)
    }
}

@Composable
internal fun CanvasDirectory(
    pages: List<CanvasPageFrame>, cards: List<CanvasNodeWire>, index: Int,
    thumbnail: suspend (String) -> Bitmap?,
    onFocus: (String) -> Unit, onRead: (String) -> Unit, onDismiss: () -> Unit,
) {
    var text by rememberSaveable { mutableStateOf("") }
    val count = pages.size + cards.size
    val matches = remember(pages, cards, text) {
        val query = text.trim()
        (0 until count).filter { i ->
            when {
                query.isEmpty() || query == (i + 1).toString() -> true
                i < pages.size -> pages[i].displayTitle().contains(query, ignoreCase = true)
                else -> {
                    val card = cards[i - pages.size]
                    listOfNotNull(card.title, card.caption, card.markdown, card.alt, card.code)
                        .any { it.contains(query, ignoreCase = true) }
                }
            }
        }
    }
    val loader = remember { Semaphore(1) }
    CanvasListSheet(stringResource(R.string.canvas_outline), count, text, { text = it },
        stringResource(R.string.canvas_outline_query), onDismiss) { _, searchable ->
        key(text) {
            val scroll = rememberLazyListState(if (text.isEmpty()) (index - 2).coerceAtLeast(0) else 0)
            LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = searchable).padding(horizontal = 10.dp), state = scroll) {
                if (matches.isEmpty()) item {
                    Text(stringResource(R.string.canvas_outline_none), style = Pi.t.secondary, color = Pi.c.fg2,
                        modifier = Modifier.padding(16.dp))
                }
                items(matches) { i ->
                    val page = pages.getOrNull(i)
                    val card = cards.getOrNull(i - pages.size)
                    val id = page?.id ?: card?.id ?: return@items
                    val isCurrent = i == index
                    val color = if (isCurrent) Pi.c.blue else Pi.c.fg2
                    val title = page?.displayTitle() ?: card?.title?.takeIf { it.isNotBlank() }
                        ?: card?.alt ?: stringResource(card?.kindLabel() ?: R.string.canvas_title)
                    Row(
                        Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp))
                            .background(if (isCurrent) Pi.c.blue.copy(alpha = .08f) else Color.Transparent)
                            .semantics { selected = isCurrent }.clickable(role = Role.Button) { onFocus(id) }
                            .heightIn(min = 58.dp).padding(start = 12.dp, end = 6.dp, top = 5.dp, bottom = 5.dp),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Text((i + 1).toString(), color = color, style = Pi.t.meta, modifier = Modifier.width(28.dp))
                        val image = page?.backgroundFilePath ?: card?.filePath?.takeIf { card.type == "image" }
                    CanvasThumbnail(image, page != null, card?.type == "image", color, loader, thumbnail)
                        Column(Modifier.weight(1f)) {
                            Text(title, style = Pi.t.body, color = if (isCurrent) Pi.c.blue else Pi.c.fg,
                                maxLines = 2, overflow = TextOverflow.Ellipsis)
                            (card?.markdown ?: card?.caption ?: card?.diagramFormat?.uppercase() ?: card?.code)?.takeIf { it.isNotBlank() }?.let {
                                Text(it.take(140), style = Pi.t.meta, color = Pi.c.fg2, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                        if (card != null) IconAction(PiIcons.Eye, stringResource(R.string.canvas_view), { onRead(id) }, size = 18.dp)
                        else if (isCurrent) PiIcon(PiIcons.Check, color, 18.dp, Modifier.padding(end = 10.dp))
                    }
                }
            }
        }
        Spacer(Modifier.height(10.dp))
    }
}

/** Only decode a visible row, one at a time. Opening a long document's index must
 * never start a download of all its pages, including on a metered connection. */
@Composable
private fun CanvasThumbnail(
    path: String?, page: Boolean, photo: Boolean, color: Color,
    loader: Semaphore, load: suspend (String) -> Bitmap?,
) {
    var bitmap by remember(path) { mutableStateOf<Bitmap?>(null) }
    if (!path.isNullOrBlank()) LaunchedEffect(path) { bitmap = loader.withPermit { load(path) } }
    val preview = bitmap
    val shape = RoundedCornerShape(5.dp)
    Box(Modifier.size(width = 36.dp, height = 46.dp).clip(shape).background(Pi.c.surface)
        .border(1.dp, Pi.c.line, shape), contentAlignment = Alignment.Center) {
        if (preview != null) Image(preview.asImageBitmap(), contentDescription = null,
            modifier = Modifier.size(width = 34.dp, height = 44.dp), contentScale = ContentScale.Fit)
        else PiIcon(when {
            page -> PiIcons.File
            photo -> PiIcons.Image
            else -> PiIcons.Note
        }, color, 18.dp)
    }
}
