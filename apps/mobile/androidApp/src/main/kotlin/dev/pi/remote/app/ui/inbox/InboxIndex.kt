package dev.pi.remote.app.ui.inbox

import dev.pi.remote.app.data.InboxState
import dev.pi.remote.protocol.SessionSummary
import dev.pi.remote.text.MathText

internal const val TEMPORARY = "__temporary__"
internal enum class InboxLens { ALL, CANVAS, UNREAD, NEEDS, RUNNING, DRAFTS }

internal data class SessionEntry(
    val session: SessionSummary,
    val children: List<SessionSummary>,
    val status: String,
)

internal data class InboxResult(
    val needs: List<SessionEntry>,
    val running: List<SessionEntry>,
    val recent: List<SessionEntry>,
    val unread: Int,
    val pending: Int,
    val active: Int,
    val drafts: Int,
) {
    val size get() = needs.size + running.size + recent.size
}

private val previewLinks = Regex("""!?\[([^\]\n]{1,200})]\([^()\n]{1,1000}\)""")
private val leadingMarkdown = Regex("""(?m)^\s{0,4}(?:#{1,6}\s+|>\s*|[-*]\s+)""")
private val spaces = Regex("""\s+""")

/** A bounded, single-line preview only. Keep the original markdown for search, copy, and the timeline. */
internal fun compactPreview(raw: String): String =
    MathText.inlinePieces(raw.take(900)).joinToString("") {
        when (it) {
            is MathText.Piece.Text -> it.text
            is MathText.Piece.Math -> it.tex.replace("\\min", "min").replace("\\max", "max")
                .replace("\\sum", "∑").replace("\\infty", "∞").replace("\\cdot", "·")
                .replace("\\times", "×").replace("\\leq", "≤").replace("\\geq", "≥")
        }
    }.replace(previewLinks, "$1")
        .replace(leadingMarkdown, "").replace("```", "").replace("`", "")
        .replace("**", "").replace(spaces, " ").trim()

/** Filtering is applied before building the tree. A child matching a search or requiring input must
 * be directly reachable even if the parent is collapsed, stale or outside the current project. */
internal class InboxIndex(
    inbox: InboxState,
    private val unread: Set<String>,
    private val drafts: Map<String, String>,
) {
    private val projects = inbox.projects.associateBy { it.id }
    val regular = inbox.projects.filterNot { it.temporary }
    val temporaryIds = inbox.projects.filter { it.temporary }.mapTo(hashSetOf()) { it.id }
    val sessions = inbox.sessions.distinctBy { it.sessionKey }
    val projectCounts = sessions.groupingBy { if (it.projectId in temporaryIds) TEMPORARY else it.projectId }.eachCount()
    val unlisted = sessions.map { it.projectId }.distinct().filter { it !in projects }

    fun projectName(id: String): String = projects[id]?.name?.takeIf { it.isNotBlank() }
        ?: id.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\')

    fun matches(s: SessionSummary, q: String): Boolean {
        val p = projects[s.projectId]
        return q.isEmpty() || s.title.contains(q, true) || s.preview?.contains(q, true) == true ||
            s.live?.contains(q, true) == true || s.projectId.contains(q, true) ||
            p?.name?.contains(q, true) == true || p?.branch?.contains(q, true) == true ||
            drafts[s.sessionKey]?.contains(q, true) == true
    }

    fun inProject(s: SessionSummary, project: String?) =
        project == null || (if (project == TEMPORARY) s.projectId in temporaryIds else s.projectId == project)

    fun list(project: String?, query: String, lens: InboxLens): InboxResult {
        val q = query.trim()
        val scoped = sessions.filter { s ->
            inProject(s, project) && matches(s, q)
        }
        fun needs(s: SessionSummary) = s.status == "needsInput" || s.status == "failed"
        fun draft(s: SessionSummary) = !drafts[s.sessionKey].isNullOrBlank()
        val selected = when (lens) {
            InboxLens.ALL, InboxLens.CANVAS -> scoped
            InboxLens.UNREAD -> scoped.filter { it.sessionKey in unread }
            InboxLens.NEEDS -> scoped.filter(::needs)
            InboxLens.RUNNING -> scoped.filter { it.status == "running" }
            InboxLens.DRAFTS -> scoped.filter(::draft)
        }
        val roots = if (lens != InboxLens.ALL || q.isNotEmpty()) {
            selected.map { SessionEntry(it, emptyList(), it.status) }
        } else {
            // Flatten descendants under their top-level session so grandchildren are never orphaned.
            val byId = selected.associateBy { it.sessionKey }
            val owners = hashMapOf<String, String>()
            fun root(s: SessionSummary): String {
                if (s.parentSessionKey == null) return s.sessionKey
                var item = s
                val chain = linkedSetOf<String>()
                while (true) {
                    if (!chain.add(item.sessionKey)) break
                    val known = owners[item.sessionKey]
                    if (known != null) {
                        item = byId.getValue(known)
                        break
                    }
                    item = byId[item.parentSessionKey] ?: break
                }
                for (key in chain) owners[key] = item.sessionKey
                return item.sessionKey
            }
            selected.groupBy(::root).map { (key, group) ->
                val parent = byId.getValue(key)
                val children = group.filterNot { it.sessionKey == key }.sortedByDescending { it.updatedAt }
                val status = when {
                    group.any { it.status == "needsInput" } -> "needsInput"
                    group.any { it.status == "failed" } -> "failed"
                    group.any { it.status == "running" } -> "running"
                    else -> parent.status
                }
                SessionEntry(parent, children, status)
            }
        }
        return InboxResult(
            needs = roots.filter { it.status == "needsInput" || it.status == "failed" },
            running = roots.filter { it.status == "running" },
            recent = roots.filterNot { it.status == "running" || it.status == "needsInput" || it.status == "failed" },
            unread = scoped.count { it.sessionKey in unread }, pending = scoped.count(::needs),
            active = scoped.count { it.status == "running" }, drafts = scoped.count(::draft),
        )
    }
}
