package dev.pi.remote.app.ui.session

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.data.PromptAttachments
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.SearchInput
import dev.pi.remote.app.ui.SheetTitle
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.app.ui.dividerLabel
import dev.pi.remote.app.ui.inbox.compactPreview
import dev.pi.remote.canvas.CanvasQuote
import dev.pi.remote.protocol.Turn
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

/** Both the directory and the scrubber address chronological indices, not LazyColumn slots.
 * Slot 0 is bottom padding and the optimistically submitted bubble may occupy slot 1. */
internal class ThreadSlots(val size: Int, pending: Boolean) {
    private val first = if (pending) 2 else 1
    fun slot(index: Int): Int = first + size - 1 - index
    fun index(slot: Int): Int = (size - 1 - (slot - first).coerceAtLeast(0)).coerceAtLeast(0)

    suspend fun reveal(index: Int, state: LazyListState) {
        if (index !in 0 until size) return
        val position = slot(index)
        state.scrollToItem(position)
        // In a reversed list scrollToItem docks the END of an item at the bottom. Align its
        // leading edge instead, especially for long answers where the question is off-screen.
        val info = state.layoutInfo
        val item = info.visibleItemsInfo.firstOrNull { it.index == position } ?: return
        val inset = (info.viewportSize.height / 32).coerceAtLeast(0)
        state.scrollToItem(position, item.size - info.viewportSize.height + inset)
    }
}

internal data class ThreadHit(val id: String, val at: Long?, val prompt: String, val excerpt: String)

internal fun threadPrompt(raw: String): String {
    val (message, files) = PromptAttachments.split(raw)
    val (body, quote) = CanvasQuote.split(message)
    return if (files.isEmpty() || quote != null) body else (listOf(body) + files.map { it.name }).filter(String::isNotBlank).joinToString(" · ")
}

private fun excerpt(text: String, at: Int): String {
    val start = (at - 28).coerceAtLeast(0)
    val first = if (start > 0 && text[start].isLowSurrogate()) start - 1 else start
    val body = compactPreview(text.substring(first, minOf(text.length, first + 250)))
    return if (first != 0) "…$body" else body
}

internal fun threadHit(turn: Turn, query: String): ThreadHit? {
    val prompt = threadPrompt(turn.user.text)
    val answer = turn.answer.ifBlank { turn.error?.text.orEmpty() }
    val questionAt = prompt.indexOf(query, ignoreCase = true)
    val answerAt = answer.indexOf(query, ignoreCase = true)
    if (questionAt < 0 && answerAt < 0) return null
    return ThreadHit(turn.id, turn.startedAt, excerpt(prompt, questionAt), excerpt(answer, answerAt))
}

/** Bound each explicit search to eight history pages. Scrolling normally fetches just one.
 * A changed anchor confirms real progress before another request is allowed. */
internal data class EarlierSearch(val matches: Int, val previous: String?, val remaining: Int = 8) {
    fun advance(first: String?, found: Int): EarlierSearch? =
        if (first == null || first == previous || found > matches || remaining <= 0) null
        else copy(previous = first, remaining = remaining - 1)
}

private data class ThreadResults(val query: String, val first: String?, val hits: List<ThreadHit>)

