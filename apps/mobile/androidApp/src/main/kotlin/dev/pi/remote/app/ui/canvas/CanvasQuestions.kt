package dev.pi.remote.app.ui.canvas

import android.graphics.Bitmap
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dev.pi.remote.R
import dev.pi.remote.app.data.CanvasVisit
import dev.pi.remote.app.data.RemoteRepository
import dev.pi.remote.app.data.SendOutcome
import dev.pi.remote.canvas.CanvasBoardReducer
import dev.pi.remote.net.LinkTier
import dev.pi.remote.protocol.CanvasBoardSnapshot
import dev.pi.remote.protocol.CanvasStrokeBBox
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal enum class AskScope { FOCUS, VIEW, ALL }

/** Keep the view the user chose, even when opening the keyboard or rotating the device. */
internal class CanvasQuestion(
    val boardId: String, val revision: Long, val focus: AiAskRequest, val visible: CanvasStrokeBBox,
    val includeMarks: Boolean, initialText: String,
) {
    var text by mutableStateOf(initialText)
    var scope by mutableStateOf(if (focus.region == null) AskScope.ALL else AskScope.FOCUS)
    var imageChoice by mutableStateOf<Boolean?>(null)
    var previewOpen by mutableStateOf(false)
    var error by mutableStateOf<Int?>(null)
    var prepared: Pair<AiAskRequest, ByteArray>? = null

    val request: AiAskRequest get() = when (scope) {
        AskScope.FOCUS -> focus
        AskScope.VIEW -> AiAskRequest(visible)
        AskScope.ALL -> AiAskRequest()
    }

    fun select(next: AskScope) {
        if (scope == next) return
        scope = next
        prepared = null
        error = null
    }

    fun setAttachment(enabled: Boolean) {
        imageChoice = enabled
        if (!enabled) prepared = null
        error = null
    }

    fun matches(board: CanvasBoardSnapshot, showMarks: Boolean) =
        board.id == boardId && board.updatedAt == revision && includeMarks == showMarks
}

internal fun AiAskRequest.spansPages(board: CanvasBoardSnapshot) =
    board.pages.orEmpty().asSequence().filter { includes(it.bounds()) }.take(2).count() > 1

internal fun AiAskRequest.defaultImage(board: CanvasBoardSnapshot, includeMarks: Boolean): Boolean {
    if (spansPages(board)) return false
    if (needsAssets(board).isNotEmpty()) return true
    return board.strokes.any { stroke ->
        (includeMarks || (stroke.author != "ai" && stroke.layer != "grading")) &&
            (region == null || includes(stroke.bbox ?: CanvasBoardReducer.computeStrokeBounds(stroke)))
    }
}

/** Scoped to one navigation entry, not to an Activity or an Android view. Only the latest
 * short draft is saved to the OS bundle. Bitmaps and board snapshots never enter it. */
internal class CanvasQuestions(private val saved: SavedStateHandle) : ViewModel() {
    private val drafts = linkedMapOf<String, String>()
    private val noImage = mutableSetOf<String>()
    var current by mutableStateOf<CanvasQuestion?>(null)
        private set
    var sending by mutableStateOf(false)
        private set
    var receipt by mutableStateOf<SendOutcome?>(null)
        private set
    private var revision: Pair<String, Long>? = null

    init {
        val key = saved.get<String>("board")
        if (key != null) {
            drafts[key] = saved.get<String>("prompt").orEmpty()
            if (saved.get<Boolean>("noImage") == true) noImage.add(key)
        }
    }

    fun observe(board: CanvasBoardSnapshot?, available: Boolean) {
        revision = if (available && board != null) board.id to board.updatedAt else null
    }

    fun open(board: CanvasBoardSnapshot, focus: AiAskRequest, visible: CanvasStrokeBBox, marks: Boolean) {
        if (sending) return
        saveChoice()
        current = CanvasQuestion(board.id, board.updatedAt, focus, visible, marks, drafts[board.id].orEmpty()).also {
            // A draft without an attachment must stay that way even after a live edit or board switch.
            if (board.id in noImage) it.setAttachment(false)
        }
    }

