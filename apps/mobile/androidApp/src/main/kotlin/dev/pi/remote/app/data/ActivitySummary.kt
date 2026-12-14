package dev.pi.remote.app.data

import dev.pi.remote.protocol.SessionSummary
import java.security.MessageDigest

/** A pending intent compares action, data and component, ignoring extras. Session filenames
 * never appear in its public URI. Tags also prevent notification ID collisions. */
internal object ActivityTarget {
    private fun digest(text: String) = MessageDigest.getInstance("SHA-256").digest(text.encodeToByteArray()).toHexString(0, 16)
    fun prefix(hostId: String?) = "pi/" + digest(hostId.orEmpty()) + "/"
    fun id(hostId: String?, session: String?, canvas: Boolean = false): String = prefix(hostId) + when {
        canvas -> "canvas"
        session.isNullOrBlank() -> "inbox"
        else -> digest(session)
    }
}

internal enum class AlertChange { NONE, POST, CLEAR }

internal fun alertChange(was: String?, now: String): AlertChange = when {
    was == now -> AlertChange.NONE
    now == "needsInput" || (was == "running" && now in setOf("idle", "failed")) -> AlertChange.POST
    now == "running" || was == "needsInput" || was == "failed" -> AlertChange.CLEAR
    else -> AlertChange.NONE
}

/** Only present activity status and title. A raw preview may contain a whole markdown
 * message, a tool command, a canvas reference or the contents of a file. */
private val surfaceWhitespace = Regex("""[\s\p{Cc}\p{Cf}]+""")

internal fun surfaceLabel(text: String?, limit: Int = 100): String {
    if (text.isNullOrBlank()) return ""
    val one = text.take(limit * 3).replace(surfaceWhitespace, " ").trim()
    return if (one.length <= limit) one else one.take(limit - 1).dropLastWhile { it.isHighSurrogate() } + "…"
}

internal val activeSteps = setOf("read", "edit", "write", "run", "search")

internal data class ActivityRow(
    val sessionKey: String, val status: String, val title: String, val project: String,
    val step: String?, val unread: Boolean,
)

internal data class ActivitySummary(
    val hostId: String?, val computer: String, val ready: Boolean, val paired: Boolean,
    val needs: Int, val running: Int, val unread: Int, val rows: List<ActivityRow>,
    val cost: Double?, val calls: Int, val hit: Double?,
) {
    companion object {
        fun of(
            hostId: String?, hostName: String?, ready: Boolean, sessions: List<SessionSummary>,
            unread: Set<String>, names: Boolean, cost: Double? = null, calls: Int = 0, hit: Double? = null,
        ): ActivitySummary {
            val paired = hostId != null
            var needs = 0
            var running = 0
            var unseen = 0
            val top = ArrayList<SessionSummary>(3)
            // Never hide an outstanding child question under its idle parent. Finished child
            // tasks, on the other hand, shouldn't displace the user's own recent work.
            fun priority(s: SessionSummary) = when (s.status) {
                "needsInput" -> 0
                "failed" -> 1
                "running" -> 2
                else -> if (s.sessionKey in unread) 3 else 4
            }
            val compare = compareBy<SessionSummary> { priority(it) }.thenByDescending { it.updatedAt }.thenBy { it.sessionKey }
            if (paired) for (s in sessions) {
                if (s.status == "needsInput" || s.status == "failed") needs++
                if (s.status == "running") running++
                if (s.sessionKey in unread) unseen++
                if (s.parentSessionKey != null && priority(s) >= 4) continue
                val at = top.indexOfFirst { compare.compare(s, it) < 0 }.let { if (it < 0) top.size else it }
                if (at < 2) {
                    top.add(at, s)
                    if (top.size > 2) top.removeAt(2)
                }
            }
            val show = names && paired
            val rows = top.map { s ->
                val project = s.projectId.replace('\\', '/').trimEnd('/').substringAfterLast('/')
                ActivityRow(s.sessionKey, s.status, if (show) surfaceLabel(s.title) else "",
                    if (show) surfaceLabel(project, 40) else "", s.liveCategory?.takeIf { show && s.status == "running" && it in activeSteps },
                    s.sessionKey in unread)
            }
            return ActivitySummary(hostId, if (show) surfaceLabel(hostName, 52) else "", ready && paired, paired,
                needs, running, unseen, rows, cost?.takeIf { show && it.isFinite() && it >= 0 },
                if (show) calls.coerceAtLeast(0) else 0, hit?.takeIf { show && it.isFinite() }?.coerceIn(0.0, 1.0))
        }
    }
}
