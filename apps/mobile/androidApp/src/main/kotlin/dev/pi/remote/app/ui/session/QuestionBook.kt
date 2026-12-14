package dev.pi.remote.app.ui.session

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dev.pi.remote.R
import dev.pi.remote.app.data.RemoteRepository
import dev.pi.remote.protocol.UiAskQuestions
import dev.pi.remote.protocol.UiEditor
import dev.pi.remote.protocol.UiRequest
import dev.pi.remote.protocol.UiResponse
import kotlinx.coroutines.launch

internal data class AnswerDraft(
    val selected: List<String> = emptyList(),
    val custom: String = "",
    val useCustom: Boolean = false,
) {
    val answered get() = if (useCustom) custom.isNotBlank() else selected.isNotEmpty()
}

internal class QuestionDraft(val request: UiRequest) {
    var text by mutableStateOf((request as? UiEditor)?.prefill.orEmpty())
    var picked by mutableStateOf<Int?>(null)
    var answers by mutableStateOf(List((request as? UiAskQuestions)?.questions?.size ?: 0) { AnswerDraft() })
    var tab by mutableStateOf(0)
}

/** Scoped to this navigation entry. Keep editor contents out of the saved-state bundle and
 * do not share drafts with a similarly named request from another computer. */
internal class QuestionBook : ViewModel() {
    private val drafts = mutableMapOf<String, QuestionDraft>()
    var deferred by mutableStateOf(setOf<String>())
        private set
    var busy by mutableStateOf<String?>(null)
        private set
    var error by mutableStateOf<Pair<String, Int>?>(null)
        private set

    fun draft(request: UiRequest): QuestionDraft {
        val current = drafts[request.id]
        if (current?.request == request) return current
        return QuestionDraft(request).also { drafts[request.id] = it }
    }

    fun retain(requests: List<UiRequest>) {
        val pending = requests.mapTo(mutableSetOf()) { it.id }
        drafts.keys.retainAll(pending)
        deferred = deferred.intersect(pending)
        if (error?.first !in pending) error = null
    }

    fun later(id: String) { if (busy != id) deferred = deferred + id }
    fun resume() { deferred = emptySet() }

    fun submit(repo: RemoteRepository, host: String?, session: String, id: String, answer: UiResponse?) {
        if (host == null || host != repo.active.value?.hostId || busy != null || !repo.canWrite) return
        busy = id
        error = null
        viewModelScope.launch {
            try {
                val ok = if (answer == null) repo.cancelUi(session, id) else repo.respondUi(session, answer)
                if (host != repo.active.value?.hostId) return@launch
                if (ok) {
                    drafts.remove(id)
                    // The submit target may be replaced by the next confirmation or a draft's Send
                    // button. Do not let the second tap of the same gesture activate that target.
                    kotlinx.coroutines.delay(380)
                } else if (repo.timelines.value[session]?.pendingUi?.any { it.id == id } == true) {
                    error = id to if (answer == null) R.string.thread_cancel_failed else R.string.thread_answer_failed
                }
            } finally {
                busy = null
            }
        }
    }
}
