package dev.pi.remote.app.data

import dev.pi.remote.protocol.CommandInfo
import dev.pi.remote.protocol.SessionStatsResult
import dev.pi.remote.protocol.ReviewDiffResult
import dev.pi.remote.protocol.BranchInfo
import dev.pi.remote.protocol.ForkResult
import dev.pi.remote.protocol.HostBrowseResult
import dev.pi.remote.protocol.PurgeSend
import dev.pi.remote.protocol.TimelineReset
import dev.pi.remote.protocol.TurnSettle
import dev.pi.remote.protocol.FileEntry
import dev.pi.remote.protocol.FileListResult
import dev.pi.remote.protocol.FileReadResult
import dev.pi.remote.protocol.UsageSummaryResult
import dev.pi.remote.crypto.Hs2Payload
import dev.pi.remote.canvas.CanvasBoardReducer
import dev.pi.remote.net.CanvasPatchCoalescer
import dev.pi.remote.net.HostConnection
import dev.pi.remote.net.LinkQualitySnapshot
import dev.pi.remote.net.LinkTier
import dev.pi.remote.net.RemoteApi
import dev.pi.remote.protocol.AppInfo
import dev.pi.remote.protocol.Base64Url
import dev.pi.remote.protocol.CanvasAssetUploadResult
import dev.pi.remote.protocol.CanvasBoardBg
import dev.pi.remote.protocol.CanvasBoardSnapshot
import dev.pi.remote.protocol.CanvasCaptureRequestEvent
import dev.pi.remote.protocol.CanvasCloseResult
import dev.pi.remote.protocol.CanvasCreateResult
import dev.pi.remote.protocol.CanvasEphemeralFrame
import dev.pi.remote.protocol.CanvasListChangedEvent
import dev.pi.remote.protocol.CanvasListResult
import dev.pi.remote.protocol.CanvasNodeWire
import dev.pi.remote.protocol.CanvasOpenResult
import dev.pi.remote.protocol.CanvasPageFrame
import dev.pi.remote.protocol.CanvasPatchBody
import dev.pi.remote.protocol.CanvasPatchEvent
import dev.pi.remote.protocol.CanvasPatchResult
import dev.pi.remote.protocol.CanvasStroke
import dev.pi.remote.protocol.ClientCaps
import dev.pi.remote.protocol.Cursor
import dev.pi.remote.protocol.TransferDownloadChunkParams
import dev.pi.remote.protocol.TransferUploadChunkParams
import dev.pi.remote.protocol.TransferUploadChunkResult
import dev.pi.remote.protocol.HelloParams
import dev.pi.remote.protocol.HelloResult
import dev.pi.remote.protocol.PairOffer
import dev.pi.remote.protocol.ProjectInfo
import dev.pi.remote.protocol.RemoteJson
import dev.pi.remote.protocol.SessionSummary
import dev.pi.remote.protocol.SessionsUpdate
import dev.pi.remote.protocol.SettingsChanged
import dev.pi.remote.protocol.ToolDetailResult
import dev.pi.remote.protocol.TurnPatchEvent
import dev.pi.remote.protocol.UiDismiss
import dev.pi.remote.protocol.UiRequest
import dev.pi.remote.protocol.UiResponse
import dev.pi.remote.sync.ApplyResult
import dev.pi.remote.sync.SessionTimeline
import dev.pi.remote.sync.TurnStore
import dev.pi.remote.sync.sameSession
import dev.pi.remote.sync.sessionFileKey
import java.io.File
import java.net.URI
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** Templates / components / dialog kinds this build renders natively (sent in host.hello). */
val CLIENT_CAPS = ClientCaps(
    templates = listOf("bash", "read", "edit", "write", "search", "default", "list", "kv", "media", "tree"),
    piUi = listOf("stat-grid", "chart", "data-table", "card-grid", "diff", "quiz", "decision-tree", "gantt"),
    uiKinds = listOf("select", "confirm", "input", "editor", "notify", "ask_user_question", "image_review"),
)

/** Identity matters. Two navigation entries may show the same board during a transition. */
internal class CanvasVisit(val hostId: String, val sessionKey: String)

sealed interface RemoteCanvasEvent {
    data class Created(val session: String, val boardId: String) : RemoteCanvasEvent
    data class Reconnected(val offlineBoards: Set<Pair<String, String>>) : RemoteCanvasEvent
    data class ListChanged(val event: CanvasListChangedEvent) : RemoteCanvasEvent
    data class Patch(val event: CanvasPatchEvent) : RemoteCanvasEvent
    data class Ephemeral(val frame: CanvasEphemeralFrame) : RemoteCanvasEvent
    data class CaptureRequest(val event: CanvasCaptureRequestEvent) : RemoteCanvasEvent
}

data class InboxState(
    val sessions: List<SessionSummary> = emptyList(),
    val projects: List<ProjectInfo> = emptyList(),
    val loaded: Boolean = false,
    val allowAllProjects: Boolean = false,
    val refreshFailed: Boolean = false,
)

sealed interface SendOutcome {
    data object Sent : SendOutcome
    /** Enqueued locally in the persistent outbox; will auto-deliver on reconnect. */
    data object Queued : SendOutcome
    /** The durable queue owns this instruction. The sender can inspect it from chat. */
    data object Review : SendOutcome
    data class Failed(val message: String) : SendOutcome
}

/** One contiguous batch for both offline compaction and transmission. Creation has a
 * smaller wire schema. Structural edits and clears can depend on the intermediate board. */
internal fun List<CanvasOutboxEntry>.canvasBatch(start: Int = 0): List<CanvasOutboxEntry> {
    val head = getOrNull(start) ?: return emptyList()
    var end = start
    var upserts = 0
    var removals = 0
    var points = 0
    while (end < size && end - start < 64) {
        val entry = this[end]
        val p = entry.patch
        if (entry.needsRecovery != head.needsRecovery || entry.sessionKey != head.sessionKey ||
            entry.boardId != head.boardId || entry.createTitle != null ||
            p.upsertNodes != null || p.removeNodeIds != null || p.upsertEdges != null || p.removeEdgeIds != null ||
            p.upsertPages != null || p.removePageIds != null || p.expandedNodeId != null ||
            p.clearAuthorStrokes != null || p.replaceStrokes != null) break
        upserts += p.upsertStrokes.orEmpty().size
        removals += p.removeStrokeIds.orEmpty().size
        points += p.upsertStrokes.orEmpty().sumOf { it.points.size }
        if (upserts > 2048 || removals > 4096 || points > CANVAS_BATCH_POINTS) break // CanvasPatchBodySchema limits, even after re-compaction
        end++
    }
    return subList(start, maxOf(start + 1, end))
}

/**
 * App-wide remote state for the active host: one [HostConnection], the inbox, and the
 * timeline of the open session. Survives screen changes; connects only while the app is in
 * the foreground (3 min grace after backgrounding).
 */
