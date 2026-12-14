package dev.pi.remote.app.ui.session

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.Banner
import dev.pi.remote.app.ui.ConfirmActionSheet
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.SearchInput
import dev.pi.remote.app.ui.Segmented
import dev.pi.remote.app.ui.SheetTitle
import dev.pi.remote.protocol.DiffFile
import dev.pi.remote.protocol.DiffLine
import dev.pi.remote.protocol.ReviewDiffResult

private fun statusLabel(status: String) = when (status) {
    "added" -> R.string.review_added
    "deleted" -> R.string.review_deleted
    "renamed" -> R.string.review_renamed
    "binary" -> R.string.review_is_binary
    else -> R.string.review_modified
}

/** Diffs and any unsubmitted line comments stay with this chat's navigation entry.
 * Both comments and the commit request are handed to the composer for review. */
@Composable
internal fun ReviewScreen(
    book: ReviewBook,
    canComment: Boolean,
    connected: Boolean,
    load: suspend (String, String?, String?) -> Result<ReviewDiffResult>,
    onInsert: (String) -> Boolean,
) {
    val start = book.target ?: return
    val source = book.here
    val path = source.path
    val selection = book.selection
    val canSwitch = start.turnId != null && start.path == null
    val revision = book.revision
    LaunchedEffect(revision, connected) { book.fetch(revision, load) }

    fun back() {
        when {
            selection != null -> book.clearSelection()
            path != null && start.path == null -> book.visit(source.scope, null)
            book.searching -> { book.searching = false; book.query = "" }
            else -> book.close()
        }
    }

    ReaderDialog(::back) {
        BoxWithConstraints(Modifier.fillMaxSize()) {
            val dual = maxWidth >= 820.dp && maxHeight >= 360.dp && start.path == null
            val showList = dual || path == null
            val listState = rememberLazyListState()
            val short = maxHeight < 315.dp
            val files = book.list?.files.orEmpty()
            val focus = LocalFocusManager.current
            val open: (String) -> Unit = { p ->
                focus.clearFocus()
                book.visit(source.scope, p)
            }
            Column(Modifier.fillMaxSize()) {
                if (!short || !showList || !book.searching) {
                    Row(Modifier.fillMaxWidth().heightIn(min = 54.dp).padding(horizontal = 4.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        IconAction(PiIcons.ChevronLeft, stringResource(R.string.back), ::back)
                        val title = path?.substringAfterLast('/') ?: stringResource(R.string.review_title)
                        val subtitle = path?.substringBeforeLast('/', "")?.takeIf { it.isNotEmpty() }
                            ?: if (source.scope == "turn") stringResource(R.string.review_scope_turn) else book.list?.branch
                        ReaderTitle(title, subtitle, Modifier.weight(1f))
                        if (showList && files.isNotEmpty()) IconAction(
                            if (book.searching) PiIcons.X else PiIcons.Search,
                            stringResource(if (book.searching) R.string.close else R.string.files_search),
                            { book.searching = !book.searching; book.query = "" },
                        )
                        if (path != null) WrapAction(book.wrap) { book.wrap = it }
                        IconAction(PiIcons.Refresh, stringResource(R.string.reader_refresh), book::refresh,
                            enabled = connected && selection == null && (book.failed || book.list != null))
                    }
                }
                if (!connected && !short) Banner(stringResource(R.string.settings_need_connection))
                Hairline()
                Row(Modifier.fillMaxWidth().weight(1f)) {
                    if (showList) {
                        val width = if (dual) Modifier.width((this@BoxWithConstraints.maxWidth * .34f).coerceIn(300.dp, 416.dp)) else Modifier.fillMaxWidth()
                        Column(width.fillMaxHeight()) {
                            if (book.searching) {
                                Row(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 6.dp),
                                    verticalAlignment = Alignment.CenterVertically) {
                                    SearchInput(book.query, { book.query = it }, stringResource(R.string.files_search),
                                        Modifier.weight(1f), focus = true)
                                    if (short) IconAction(PiIcons.X, stringResource(R.string.close),
                                        { book.searching = false; book.query = "" })
                                }
                            } else if (canSwitch) {
                                Segmented(listOf("turn" to stringResource(R.string.review_scope_turn),
                                    "git" to stringResource(R.string.review_scope_git)), source.scope,
                                    { book.visit(it, null) }, Modifier.padding(horizontal = 16.dp, vertical = 10.dp)
                                        .fillMaxWidth(), fill = true)
                            }
                            Box(Modifier.weight(1f)) { FileListPane(book, listState, open) }
                        }
                    }
                    if (dual) Spacer(Modifier.width(1.dp).fillMaxHeight().background(Pi.c.line))
                    if (!showList || dual) {
                        Box(Modifier.weight(1f).fillMaxHeight()) {
                            if (path == null) ReaderState(R.string.reader_empty)
                            else key(source) { FilePane(book, canComment, open, short) }
                        }
                    }
                }
                if (canComment && selection != null) {
                    val picked = selection.pick(book.detail?.file?.lines.orEmpty())
                    val label = lineRangeLabel(picked)?.let { stringResource(R.string.review_lines, it) }
                        ?: pluralStringResource(R.plurals.review_lines_count, picked.size, picked.size)
                    ReaderSelectionBar(label, book::clearSelection, book::write)
                } else if (book.comments.isNotEmpty()) {
                    Hairline()
                    Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp),
                        horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        QuietButton(pluralStringResource(R.plurals.review_comment_count, book.comments.size, book.comments.size),
                            { book.notesOpen = true }, icon = PiIcons.Comment)
                        if (canComment) QuietButton(stringResource(R.string.reader_draft),
                            { book.insert(onInsert) }, color = Pi.c.blue)
                    }
                } else if (canComment && path == null && source.scope == "git" &&
                    book.list?.isRepo == true && files.isNotEmpty() && !book.searching) {
                    val prompt = stringResource(R.string.review_commit_prompt)
                    Hairline()
                    QuietButton(stringResource(R.string.review_generate_commit),
                        { if (book.target != null && onInsert(prompt)) book.close() },
                        Modifier.padding(horizontal = 8.dp, vertical = 6.dp), color = Pi.c.blue, icon = PiIcons.Pencil)
                }
            }
        }
        if (book.notesOpen && book.edit == null) ReviewNotes(book, canComment)
        book.edit?.let { (note, _) ->
            LineNoteEditor(note.path.substringAfterLast('/') + note.label?.let { ":$it" }.orEmpty(),
                note.quote, note.text, book.draft, { book.draft = it }, book::cancelEdit, book::save,
                R.string.review_save, canComment)
        }
    }
}

