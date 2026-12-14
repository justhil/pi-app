package dev.pi.remote.app.ui.inbox

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dev.pi.remote.R
import dev.pi.remote.app.data.RemoteRepository
import kotlinx.coroutines.launch

/** A cold desktop worker may start after rotation. Keep a single request alive and consume its
 * result once, and only on the computer that received it. */
internal class SessionActions : ViewModel() {
    var creating by mutableStateOf<String?>(null)
        private set
    var editing by mutableStateOf<String?>(null)
        private set
    var result by mutableStateOf<Outcome?>(null)
        private set

    data class Outcome(
        val host: String,
        val project: String? = null,
        val open: String? = null,
        val error: Int? = null,
    )

    val busy get() = creating != null || editing != null || result != null

    fun consume() { result = null }

    fun create(repo: RemoteRepository, project: String) {
        val host = repo.active.value?.hostId ?: return
        if (busy || !repo.canWrite) return
        creating = project
        viewModelScope.launch {
            try {
                val key = repo.createSession(project, null)
                result = if (key != null) Outcome(host, project, open = key)
                else Outcome(host, project, error = R.string.inbox_create_error)
            } finally {
                creating = null
            }
        }
    }

    fun rename(repo: RemoteRepository, key: String, title: String) =
        edit(repo, key) { repo.renameSession(key, title).isSuccess }

    fun delete(repo: RemoteRepository, key: String) =
        edit(repo, key) { repo.deleteSession(key).getOrNull() == true }

    private fun edit(repo: RemoteRepository, key: String, request: suspend () -> Boolean) {
        val host = repo.active.value?.hostId ?: return
        if (busy || !repo.canWrite) return
        editing = key
        viewModelScope.launch {
            try {
                val success = request()
                result = Outcome(host, error = if (success) null else R.string.inbox_action_error)
            } finally {
                editing = null
            }
        }
    }
}
