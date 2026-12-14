package dev.pi.remote.app.ui.session

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dev.pi.remote.app.data.RemoteRepository
import dev.pi.remote.app.data.SessionSettings
import dev.pi.remote.app.data.SettingChange
import dev.pi.remote.protocol.PurgeSend
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** One instance per open conversation. A rotation preserves an in-flight change, while leaving
 * the conversation cannot apply a response to the next one. */
internal class SessionControls : ViewModel() {
    private var request: Job? = null
    private var reload = false
    private var host: String? = null
    private var session = ""
    var state by mutableStateOf(SessionSettings())
        private set
    var initialised by mutableStateOf(false)
        private set
    var saving by mutableStateOf(false)
        private set
    var failed by mutableStateOf(false)
        private set
    var loading by mutableStateOf(false)
        private set
    var persona by mutableStateOf<String?>(null)
        private set
    var mode by mutableStateOf("replace")
        private set
    val enabled get() = state.purge?.session?.locked == "on"
    val selected get() = state.purge?.let { p ->
        p.personas.firstOrNull { it.id == persona } ?: p.personas.firstOrNull { it.id == p.defaultPersonaId } ?: p.personas.firstOrNull()
    }

    fun bind(repo: RemoteRepository, key: String) {
        val active = repo.active.value?.hostId
        if (session == key && host == active) return
        session = key
        host = active
        request?.cancel()
        initialised = false
        saving = false
        failed = false
        loading = false
        reload = false
        state = SessionSettings.cached(repo.hostMeta.value, key, repo.timelines.value[key]?.state)
        persona = state.purge?.defaultPersonaId
        mode = state.purge?.defaultMode ?: "replace"
    }

    fun clearError() { failed = false }

    fun sendOptions(): PurgeSend? {
        // Until the session's own setting has been read, inherit it on the computer.
        if (state.purge?.session == null || selected == null) return null
        return PurgeSend(enabled, selected?.id, mode)
    }

    fun request(repo: RemoteRepository, change: SettingChange? = null) {
        if (repo.active.value?.hostId != host || session.isEmpty()) return
        if (saving) {
            if (change == null) reload = true
            return
        }
        if (change != null && !repo.canWrite) return
        request?.cancel()
        if (change != null) failed = false
        val key = session
        val source = host
        saving = change != null
        loading = change == null
        request = viewModelScope.launch {
            val confirmed = repo.sessionSettings(key, state, change)
            if (source != host || key != session || source != repo.active.value?.hostId) return@launch
            if (confirmed != null) {
                state = confirmed
                val p = confirmed.purge
                if (p != null) {
                    val choice = change as? SettingChange.Persona
                    val id = p.session?.personaId ?: choice?.id ?: persona
                    persona = id?.takeIf { p.personas.any { row -> row.id == it } } ?: p.defaultPersonaId
                    mode = p.session?.mode ?: choice?.mode ?: if (initialised) mode else p.defaultMode
                }
                initialised = true
            } else if (change != null) {
                failed = true
                reload = true
            }
            saving = false
            loading = false
            if (reload) {
                reload = false
                request = null
                request(repo)
            }
        }
    }
}
