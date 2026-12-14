package dev.pi.remote.app.ui.session

import androidx.compose.foundation.background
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
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.Banner
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.SearchInput
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.app.ui.copyText
import dev.pi.remote.app.ui.rich.FileTarget
import dev.pi.remote.app.ui.rich.highlight
import dev.pi.remote.protocol.FileReadResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

internal class SourcePosition {
    var selection by mutableStateOf<ReviewSelection?>(null)
    var wrap by mutableStateOf(true)
    var searching by mutableStateOf(false)
    var pattern by mutableStateOf("")
    var hit by mutableStateOf(0)

    fun endSearch() {
        searching = false
        pattern = ""
        hit = 0
    }

    companion object {
        val Saver = listSaver<SourcePosition, Any>(
            save = {
                listOf(it.selection?.anchor ?: -1, it.selection?.cursor ?: -1, it.wrap, it.searching,
                    it.pattern.take(1024), it.hit)
            },
            restore = { saved ->
                SourcePosition().apply {
                    if (saved[0] as Int >= 0) selection = ReviewSelection(saved[0] as Int, saved[1] as Int)
                    wrap = saved[2] as Boolean
                    searching = saved[3] as Boolean
                    pattern = saved[4] as String
                    hit = saved[5] as Int
                }
            },
        )
    }
}

/** The same searchable, numbered reader as project files, without a file path or an RPC. */
@Composable
internal fun CodePreview(language: String, value: String, onClose: () -> Unit) {
    val position = rememberSaveable(value, saver = SourcePosition.Saver) { SourcePosition() }
    var text by remember(value) { mutableStateOf<SourceText?>(null) }
    LaunchedEffect(value) { text = withContext(Dispatchers.Default) { SourceText(value) } }
    SourceReader(position, language.ifBlank { "text" }, language, value, text, onClose)
}

@Composable
internal fun FilePreviewScreen(
    book: ProjectFiles,
    canWrite: Boolean,
    connected: Boolean,
    load: suspend (String) -> Result<FileReadResult>,
    onInsert: (String) -> Boolean,
) {
    val target = book.preview ?: return
    val revision = book.readRevision
    LaunchedEffect(revision, connected) { book.read(revision, load) }
    val name = target.path.substringAfterLast('/')
    SourceReader(book.reading, name, name.substringAfterLast('.', "").lowercase(), book.document?.content, book.text,
        { book.show(null) }, book, onInsert.takeIf { canWrite })
}