@Composable
private fun FileListPane(book: ReviewBook, state: LazyListState, open: (String) -> Unit) {
    val list = book.list
    val query = book.query.trim()
    val files = remember(query, list) { list?.files.orEmpty().filter { it.path.contains(query, ignoreCase = true) } }
    LaunchedEffect(query, book.here.scope) {
        if (state.firstVisibleItemIndex > 0 && query.isNotEmpty()) state.scrollToItem(0)
    }
    when {
        list == null && book.failed -> ReaderState(R.string.review_failed, book::refresh)
        list == null -> ReaderState(null)
        !list.isRepo -> ReaderState(R.string.review_not_repo)
        list.files.isEmpty() -> ReaderState(R.string.review_clean)
        files.isEmpty() -> ReaderState(R.string.files_none)
        else -> LazyColumn(Modifier.fillMaxSize(), state = state) {
            item {
                Text(stringResource(R.string.panel_files_value, files.size, files.sumOf { it.add }, files.sumOf { it.del }),
                    style = Pi.t.meta, color = Pi.c.fg2, modifier = Modifier.padding(horizontal = 18.dp, vertical = 10.dp))
            }
            itemsIndexed(files, key = { i, f -> "$i:${f.path}" }) { _, f ->
                val source = book.here.copy(path = f.path)
                val count = book.comments.count { it.source == source }
                FileRow(f, count, book.here.path == f.path) { open(f.path) }
            }
        }
    }
}