class RemoteRepository(
    private val scope: CoroutineScope,
    private val hostStore: HostStore,
    private val keyVault: KeyVault,
    private val cache: TimelineCache,
    private val assetDir: File,
    private val deviceName: String,
    private val platform: String,
    private val appVersion: String,
) {
    private val _hosts = MutableStateFlow(hostStore.hosts)
    val hosts: StateFlow<List<SavedHost>> = _hosts
    private val _active = MutableStateFlow(hostStore.hosts.firstOrNull { it.hostId == hostStore.activeHostId })
    val active: StateFlow<SavedHost?> = _active
    private val _connection = MutableStateFlow<HostConnection.State>(HostConnection.State.Idle)
    val connection: StateFlow<HostConnection.State> = _connection
    private val _linkQuality = MutableStateFlow(LinkQualitySnapshot())
    val linkQuality: StateFlow<LinkQualitySnapshot> = _linkQuality
    private val _inbox = MutableStateFlow(InboxState())
    val inbox: StateFlow<InboxState> = _inbox
    private val _unread = MutableStateFlow<Set<String>>(emptySet())
    val unread: StateFlow<Set<String>> = _unread
    private val _drafts = MutableStateFlow<Map<String, String>>(emptyMap())
    val drafts: StateFlow<Map<String, String>> = _drafts
    internal val attachments = DraftAttachments(this, scope) { persistWork() }
    private val _sendingId = MutableStateFlow<String?>(null)
    val sendingId: StateFlow<String?> = _sendingId
    private val _outbox = MutableStateFlow<List<OutboxEntry>>(emptyList())
    val outbox: StateFlow<List<OutboxEntry>> = _outbox
    private val _canvasOutbox = MutableStateFlow<List<CanvasOutboxEntry>>(emptyList())
    val canvasOutbox: StateFlow<List<CanvasOutboxEntry>> = _canvasOutbox
    private val _hostMeta = MutableStateFlow(HostMetaCache())
    val hostMeta: StateFlow<HostMetaCache> = _hostMeta
    private val _timelines = MutableStateFlow<Map<String, SessionTimeline>>(emptyMap())
    val timelines: StateFlow<Map<String, SessionTimeline>> = _timelines
    private val _pendingSends = MutableStateFlow<Map<String, String>>(emptyMap())
    /** Text sent from this phone that the host has not echoed back as a turn yet (shown as a ghost bubble). */
    val pendingSends: StateFlow<Map<String, String>> = _pendingSends
    private val _settingsVersion = MutableStateFlow(0)
    val settingsVersion: StateFlow<Int> = _settingsVersion
    private val _notices = MutableSharedFlow<String>(extraBufferCapacity = 8)
    val notices: SharedFlow<String> = _notices
    private val _canvasEvents = MutableSharedFlow<RemoteCanvasEvent>(extraBufferCapacity = 64)
    val canvasEvents: SharedFlow<RemoteCanvasEvent> = _canvasEvents
    private val canvasAssetCache = object : android.util.LruCache<String, ByteArray>(16 * 1024 * 1024) {
        override fun sizeOf(key: String, value: ByteArray): Int = value.size.coerceAtLeast(1)
    }

    @Volatile private var conn: HostConnection? = null
    @Volatile private var api: RemoteApi? = null
    private var jobs = mutableListOf<Job>()
    @Volatile private var openKey: String? = null
    private var openRequest = 0L
    private var loadingSession: String? = null
    private val uiDuringOpen = linkedMapOf<String, UiRequest?>()
    private val _openFailed = MutableStateFlow<String?>(null)
    val openFailed: StateFlow<String?> = _openFailed
    private var stopJob: Job? = null
    @Volatile private var hello: HelloResult? = null
    @Volatile private var foreground = false
    private var serviceTimedOut = false
    private var liveInbox = false

    private val helloParams get() = HelloParams(AppInfo("pi-remote", appVersion, platform), CLIENT_CAPS)

    init {
        _active.value?.let { h -> hydrateFromDisk(h.hostId) }
    }

    private fun hydrateFromDisk(hostId: String) {
        val sessions = cache.loadInbox(hostId)
        val meta = cache.loadMeta(hostId)
        _hostMeta.value = meta
        _unread.value = meta.unreadSessions
        _drafts.value = meta.drafts
        attachments.hydrate(meta.attachmentDrafts)
        _outbox.value = meta.outbox
        _canvasOutbox.value = meta.canvasOutbox
        _inbox.value = InboxState(
            sessions = sessions,
            projects = meta.projects,
            loaded = false,
            allowAllProjects = meta.allowAllProjects,
        )
    }

    private var metadataTail: Job? = null
    private var refreshingInbox: InboxRefresh? = null
    private var readyJob: Job? = null

    /** Serialize cache transforms in invocation order. A slow disk write must never publish an
     * older settings snapshot over a newer selection, unread marker or attachment draft. */
    @Synchronized
    private fun mutateMeta(transform: (HostMetaCache) -> HostMetaCache) {
        val host = _active.value ?: return
        val next = transform(_hostMeta.value)
        if (next == _hostMeta.value) return
        _hostMeta.value = next
        val previous = metadataTail
        metadataTail = scope.launch(Dispatchers.IO) {
            previous?.join()
            if (_hosts.value.any { it.hostId == host.hostId }) cache.updateMeta(host.hostId, transform)
        }
    }

    // ── Hosts / pairing ──

    /** Pair with a scanned/pasted offer. Resolves once the host accepted and answered hello. */
    suspend fun pair(offer: PairOffer): Result<SavedHost> {
        // The current host and its drafts stay usable until the other computer has accepted us.
        var saved: SavedHost? = null
        val c = HostConnection(
            scope, offer.endpoints, Base64Url.decode(offer.hostPub), keyVault.identity(), deviceName, platform, helloParams, offer.pairToken,
            onPaired = { p: Hs2Payload ->
                // Re-pairing the same computer keeps the addresses the user typed in.
                val manual = hostStore.hosts.firstOrNull { it.hostId == p.hostId }?.manualEndpoints.orEmpty()
                saved = SavedHost(p.hostId, p.hostName, offer.hostPub, offer.endpoints, p.deviceId, p.role, System.currentTimeMillis(), manual).also {
                    hostStore.upsert(it, makeActive = false)
                    _hosts.value = hostStore.hosts
                }
            },
        )
        val end = try {
            c.start()
            withTimeoutOrNull(20_000) { c.state.first { it is HostConnection.State.Ready || it is HostConnection.State.Refused } }
        } finally {
            c.stop()
        }
        return when {
            end is HostConnection.State.Ready && saved != null -> {
                if (saved.hostId == _active.value?.hostId) disconnect()
                select(saved.hostId)
                Result.success(saved)
            }
            end is HostConnection.State.Refused -> Result.failure(IllegalStateException(end.code))
            else -> Result.failure(IllegalStateException("unreachable"))
        }
    }

    @Synchronized
    fun select(hostId: String) {
        val host = hostStore.hosts.firstOrNull { it.hostId == hostId } ?: return
        hostStore.setActive(hostId)
        if (_active.value?.hostId != hostId) {
            flushPendingSaves()
            disconnect()
            clearHostState()
            hydrateFromDisk(hostId)
        }
        _active.value = host
        updateKeepAlive()
        notifier?.refreshWidgets()
        if (foreground) connect()
    }

    /** Replace a host's typed-in addresses; the active connection tries them on its next attempt. */
    fun setManualEndpoints(hostId: String, list: List<String>) {
        val host = hostStore.hosts.firstOrNull { it.hostId == hostId } ?: return
        val updated = host.copy(manualEndpoints = list.distinct())
        hostStore.update(updated)
        _hosts.value = hostStore.hosts
        if (_active.value?.hostId == hostId) {
            _active.value = updated
            conn?.updateEndpoints(updated.allEndpoints)
            if (_connection.value !is HostConnection.State.Ready) conn?.kick()
        }
    }

    private fun clearHostState() {
        canvasVisit = null
        refreshingInbox = null
        _timelines.value = emptyMap()
        _pendingSends.value = emptyMap()
        _sendingId.value = null
        attachments.hydrate(emptyMap())
        pendingWriteJob?.cancel()
        canvasFlushJob?.cancel()
        openKey = null
        hello = null
        loadingSession = null
        uiDuringOpen.clear()
        openRequest++
        _openFailed.value = null
        patchDrainJobs.values.forEach { it.cancel() }
        patchDrainJobs.clear()
        pendingPatchQueues.clear()
        commandCache.clear()
        canvasAssetCache.evictAll()
    }

    /** Also check the other paired computers. loadMeta overlays work still waiting on disk IO. */
    internal suspend fun pendingSessionCount(hostId: String) = withContext(Dispatchers.IO) {
        cache.loadMeta(hostId).pendingSessions().size
    }

    @Synchronized
    fun forget(hostId: String) {
        if (_active.value?.hostId == hostId) {
            saveJobs.values.forEach { it.cancel() }
            saveJobs.clear()
            clearHostState()
            disconnect()
            _active.value = null
            _inbox.value = InboxState()
            _unread.value = emptySet()
            _drafts.value = emptyMap()
            _outbox.value = emptyList()
            _canvasOutbox.value = emptyList()
            _hostMeta.value = HostMetaCache()
        }
        notifier?.clearHost(hostId)
        hostStore.remove(hostId)
        _hosts.value = hostStore.hosts
        cache.clearHost(hostId)
        attachmentStore?.clear(hostId)
        updateKeepAlive()
        notifier?.refreshWidgets()
    }

    @Synchronized
    internal fun activitySummary(names: Boolean): ActivitySummary {
        val host = _active.value
        val usage = _hostMeta.value.usage30d
        return ActivitySummary.of(
            host?.hostId, host?.hostName, liveInbox, _inbox.value.sessions, _unread.value,
            names, usage?.cost, usage?.calls ?: 0, usage?.cacheHitRate,
        )
    }

    // ── Lifecycle ──

    @Synchronized
    fun onForeground() {
        foreground = true
        serviceTimedOut = false
        openKey?.let {
            notifier?.clear(_active.value?.hostId, it)
            markRead(it)
        }
        updateKeepAlive()
        stopJob?.cancel()
        stopJob = null
        val c = conn
        if (c == null) connect() else c.kick(immediateProbe = true)
    }

    @Synchronized
    fun onBackground() {
        foreground = false
        flushPendingSaves()
        scheduleDisconnect()
        updateKeepAlive()
    }

    /** Default network route changed (Wi-Fi ↔ cellular / VPN): probe Ready links, check LAN upgrade, or skip backoff. */
    fun onNetworkChanged(checkLanUpgrade: Boolean = true) {
        if (!foreground && !keptAlive && _outbox.value.isEmpty() && _canvasOutbox.value.isEmpty()) return
        conn?.kick(immediateProbe = true, checkLanUpgrade = checkLanUpgrade)
    }

    fun retry() {
        conn?.kick(immediateProbe = true, checkLanUpgrade = true) ?: connect()
    }

    /**
     * Pull to refresh: re-list projects and sessions (the host rescans its session files, which
     * catches desktop changes that never reached us as `sessions.update`). Offline, it reconnects
     * instead (the list reloads on ready) and waits briefly for the link. False on failure.
     */
    suspend fun refreshInbox(): Boolean {
        val host = _active.value?.hostId ?: return false
        if (_connection.value !is HostConnection.State.Ready) {
            retry()
            if (withTimeoutOrNull(8_000) { _connection.first { it is HostConnection.State.Ready } } == null) return false
        }
        val a = api ?: return false
        val ready = _connection.value as? HostConnection.State.Ready ?: return false
        if (ready.hello.hostId != host) return false
        return loadInbox(a, ready)
    }

    private fun current(client: RemoteApi, ready: HostConnection.State.Ready) =
        client === api && conn?.state?.value === ready && ready.hello.hostId == _active.value?.hostId

    private suspend fun loadInbox(client: RemoteApi, ready: HostConnection.State.Ready): Boolean {
        val request = InboxRefresh()
        synchronized(this) {
            if (!current(client, ready)) return false
            refreshingInbox = request
            _inbox.update { it.copy(refreshFailed = false) }
        }
        try {
            val (projects, sessions) = coroutineScope {
                val p = async { client.projectList() }
                val s = async { client.watchList() }
                p.await() to s.await()
            }
            synchronized(this) {
                if (!current(client, ready) || refreshingInbox !== request) return false
                val allowAll = projects.allowAllProjects ?: false
                val before = _inbox.value.sessions.associateBy { it.sessionKey }
                val merged = request.merge(sessions, _inbox.value.sessions)
                _inbox.value = InboxState(merged, projects.projects, loaded = true, allowAllProjects = allowAll)
                mutateMeta { it.copy(projects = projects.projects, allowAllProjects = allowAll) }
                liveInbox = true
                val missing = before.keys - merged.mapTo(HashSet()) { it.sessionKey }
                if (missing.isNotEmpty()) {
                    setUnread(_unread.value - missing)
                    missing.forEach { notifier?.clear(_active.value?.hostId, it) }
                }
                // Reconcile work that finished during a connection gap. Do not alert on
                // a first-time download of someone else's outstanding questions.
                noticeTransitions(before, merged.filter { before[it.sessionKey]?.status != null && before[it.sessionKey]?.status != it.status })
                persistInbox()
            }
            return true
        } catch (failure: Exception) {
            kotlinx.coroutines.currentCoroutineContext().ensureActive()
            synchronized(this) {
                if (current(client, ready) && refreshingInbox === request) {
                    _inbox.update { it.copy(refreshFailed = true) }
                }
            }
            return false
        } finally {
            synchronized(this) { if (refreshingInbox === request) refreshingInbox = null }
        }
    }

    @Synchronized
    private fun connect() {
        val host = _active.value ?: return
        if (conn != null) return
        val c = HostConnection(scope, host.allEndpoints, Base64Url.decode(host.hostPub), keyVault.identity(), deviceName, platform, helloParams)
        conn = c
        api = RemoteApi(c)
        jobs += scope.launch { c.linkQuality.collect { q -> if (conn === c) _linkQuality.value = q } }
        // State delivery must not wait for a project scan, history replay or canvas upload.
        jobs += scope.launch {
            c.state.collect { s ->
                synchronized(this@RemoteRepository) {
                    if (conn !== c) return@collect
                    readyJob?.cancel()
                    readyJob = null
                    refreshingInbox = null
                    if (s is HostConnection.State.Ready) {
                        hello = s.hello
                    } else {
                        // A reconnect may reuse the client but never an in-flight open request.
                        loadingSession = null
                        uiDuringOpen.clear()
                        openRequest++
                    }
                    _connection.value = s
                    liveInbox = false
                    updateKeepAlive()
                    notifier?.refreshWidgets()
                    if (s is HostConnection.State.Ready) readyJob = scope.launch { onReady(s) }
                }
            }
        }
        jobs += scope.launch { c.events.collect { if (conn === c) onEvent(it, c) } }
        c.start()
    }

    @Synchronized
    private fun disconnect() {
        readyJob?.cancel()
        readyJob = null
        refreshingInbox = null
        loadingSession = null
        uiDuringOpen.clear()
        openRequest++
        jobs.forEach { it.cancel() }
        jobs.clear()
        conn?.stop()
        conn = null
        api = null
        hello = null
        _connection.value = HostConnection.State.Idle
        liveInbox = false
        updateKeepAlive()
        notifier?.refreshWidgets()
    }

    private suspend fun onReady(s: HostConnection.State.Ready) {
        val a = api ?: return
        val offlineBoards = synchronized(this) {
            if (!current(a, s) || hello !== s.hello) return
            val host = _active.value ?: return
            val endpoints = (listOf(s.endpoint) + s.hello.endpoints + host.endpoints).distinct().take(8)
            val updated = host.copy(hostName = s.hello.hostName, role = s.hello.role, endpoints = endpoints,
                lastConnectedAt = System.currentTimeMillis())
            conn?.updateEndpoints(updated.allEndpoints)
            hostStore.upsert(updated)
            _active.value = updated
            _hosts.value = hostStore.hosts
            _canvasOutbox.value.mapTo(mutableSetOf()) { it.sessionKey to it.boardId }
        }
        // A cached board with offline edits needs an authoritative redraw after its last
        // write lands. It must not wait behind indexing a large project on the desktop.
        scope.launch {
            if (!current(a, s)) return@launch
            drainCanvasOutbox()
            if (current(a, s)) _canvasEvents.emit(RemoteCanvasEvent.Reconnected(offlineBoards))
        }
        coroutineScope {
            launch { loadInbox(a, s) }
            val key = openKey
            if (key != null) reopen(key)
            if (current(a, s)) scope.launch { drainOutbox() }
        }
        if (!current(a, s)) return
        // Give the active conversation and board priority over background stats.
        scope.launch {
            delay(1800)
            if (!current(a, s) || _linkQuality.value.tier == dev.pi.remote.net.LinkTier.SURVIVAL) return@launch
            if (openKey == null) {
                runCatching { a.purge(null) }.getOrNull()?.let { p ->
                    synchronized(this@RemoteRepository) { if (current(a, s) && openKey == null) mutateMeta { it.copy(purge = p) } }
                }
                if (!current(a, s)) return@launch
                runCatching { a.cacheWarming() }.getOrNull()?.let { w ->
                    synchronized(this@RemoteRepository) { if (current(a, s) && openKey == null) mutateMeta { it.copy(cacheWarming = w) } }
                }
            }
            if (!current(a, s)) return@launch
            runCatching { a.usageSummary(30) }.getOrNull()?.let { u ->
                synchronized(this@RemoteRepository) { if (current(a, s)) mutateMeta { it.copy(usage30d = u) } }
                notifier?.refreshWidgets()
            }
        }
        notifier?.refreshWidgets()
    }

    @Synchronized
    private fun persistInbox() {
        val id = _active.value?.hostId ?: return
        cache.stageInbox(id, _inbox.value.sessions)
        scope.launch(Dispatchers.IO) { cache.flushInbox(id) }
        notifier?.refreshWidgets()
    }

    /** The gateway uses normalized Windows keys for events, and original paths for list/open. */
    private fun eventKey(raw: String): String {
        openKey?.takeIf { sameSession(it, raw) }?.let { return it }
        if (_timelines.value.containsKey(raw)) return raw
        val normalized = sessionFileKey(raw)
        return _inbox.value.sessions.firstOrNull { sessionFileKey(it.sessionKey) == normalized }?.sessionKey ?: raw
    }

    private fun onEvent(e: HostConnection.Event, source: HostConnection) {
        if (source !== conn) return
        when (e.method) {
            "sessions.update" -> {
                val incoming = RemoteJson.decodeFromJsonElement(SessionsUpdate.serializer(), e.payload)
                synchronized(this) {
                    if (source !== conn) return
                    val before = _inbox.value.sessions.associateBy { it.sessionKey }
                    val update = incoming.forInbox(before.keys)
                    refreshingInbox?.record(update)
                    val removed = update.removed.orEmpty().toSet()
                    val byKey = before.toMutableMap()
                    update.sessions.forEach { byKey[it.sessionKey] = it }
                    removed.forEach { byKey.remove(it) }
                    _inbox.update { it.copy(sessions = byKey.values.sortedByDescending { row -> row.updatedAt }) }
                    if (removed.isNotEmpty()) {
                        val hostId = _active.value?.hostId
                        _timelines.update { it - removed }
                        setUnread(_unread.value - removed)
                        removed.forEach { key ->
                            notifier?.clear(hostId, key)
                            saveJobs.remove(key)?.cancel()
                            if (hostId != null) scope.launch(Dispatchers.IO) { cache.removeTimeline(hostId, key) }
                        }
                    }
                    noticeTransitions(before, update.sessions.filterNot { it.sessionKey in removed })
                    persistInbox()
                }
            }
            "turn.patch" -> {
                val evt = RemoteJson.decodeFromJsonElement(TurnPatchEvent.serializer(), e.payload)
                if (source === conn) enqueueTurnPatches(eventKey(evt.sessionKey), evt.patches, source)
            }
            "ui.request" -> {
                val req = RemoteJson.decodeFromJsonElement(UiRequest.serializer(), e.payload)
                val key = eventKey(req.sessionKey)
                synchronized(this) {
                    if (source !== conn) return
                    if (loadingSession == key && req.method != "notify") uiDuringOpen[req.id] = req
                    _timelines.value[key]?.let { putTimeline(TurnStore.addUi(it, req)); persistTimeline(key) }
                }
            }
            "ui.dismiss" -> {
                val d = RemoteJson.decodeFromJsonElement(UiDismiss.serializer(), e.payload)
                val key = eventKey(d.sessionKey)
                synchronized(this) {
                    if (source !== conn) return
                    if (loadingSession == key) uiDuringOpen[d.id] = null
                    _timelines.value[key]?.let { putTimeline(TurnStore.removeUi(it, d.id)); persistTimeline(key) }
                }
            }
            "settings.changed" -> {
                val chg = RemoteJson.decodeFromJsonElement(SettingsChanged.serializer(), e.payload)
                val sk = chg.sessionKey?.let(::eventKey)
                when (chg.key) {
                    "projects" -> scope.launch { refreshInbox() }
                    "rewound" -> if (sk != null && sk == openKey) scope.launch { reopen(sk, fresh = true) }
                }
                _settingsVersion.update { it + 1 }
            }
            "host.notice" -> _notices.tryEmit(e.payload.toString())
            "canvas.listChanged" -> {
                val ev = RemoteJson.decodeFromJsonElement(CanvasListChangedEvent.serializer(), e.payload)
                _canvasEvents.tryEmit(RemoteCanvasEvent.ListChanged(ev))
            }
            "canvas.patch" -> {
                val ev = RemoteJson.decodeFromJsonElement(CanvasPatchEvent.serializer(), e.payload)
                _canvasEvents.tryEmit(RemoteCanvasEvent.Patch(ev))
            }
            "canvas.ephemeral" -> {
                val fr = RemoteJson.decodeFromJsonElement(CanvasEphemeralFrame.serializer(), e.payload)
                _canvasEvents.tryEmit(RemoteCanvasEvent.Ephemeral(fr))
            }
            "canvas.captureRequest" -> {
                val req = RemoteJson.decodeFromJsonElement(CanvasCaptureRequestEvent.serializer(), e.payload)
                _canvasEvents.tryEmit(RemoteCanvasEvent.CaptureRequest(req))
            }
        }
    }

    private fun putTimeline(t: SessionTimeline) {
        _timelines.update { it + (t.sessionKey to t) }
        val pending = _pendingSends.value[t.sessionKey] ?: return
        if (t.turns.takeLast(2).any { it.user.text.trim() == pending }) _pendingSends.update { it - t.sessionKey }
    }

    private val saveJobs = ConcurrentHashMap<String, Job>()
    private var pendingWriteJob: Job? = null
    private val pendingPatchQueues = ConcurrentHashMap<String, ArrayList<dev.pi.remote.protocol.TurnPatch>>()
    private val patchDrainJobs = ConcurrentHashMap<String, Job>()
    /** One ordered drain per chat. A settle can shorten the batching delay, but cannot overtake
     * an earlier text delta. Hold live patches while installing a snapshot or cursor replay. */
    @Synchronized
    private fun enqueueTurnPatches(sessionKey: String, incoming: List<dev.pi.remote.protocol.TurnPatch>, source: HostConnection) {
        if (conn !== source) return
        if (incoming.any { it is TimelineReset }) {
            pendingPatchQueues.remove(sessionKey)
            patchDrainJobs.remove(sessionKey)?.cancel()
            if (openKey == sessionKey) scope.launch { if (conn === source) reopen(sessionKey, fresh = true) }
            return
        }
        if (incoming.isNotEmpty()) pendingPatchQueues.getOrPut(sessionKey) { ArrayList() }.addAll(incoming)
        if (loadingSession == sessionKey || pendingPatchQueues[sessionKey].isNullOrEmpty()) return
        val immediate = incoming.isEmpty() || incoming.any { it is TurnSettle }
        if (immediate) patchDrainJobs.remove(sessionKey)?.cancel()
        else if (patchDrainJobs[sessionKey]?.isActive == true) return
        val job = scope.launch(start = kotlinx.coroutines.CoroutineStart.LAZY) {
            if (!immediate) delay(when (_linkQuality.value.tier) {
                LinkTier.TURBO -> 10L
                LinkTier.GOOD -> 16L
                LinkTier.CONSTRAINED -> 28L
                LinkTier.SURVIVAL -> 42L
            })
            val gap = synchronized(this@RemoteRepository) {
                if (conn !== source || patchDrainJobs[sessionKey] !== coroutineContext[Job]) return@launch
                patchDrainJobs.remove(sessionKey)
                if (loadingSession == sessionKey) return@launch
                val batch = pendingPatchQueues.remove(sessionKey) ?: return@launch
                val current = _timelines.value[sessionKey] ?: return@launch
                val result = TurnStore.applyAll(current, batch)
                val timeline = when (result) {
                    is ApplyResult.Applied -> result.timeline
                    is ApplyResult.Gap -> result.timeline
                }
                putTimeline(timeline)
                persistTimeline(sessionKey, immediate = batch.any { it is TurnSettle })
                result is ApplyResult.Gap
            }
            if (gap && conn === source) reopen(sessionKey)
        }
        patchDrainJobs[sessionKey] = job
        job.start()
    }

    private fun writeTimeline(host: String, snapshot: SessionTimeline) {
        cache.saveTimeline(host, snapshot) {
            _hosts.value.any { it.hostId == host } &&
                (_active.value?.hostId != host || _timelines.value[snapshot.sessionKey] === snapshot)
        }
    }

    @Synchronized
    private fun persistTimeline(key: String, immediate: Boolean = false) {
        val host = _active.value ?: return
        saveJobs.remove(key)?.cancel()
        val snap = _timelines.value[key] ?: return
        val job = scope.launch(Dispatchers.IO, start = kotlinx.coroutines.CoroutineStart.LAZY) {
            if (!immediate) delay(1200)
            if (saveJobs.remove(key, coroutineContext[Job])) writeTimeline(host.hostId, snap)
        }
        saveJobs[key] = job
        job.start()
    }

    @Synchronized
    private fun flushPendingSaves() {
        val host = _active.value ?: return
        pendingWriteJob?.cancel()
        scope.launch(Dispatchers.IO) { cache.flushPendingWork(host.hostId) }
        val keys = saveJobs.keys.toList()
        saveJobs.values.forEach { it.cancel() }
        saveJobs.clear()
        for (k in keys) {
            _timelines.value[k]?.let { snap -> scope.launch(Dispatchers.IO) { writeTimeline(host.hostId, snap) } }
        }
    }

    @Synchronized
    private fun setUnread(next: Set<String>) {
        if (_unread.value == next) return
        _unread.value = next
        mutateMeta { it.copy(unreadSessions = next) }
        notifier?.refreshWidgets()
    }

    @Synchronized
    fun markRead(key: String) {
        if (key in _unread.value) setUnread(_unread.value - key)
    }

    @Synchronized
    fun markUnread(key: String) {
        if (key !in _unread.value) setUnread(_unread.value + key)
    }

    fun draftOf(key: String): String = _drafts.value[key].orEmpty()

    /** Stage all user-authored work together, never look up the active computer from a delayed callback. */
    @Synchronized
    private fun persistWork(delayMs: Long = 0) {
        val hostId = _active.value?.hostId ?: return
        cache.stagePendingWork(hostId, _drafts.value, _outbox.value, _canvasOutbox.value, attachments.stored())
        if (delayMs > 0 && pendingWriteJob?.isActive == true) return
        pendingWriteJob?.cancel()
        pendingWriteJob = scope.launch(Dispatchers.IO) {
            if (delayMs > 0) delay(delayMs)
            synchronized(this@RemoteRepository) {
                if (pendingWriteJob === coroutineContext[Job]) pendingWriteJob = null
            }
            cache.flushPendingWork(hostId)
        }
    }

    @Synchronized
    fun saveDraft(key: String, text: String) {
        val cur = _drafts.value[key].orEmpty()
        if (cur == text) return
        val nextMap = if (text.isEmpty()) _drafts.value - key else _drafts.value + (key to text)
        _drafts.value = nextMap
        persistWork(if (text.isEmpty()) 0 else 220)
    }

    // ── Sessions ──

    /** Show cache immediately, then sync (replay from cursor when possible). */
    suspend fun openSession(key: String) {
        val host = _active.value?.hostId ?: return
        val request = synchronized(this) {
            if (key != openKey) {
                loadingSession = null
                uiDuringOpen.clear()
                openKey = key
                openRequest++
            }
            _openFailed.value = null
            openRequest
        }
        if (foreground) {
            notifier?.clear(_active.value?.hostId, key)
            markRead(key)
        }
        if (_timelines.value[key] == null) {
            val saved = withContext(Dispatchers.IO) { cache.loadTimeline(host, key) }
            synchronized(this) {
                if (host != _active.value?.hostId || openKey != key || request != openRequest) return
                if (saved != null && _timelines.value[key] == null) putTimeline(saved)
            }
        }
        reopen(key)
    }

    private suspend fun reopen(key: String, fresh: Boolean = false) {
        val client = api ?: return
        val source = conn ?: return
        val request = synchronized(this) {
            if (!source.isReady || client !== api || openKey != key || (!fresh && loadingSession == key)) return
            loadingSession = key
            uiDuringOpen.clear()
            _openFailed.value = null
            ++openRequest
        }
        val prev = _timelines.value[key]
        val cursor = if (fresh) null else prev?.cursor?.takeIf { it.epoch == hello?.epoch }
        try {
            var result = client.open(key, cursor)
            if (!sameSession(key, result.sessionKey)) error("Mismatched session")
            var next = TurnStore.checkedOpen(prev, result)
            if (next == null) {
                if (client !== api || openKey != key) return
                result = client.open(key, null)
                if (!sameSession(key, result.sessionKey)) error("Mismatched session")
                next = TurnStore.checkedOpen(null, result)
            }
            val timeline = requireNotNull(next).copy(sessionKey = key)
            synchronized(this) {
                if (request != openRequest || client !== api || key != openKey) return
                putTimeline(TurnStore.mergeUi(timeline, uiDuringOpen))
                persistTimeline(key, immediate = true)
            }
        } catch (e: Exception) {
            kotlinx.coroutines.currentCoroutineContext().ensureActive()
            synchronized(this) {
                if (request == openRequest && client === api && key == openKey) _openFailed.value = key
            }
        } finally {
            synchronized(this) {
                if (request == openRequest) {
                    loadingSession = null
                    uiDuringOpen.clear()
                    if (source === conn) enqueueTurnPatches(key, emptyList(), source)
                }
            }
        }
    }

    @Synchronized
    fun closeSession(key: String, hostId: String? = _active.value?.hostId) {
        if (_active.value?.hostId != hostId) return
        if (openKey == key) {
            openKey = null
            loadingSession = null
            uiDuringOpen.clear()
            openRequest++
        }
        persistTimeline(key, immediate = true)
        val source = conn ?: return
        enqueueTurnPatches(key, emptyList(), source)
        val client = api ?: return
        scope.launch { if (client === api && openKey != key) runCatching { client.close(key) } }
    }

    suspend fun loadOlder(key: String): Boolean {
        val client = api ?: return false
        val t = _timelines.value[key] ?: return false
        val first = t.turns.firstOrNull() ?: return false
        val page = runCatching { client.page(key, first.anchor) }.getOrNull() ?: return false
        synchronized(this) {
            if (client !== api || openKey != key) return false
            val current = _timelines.value[key] ?: return false
            if (current.epoch != t.epoch || current.turns.firstOrNull()?.anchor != first.anchor) return false
            putTimeline(TurnStore.prependOlder(current, page.turns, page.hasOlder))
        }
        return true
    }

    private val drainingOutbox = Mutex()

    @Synchronized
    private fun setOutbox(next: List<OutboxEntry>) {
        _outbox.value = next
        persistWork()
    }

    @Synchronized
    private fun enqueueOutbox(entry: OutboxEntry) {
        val deduped = _outbox.value.filterNot { it.id == entry.id } + entry
        setOutbox(deduped)
    }

    @Synchronized
    fun removeOutbox(id: String): OutboxEntry? {
        if (_sendingId.value == id) return null
        val hit = _outbox.value.firstOrNull { it.id == id } ?: return null
        setOutbox(_outbox.value.filterNot { it.id == id })
        return hit
    }

    @Synchronized
    internal fun editOutbox(key: String, id: String): String? {
        if (_sendingId.value == id || !canWrite) return null
        val entry = _outbox.value.firstOrNull { it.id == id && it.sessionKey == key } ?: return null
        val next = restoreBeforeDraft(listOf(entry.body()), draftOf(key))
        attachments.restore(key, entry.files)
        _drafts.value = if (next.isEmpty()) _drafts.value - key else _drafts.value + (key to next)
        setOutbox(_outbox.value.filterNot { it.id == id })
        return next
    }

    @Synchronized
    internal fun retryOutbox(id: String) {
        if (_sendingId.value == id || !canWrite) return
        setOutbox(_outbox.value.retry(id))
        if (conn?.isReady == true) scope.launch { drainOutbox() } else retry()
    }

    /**
     * Take precisely the text and file selection shown at tap time. Persist ownership together:
     * an older network reply never writes to the editor and rotating cannot replay the send.
     */
    @Synchronized
    internal fun submitDraft(
        host: String?, key: String, text: String, selection: List<String>, mode: String, purge: PurgeSend?,
    ): Submission {
        if (!canWrite || host == null || host != _active.value?.hostId || draftOf(key) != text) return Submission.STALE
        if (_outbox.value.any { it.sessionKey == key && it.issue != null }) return Submission.BLOCKED
        val files = attachments.list(key)
        if (selection != files.map { it.id } || files.any { it.stored() == null }) return Submission.WAITING
        if (text.isBlank() && files.isEmpty()) return Submission.STALE
        val payload = composeMessage(text, files) ?: return Submission.TOO_LONG
        val item = OutboxEntry("m_${UUID.randomUUID()}", key, payload, mode, purge,
            System.currentTimeMillis(), files = files.mapNotNull { it.stored() })
        _drafts.value = _drafts.value - key
        attachments.consume(key)
        enqueueOutbox(item)
        if (conn?.isReady == true) scope.launch { drainOutbox() } else retry()
        return Submission.ACCEPTED
    }

    private suspend fun drainOutbox() = drainingOutbox.withLock {
        while (true) {
            val (client, entry, host) = synchronized(this) {
                if (conn?.isReady != true || !canWrite) return@withLock
                val a = api ?: return@withLock
                val source = _active.value?.hostId ?: return@withLock
                val item = _outbox.value.nextForDispatch() ?: return@withLock
                val next = item.forDispatch(hello?.epoch ?: return@withLock)
                if (next != item) setOutbox(_outbox.value.map { if (it.id == item.id) next else it })
                if (next.issue == null) _sendingId.value = next.id
                Triple(a, next, source)
            }
            if (entry.issue != null) continue
            val key = entry.sessionKey
            try {
                // Persist the delivery attempt before crossing the wire. Reconnects use the same id.
                withContext(Dispatchers.IO) { cache.flushPendingWork(host) }
                synchronized(this) {
                    if (api !== client || _sendingId.value != entry.id) return@withLock
                    if (entry.mode == "prompt") _pendingSends.update { it + (key to entry.text.trim()) }
                }
                val boardId = entry.canvasBoardId?.takeIf { hello?.features?.contains("canvasQuestion") == true }
                client.send(key, entry.text, entry.mode, entry.id, entry.agentPurge, boardId)
                synchronized(this) {
                    if (api !== client) return@withLock
                    setOutbox(_outbox.value.filterNot { it.id == entry.id })
                }
            } catch (e: Exception) {
                synchronized(this) {
                    if (api !== client) return@withLock
                    _pendingSends.update { if (it[key] == entry.text.trim()) it - key else it }
                    if (e is HostConnection.ConnectionLost) return@withLock
                    // Keep a separate editable item, including its attachment references. A rejected
                    // request must not overwrite or silently concatenate the next message.
                    val issue = when {
                        e !is HostConnection.CallException -> DeliveryIssue.UNCERTAIN
                        entry.canvasBoardId != null && e.code == "conflict" && e.message == "canvas_reference_changed" ->
                            DeliveryIssue.CANVAS_CHANGED
                        else -> DeliveryIssue.REJECTED
                    }
                    setOutbox(_outbox.value.map { if (it.id == entry.id) it.copy(issue = issue) else it })
                }
                kotlinx.coroutines.currentCoroutineContext().ensureActive()
            } finally {
                synchronized(this) { if (_sendingId.value == entry.id) _sendingId.value = null }
            }
        }
    }

    /** A canvas question is a separate message. Use the same durable delivery path as the
     * composer without consuming any of its text or files, even if we rotate while uploading. */
    private suspend fun deliverQuestion(
        apiAtTap: RemoteApi, host: String, key: String, text: String, mode: String,
        boardId: String, files: List<DraftFile>,
    ): SendOutcome {
        val id = "m_${UUID.randomUUID()}"
        val dispatch = synchronized(this) {
            if (apiAtTap !== api || _active.value?.hostId != host || !canWrite) return SendOutcome.Failed("offline")
            if (text.length > MAX_PROMPT_CHARS) return SendOutcome.Failed("length")
            if (_outbox.value.any { it.sessionKey == key && it.issue != null }) return SendOutcome.Failed("blocked")
            enqueueOutbox(OutboxEntry(id, key, text, mode, createdAt = System.currentTimeMillis(),
                canvasBoardId = boardId, files = files))
            scope.launch { drainOutbox() }
        }
        // On a weak link the chat queue can show progress while the sender keeps drawing.
        withTimeoutOrNull(1_600) { dispatch.join() }
        return synchronized(this) {
            if (host != _active.value?.hostId) return@synchronized SendOutcome.Queued
            val item = _outbox.value.firstOrNull { it.id == id } ?: return@synchronized SendOutcome.Sent
            if (item.issue != null) SendOutcome.Review else SendOutcome.Queued
        }
    }

    /** Queued texts the host pulled back, or null when the stop did not reach it. */
    suspend fun abort(key: String): List<String>? = requestOnHost { it.abort(key).restored.orEmpty() }.getOrNull()

    private val commandCache = LinkedHashMap<String, Pair<Long, List<CommandInfo>>>()

    /** Never replace a second computer's suggestions with an old project's response. */
    suspend fun commands(key: String, maxAgeMs: Long = 15_000): List<CommandInfo>? {
        val host = _active.value?.hostId ?: return null
        synchronized(this) {
            commandCache[key]?.let { (at, list) -> if (System.currentTimeMillis() - at in 0 until maxAgeMs) return list }
        }
        val list = requestOnHost { it.commands(key) }.getOrNull() ?: return null
        synchronized(this) {
            if (_active.value?.hostId != host) return null
            commandCache.remove(key)
            commandCache[key] = System.currentTimeMillis() to list
            while (commandCache.size > 32) commandCache.remove(commandCache.keys.first())
        }
        return list
    }

    @Synchronized
    fun cachedCommands(key: String): List<CommandInfo>? = commandCache[key]?.second

    /** Results belong to a single transport. Reusing a session path on a second computer
     * must not let an old reply fill a picker or trigger navigation there. */
    private suspend fun <T> requestOnHost(block: suspend (RemoteApi) -> T): Result<T> {
        val client = api ?: return Result.failure(IllegalStateException("offline"))
        val response = runCatching { block(client) }
        kotlinx.coroutines.currentCoroutineContext().ensureActive()
        if (client !== api) return Result.failure(IllegalStateException("host changed"))
        return response
    }

    suspend fun listFiles(key: String, path: String): FileListResult? =
        requestOnHost { it.listFiles(key, path) }.getOrNull()

    suspend fun searchFiles(key: String, query: String): List<FileEntry>? =
        requestOnHost { it.searchFiles(key, query) }.getOrNull()

    suspend fun readFile(key: String, path: String): Result<FileReadResult> =
        requestOnHost { it.readFile(key, path) }

    suspend fun usageSummary(days: Int = 30): Result<UsageSummaryResult> = runCatching {
        val client = api ?: error("offline")
        val res = client.usageSummary(days)
        check(client === api && res.days == days)
        if (days == 30) {
            synchronized(this) { if (client === api) mutateMeta { it.copy(usage30d = res) } }
            notifier?.refreshWidgets()
        }
        res
    }

    /** Rewind before the turn's user message; the message text on success, failure message otherwise. */
    suspend fun rewind(key: String, anchor: String): Result<String> =
        requestOnHost { it.rewind(key, anchor).editorText.orEmpty() }.onSuccess { reopen(key, fresh = true) }

    suspend fun branches(key: String): Result<List<BranchInfo>> = requestOnHost { it.branches(key) }

    /** Make another branch active; viewers re-open like after a rewind. */
    suspend fun switchBranch(key: String, leafId: String): Result<Unit> = requestOnHost {
        it.switchBranch(key, leafId)
        Unit
    }.onSuccess { reopen(key, fresh = true) }

    suspend fun fork(key: String, anchor: String): Result<ForkResult> = requestOnHost { it.fork(key, anchor) }

    suspend fun reviewDiff(key: String, scope: String, turnId: String? = null, path: String? = null): Result<ReviewDiffResult> =
        requestOnHost { it.reviewDiff(key, scope, turnId, path) }

    suspend fun sessionStats(key: String): SessionStatsResult? = requestOnHost { it.stats(key) }.getOrNull()

    suspend fun dequeue(key: String, index: Int? = null): List<String>? = requestOnHost { it.dequeue(key, index).restored }.getOrNull()

    suspend fun respondUi(key: String, response: UiResponse): Boolean =
        answerUi(key, response.id) { it.respondUi(response) }

    suspend fun cancelUi(key: String, id: String): Boolean =
        answerUi(key, id) { it.cancelUi(id) }

    private suspend fun answerUi(key: String, id: String, send: suspend (RemoteApi) -> Boolean): Boolean {
        val client = api ?: return false
        val timeline = _timelines.value[key] ?: return false
        if (!canWrite || conn?.isReady != true || timeline.epoch != hello?.epoch || timeline.pendingUi.none { it.id == id }) return false
        val accepted = runCatching { send(client) }.getOrNull() ?: return false
        if (!accepted) {
            // Another client may have handled it. Reconcile from the host, never discard on timeout.
            if (client === api && openKey == key) reopen(key)
            return false
        }
        synchronized(this) {
            if (client !== api) return false
            if (loadingSession == key) uiDuringOpen[id] = null
            _timelines.value[key]?.takeIf { it.epoch == timeline.epoch }?.let {
                putTimeline(TurnStore.removeUi(it, id))
                persistTimeline(key, immediate = true)
            }
        }
        return true
    }

    private val settingsLock = Mutex()

    /** Keep a write and its acknowledgment together. Refreshes queued by the host during a
     * write see the committed value. A response from a previous host may not change this one. */
    internal suspend fun sessionSettings(
        key: String, previous: SessionSettings, change: SettingChange? = null,
    ): SessionSettings? {
        val client = api ?: return null
        return settingsLock.withLock {
            if (client !== api || conn?.isReady != true || (change != null && !canWrite)) return@withLock null
            val next = try {
                if (change == null) previous.refresh(client, key) else change.apply(client, key, previous)
            } catch (e: Exception) {
                kotlinx.coroutines.currentCoroutineContext().ensureActive()
                return@withLock null
            }
            kotlinx.coroutines.currentCoroutineContext().ensureActive()
            synchronized(this) {
                if (client !== api) return@withLock null
                mutateMeta { next.rememberIn(it, key) }
                if (change is SettingChange.Model || change is SettingChange.Thinking) {
                    _timelines.value[key]?.let { t ->
                        val state = t.state.copy(
                            model = next.models?.current ?: t.state.model,
                            thinking = next.models?.thinking ?: t.state.thinking,
                            availableThinking = next.models?.availableThinking ?: t.state.availableThinking,
                        )
                        putTimeline(t.copy(state = state))
                        persistTimeline(key)
                    }
                }
                next
            }
        }
    }

    internal val shares = IncomingShares(scope)

    /** Only an explicit confirmation can upload shared files or modify a named draft. */
    @Synchronized
    internal fun acceptShare(context: android.content.Context, host: String, key: String, id: String): String? {
        val share = shares.waiting.value.firstOrNull() ?: return null
        if (host != _active.value?.hostId || !canWrite || share.id != id || !share.draftAllowed) return null
        if (share.files.isNotEmpty() && conn?.isReady != true) return null
        if (shares.take(id) == null) return null
        val text = appendDraft(key, share.text)
        attachments.add(context, key, share.files.map { it.uri })
        return text
    }

    @Synchronized
    internal fun appendDraft(key: String, addition: String): String {
        val previous = draftOf(key)
        if (addition.isBlank()) return previous
        val merged = if (previous.isBlank()) addition else previous + "\n" + addition
        saveDraft(key, merged)
        return merged
    }

    /** Set by [dev.pi.remote.app.AppGraph]: run notifications and the background keep-alive. */
    var notifier: RunNotifier? = null
    @Volatile private var keptAlive = false
    private var watchedRun: String? = null

    /** Called under the repository lock so a host change cannot redirect an alert. */
    private fun noticeTransitions(before: Map<String, SessionSummary>, after: List<SessionSummary>) {
        val hostId = _active.value?.hostId
        var unreadNext = _unread.value
        for (s in after) {
            val was = before[s.sessionKey]?.status
            when (alertChange(was, s.status)) {
                AlertChange.POST -> {
                    val viewing = foreground && openKey?.let { sameSession(it, s.sessionKey) } == true
                    if (!viewing) {
                        notifier?.notifySession(hostId, s)
                        if (s.status == "idle") unreadNext = unreadNext + s.sessionKey
                    } else notifier?.clear(hostId, s.sessionKey)
                }
                AlertChange.CLEAR -> notifier?.clear(hostId, s.sessionKey)
                AlertChange.NONE -> Unit
            }
        }
        setUnread(unreadNext)
        updateKeepAlive()
    }

    /** Only show a live timer after the current connection has supplied the list.
     * Never switch a followed task merely because another task produced a newer event. */
    private fun updateKeepAlive() {
        val host = _active.value
        if (!foreground && !serviceTimedOut && host != null && liveInbox) {
            val sessions = _inbox.value.sessions
            val running = sessions.filter { it.status == "running" }
            val run = running.firstOrNull { it.sessionKey == (watchedRun ?: openKey) } ?: running.firstOrNull()
            if (run != null) {
                val digest = ActiveRunDigest(
                    host.hostId, running.size, sessions.count { it.status == "needsInput" },
                    run.sessionKey, surfaceLabel(run.title), run.liveCategory?.takeIf { it in activeSteps },
                    run.startedAt ?: 0L,
                )
                if (notifier?.keepAlive(digest) == true) {
                    stopJob?.cancel()
                    stopJob = null
                    keptAlive = true
                    watchedRun = run.sessionKey
                    return
                }
                // A background start can be denied. Don't retry on every incoming token.
                serviceTimedOut = true
            }
        }
        if (keptAlive) {
            notifier?.keepAlive(null)
            keptAlive = false
            watchedRun = null
            if (!foreground) scheduleDisconnect()
        }
    }

    @Synchronized
    internal fun onServiceTimeout() {
        if (foreground) return
        serviceTimedOut = true
        updateKeepAlive()
    }

    private fun scheduleDisconnect() {
        stopJob?.cancel()
        stopJob = scope.launch {
            // 3-minute quiet background grace so switching apps to read a PDF/message resumes in 0 ms
            delay(BACKGROUND_GRACE_MS)
            // If offline edits or prompts are still draining, give them extra time before closing
            if ((_outbox.value.isNotEmpty() || _canvasOutbox.value.isNotEmpty()) && conn?.isReady == true) {
                drainOutbox()
                drainCanvasOutbox()
                delay(5_000)
            }
            synchronized(this@RemoteRepository) {
                if (!foreground && !keptAlive && stopJob === coroutineContext[Job]) disconnect()
            }
        }
    }

    /** Set by [dev.pi.remote.app.AppGraph]; receives our own uploads so they show without a download. */
    var attachmentStore: AttachmentStore? = null

    private val supportsChunkedTransfer: Boolean
        get() = hello?.features?.contains("chunkedTransfer") == true

    /**
     * Adaptive resumable chunked upload: slices large payloads into `32 KB..256 KB` chunks matching
     * [linkQuality]'s current [LinkTier], yields to P0 heartbeats & P1 messages between chunks, and
     * automatically resumes from `receivedBytes` across transient Wi-Fi/cellular reconnects.
     */
    private suspend fun uploadBytesAdaptive(
        target: String,
        sessionKey: String?,
        name: String,
        mime: String,
        bytes: ByteArray,
        hostId: String? = _active.value?.hostId,
    ): TransferUploadChunkResult {
        fun requireSource() {
            if (hostId == null || _active.value?.hostId != hostId) throw HostConnection.ConnectionLost()
        }
        requireSource()
        val initialChunkSize = _linkQuality.value.tier.chunkBytes
        if (!supportsChunkedTransfer || bytes.size <= initialChunkSize) {
            val a = api ?: throw HostConnection.ConnectionLost()
            requireSource()
            val b64 = withContext(Dispatchers.Default) { android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP) }
            return if (target == "attachment") {
                val r = a.upload(name, mime, b64)
                TransferUploadChunkResult(receivedBytes = bytes.size, done = true, path = r.path, mime = mime)
            } else {
                val r = a.canvasUploadAsset(sessionKey ?: error("missing sessionKey"), name, mime, b64)
                TransferUploadChunkResult(receivedBytes = r.size.toInt(), done = true, path = r.assetPath, sha256 = r.sha256, mime = r.mime)
            }
        }

        val sha256 = withContext(Dispatchers.Default) {
            MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
        }
        val transferId = "tx_${UUID.randomUUID().toString().replace("-", "").take(18)}"
        var offset = 0
        var resumeRetries = 0
        var rewinds = 0

        while (offset < bytes.size) {
            val a = api
            requireSource()
            if (a == null || conn?.isReady != true) {
                if (resumeRetries >= 3) throw HostConnection.ConnectionLost()
                resumeRetries++
                retry()
                val ok = withTimeoutOrNull(8_000) { _connection.first { it is HostConnection.State.Ready } } != null
                if (!ok) throw HostConnection.ConnectionLost()
                continue
            }

            val step = _linkQuality.value.tier.chunkBytes
            val end = minOf(offset + step, bytes.size)
            val isFinal = end >= bytes.size
            val chunkB64 = withContext(Dispatchers.Default) {
                android.util.Base64.encodeToString(bytes, offset, end - offset, android.util.Base64.NO_WRAP)
            }
            try {
                val res = a.uploadChunk(
                    TransferUploadChunkParams(
                        transferId = transferId,
                        target = target,
                        sessionKey = sessionKey,
                        name = name,
                        mime = mime,
                        totalBytes = bytes.size,
                        offset = offset,
                        data = chunkB64,
                        final = isFinal,
                        sha256 = if (isFinal) sha256 else null,
                    ),
                )
                resumeRetries = 0
                if (res.done) return res
                // The desktop may have evicted an expired upload. Honour a bounded rewind.
                if (res.receivedBytes <= offset) rewinds++
                check(res.receivedBytes in 0..bytes.size && rewinds <= 3) { "Incomplete transfer" }
                offset = res.receivedBytes
            } catch (lost: HostConnection.ConnectionLost) {
                if (resumeRetries >= 3) throw lost
                resumeRetries++
                retry()
                val ok = withTimeoutOrNull(8_000) { _connection.first { it is HostConnection.State.Ready } } != null
                if (!ok) throw lost
            }
        }
        error("upload incomplete")
    }

    private suspend fun downloadBytesAdaptive(
        target: String,
        sessionKey: String?,
        path: String,
        host: String,
    ): ByteArray? {
        val a = api ?: return null
        if (_active.value?.hostId != host) return null
        val limit = if (target == "attachment") AttachmentPrep.MAX_BYTES else 16 * 1024 * 1024
        if (!supportsChunkedTransfer) {
            val data = if (target == "attachment") {
                runCatching { a.attachment(path) }.getOrNull()?.data
            } else {
                runCatching { a.canvasGetAsset(sessionKey ?: return null, path) }.getOrNull()?.data
            } ?: return null
            if (data.length > (limit + 2) / 3 * 4) return null
            return withContext(Dispatchers.Default) {
                runCatching { android.util.Base64.decode(data, android.util.Base64.NO_WRAP) }.getOrNull()
            }?.takeIf { it.size in 1..limit && host == _active.value?.hostId }
        }

        if (api !== a) return null
        var out: ByteArray? = null
        var offset = 0
        while (true) {
            val curApi = api ?: return null
            if (host != _active.value?.hostId) return null
            val step = _linkQuality.value.tier.chunkBytes
            val res = runCatching {
                curApi.downloadChunk(
                    TransferDownloadChunkParams(
                        target = target,
                        sessionKey = sessionKey,
                        path = path,
                        offset = offset,
                        maxBytes = step,
                    ),
                )
            }.getOrNull() ?: return null

            if (host != _active.value?.hostId || res.offset != offset || res.totalBytes !in 1..limit ||
                res.data.isEmpty() || res.data.length > (step + 2) / 3 * 4) return null
            val buffer = out ?: ByteArray(res.totalBytes).also { out = it }
            if (buffer.size != res.totalBytes) return null
            val decoded = withContext(Dispatchers.Default) {
                runCatching { android.util.Base64.decode(res.data, android.util.Base64.NO_WRAP) }.getOrNull()
            } ?: return null
            if (decoded.size !in 1..minOf(step, buffer.size - offset)) return null
            decoded.copyInto(buffer, offset)
            offset += decoded.size
            if (offset == buffer.size) return buffer.takeIf { host == _active.value?.hostId }
            if (res.eof) return null
        }
    }

    /** Uploads one prepared attachment; returns the host path the prompt should reference. */
    suspend fun upload(prepared: PreparedAttachment, hostId: String? = _active.value?.hostId): Result<String> = runCatching {
        val res = uploadBytesAdaptive("attachment", null, prepared.name, prepared.mime, prepared.bytes, hostId)
        val path = res.path ?: error("missing attachment path")
        check(hostId != null && hostId == _active.value?.hostId)
        attachmentStore?.put(hostId, path, prepared.bytes)
        path
    }

    suspend fun downloadAttachment(host: String, path: String): ByteArray? =
        downloadBytesAdaptive("attachment", null, path, host)

    suspend fun browseHostDir(path: String? = null, dotfiles: Boolean = false): Result<HostBrowseResult> =
        requestOnHost { it.browseHostDir(path, dotfiles) }
    suspend fun renameSession(key: String, title: String): Result<String> = runCatching {
        val client = api ?: error("offline")
        val next = client.renameSession(key, title).title
        synchronized(this) {
            check(client === api)
            val changed = _inbox.value.sessions.firstOrNull { it.sessionKey == key }?.copy(title = next)
            if (changed != null) {
                refreshingInbox?.record(SessionsUpdate(listOf(changed)))
                _inbox.update { inbox -> inbox.copy(sessions = inbox.sessions.map { if (it.sessionKey == key) changed else it }) }
            }
            _timelines.value[key]?.let { putTimeline(it.copy(title = next)); persistTimeline(key, immediate = true) }
            persistInbox()
        }
        next
    }
    suspend fun deleteSession(key: String): Result<Boolean> = runCatching {
        val client = api ?: error("offline")
        check(_outbox.value.none { it.sessionKey == key } && _canvasOutbox.value.none { it.sessionKey == key } &&
            key !in _pendingSends.value && _drafts.value[key].isNullOrBlank() && attachments.list(key).isEmpty()) { "Pending work" }
        val hostId = _active.value?.hostId
        val deleted = client.deleteSession(key).deleted
        if (deleted) {
            synchronized(this) {
                check(client === api)
                refreshingInbox?.record(SessionsUpdate(emptyList(), listOf(key)))
                saveJobs.remove(key)?.cancel()
                _inbox.update { inbox -> inbox.copy(sessions = inbox.sessions.filterNot { it.sessionKey == key }) }
                _timelines.update { it - key }
                setUnread(_unread.value - key)
                persistInbox()
            }
            // A draft created after the delete request must survive a late acknowledgement.
            if (hostId != null) withContext(Dispatchers.IO) { cache.removeTimeline(hostId, key) }
        }
        deleted
    }
    suspend fun cacheSizeBytes(): Long = withContext(Dispatchers.IO) {
        cache.totalBytes() + (attachmentStore?.totalBytes() ?: 0L)
    }
    suspend fun clearLocalCache() {
        flushPendingSaves()
        withContext(Dispatchers.IO) {
            cache.clearCachedContent()
            canvasAssetCache.evictAll()
            attachmentStore?.clear()
        }
        // A conversation can still be visible alongside settings on a wide display.
        _timelines.update { timelines -> timelines.filterKeys { it == openKey } }
        if (_connection.value is HostConnection.State.Ready) refreshInbox()
    }
    suspend fun toolDetail(key: String, toolCallId: String): ToolDetailResult? =
        requestOnHost { it.toolDetail(key, toolCallId) }.getOrNull()
    suspend fun createSession(projectId: String, caps: List<String>?): String? =
        requestOnHost { it.create(projectId, caps).sessionKey }.getOrNull()

    // Default to writable while connecting/offline unless host explicitly assigned read-only `viewer` role
    val canWrite: Boolean get() = (hello?.role ?: _active.value?.role ?: "operator") != "viewer"
    val supportsCanvas: Boolean get() = hello?.features?.contains("canvas") != false

    // ── Local-First Per-Session Canvas Snapshot Cache ──

    /** Synchronous 0ms memory peek for Frame-0 instant `NativeInkStage` mounting. */
    internal fun peekLocalCanvasBoardsSync(visit: CanvasVisit): List<CanvasBoardSnapshot> =
        cache.peekCanvasBoardsMemory(visit.hostId, visit.sessionKey)

    internal fun peekReading(host: String, session: String) = cache.peekReading(host, session)

    internal suspend fun loadReading(host: String, session: String) = withContext(Dispatchers.IO) {
        cache.loadReading(host, session)
    }

    internal suspend fun recentReadings(host: String, sessions: Set<String>): Map<String, CanvasReading> =
        withContext(Dispatchers.IO) {
            if (host != _active.value?.hostId) emptyMap()
            else cache.recentReadings(host, sessions).takeIf { host == _active.value?.hostId }.orEmpty()
        }

    internal fun saveReading(host: String, session: String, reading: CanvasReading) {
        if (_active.value?.hostId != host || !cache.stageReading(host, session, reading)) return
        scope.launch(Dispatchers.IO) { runCatching { cache.persistReading(host, session, reading) } }
    }

    internal suspend fun loadLocalCanvasBoards(visit: CanvasVisit) = withContext(Dispatchers.IO) {
        cache.loadCanvasBoards(visit.hostId, visit.sessionKey)
    }

    @Synchronized
    internal fun saveLocalCanvasBoard(visit: CanvasVisit, board: CanvasBoardSnapshot) {
        if (owns(visit)) stageCanvasBoard(visit.hostId, visit.sessionKey, board)
    }

    private fun stageCanvasBoard(hostId: String, sessionKey: String, board: CanvasBoardSnapshot) {
        cache.updateCanvasBoardMemoryOnly(hostId, sessionKey, board)
        scope.launch(Dispatchers.IO) { runCatching { cache.persistCanvasBoard(hostId, sessionKey, board) } }
    }

    @Synchronized
    internal fun removeLocalCanvasBoard(visit: CanvasVisit, boardId: String) {
        if (owns(visit)) discardCachedBoard(visit.hostId, visit.sessionKey, boardId)
    }

    private fun discardCachedBoard(hostId: String, sessionKey: String, boardId: String) {
        val expected = cache.peekCanvasBoardsMemory(hostId, sessionKey).firstOrNull { it.id == boardId }
        scope.launch(Dispatchers.IO) {
            runCatching { cache.removeCanvasBoard(hostId, sessionKey, boardId, expected) }
        }
    }

    /**
     * Queue creation of a locally-created board (e.g. drawn while connecting/offline) so it
     * automatically materializes on Desktop `CanvasHub` as soon as the encrypted link comes up.
     */
    @Synchronized
    internal fun enqueueCanvasCreate(visit: CanvasVisit, board: CanvasBoardSnapshot) {
        if (!owns(visit) || !canWrite) return
        val sessionKey = visit.sessionKey
        stageCanvasBoard(visit.hostId, sessionKey, board)
        setCanvasOutbox(_canvasOutbox.value + board.creationLog(sessionKey), immediate = true)
        scheduleCanvasFlush()
    }

    /** Decide explicitly. An obsolete host id must never be re-created or patched. */
    @Synchronized
    fun resolveCanvasRecovery(
        hostId: String, sessionKey: String, boardId: String, expected: List<CanvasOutboxEntry>,
        copy: CanvasBoardSnapshot? = null,
    ): Boolean {
        if (_active.value?.hostId != hostId || copy?.id == boardId || (copy != null && !canWrite)) return false
        val list = _canvasOutbox.value
        val held = list.filter { it.sessionKey == sessionKey && it.boardId == boardId }
        if (held.isEmpty() || held != expected || held.any { !it.needsRecovery }) return false
        val kept = list.filterNot { it.sessionKey == sessionKey && it.boardId == boardId }
        if (copy != null) stageCanvasBoard(hostId, sessionKey, copy)
        setCanvasOutbox(kept + copy?.creationLog(sessionKey).orEmpty(), immediate = true)
        discardCachedBoard(hostId, sessionKey, boardId)
        if (copy != null) scheduleCanvasFlush()
        return true
    }

    // ── Spatial Canvas Sync & Assets ──

    @Volatile private var canvasVisit: CanvasVisit? = null

    internal fun owns(visit: CanvasVisit) = canvasVisit === visit && visit.hostId == _active.value?.hostId

    @Synchronized
    internal fun enterCanvas(visit: CanvasVisit) {
        if (visit.hostId != _active.value?.hostId || owns(visit)) return
        canvasVisit?.let { canvasUnwatch(it) }
        canvasVisit = visit
    }

    private suspend fun <T> onCanvas(visit: CanvasVisit, request: suspend (RemoteApi) -> T): Result<T> =
        requestOnHost { client ->
            check(owns(visit))
            request(client).also { check(owns(visit)) }
        }

    internal suspend fun canvasList(visit: CanvasVisit): Result<CanvasListResult> =
        onCanvas(visit) { it.canvasList(visit.sessionKey) }

    internal suspend fun canvasOpen(visit: CanvasVisit, boardId: String, cursor: Cursor? = null): Result<CanvasOpenResult> =
        onCanvas(visit) { it.canvasOpen(visit.sessionKey, boardId, cursor) }

    @Synchronized
    internal fun canvasUnwatch(visit: CanvasVisit, boardId: String? = null) {
        if (!owns(visit)) return
        if (boardId == null) canvasVisit = null
        val client = api ?: return
        if (conn?.isReady != true) return
        // Enqueue before the next entry's open, even if the old screen exits mid-transition.
        scope.launch(start = kotlinx.coroutines.CoroutineStart.UNDISPATCHED) {
            runCatching { client.canvasUnwatch(boardId) }
        }
    }

    suspend fun canvasCreate(
        sessionKey: String,
        title: String,
        boardId: String? = null,
        subtitle: String? = null,
        pinned: Boolean? = null,
        background: CanvasBoardBg? = null,
        nodes: List<CanvasNodeWire>? = null,
        pages: List<CanvasPageFrame>? = null,
        strokes: List<CanvasStroke>? = null,
    ): Result<CanvasCreateResult> = requestOnHost { client ->
        client.canvasCreate(
            sessionKey = sessionKey,
            title = title,
            boardId = boardId,
            subtitle = subtitle,
            pinned = pinned,
            background = background,
            nodes = nodes,
            pages = pages,
            strokes = strokes,
        )
    }

    private val drainingCanvasOutbox = Mutex()
    private var canvasFlushJob: Job? = null

    @Synchronized
    private fun setCanvasOutbox(next: List<CanvasOutboxEntry>, immediate: Boolean = false) {
        val empty = _canvasOutbox.value.isEmpty()
        _canvasOutbox.value = next
        persistWork(if (immediate || empty || next.isEmpty()) 0 else 160)
    }

    /** Coalesce a burst without ever cancelling an in-flight RPC or starving a long drawing. */
    @Synchronized
    private fun scheduleCanvasFlush(delayMs: Long = 0) {
        if (conn?.isReady != true) {
            retry()
            return
        }
        if (delayMs > 0 && canvasFlushJob?.isActive == true) return
        canvasFlushJob?.cancel()
        canvasFlushJob = scope.launch {
            if (delayMs > 0) delay(delayMs)
            synchronized(this@RemoteRepository) {
                if (canvasFlushJob === coroutineContext[Job]) canvasFlushJob = null
            }
            scope.launch { drainCanvasOutbox() }
        }
    }

    @Synchronized
    internal fun enqueueCanvasPatch(
        visit: CanvasVisit, boardId: String, patch: CanvasPatchBody, simplifyScale: Double? = null,
    ): List<String> {
        if (!owns(visit) || !canWrite) return emptyList()
        val sessionKey = visit.sessionKey
        val held = _canvasOutbox.value.isHeld(sessionKey, boardId)
        val entries = patch.forTransport().map { part ->
            val opId = part.opId ?: "mob-${UUID.randomUUID().toString().take(12)}"
            CanvasOutboxEntry(
                id = opId, sessionKey = sessionKey, boardId = boardId,
                patch = part.copy(opId = opId, actor = patch.actor ?: "mobile"),
                simplifyScale = simplifyScale, needsRecovery = held, createdAt = System.currentTimeMillis(),
            )
        }
        val updated = (_canvasOutbox.value + entries).let { list ->
            if (list.size <= 256 || drainingCanvasOutbox.isLocked) list else compactCanvasOutboxList(list)
        }
        setCanvasOutbox(updated)
        if (!held) scheduleCanvasFlush(maxOf(80L, _linkQuality.value.tier.canvasBatchWindowMs))
        return entries.map { it.id }
    }

    private fun compactCanvasOutboxList(entries: List<CanvasOutboxEntry>): List<CanvasOutboxEntry> {
        if (entries.size <= 1) return entries
        val out = ArrayList<CanvasOutboxEntry>()
        var i = 0
        while (i < entries.size) {
            val head = entries[i]
            val batch = entries.canvasBatch(i)
            if (batch.size == 1) out += head else {
                val last = batch.last()
                val merged = checkNotNull(CanvasPatchCoalescer.merge(batch.map { it.patch }, mergedOpId = last.id))
                out += last.copy(patch = merged, simplifyScale = null)
            }
            i += batch.size
        }
        return out
    }

    @Synchronized
    private fun removeCanvasBatch(a: RemoteApi, head: CanvasOutboxEntry, ids: Set<String>) {
        if (api !== a) return
        setCanvasOutbox(_canvasOutbox.value.filterNot {
            it.sessionKey == head.sessionKey && it.boardId == head.boardId && it.id in ids
        })
    }

    private suspend fun drainCanvasOutbox() = drainingCanvasOutbox.withLock {
        while (true) {
            val (a, host, list) = synchronized(this) {
                if (conn?.isReady != true) return@withLock
                Triple(api ?: return@withLock, _active.value?.hostId ?: return@withLock, _canvasOutbox.value)
            }
            val start = list.indexOfFirst { !it.needsRecovery }
            if (start < 0) break
            val head = list[start]
            val batch = list.canvasBatch(start)
            val batchIds = batch.mapTo(HashSet()) { it.id }
            val batchPatches = batch.map { item ->
                val scale = item.simplifyScale
                if (scale == null) item.patch else withContext(Dispatchers.Default) {
                    item.patch.copy(upsertStrokes = item.patch.upsertStrokes?.map {
                        CanvasBoardReducer.simplifyWireForSync(it, scale)
                    })
                }
            }
            val mergedPatch = CanvasPatchCoalescer.merge(batchPatches, mergedOpId = batch.last().id) ?: break

            try {
                mergedPatch.withRestoredFiles(restore = { file ->
                    if (api !== a || _active.value?.hostId != host) throw HostConnection.ConnectionLost()
                    restoreCanvasFile(host, head.sessionKey, file)
                }) {
                    if (api !== a || _active.value?.hostId != host) throw HostConnection.ConnectionLost()
                    if (head.createTitle != null) {
                        a.canvasCreate(
                            sessionKey = head.sessionKey,
                            title = mergedPatch.title ?: head.createTitle,
                            boardId = head.boardId,
                            background = mergedPatch.background ?: head.createBackground,
                            nodes = mergedPatch.upsertNodes,
                            pages = mergedPatch.upsertPages,
                            strokes = mergedPatch.upsertStrokes,
                            watch = false.takeIf { hello?.features?.contains("canvasBackgroundCreate") == true },
                        )
                    } else {
                        a.canvasPatch(head.sessionKey, head.boardId, mergedPatch)
                    }
                }
                removeCanvasBatch(a, head, batchIds)
                if (head.createTitle != null && a === api && canvasVisit?.sessionKey == head.sessionKey) {
                    _canvasEvents.emit(RemoteCanvasEvent.Created(head.sessionKey, head.boardId))
                }
            } catch (_: HostConnection.ConnectionLost) {
                break
            } catch (e: HostConnection.CallException) {
                if (e.retryable) {
                    scheduleCanvasFlush(3_000)
                    break
                }
                synchronized(this) {
                    if (api === a) {
                        setCanvasOutbox(_canvasOutbox.value.holdBoard(head.sessionKey, head.boardId), immediate = true)
                    }
                }
            } catch (_: Exception) {
                break
            }
        }
    }

    suspend fun canvasPatch(sessionKey: String, boardId: String, patch: CanvasPatchBody): Result<CanvasPatchResult> =
        requestOnHost { it.canvasPatch(sessionKey, boardId, patch) }

    internal suspend fun canvasClose(visit: CanvasVisit, boardId: String): Result<CanvasCloseResult> =
        onCanvas(visit) { it.canvasClose(visit.sessionKey, boardId) }

    internal suspend fun canvasUploadAsset(
        hostId: String, sessionKey: String, name: String, mime: String, bytes: ByteArray,
    ): Result<CanvasAssetUploadResult> = runCatching {
        val res = uploadBytesAdaptive("canvasAsset", sessionKey, name, mime, bytes, hostId)
        val assetPath = res.path ?: error("missing canvas asset path")
        val out = CanvasAssetUploadResult(
            assetPath = assetPath,
            sha256 = res.sha256.orEmpty(),
            size = bytes.size.toLong(),
            mime = res.mime ?: mime,
        )
        check(_active.value?.hostId == hostId)
        cacheCanvasImage(hostId, sessionKey, out.assetPath, bytes)
        out
    }

    private fun imageKey(hostId: String, session: String, path: String) = "$hostId\u0000$session\u0000$path"

    private suspend fun cacheCanvasImage(hostId: String, sessionKey: String, path: String, bytes: ByteArray) {
        canvasAssetCache.put(imageKey(hostId, sessionKey, path), bytes)
        withContext(Dispatchers.IO) {
            if (_active.value?.hostId == hostId) runCatching { cache.writeCanvasAsset(hostId, sessionKey, path, bytes) }
        }
    }

    private suspend fun restoreCanvasFile(host: String, session: String, file: RestorableFile): Boolean {
        val bytes = canvasAssetCache.get(imageKey(host, session, file.path))
            ?: withContext(Dispatchers.IO) { cache.readCanvasAsset(host, session, file.path) }
            ?: return false
        if (!withContext(Dispatchers.Default) { file.matches(bytes) }) return false
        return uploadBytesAdaptive("canvasAsset", session, file.name, file.mime, bytes, host).path == file.path
    }

    internal suspend fun canvasGetAssetBytes(hostId: String, sessionKey: String, path: String, cacheOnly: Boolean = false): ByteArray? {
        if (_active.value?.hostId != hostId) return null
        val key = imageKey(hostId, sessionKey, path)
        canvasAssetCache.get(key)?.let { return it }
        val bytes = withContext(Dispatchers.IO) { cache.readCanvasAsset(hostId, sessionKey, path) }
        if (_active.value?.hostId != hostId) return null
        if (bytes != null) {
            canvasAssetCache.put(key, bytes)
            return bytes
        }
        if (cacheOnly || conn?.isReady != true) return null
        val downloaded = downloadBytesAdaptive("canvasAsset", sessionKey, path, hostId) ?: return null
        if (_active.value?.hostId != hostId) return null
        cacheCanvasImage(hostId, sessionKey, path, downloaded)
        return downloaded
    }

    internal fun canvasEphemeralFireAndForget(visit: CanvasVisit, frame: CanvasEphemeralFrame) {
        val source = conn ?: return
        if (owns(visit)) source.sendEphemeralLatest(frame)
    }

    internal fun canvasCaptureRespond(visit: CanvasVisit, requestId: String, pngBytes: ByteArray?, mime: String = "image/webp") {
        val a = api ?: return
        if (!owns(visit)) return
        scope.launch {
            val b64 = if (pngBytes != null) {
                withContext(Dispatchers.Default) { android.util.Base64.encodeToString(pngBytes, android.util.Base64.NO_WRAP) }
            } else null
            runCatching { a.canvasCaptureRespond(requestId, if (b64 != null) mime else null, b64) }
        }
    }

    /**
     * Enables the `canvas` capability on [sessionKey] (if not yet active), flushes any buffered
     * canvas strokes first, uploads the adaptive WebP/PNG snapshot via resumable chunked upload,
     * and dispatches the structured prompt (or queues into persistent outbox if offline!).
     */
    internal suspend fun sendCanvasSnapshotToAi(
        visit: CanvasVisit,
        boardId: String,
        promptText: String,
        pngBytes: ByteArray?,
        imageName: String = "canvas-snapshot.webp",
        imageMime: String = "image/webp",
    ): SendOutcome {
        val a = api ?: return SendOutcome.Failed("offline")
        val host = visit.hostId
        val sessionKey = visit.sessionKey
        if (_active.value?.hostId != host || conn?.isReady != true || !canWrite) return SendOutcome.Failed("offline")
        if (promptText.length > MAX_PROMPT_CHARS) return SendOutcome.Failed("length")
        if (_outbox.value.any { it.sessionKey == sessionKey && it.issue != null }) return SendOutcome.Failed("blocked")
        drainCanvasOutbox()
        if (api !== a || _canvasOutbox.value.any { it.sessionKey == sessionKey && it.boardId == boardId }) {
            return SendOutcome.Failed("pending")
        }
        val currentCaps = _hostMeta.value.capabilitiesBySession[sessionKey].orEmpty()
        if (currentCaps.none { it.id == "canvas" && it.enabled }) {
            if (runCatching { a.setCapability(sessionKey, "canvas", true) }.isFailure) return SendOutcome.Failed("tool")
        }
        if (api !== a || conn?.isReady != true) return SendOutcome.Failed("offline")
        val uploadedPath = pngBytes?.let { bytes ->
            // Never substitute a text-only send after the author chose to attach a crop.
            if (bytes.isEmpty()) return SendOutcome.Failed("image")
            val path = runCatching { uploadBytesAdaptive("attachment", null, imageName, imageMime, bytes, host).path }.getOrNull()
            if (path.isNullOrBlank()) return SendOutcome.Failed("image")
            attachmentStore?.put(host, path, bytes)
            path
        }
        if (api !== a || conn?.isReady != true || _canvasOutbox.value.isHeld(sessionKey, boardId)) {
            return SendOutcome.Failed("offline")
        }
        val composed = PromptAttachments.compose(promptText, listOfNotNull(uploadedPath))
        val tl = _timelines.value[sessionKey]
        val isRunning = _inbox.value.sessions.firstOrNull { it.sessionKey == sessionKey }?.let { it.status == "running" || it.status == "needsInput" }
            ?: (tl?.state?.running == true || tl?.turns?.lastOrNull()?.running == true)
        val files = uploadedPath?.let { listOf(DraftFile(UUID.randomUUID().toString(), imageName, true, it)) }.orEmpty()
        return deliverQuestion(a, host, sessionKey, composed, if (isRunning) "followUp" else "prompt", boardId, files)
    }

    private val diagrams = DiagramAsset(assetDir)

    suspend fun mermaidScript(): File? {
        val info = hello?.assets?.firstOrNull { it.name == "mermaid.min.js" } ?: return null
        val connection = conn
        val file = diagrams.resolve(info) {
            val endpoint = (connection?.state?.value as? HostConnection.State.Ready)?.endpoint ?: return@resolve null
            val uri = URI(endpoint)
            URI("http", null, uri.host, uri.port, "/assets/mermaid.min.js", null, null).toURL().openConnection().apply {
                connectTimeout = 5_000
                readTimeout = 12_000
            }.getInputStream()
        }
        return file.takeIf { conn === connection && hello?.assets?.contains(info) == true }
    }

    companion object {
        private const val BACKGROUND_GRACE_MS = 180_000L
    }
}
