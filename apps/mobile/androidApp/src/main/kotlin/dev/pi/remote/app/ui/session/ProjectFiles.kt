package dev.pi.remote.app.ui.session

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import dev.pi.remote.app.ui.rich.FileTarget
import dev.pi.remote.protocol.FileEntry
import dev.pi.remote.protocol.FileListResult
import dev.pi.remote.protocol.FileReadResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlin.coroutines.coroutineContext

/** Per host and session. File text is never written to saved instance state. */
internal class ProjectFiles : ViewModel() {
    var browsing by mutableStateOf(false)
    var path by mutableStateOf("")
        private set
    var query by mutableStateOf("")
        private set
    var listing by mutableStateOf<FileListResult?>(null)
        private set
    var failed by mutableStateOf(false)
        private set
    var revision by mutableStateOf(0)
        private set
    private val selected = mutableStateListOf<String>()
    val picked: List<String> get() = selected
    var reviewing by mutableStateOf(false)
    var inserted by mutableStateOf(false)
    val showingQuery get() = query.isNotBlank()

    fun folder(dir: String) {
        path = dir
        query = ""
        refresh()
    }

    fun find(text: String) {
        val changed = query.trim() != text.trim()
        query = text
        if (changed) refresh()
    }

    fun refresh() {
        listing = null
        failed = false
        revision++
    }

    suspend fun fetch(
        request: Int,
        load: suspend (String) -> FileListResult?,
        search: suspend (String) -> List<FileEntry>?,
    ) {
        if (!browsing || revision != request || listing != null) return
        val term = query.trim()
        val value = if (term.isEmpty()) load(path.ifEmpty { "." }) else {
            delay(180)
            search(term)?.let { FileListResult(it, false) }
        }
        coroutineContext.ensureActive()
        if (request != revision || !browsing) return
        failed = value == null
        listing = value
    }

    fun toggle(path: String) {
        if (!selected.remove(path)) selected.add(path)
        if (selected.isEmpty()) reviewing = false
        inserted = false
    }

    fun insert(accept: (List<String>) -> Boolean) {
        if (browsing && selected.isNotEmpty() && accept(selected.toList())) close()
    }

    fun close() {
        browsing = false
        reviewing = false
        inserted = false
        selected.clear()
        folder("")
    }

    var preview by mutableStateOf<FileTarget?>(null)
        private set
    var document by mutableStateOf<FileReadResult?>(null)
        private set
    var text by mutableStateOf<SourceText?>(null)
        private set
    var unavailable by mutableStateOf(false)
        private set
    var readRevision by mutableStateOf(0)
        private set
    val reading = SourcePosition()
    val selection get() = reading.selection
    var missingLine by mutableStateOf(false)
    var commenting by mutableStateOf(false)
    var draft by mutableStateOf("")

    fun show(target: FileTarget?) {
        if (commenting) return
        readRevision++
        preview = target
        document = null
        text = null
        unavailable = false
        reading.selection = null
        missingLine = false
        draft = ""
        reading.endSearch()
    }

    suspend fun read(request: Int, load: suspend (String) -> Result<FileReadResult>) {
        val target = preview ?: return
        if (request != readRevision || document != null) return
        val result = load(target.path).getOrNull()?.takeIf { it.path == target.path }
        coroutineContext.ensureActive()
        if (request != readRevision) return
        val source = result?.takeIf { it.binary != true }?.let { withContext(Dispatchers.Default) { SourceText(it.content) } }
        if (request != readRevision) return
        document = result
        text = source
        unavailable = result == null
        reading.selection = source?.selection(target)
        missingLine = source != null && target.lineStart != null && selection == null
    }

    fun cite(value: String, accept: (String) -> Boolean) {
        if (preview == null || !accept(value)) return
        commenting = false
        show(null)
        if (browsing) {
            if (picked.isEmpty()) close() else inserted = true
        }
    }
}
