package dev.pi.remote.app.ui.session

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.Banner
import dev.pi.remote.app.ui.ConfirmActionSheet
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.PrimaryButton
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.SearchInput
import dev.pi.remote.app.ui.SheetTitle
import dev.pi.remote.app.ui.formatAgo
import dev.pi.remote.app.ui.rich.FileTarget
import dev.pi.remote.protocol.FileEntry
import dev.pi.remote.protocol.FileListResult

/** Desktop `fileReference`: `@path`, quoted when the path has whitespace. */
fun fileMention(path: String): String = FileTarget(path).mentionRef()

/** Insert mentions at the cursor, keeping one space on each side. */
fun insertMentions(v: TextFieldValue, paths: List<String>): TextFieldValue =
    insertReferences(v, paths.map(::fileMention))

internal fun insertReferences(v: TextFieldValue, paths: List<String>): TextFieldValue {
    if (paths.isEmpty()) return v
    val at = v.selection.end.coerceIn(0, v.text.length)
    val before = v.text.substring(0, at)
    val after = v.text.substring(at)
    val lead = if (before.isNotEmpty() && !before.last().isWhitespace()) " " else ""
    val chunk = lead + paths.joinToString(" ") + if (after.firstOrNull()?.isWhitespace() == true) "" else " "
    return TextFieldValue(before + chunk + after, TextRange(at + chunk.length))
}

fun formatSize(bytes: Long): String = when {
    bytes < 1024 -> "$bytes B"
    bytes < 1024 * 1024 -> "%.1f KB".format(bytes / 1024.0)
    else -> "%.1f MB".format(bytes / 1048576.0)
}

/** Folder navigation, global search and multi-select share one draft selection. */
@Composable
internal fun FilePicker(
    projectName: String,
    book: ProjectFiles,
    connected: Boolean,
    canWrite: Boolean,
    load: suspend (String) -> FileListResult?,
    search: suspend (String) -> List<FileEntry>?,
    onInsert: (List<String>) -> Boolean,
) {
    val request = book.revision
    LaunchedEffect(request, connected) { book.fetch(request, load, search) }
    var confirm by rememberSaveable { mutableStateOf(false) }
    fun close() {
        if (book.picked.isEmpty()) book.close() else confirm = true
    }
    fun back() {
        when {
            book.query.isNotEmpty() -> book.find("")
            book.path.isNotEmpty() -> book.folder(book.path.substringBeforeLast('/', ""))
            else -> close()
        }
    }

    ReaderDialog(::back) {
        val haptic = LocalHapticFeedback.current
        val focus = LocalFocusManager.current
        fun toggle(entry: FileEntry) {
            if (canWrite) {
                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                book.toggle(entry.path)
            }
        }
        BoxWithConstraints(Modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
            val short = maxHeight < 270.dp
            val tiny = maxHeight < 185.dp
            val path = book.path
            val filtering = book.showingQuery
            Column(Modifier.widthIn(max = 760.dp).fillMaxWidth().fillMaxHeight()) {
                if (!short) {
                    Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp).heightIn(min = 54.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        IconAction(PiIcons.X, stringResource(R.string.close), ::close)
                        ReaderTitle(stringResource(R.string.reader_choose), projectName, Modifier.weight(1f))
                        IconAction(PiIcons.Refresh, stringResource(R.string.reader_refresh), book::refresh, enabled = connected)
                    }
                }
                Row(Modifier.fillMaxWidth().padding(horizontal = if (short) 4.dp else 16.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    if (short) IconAction(PiIcons.ChevronLeft, stringResource(R.string.back), ::back)
                    SearchInput(book.query, book::find, stringResource(R.string.files_search), Modifier.weight(1f))
                }
                if (path.isNotEmpty() && !filtering && !short) {
                    Breadcrumbs(projectName, path, book::folder)
                }
                if (book.inserted && !short) {
                    Banner(stringResource(R.string.reader_cited), stringResource(R.string.close)) { book.inserted = false }
                }
                if (!short && !connected) Banner(stringResource(R.string.settings_need_connection))
                val listing = book.listing
                Box(Modifier.weight(1f)) {
                    when {
                        book.failed -> ReaderState(if (filtering) R.string.reader_retry_search else R.string.files_failed, book::refresh)
                        listing == null -> ReaderState(null)
                        listing.entries.isEmpty() -> ReaderState(if (filtering) R.string.files_none else R.string.files_empty)
                        else -> key(path, book.query.trim()) {
                            LazyColumn(Modifier.fillMaxWidth()) {
                                items(listing.entries, key = { it.path }) { entry ->
                                    val picked = entry.path in book.picked
                                    val preview = {
                                        focus.clearFocus()
                                        book.show(FileTarget(entry.path))
                                    }
                                    EntryRow(entry, picked, filtering, canWrite, { toggle(entry) }, preview) {
                                        when {
                                            entry.dir -> {
                                                focus.clearFocus()
                                                book.folder(entry.path)
                                            }
                                            canWrite -> toggle(entry)
                                            else -> preview()
                                        }
                                    }
                                }
                                if (listing.truncated) item {
                                    Text(stringResource(R.string.files_truncated), style = Pi.t.secondary,
                                        color = Pi.c.warn, modifier = Modifier.padding(16.dp))
                                }
                            }
                        }
                    }
                }
                if (book.picked.isNotEmpty() && !tiny) {
                    Hairline()
                    Row(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        QuietButton(stringResource(R.string.reader_picked, book.picked.size),
                            { focus.clearFocus(); book.reviewing = true }, icon = PiIcons.Layers)
                        Spacer(Modifier.weight(1f))
                        PrimaryButton(stringResource(R.string.files_insert, book.picked.size), { book.insert(onInsert) },
                            enabled = canWrite)
                    }
                }
            }
        }
        if (book.reviewing) PiSheet({ book.reviewing = false }) {
            LazyColumn(Modifier.fillMaxWidth().padding(horizontal = 20.dp)) {
                item { SheetTitle(stringResource(R.string.reader_selected_paths)) }
                items(book.picked, key = { it }) { path ->
                    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(path, color = Pi.c.fg, style = Pi.t.body, modifier = Modifier.weight(1f))
                        IconAction(PiIcons.X, stringResource(R.string.reader_unpick, path), { book.toggle(path) })
                    }
                }
            }
        }
        if (confirm) ConfirmActionSheet(stringResource(R.string.reader_clear_pick),
            stringResource(R.string.reader_clear_pick_hint), stringResource(R.string.share_discard), book::close, { confirm = false })
    }
}

