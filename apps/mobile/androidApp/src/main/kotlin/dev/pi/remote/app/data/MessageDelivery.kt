package dev.pi.remote.app.data

import dev.pi.remote.canvas.CanvasQuote

/** Same UTF-16 limit as turn.send. Count the final attachment references as well as the body. */
internal const val MAX_PROMPT_CHARS = 100_000

internal enum class Submission { ACCEPTED, STALE, WAITING, TOO_LONG, BLOCKED }

internal fun composeMessage(text: String, files: List<Attachment>): String? {
    val paths = files.map { it.stored()?.path ?: return null }
    val body = if ('\n' in text) text.trim('\n', '\r') else text.trim()
    val refs = PromptAttachments.compose("", paths)
    val message = listOf(body, refs).filter { it.isNotBlank() }.joinToString("\n")
    return message.takeIf { it.isNotBlank() && it.length <= MAX_PROMPT_CHARS }
}

/** The gateway deduplicates clientMessageId within its own runtime. If the computer restarted
 * between dispatch and receipt, the user must check before retrying. Never silently send twice. */
internal fun OutboxEntry.forDispatch(epoch: String): OutboxEntry = when {
    issue != null -> this
    attemptedEpoch == null -> copy(attemptedEpoch = epoch)
    attemptedEpoch != epoch -> copy(issue = DeliveryIssue.UNCERTAIN)
    else -> this
}

/** Keep subsequent instructions for the same chat behind a failed one. Another chat can proceed. */
internal fun List<OutboxEntry>.nextForDispatch(): OutboxEntry? {
    val blocked = mutableSetOf<String>()
    for (entry in this) {
        if (entry.issue != null) blocked.add(entry.sessionKey)
        else if (entry.sessionKey !in blocked) return entry
    }
    return null
}

internal fun List<OutboxEntry>.retry(id: String): List<OutboxEntry> =
    map { if (it.id == id && it.issue != null) it.copy(issue = null, attemptedEpoch = null) else it }

internal fun OutboxEntry.body(): String {
    val message = if (files.isEmpty()) text else {
        val suffix = PromptAttachments.compose("", files.map { it.path })
        text.removeSuffix(suffix).removeSuffix("\n")
    }
    // Returning an undelivered question to the composer must not silently retarget
    // the instruction, or expose a computer path or the machine-readable receipt.
    return if (canvasBoardId == null) message else CanvasQuote.split(message).first
}

/** Avoid joining words on undo, and preserve leading indentation and trailing newlines in code. */
internal fun restoreBeforeDraft(texts: List<String>, draft: String): String =
    (texts + draft).filter { it.isNotEmpty() }.joinToString("\n")