@Composable
private fun FileRow(f: DiffFile, count: Int, selected: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().background(if (selected) Pi.c.blue.copy(alpha = .09f) else Pi.c.bg)
            .heightIn(min = 58.dp).clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        val tint = when (f.status) { "added" -> Pi.c.ok; "deleted" -> Pi.c.bad; else -> Pi.c.fg2 }
        PiIcon(PiIcons.File, tint, 18.dp)
        val meta = listOf(stringResource(statusLabel(f.status)), f.path.substringBeforeLast('/', ""))
            .filter(String::isNotEmpty).joinToString(" · ")
        ReaderTitle(f.path.substringAfterLast('/'), meta, Modifier.weight(1f))
        if (count != 0) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            PiIcon(PiIcons.Comment, Pi.c.blue, 14.dp)
            Text(count.toString(), style = Pi.t.meta, color = Pi.c.blue)
        }
        if (f.status != "binary") {
            Text("+${f.add}", style = Pi.t.meta, color = Pi.c.ok)
            Text("−${f.del}", style = Pi.t.meta, color = Pi.c.bad)
        }
    }
}

@Composable
private fun FilePane(book: ReviewBook, canComment: Boolean, open: (String) -> Unit, short: Boolean) {
    val source = book.here
    val result = book.detail
    val file = result?.file
    val files = result?.files.orEmpty()
    val index = files.indexOfFirst { it.path == source.path }
    val status = files.getOrNull(index)?.status
    val lines = file?.lines.orEmpty()
    val saved = book.comments.filter { it.source == source }
    val anchored = saved.filter { it.matches(source, lines) }
    val byEnd = anchored.groupBy { it.to }
    val range = book.selection?.range
    val haptic = LocalHapticFeedback.current
    Column(Modifier.fillMaxSize()) {
        if (index != -1 && !short) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                if (range == null && canComment && status != "binary" && lines.isNotEmpty()) {
                    Text(stringResource(R.string.reader_touch), style = Pi.t.meta, color = Pi.c.fg2,
                        modifier = Modifier.padding(horizontal = 8.dp).weight(1f))
                } else Spacer(Modifier.weight(1f))
                if (files.size > 1) {
                    IconAction(PiIcons.ChevronLeft, stringResource(R.string.reader_previous),
                        { files.getOrNull(index - 1)?.let { open(it.path) } }, enabled = index > 0)
                    Text("${index + 1} / ${files.size}", color = Pi.c.fg2, style = Pi.t.meta)
                    IconAction(PiIcons.ChevronRight, stringResource(R.string.reader_next),
                        { files.getOrNull(index + 1)?.let { open(it.path) } }, enabled = index < files.lastIndex)
                }
            }
        }
        if (file != null && saved.size > anchored.size) {
            Banner(stringResource(R.string.reader_stale), stringResource(R.string.reader_comments)) { book.notesOpen = true }
        }
        when {
            book.failed -> ReaderState(R.string.review_failed, book::refresh)
            file == null -> ReaderState(null)
            status == "binary" -> ReaderState(R.string.review_binary)
            lines.isEmpty() -> ReaderState(R.string.review_no_lines)
            else -> {
                val chars = remember(file) { lines.maxOf { maxOf(it.o ?: 0, it.n ?: 0) }.toString().length }
                val pan = rememberCodePan(book.wrap, file)
                LazyColumn(Modifier.fillMaxSize().codeGestures(pan)) {
                    itemsIndexed(lines) { i, line ->
                        val selected = range?.contains(i) == true
                        val marked = anchored.any { i in it.from..it.to }
                        val action = (line.n ?: line.o)?.let { stringResource(R.string.reader_add_note, it) }
                            ?: stringResource(R.string.reader_selection)
                        val modifier = if (canComment && line.k != "gap") {
                            Modifier.combinedClickable(
                                onClickLabel = action, onLongClickLabel = action,
                                onClick = { book.select(i, false) },
                                onLongClick = {
                                    haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                    book.select(i, true)
                                },
                            )
                        } else Modifier
                        DiffRow(line, chars, selected, marked, pan, modifier)
                        byEnd[i]?.forEach { note ->
                            Row(
                                Modifier.padding(start = 30.dp, end = 14.dp, top = 6.dp, bottom = 8.dp)
                                    .fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Pi.c.surface)
                                    .clickable(role = Role.Button) { if (canComment) book.change(note) else book.notesOpen = true }
                                    .heightIn(min = 48.dp).padding(horizontal = 12.dp, vertical = 10.dp),
                                horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically,
                            ) {
                                PiIcon(PiIcons.Comment, Pi.c.blue, 16.dp)
                                Text(note.text, color = Pi.c.fg, style = Pi.t.secondary, modifier = Modifier.weight(1f))
                                if (canComment) PiIcon(PiIcons.Pencil, Pi.c.fg2, 16.dp)
                            }
                        }
                    }
                    if (file.truncated) item {
                        Text(stringResource(R.string.review_truncated), style = Pi.t.meta, color = Pi.c.warn,
                            modifier = Modifier.padding(16.dp))
                    }
                    item { Spacer(Modifier.height(24.dp)) }
                }
            }
        }
    }
}

