package dev.pi.remote.app.ui.session

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import dev.pi.remote.protocol.DiffLine
import dev.pi.remote.protocol.ReviewDiffResult
import kotlinx.coroutines.ensureActive
import kotlin.coroutines.coroutineContext

data class ReviewTarget(val scope: String, val turnId: String? = null, val path: String? = null)

data class LineComment(
    val path: String,
    val from: Int,
    val to: Int,
    val label: String?,
    val quote: List<String>,
    val text: String,
    val source: ReviewTarget? = null,
    val lines: List<DiffLine> = emptyList(),
) {
    /** Index alone is not stable across a new diff or between turn and working tree. */
    internal fun matches(here: ReviewTarget, current: List<DiffLine>): Boolean =
        source == here && path == here.path && from in current.indices && to in from..current.lastIndex &&
            current.subList(from, to + 1) == lines
}

fun lineRangeLabel(lines: List<DiffLine>): String? {
    val visible = lines.filter { it.k != "gap" }
    val numbers = visible.mapNotNull { it.n }.ifEmpty { visible.mapNotNull { it.o } }
    if (numbers.isEmpty()) return null
    val first = numbers.first()
    val last = numbers.last()
    return when {
        last < first -> null
        first == last -> first.toString()
        else -> "$first-$last"
    }
}

internal const val QUOTE_LINES = 12

/** Keep the comment verbatim. Quotes are limited independently, including minified code. */
internal fun codeQuote(lines: List<String>): List<String> {
    val quote = mutableListOf<String>()
    var remaining = 2048
    for (line in lines.take(QUOTE_LINES)) {
        if (remaining == 0) break
        val end = minOf(remaining, line.length)
        val size = if (end < line.length && line[end - 1].isHighSurrogate()) end - 1 else end
        quote.add(line.take(size) + if (size < line.length) "…" else "")
        remaining -= size
        if (size < line.length) break
    }
    if (lines.size > quote.size) quote.add("…")
    return quote
}

fun formatLineComments(comments: List<LineComment>): String = comments.joinToString("\n") { c ->
    val quote = codeQuote(c.quote).joinToString("") { "\n  > $it" }
    "- " + c.path + c.label?.let { ":$it" }.orEmpty() + ": " + c.text.trim() + quote
}

internal data class ReviewSelection(val anchor: Int, val cursor: Int = anchor) {
    val range: IntRange get() = minOf(anchor, cursor)..maxOf(anchor, cursor)
    fun pick(lines: List<DiffLine>): List<DiffLine> =
        if (anchor !in lines.indices || cursor !in lines.indices) emptyList()
        else lines.subList(range.first, range.last + 1).filter { it.k != "gap" }
}

internal data class ReviewEdit(val note: LineComment, val at: Int? = null)

/** Scoped to this host + chat's navigation entry. Rotation keeps unsaved text and its exact
 * selection. Closing releases the diff. Only annotated snippets survive while in the chat. */
internal class ReviewBook : ViewModel() {
    var target by mutableStateOf<ReviewTarget?>(null)
        private set
    var here by mutableStateOf(ReviewTarget("git"))
        private set
    var list by mutableStateOf<ReviewDiffResult?>(null)
        private set
    var detail by mutableStateOf<ReviewDiffResult?>(null)
        private set
    var failed by mutableStateOf(false)
        private set
    var revision by mutableStateOf(0)
        private set
    var selection by mutableStateOf<ReviewSelection?>(null)
        private set
    var edit by mutableStateOf<ReviewEdit?>(null)
        private set
    var draft by mutableStateOf("")
    var query by mutableStateOf("")
    var searching by mutableStateOf(false)
    var notesOpen by mutableStateOf(false)
    var wrap by mutableStateOf(true)
    private val notes = mutableStateListOf<LineComment>()
    val comments: List<LineComment> get() = notes

    fun open(start: ReviewTarget) {
        if (target != null) return
        target = start
        visit(start.scope, start.path)
    }

    fun visit(scope: String, path: String?) {
        val start = target ?: return
        if (edit != null) return
        val next = ReviewTarget(scope, start.turnId.takeIf { scope == "turn" }, path)
        if (scope != here.scope) {
            list = null
            query = ""
            searching = false
        }
        here = next
        notesOpen = false
        refresh()
    }

    fun refresh() {
        if (edit != null) return
        selection = null
        detail = null
        if (here.path == null) list = null
        failed = false
        revision++
    }

    suspend fun fetch(request: Int, load: suspend (String, String?, String?) -> Result<ReviewDiffResult>) {
        if (target == null || request != revision || (here.path == null && list != null) || detail != null) return
        val source = here
        val result = load(source.scope, source.turnId, source.path).getOrNull()
        coroutineContext.ensureActive()
        if (request != revision || target == null) return
        if (result == null || source.path != null && result.file?.path != source.path) {
            failed = true
            return
        }
        failed = false
        list = result.copy(file = null)
        if (source.path != null) detail = result
    }

    fun select(i: Int, restart: Boolean) {
        val line = detail?.file?.lines?.getOrNull(i) ?: return
        if (edit != null || line.k == "gap") return
        selection = if (restart) ReviewSelection(i) else selection?.copy(cursor = i) ?: ReviewSelection(i)
    }

    fun clearSelection() { if (edit == null) selection = null }

    fun write() {
        val path = here.path ?: return
        val lines = detail?.file?.lines ?: return
        val selected = selection ?: return
        val picked = selected.pick(lines)
        if (picked.isEmpty() || edit != null) return
        val range = selected.range
        val note = LineComment(
            path, range.first, range.last, lineRangeLabel(picked),
            picked.take(QUOTE_LINES + 1).map { it.s }, "", here, lines.subList(range.first, range.last + 1).toList(),
        )
        draft = ""
        edit = ReviewEdit(note)
    }

    fun change(note: LineComment) {
        val index = notes.indexOfFirst { it === note }
        if (index < 0 || edit != null) return
        draft = note.text
        edit = ReviewEdit(note, index)
    }

    fun cancelEdit() {
        edit = null
        draft = ""
    }

    fun save() {
        val editing = edit ?: return
        val text = draft.trim().takeIf { it.isNotEmpty() } ?: return
        val next = editing.note.copy(text = text)
        if (editing.at != null) notes[editing.at] = next else notes.add(next)
        cancelEdit()
        selection = null
    }

    fun remove(note: LineComment) {
        if (edit != null) return
        val index = notes.indexOfFirst { it === note }
        if (index >= 0) notes.removeAt(index)
        if (notes.isEmpty()) notesOpen = false
    }

    fun insert(accept: (String) -> Boolean) {
        if (edit != null || notes.isEmpty() || target == null || !accept(formatLineComments(notes))) return
        notes.clear()
        close()
    }

    fun close() {
        if (edit != null) return
        revision++
        target = null
        list = null
        detail = null
        selection = null
        query = ""
        searching = false
        notesOpen = false
    }
}