    fun edit(text: String) {
        if (sending) return
        val question = current ?: return
        question.text = text
        question.error = null
        drafts.remove(question.boardId)
        if (text.isNotEmpty()) drafts[question.boardId] = text
        while (drafts.size > 20) {
            val first = drafts.keys.first()
            drafts.remove(first)
            noImage.remove(first)
        }
        saved["board"] = question.boardId
        saved["prompt"] = text.takeIf { it.length <= 12_000 }.orEmpty()
        saveChoice()
    }

    private fun saveChoice() {
        val q = current ?: return
        if (q.imageChoice == false && q.text.isNotEmpty()) noImage.add(q.boardId) else noImage.remove(q.boardId)
        if (q.boardId == saved.get<String>("board")) saved["noImage"] = q.boardId in noImage
    }

    fun attach(enabled: Boolean) {
        if (sending) return
        current?.setAttachment(enabled)
        saveChoice()
    }

    fun dismiss() {
        if (sending) return
        saveChoice()
        current = null
    }
    fun clearReceipt() { receipt = null }

    suspend fun capture(
        question: CanvasQuestion, repo: RemoteRepository, visit: CanvasVisit,
        board: CanvasBoardSnapshot, request: AiAskRequest, tier: LinkTier, images: Map<String, Bitmap>,
    ): ByteArray? {
        if (question !== current || question.request != request || !question.matches(board, question.includeMarks)) return null
        question.prepared?.takeIf { it.first == request }?.let { return it.second }
        val media = repo.captureMedia(visit.hostId, visit.sessionKey, request.needsAssets(board), images)
        if (media == null) {
            question.error = R.string.canvas_ask_assets
            return null
        }
        val bytes = withContext(Dispatchers.Default) {
            runCatching {
                InkInterop.renderBoardRegionToPng(board, media, request.region, question.includeMarks,
                    tier.imageMaxEdgePx, useWebp = true, quality = tier.imageQuality)
            }.getOrNull()
        }
        if (question !== current || question.request != request) return null
        if (bytes == null || bytes.isEmpty()) {
            question.error = R.string.canvas_ask_bad_image
            return null
        }
        // A preview and a later send use the exact same encoded bytes, even if link quality changes.
        question.prepared = request to bytes
        return bytes
    }

    fun submit(
        repo: RemoteRepository, visit: CanvasVisit, board: CanvasBoardSnapshot,
        image: Boolean, tier: LinkTier, images: Map<String, Bitmap>,
    ) {
        val question = current ?: return
        if (sending || question.text.isBlank() || !repo.owns(visit) || !repo.canWrite) return
        val text = question.text.trim()
        val request = question.request
        val stamp = question.boardId to question.revision
        if (stamp != revision) return
        sending = true
        question.error = null
        viewModelScope.launch {
            try {
                val bytes = if (image) capture(question, repo, visit, board, request, tier, images) ?: return@launch else null
                val prompt = withContext(Dispatchers.Default) {
                    CanvasBoardReducer.buildAiBoardContextPrompt(board, request.region, request.focusNodeIds,
                        request.page, text, question.includeMarks)
                }
                ensureActive()
                if (revision != stamp) {
                    question.error = R.string.canvas_ask_changed
                    return@launch
                }
                val outcome = repo.sendCanvasSnapshotToAi(visit, board.id, prompt, bytes)
                if (outcome is SendOutcome.Failed) {
                    question.error = when (outcome.message) {
                        "offline" -> R.string.canvas_ask_offline
                        "pending" -> R.string.canvas_ask_unsynced
                        "image" -> R.string.canvas_ask_bad_image
                        "tool" -> R.string.canvas_ask_tool
                        "length" -> R.string.canvas_ask_length
                        "blocked" -> R.string.canvas_ask_blocked
                        else -> R.string.canvas_ask_fail
                    }
                } else {
                    drafts.remove(board.id)
                    noImage.remove(board.id)
                    if (saved.get<String>("board") == board.id) {
                        saved["prompt"] = ""
                        saved["noImage"] = false
                    }
                    current = null
                    receipt = outcome
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                question.error = R.string.canvas_ask_fail
            } finally {
                sending = false
            }
        }
    }
}