@Composable
internal fun DiffRow(line: DiffLine, gutter: Int, selected: Boolean, marked: Boolean, pan: CodePan, modifier: Modifier) {
    if (line.k == "gap") {
        Text("⋯  ${line.s}", style = Pi.t.monoSmall, color = Pi.c.fg2, maxLines = 1, overflow = TextOverflow.Ellipsis,
            modifier = Modifier.fillMaxWidth().background(Pi.c.surface).padding(horizontal = 14.dp, vertical = 6.dp))
        return
    }
    val (sign, color) = when (line.k) {
        "add" -> "+" to Pi.c.ok
        "del" -> "−" to Pi.c.bad
        else -> " " to Pi.c.fg2
    }
    val bg = when {
        selected -> Pi.c.blue.copy(alpha = .16f)
        sign == " " -> Pi.c.bg
        else -> color.copy(alpha = .09f)
    }
    val number = { n: Int? -> n?.toString().orEmpty().padStart(gutter) }
    val mono = Pi.t.mono.copy(fontSize = 12.sp, lineHeight = 20.sp)
    Row(modifier.fillMaxWidth().background(bg).heightIn(min = 29.dp).padding(end = 12.dp, top = 4.dp, bottom = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(7.dp)) {
        Spacer(Modifier.width(3.dp).height(20.dp).background(if (marked || selected) Pi.c.blue else androidx.compose.ui.graphics.Color.Transparent))
        Text("${number(line.o)} ${number(line.n)}", style = mono, color = Pi.c.fg2, softWrap = false)
        Text(sign, style = mono, color = color)
        CodeText(AnnotatedString(line.s), pan, Modifier.weight(1f))
    }
}

@Composable
private fun ReviewNotes(book: ReviewBook, canComment: Boolean) {
    var remove by remember { mutableStateOf<LineComment?>(null) }
    PiSheet({ book.notesOpen = false }) {
        LazyColumn(Modifier.fillMaxWidth().padding(horizontal = 20.dp)) {
            item {
                SheetTitle(stringResource(R.string.reader_comments))
                Text(stringResource(R.string.reader_kept), style = Pi.t.secondary, color = Pi.c.fg2,
                    modifier = Modifier.padding(bottom = 10.dp))
            }
            itemsIndexed(book.comments) { _, note ->
                Hairline()
                Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    val scope = stringResource(if (note.source?.scope == "turn") R.string.review_scope_turn else R.string.review_scope_git)
                    ReaderTitle(note.path + note.label?.let { ":$it" }.orEmpty(), scope, Modifier.weight(1f))
                    if (canComment) IconAction(PiIcons.Pencil, stringResource(R.string.outbox_edit), { book.change(note) })
                    IconAction(PiIcons.Trash, stringResource(R.string.review_remove_comment), { remove = note }, Pi.c.bad)
                }
                Text(note.quote.take(3).joinToString("\n") { it.take(250) }, style = Pi.t.monoSmall, color = Pi.c.fg2,
                    maxLines = 3, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).background(Pi.c.surface).padding(10.dp))
                Text(note.text, style = Pi.t.body, color = Pi.c.fg, modifier = Modifier.padding(vertical = 12.dp))
            }
            item { Spacer(Modifier.height(24.dp)) }
        }
        remove?.let { note ->
            ConfirmActionSheet(stringResource(R.string.reader_remove), note.text,
                stringResource(R.string.canvas_remove), { book.remove(note); remove = null }, { remove = null })
        }
    }
}
