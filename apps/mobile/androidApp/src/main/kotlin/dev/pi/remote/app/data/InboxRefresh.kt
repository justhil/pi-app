package dev.pi.remote.app.data

import dev.pi.remote.protocol.SessionSummary
import dev.pi.remote.protocol.SessionsUpdate
import dev.pi.remote.sync.sessionFileKey

/**
 * The subscription can emit updates before both initial RPC replies arrive. Keep the last
 * change per file, including removals, so the response cannot resurrect a deleted session
 * or revert a live question. Helpers run under the repository's lock. A request owns its
 * instance until the next refresh, disconnection or computer switch.
 */
internal class InboxRefresh {
    private val changes = linkedMapOf<String, SessionSummary?>()

    fun record(update: SessionsUpdate) {
        update.sessions.forEach { changes[sessionFileKey(it.sessionKey)] = it }
        update.removed?.forEach { changes[sessionFileKey(it)] = null }
    }

    fun merge(snapshot: List<SessionSummary>, known: List<SessionSummary>): List<SessionSummary> {
        val rows = snapshot.associateByTo(linkedMapOf()) { sessionFileKey(it.sessionKey) }
        val names = rows.mapValuesTo(mutableMapOf()) { it.value.sessionKey }
        known.forEach { names[sessionFileKey(it.sessionKey)] = it.sessionKey }
        for ((key, next) in changes) {
            if (next == null) rows.remove(key) else rows[key] = next
        }
        return rows.values.map { it.named(names) }.sortedByDescending { it.updatedAt }
    }
}

private fun SessionSummary.named(names: Map<String, String>): SessionSummary {
    fun name(key: String) = names[sessionFileKey(key)] ?: key
    val next = name(sessionKey)
    val parent = parentSessionKey?.let(::name)
    val fork = forkedFromSessionKey?.let(::name)
    if (next == sessionKey && parent == parentSessionKey && fork == forkedFromSessionKey) return this
    return copy(sessionKey = next, parentSessionKey = parent, forkedFromSessionKey = fork)
}

internal fun SessionsUpdate.forInbox(known: Collection<String>): SessionsUpdate {
    val names = known.associateByTo(mutableMapOf(), ::sessionFileKey)
    for (row in sessions) names.putIfAbsent(sessionFileKey(row.sessionKey), row.sessionKey)
    return SessionsUpdate(
        sessions = sessions.map { it.named(names) },
        removed = removed?.map { names[sessionFileKey(it)] ?: it },
    )
}