@Composable
internal fun ThreadOutline(
    turns: List<Turn>, activeId: String?, hasOlder: Boolean, loading: Boolean, failed: Boolean, online: Boolean,
    onLoad: () -> Unit, onJump: (String) -> Unit, onDismiss: () -> Unit,
) {
    var value by rememberSaveable { mutableStateOf("") }
    var scan by remember { mutableStateOf<ThreadResults?>(null) }
    val query = value.trim()
    val results = rememberLazyListState()
    val first = turns.firstOrNull()?.anchor
    val visible = scan?.takeIf { it.query == query }?.hits
    var earlier by remember(query, online) { mutableStateOf<EarlierSearch?>(null) }
    // A streaming answer is indexed when it settles, not on every partial token.
    LaunchedEffect(query, turns.size, first, turns.lastOrNull()?.id, turns.lastOrNull()?.status) {
        if (query.isNotEmpty() && scan?.query != query) delay(120)
        val hits = withContext(Dispatchers.Default) {
            turns.asReversed().mapNotNull {
                ensureActive()
                threadHit(it, query)
            }
        }
        scan = ThreadResults(query, first, hits)
    }
    LaunchedEffect(earlier, scan, hasOlder, first, loading, failed, online) {
        val search = earlier ?: return@LaunchedEffect
        if (loading) return@LaunchedEffect
        if (!online || !hasOlder || failed) {
            earlier = null
            return@LaunchedEffect
        }
        if (visible == null || scan?.first != first) return@LaunchedEffect
        if (search.previous == first) return@LaunchedEffect
        earlier = search.advance(first, visible.size)
        if (earlier != null) onLoad()
    }
    LaunchedEffect(query) { results.scrollToItem(0) }
    PiSheet(onDismiss) {
        Column(Modifier.fillMaxWidth().height(640.dp).padding(horizontal = 18.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                SheetTitle(stringResource(R.string.thread_anchor), Modifier.weight(1f))
                IconAction(PiIcons.X, stringResource(R.string.close), onDismiss)
            }
            SearchInput(value, { value = it }, stringResource(R.string.thread_jump_hint))
            Text(
                when {
                    visible == null -> stringResource(R.string.thread_searching)
                    earlier != null -> stringResource(R.string.thread_progress, turns.size)
                    query.isNotEmpty() && hasOlder -> stringResource(R.string.thread_scan_status, visible.size, turns.size)
                    query.isNotEmpty() -> stringResource(R.string.thread_many, visible.size)
                    hasOlder -> stringResource(R.string.thread_loaded, turns.size)
                    else -> stringResource(R.string.thread_total, turns.size)
                },
                style = Pi.t.meta, color = Pi.c.fg3, modifier = Modifier.padding(vertical = 10.dp),
            )
            LazyColumn(state = results, modifier = Modifier.weight(1f).fillMaxWidth()) {
                if (visible.isNullOrEmpty()) {
                    item {
                        Box(Modifier.fillMaxWidth().padding(vertical = 32.dp), contentAlignment = Alignment.Center) {
                            if (visible == null || earlier != null) Spinner() else Text(
                                stringResource(if (hasOlder) R.string.thread_empty_partial else R.string.thread_empty),
                                style = Pi.t.body, color = Pi.c.fg2)
                        }
                    }
                } else items(visible, key = { it.id }) { hit ->
                    val selected = hit.id == activeId
                    Row(
                        Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp))
                            .then(if (selected) Modifier.background(Pi.c.blue.copy(alpha = 0.09f)) else Modifier)
                            .clickable(role = Role.Button) { onJump(hit.id) }.heightIn(min = 56.dp)
                            .padding(horizontal = 10.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            if (hit.at != null) Text(dividerLabel(hit.at), style = Pi.t.meta, color = if (selected) Pi.c.blue else Pi.c.fg3)
                            if (hit.prompt.isNotBlank()) Text(hit.prompt, style = Pi.t.bodyMedium, color = Pi.c.fg,
                                maxLines = 2, overflow = TextOverflow.Ellipsis)
                            if (hit.excerpt.isNotBlank()) Text(hit.excerpt, style = Pi.t.secondary, color = Pi.c.fg2,
                                maxLines = 2, overflow = TextOverflow.Ellipsis)
                            if (hit.prompt.isBlank() && hit.excerpt.isBlank()) {
                                Text(stringResource(R.string.thread_busy), style = Pi.t.secondary, color = Pi.c.fg2)
                            }
                        }
                        PiIcon(PiIcons.ChevronRight, if (selected) Pi.c.blue else Pi.c.fg3, 16.dp)
                    }
                }
                if (hasOlder) item {
                    if (query.isBlank() || !online || failed) OlderTurns(loading, failed, online, onLoad)
                    else Box(Modifier.fillMaxWidth().padding(6.dp), contentAlignment = Alignment.Center) {
                        if (earlier != null) {
                            QuietButton(stringResource(R.string.thread_stop_search), { earlier = null })
                        } else {
                            QuietButton(stringResource(R.string.thread_search_earlier), {
                                earlier = EarlierSearch(visible?.size ?: 0, null)
                            }, color = Pi.c.blue, enabled = visible != null && !loading)
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun OlderTurns(loading: Boolean, failed: Boolean, online: Boolean, onLoad: () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        if (!online || failed || loading) {
            Text(
                stringResource(when {
                    !online -> R.string.thread_older_offline
                    loading -> R.string.thread_loading_earlier
                    else -> R.string.thread_older_retry
                }),
                style = Pi.t.secondary, color = Pi.c.fg2, textAlign = TextAlign.Center,
            )
        }
        if (online && !loading) QuietButton(stringResource(if (failed) R.string.conn_retry else R.string.older), onLoad, color = Pi.c.blue)
    }
}

@Composable
internal fun ThreadStart(
    ready: Boolean, loaded: Boolean, failed: Boolean, canWrite: Boolean, running: Boolean,
    onRetry: () -> Unit, onCanvas: (() -> Unit)?, onFiles: () -> Unit,
) {
    val empty = loaded && !running && !failed
    val waiting = !failed && !empty && ready
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 22.dp, vertical = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp, Alignment.CenterVertically),
    ) {
        if (waiting) Spinner() else PiIcon(when {
            failed -> PiIcons.Alert
            !loaded -> PiIcons.Wifi
            else -> PiIcons.Sparkles
        }, if (failed) Pi.c.warn else Pi.c.fg2, 26.dp)
        Text(
            stringResource(when {
                failed -> R.string.chat_session_load_failed
                running && ready -> R.string.thread_busy
                empty && canWrite -> R.string.chat_session_empty
                empty -> R.string.thread_no_messages
                !ready -> R.string.chat_session_no_cache
                else -> R.string.chat_session_loading
            }), style = if (waiting) Pi.t.body else Pi.t.heading, color = Pi.c.fg, textAlign = TextAlign.Center,
        )
        if (empty && canWrite) {
            Text(stringResource(R.string.chat_session_empty_hint), style = Pi.t.body, color = Pi.c.fg2,
                textAlign = TextAlign.Center, modifier = Modifier.widthIn(max = 300.dp))
            Row {
                if (onCanvas != null) QuietButton(stringResource(R.string.canvas_title), onCanvas, color = Pi.c.blue, icon = PiIcons.Board)
                if (ready) QuietButton(stringResource(R.string.files_open), onFiles, color = Pi.c.blue, icon = PiIcons.At)
            }
        }
        if (failed && ready) QuietButton(stringResource(R.string.conn_retry), onRetry, color = Pi.c.blue)
    }
}