@Composable
private fun SourceReader(
    reading: SourcePosition, name: String, lang: String, value: String?, source: SourceText?, onClose: () -> Unit,
    book: ProjectFiles? = null, onInsert: ((String) -> Boolean)? = null,
) {
    val target = book?.preview
    val result = book?.document
    val range = reading.selection?.range
    val list = rememberLazyListState()
    val canWrite = book != null && onInsert != null
    var jumped by rememberSaveable(book?.readRevision) { mutableStateOf(book == null) }
    LaunchedEffect(source, target) {
        if (source != null && !jumped) {
            if (range != null) list.scrollToItem((source.rowFor(range.first) - 2).coerceAtLeast(0))
            jumped = true
        }
    }

    fun back() {
        when {
            reading.searching -> reading.endSearch()
            range != null && target?.lineStart == null -> reading.selection = null
            else -> onClose()
        }
    }
    ReaderDialog(::back) {
        val context = LocalContext.current
        val haptic = LocalHapticFeedback.current
        val focus = LocalFocusManager.current
        val tokens = Pi.c
        val path = target?.path ?: name
        val query = reading.pattern.trim()
        val pan = rememberCodePan(reading.wrap, source)
        var hits by remember(source, query) { mutableStateOf<List<Int>?>(null) }
        val active = hits?.getOrNull(reading.hit)
        LaunchedEffect(source, query) {
            if (source != null && query.isNotBlank()) {
                delay(140)
                hits = withContext(Dispatchers.Default) { source.search(query) }
            }
        }
        LaunchedEffect(active, query) {
            if (active != null) {
                pan.reset()
                list.scrollToItem(active)
            }
        }
        BoxWithConstraints(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
            val small = maxHeight < 245.dp
            Column(Modifier.widthIn(max = 1120.dp).fillMaxWidth().fillMaxHeight()) {
                if (!reading.searching) {
                    Row(Modifier.fillMaxWidth().heightIn(min = 54.dp).padding(horizontal = 4.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        IconAction(PiIcons.X, stringResource(R.string.close), onClose)
                        val meta = listOfNotNull(
                            if (book == null && source != null) androidx.compose.ui.res.pluralStringResource(
                                R.plurals.review_lines_count, source.lineCount, source.lineCount,
                            ) else null,
                            path.substringBeforeLast('/', "").ifEmpty { null },
                            result?.takeUnless { it.binary == true }?.let { formatSize(it.size) },
                        ).joinToString(" · ")
                        ReaderTitle(name, meta, Modifier.weight(1f))
                        if (source != null && source.rowCount > 0) {
                            IconAction(PiIcons.Search, stringResource(R.string.reader_find), { reading.searching = true })
                            WrapAction(reading.wrap) { reading.wrap = it }
                            if (value != null) IconAction(PiIcons.Copy,
                                stringResource(when {
                                    book == null -> R.string.copy
                                    result?.truncated == true -> R.string.reader_copy_preview
                                    else -> R.string.reader_copy_all
                                }),
                                { context.copyText(value) })
                        }
                    }
                } else {
                    Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        IconAction(PiIcons.ChevronLeft, stringResource(R.string.back), reading::endSearch)
                        SearchInput(reading.pattern, { reading.pattern = it; reading.hit = 0 }, stringResource(R.string.reader_jump),
                            Modifier.weight(1f), focus = true)
                        if (query.isNotEmpty()) MatchCounter(hits, reading.hit) { index ->
                            focus.clearFocus()
                            reading.hit = index
                        }
                    }
                }
                Hairline()
                if (book?.missingLine == true) {
                    Banner(stringResource(R.string.reader_target_missing), stringResource(R.string.close)) { book.missingLine = false }
                } else if (result?.truncated == true && !small) Banner(stringResource(R.string.reader_partial))
                Box(Modifier.weight(1f)) {
                    when {
                        book?.unavailable == true -> ReaderState(R.string.file_preview_failed) { book.show(target) }
                        result?.binary == true -> ReaderState(R.string.review_binary)
                        source == null -> ReaderState(null)
                        source.rowCount == 0 -> ReaderState(R.string.reader_empty_file)
                        else -> {
                            val digits = source.lineCount.toString().length.coerceAtLeast(2)
                            LazyColumn(Modifier.fillMaxSize().codeGestures(pan), state = list) {
                                items(source.rowCount) { index ->
                                    val row = remember(source, index) { source.row(index) }
                                    val selected = range?.contains(row.number) == true
                                    val matched = active == index
                                    val styled = remember(row, lang, tokens) {
                                        if (!row.continuation && row.text.length <= 400) highlight(row.text, lang, tokens)
                                        else AnnotatedString(row.text)
                                    }
                                    val color = when {
                                        matched -> Pi.c.warn.copy(alpha = .14f)
                                        selected -> Pi.c.blue.copy(alpha = .12f)
                                        else -> Pi.c.bg
                                    }
                                    fun pick(restart: Boolean) {
                                        focus.clearFocus()
                                        reading.selection = if (restart) ReviewSelection(row.number)
                                        else reading.selection?.copy(cursor = row.number) ?: ReviewSelection(row.number)
                                    }
                                    val label = stringResource(R.string.reader_selection)
                                    Row(
                                        Modifier.fillMaxWidth().background(color)
                                            .combinedClickable(onClickLabel = label, onLongClickLabel = label,
                                                onClick = { pick(false) },
                                                onLongClick = {
                                                    haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                                    pick(true)
                                                })
                                            .heightIn(min = 29.dp).padding(top = 4.dp, bottom = 4.dp, end = 14.dp),
                                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                                    ) {
                                        Spacer(Modifier.width(3.dp).height(20.dp).background(when {
                                            matched -> Pi.c.warn
                                            selected -> Pi.c.blue
                                            else -> color
                                        }))
                                        Text((if (row.continuation) "·" else row.number.toString()).padStart(digits),
                                            style = Pi.t.mono.copy(fontSize = 12.sp, lineHeight = 20.sp),
                                            color = if (selected) Pi.c.blue else Pi.c.fg2, softWrap = false)
                                        CodeText(styled, pan, Modifier.weight(1f))
                                    }
                                }
                                item { Spacer(Modifier.height(24.dp)) }
                            }
                        }
                    }
                }
                if (range != null && source != null) {
                    val start = range.first
                    val end = range.last
                    val label = if (start == end) "$start" else "$start-$end"
                    if (!(small && reading.searching)) {
                        ReaderSelectionBar(stringResource(R.string.review_lines, label),
                            clear = { reading.selection = null },
                            comment = if (canWrite) ({ book.commenting = true }) else null,
                            cite = if (canWrite) ({ book.cite(FileTarget(path, start, end).mentionRef(), onInsert) }) else null,
                            copy = { context.copyText(source.text(range)) })
                    }
                    if (canWrite && book.commenting) {
                        val quote = remember(source, range) { source.quote(range) }
                        LineNoteEditor("$name:$label", quote, "", book.draft, { book.draft = it },
                            { book.commenting = false; book.draft = "" }, {
                                val note = LineComment(path, start, end, label, quote, book.draft)
                                book.cite(formatLineComments(listOf(note)), onInsert)
                            }, R.string.reader_draft, canWrite)
                    }
                }
            }
        }
    }
}

@Composable
private fun MatchCounter(hits: List<Int>?, active: Int, go: (Int) -> Unit) {
    if (hits == null) {
        Box(Modifier.width(48.dp), contentAlignment = Alignment.Center) { Spinner() }
        return
    }
    val count = minOf(SourceText.MAX_HITS, hits.size)
    val more = if (hits.size > count) "+" else ""
    val label = if (count == 0) stringResource(R.string.reader_not_found) else "${active + 1}/$count$more"
    Text(label, style = Pi.t.meta, color = Pi.c.fg2, modifier = Modifier.padding(horizontal = 8.dp), maxLines = 1)
    if (count > 1) {
        IconAction(PiIcons.ArrowUp, stringResource(R.string.reader_match_prev), { go((active + count - 1) % count) }, size = 17.dp)
        IconAction(PiIcons.ArrowDown, stringResource(R.string.reader_match_next), { go((active + 1) % count) }, size = 17.dp)
    }
}