@Composable
private fun Breadcrumbs(projectName: String, path: String, go: (String) -> Unit) {
    val parts = remember(path) { path.split('/').filter { it.isNotEmpty() } }
    val state = rememberLazyListState()
    LaunchedEffect(path) { state.scrollToItem(parts.size) }
    Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        IconAction(PiIcons.ChevronLeft, stringResource(R.string.reader_up), { go(path.substringBeforeLast('/', "")) })
        LazyRow(Modifier.weight(1f), state = state, verticalAlignment = Alignment.CenterVertically) {
            item {
                QuietButton(projectName.ifEmpty { stringResource(R.string.reader_choose) }, { go("") }, color = Pi.c.blue)
            }
            items(parts.size) { i ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    PiIcon(PiIcons.ChevronRight, Pi.c.fg3, 14.dp)
                    if (i == parts.lastIndex) {
                        Text(parts[i], style = Pi.t.secondary, color = Pi.c.fg, modifier = Modifier.padding(horizontal = 10.dp))
                    } else QuietButton(parts[i], { go(parts.take(i + 1).joinToString("/")) }, color = Pi.c.blue)
                }
            }
        }
    }
}

@Composable
private fun EntryRow(
    e: FileEntry, picked: Boolean, showPath: Boolean, canWrite: Boolean,
    toggle: () -> Unit, preview: () -> Unit, open: () -> Unit,
) {
    val label = stringResource(if (picked) R.string.reader_unpick else R.string.reader_pick, e.name)
    Row(
        Modifier.fillMaxWidth().background(if (picked) Pi.c.blue.copy(alpha = .08f) else Pi.c.bg).padding(start = 16.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(Modifier.weight(1f).combinedClickable(role = Role.Button, onClick = open,
            onLongClickLabel = if (canWrite) label else null, onLongClick = if (canWrite) toggle else null).heightIn(min = 58.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            PiIcon(if (e.dir) PiIcons.Folder else PiIcons.File, if (e.dir || picked) Pi.c.blue else Pi.c.fg2, 19.dp)
            val meta = if (showPath) e.path.substringBeforeLast('/', "")
            else listOfNotNull(e.size?.takeIf { !e.dir }?.let(::formatSize), e.mtime?.let { formatAgo(it) }).joinToString(" · ")
            ReaderTitle(e.name, meta, Modifier.weight(1f))
            if (e.dir) PiIcon(PiIcons.ChevronRight, Pi.c.fg3, 16.dp)
        }
        if (!e.dir) IconAction(PiIcons.Eye, stringResource(R.string.reader_preview, e.name), preview, size = 19.dp)
        if (canWrite) {
            Box(Modifier.size(48.dp).clip(RoundedCornerShape(12.dp)).semantics { contentDescription = label }
                .toggleable(picked, role = Role.Checkbox) { toggle() }, contentAlignment = Alignment.Center) {
                val shape = RoundedCornerShape(6.dp)
                Box(Modifier.size(20.dp).clip(shape).then(
                    if (picked) Modifier.background(Pi.c.blue) else Modifier.border(1.dp, Pi.c.fg3, shape)
                ), contentAlignment = Alignment.Center) {
                    if (picked) PiIcon(PiIcons.Check, Pi.c.bg, 15.dp)
                }
            }
        }
    }
}
