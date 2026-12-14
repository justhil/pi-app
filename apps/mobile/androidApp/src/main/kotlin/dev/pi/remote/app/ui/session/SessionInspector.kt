package dev.pi.remote.app.ui.session

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dev.pi.remote.app.data.PromptAttachments
import dev.pi.remote.app.data.RemoteRepository
import dev.pi.remote.net.HostConnection
import dev.pi.remote.protocol.BranchInfo
import dev.pi.remote.protocol.ReviewDiffResult
import dev.pi.remote.protocol.SessionStatsResult
import dev.pi.remote.sync.SessionTimeline
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal enum class HistoryAction { SWITCH, REWIND, FORK }

internal fun historyAvailable(ready: Boolean, write: Boolean, timeline: SessionTimeline?): Boolean =
    ready && write && timeline != null && !timeline.state.running && timeline.turns.lastOrNull()?.running != true

/** A single owner for the lightweight panel requests and any in-flight history mutation.
 * UI recreation may resume observing requests, but it must never replay a mutation. */
internal class SessionInspector : ViewModel() {
    data class Result(
        val action: HistoryAction, val ok: Boolean, val open: String? = null, val restore: String? = null,
    )

    var stats by mutableStateOf<SessionStatsResult?>(null)
        private set
    var changes by mutableStateOf<ReviewDiffResult?>(null)
        private set
    var branches by mutableStateOf<List<BranchInfo>?>(null)
        private set
    var branchSheet by mutableStateOf(false)
    var branchesFailed by mutableStateOf(false)
        private set
    var statsFailed by mutableStateOf(false)
        private set
    var loading by mutableStateOf(false)
        private set
    var action by mutableStateOf<HistoryAction?>(null)
        private set
    var result by mutableStateOf<Result?>(null)
        private set
    private var detailsRequest: Job? = null
    private var treeRequest: Job? = null

    fun consume() { result = null }

    private fun RemoteRepository.reachable(host: String): Boolean =
        active.value?.hostId == host && connection.value is HostConnection.State.Ready

    /** The session may still be opening when the panel first comes into view. */
    private suspend fun <T> fetch(repo: RemoteRepository, host: String, load: suspend () -> T?): T? {
        repeat(2) { attempt ->
            if (!repo.reachable(host)) return null
            val received = load()
            if (received != null && repo.reachable(host)) return received
            if (attempt == 0) delay(650)
        }
        return null
    }

    fun refresh(repo: RemoteRepository, host: String?, session: String) {
        if (host == null || !repo.reachable(host)) return
        refreshBranches(repo, host, session)
        if (detailsRequest?.isActive == true) return
        loading = true
        statsFailed = false
        detailsRequest = viewModelScope.launch {
            launch { changes = fetch(repo, host) { repo.reviewDiff(session, "git").getOrNull() } }
            try {
                // Usage is meaningful even when the client cannot estimate the context window.
                stats = fetch(repo, host) { repo.sessionStats(session) }
                statsFailed = stats == null
            } finally {
                loading = false
            }
        }
    }

    fun refreshBranches(repo: RemoteRepository, host: String?, session: String) {
        if (host == null || treeRequest?.isActive == true) return
        branchesFailed = false
        treeRequest = viewModelScope.launch {
            branches = fetch(repo, host) { repo.branches(session).getOrNull() }
            branchesFailed = branches == null
        }
    }

    fun change(repo: RemoteRepository, host: String?, session: String, kind: HistoryAction, id: String) {
        if (action != null || result != null || host == null || id.isBlank()) return
        if (!historyAvailable(repo.reachable(host), repo.canWrite, repo.timelines.value[session])) {
            result = Result(kind, false)
            return
        }
        action = kind
        viewModelScope.launch {
            try {
                val response = when (kind) {
                    HistoryAction.FORK -> {
                        val next = repo.fork(session, id).getOrNull()
                        if (next != null && host == repo.active.value?.hostId) {
                            val body = PromptAttachments.split(next.editorText.orEmpty()).first
                            if (body.isNotBlank()) repo.appendDraft(next.sessionKey, body)
                        }
                        Result(kind, next != null, open = next?.sessionKey)
                    }
                    HistoryAction.REWIND -> {
                        val message = repo.rewind(session, id).getOrNull()
                        Result(kind, message != null, restore = message?.let { PromptAttachments.split(it).first })
                    }
                    HistoryAction.SWITCH -> Result(kind, repo.switchBranch(session, id).isSuccess)
                }
                if (host != repo.active.value?.hostId) return@launch
                if (response.ok && kind != HistoryAction.FORK) {
                    treeRequest?.cancel()
                    detailsRequest?.cancel()
                    branches = null
                    stats = null
                    changes = null
                    branchSheet = false
                }
                result = response
            } finally {
                action = null
            }
        }
    }
}
