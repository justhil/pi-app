package dev.pi.remote.app.data

import dev.pi.remote.protocol.CommandInfo
import dev.pi.remote.protocol.ContextStats
import dev.pi.remote.protocol.SessionStatsResult
import dev.pi.remote.protocol.ReviewDiffResult
import dev.pi.remote.protocol.BranchInfo
import dev.pi.remote.protocol.ForkResult
import dev.pi.remote.protocol.HostBrowseResult
import dev.pi.remote.protocol.PurgeSend
import dev.pi.remote.protocol.PurgeStateResult
import dev.pi.remote.protocol.TimelineReset
import dev.pi.remote.protocol.TurnSettle
import dev.pi.remote.protocol.FileEntry
import dev.pi.remote.protocol.FileListResult
import dev.pi.remote.protocol.FileReadResult
import dev.pi.remote.protocol.UsageSummaryResult
import dev.pi.remote.crypto.Hs2Payload
import dev.pi.remote.net.CanvasPatchCoalescer
import dev.pi.remote.net.HostConnection
import dev.pi.remote.net.LinkQualitySnapshot
import dev.pi.remote.net.LinkTier
import dev.pi.remote.net.RemoteApi
import dev.pi.remote.protocol.AppInfo
import dev.pi.remote.protocol.Base64Url
import dev.pi.remote.protocol.CapabilityRow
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
import dev.pi.remote.protocol.ModelListResult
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
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** Templates / components / dialog kinds this build renders natively (sent in host.hello). */
val CLIENT_CAPS = ClientCaps(
    templates = listOf("bash", "read", "edit", "write", "search", "default", "list", "kv", "media", "tree"),
    piUi = listOf("stat-grid", "chart", "data-table", "card-grid", "diff", "quiz", "decision-tree", "gantt"),
    uiKinds = listOf("select", "confirm", "input", "editor", "notify", "ask_user_question", "image_review"),
)

sealed interface RemoteCanvasEvent {
    data object Reconnected : RemoteCanvasEvent
    data class ListChanged(val event: CanvasListChangedEvent) : RemoteCanvasEvent
    data class Patch(val event: CanvasPatchEvent) : RemoteCanvasEvent
    data class PatchAcked(val boardId: String, val epoch: String, val seq: Long) : RemoteCanvasEvent
    data class Ephemeral(val frame: CanvasEphemeralFrame) : RemoteCanvasEvent
    data class CaptureRequest(val event: CanvasCaptureRequestEvent) : RemoteCanvasEvent
}

data class InboxState(
    val sessions: List<SessionSummary> = emptyList(),
    val projects: List<ProjectInfo> = emptyList(),
    val loaded: Boolean = false,
    val allowAllProjects: Boolean = false,
)

sealed interface SendOutcome {
    data object Sent : SendOutcome
    /** Enqueued locally in the persistent outbox; will auto-deliver on reconnect. */
    data object Queued : SendOutcome
    /** The socket dropped before the answer: the message may or may not have arrived. */
    data object Unknown : SendOutcome
    data class Failed(val message: String) : SendOutcome
}

/**
 * App-wide remote state for the active host: one [HostConnection], the inbox, and the
 * timeline of the open session. Survives screen changes; connects only while the app is in
 * the foreground (30 s grace after backgrounding).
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
    private val canvasAssetCache = object : android.util.LruCache<String, ByteArray>(48 * 1024 * 1024) {
        override fun sizeOf(key: String, value: ByteArray): Int = value.size.coerceAtLeast(1)
    }

    private var conn: HostConnection? = null
    private var api: RemoteApi? = null
    private var jobs = mutableListOf<Job>()
    private var openKey: String? = null
    private var stopJob: Job? = null
    private var hello: HelloResult? = null
    private var foreground = false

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
        _outbox.value = meta.outbox
        _canvasOutbox.value = meta.canvasOutbox
        _inbox.value = InboxState(
            sessions = sessions,
            projects = meta.projects,
            loaded = false,
            allowAllProjects = meta.allowAllProjects,
        )
    }

    private fun mutateMeta(transform: (HostMetaCache) -> HostMetaCache) {
        val host = _active.value ?: return
        val optimistic = transform(_hostMeta.value)
        _hostMeta.value = optimistic
        scope.launch(Dispatchers.IO) {
            val saved = cache.updateMeta(host.hostId, transform)
            if (_active.value?.hostId == host.hostId) _hostMeta.value = saved
        }
    }

    // ── Hosts / pairing ──

    /** Pair with a scanned/pasted offer. Resolves once the host accepted and answered hello. */
    suspend fun pair(offer: PairOffer): Result<SavedHost> {
        disconnect()
        var saved: SavedHost? = null
        val c = HostConnection(
            scope, offer.endpoints, Base64Url.decode(offer.hostPub), keyVault.identity(), deviceName, platform, helloParams, offer.pairToken,
            onPaired = { p: Hs2Payload ->
                // Re-pairing the same computer keeps the addresses the user typed in.
                val manual = hostStore.hosts.firstOrNull { it.hostId == p.hostId }?.manualEndpoints.orEmpty()
                saved = SavedHost(p.hostId, p.hostName, offer.hostPub, offer.endpoints, p.deviceId, p.role, System.currentTimeMillis(), manual).also {
                    hostStore.upsert(it)
                    _hosts.value = hostStore.hosts
                }
            },
        )
        c.start()
        val end = withTimeoutOrNull(20_000) { c.state.first { it is HostConnection.State.Ready || it is HostConnection.State.Refused } }
        c.stop()
        return when {
            end is HostConnection.State.Ready && saved != null -> {
                select(saved!!.hostId)
                Result.success(saved!!)
            }
            end is HostConnection.State.Refused -> Result.failure(IllegalStateException(end.code))
            else -> Result.failure(IllegalStateException("unreachable"))
        }
    }

    fun select(hostId: String) {
        val host = hostStore.hosts.firstOrNull { it.hostId == hostId } ?: return
        hostStore.setActive(hostId)
        if (_active.value?.hostId != hostId) {
            flushPendingSaves()
            disconnect()
            _timelines.value = emptyMap()
            hydrateFromDisk(hostId)
        }
        _active.value = host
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

    fun forget(hostId: String) {
        if (_active.value?.hostId == hostId) {
            saveJobs.values.forEach { it.cancel() }
            saveJobs.clear()
            draftJobs.values.forEach { it.cancel() }
            draftJobs.clear()
            disconnect()
            _active.value = null
            _inbox.value = InboxState()
            _unread.value = emptySet()
            _drafts.value = emptyMap()
            _outbox.value = emptyList()
            _canvasOutbox.value = emptyList()
            _hostMeta.value = HostMetaCache()
            _timelines.value = emptyMap()
        }
        hostStore.remove(hostId)
        cache.clearHost(hostId)
        _hosts.value = hostStore.hosts
    }

    // ── Lifecycle ──

    fun onForeground() {
        foreground = true
        openKey?.let {
            notifier?.clear(it)
            markRead(it)
        }
        updateKeepAlive()
        stopJob?.cancel()
        stopJob = null
        val c = conn
        if (c == null) connect() else c.kick(immediateProbe = true)
    }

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
        if (_connection.value !is HostConnection.State.Ready) {
            retry()
            return withTimeoutOrNull(8_000) { _connection.first { it is HostConnection.State.Ready } } != null
        }
        val a = api ?: return false
        return runCatching {
            val plist = a.projectList()
            val sessions = a.watchList()
            val allowAll = plist.allowAllProjects ?: false
            _inbox.value = InboxState(sessions, plist.projects, loaded = true, allowAllProjects = allowAll)
            mutateMeta { it.copy(projects = plist.projects, allowAllProjects = allowAll) }
            persistInbox()
        }.onFailure { _notices.tryEmit(it.message ?: "list failed") }.isSuccess
    }

    private fun connect() {
        val host = _active.value ?: return
        if (conn != null) return
        val c = HostConnection(scope, host.allEndpoints, Base64Url.decode(host.hostPub), keyVault.identity(), deviceName, platform, helloParams)
        conn = c
        api = RemoteApi(c)
        jobs += scope.launch { c.linkQuality.collect { q -> _linkQuality.value = q } }
        jobs += scope.launch { c.state.collect { s -> _connection.value = s; if (s is HostConnection.State.Ready) onReady(s) } }
        jobs += scope.launch { c.events.collect(::onEvent) }
        c.start()
    }

    private fun disconnect() {
        jobs.forEach { it.cancel() }
        jobs.clear()
        conn?.stop()
        conn = null
        api = null
        _connection.value = HostConnection.State.Idle
    }

    private suspend fun onReady(s: HostConnection.State.Ready) {
        hello = s.hello
        _active.value?.let { h ->
            // Remember what worked (first) plus the host's current addresses, so the next start
            // connects at once and a DHCP change does not need a new QR scan.
            val endpoints = (listOf(s.endpoint) + s.hello.endpoints + h.endpoints).distinct().take(8)
            val updated = h.copy(hostName = s.hello.hostName, role = s.hello.role, endpoints = endpoints, lastConnectedAt = System.currentTimeMillis())
            conn?.updateEndpoints(updated.allEndpoints)
            hostStore.upsert(updated)
            _active.value = updated
            _hosts.value = hostStore.hosts
        }
        val a = api ?: return
        // Pipeline inbox hydration and active session cursor replay in 1 single concurrent RTT!
        runCatching {
            coroutineScope {
                val plistDef = async { a.projectList() }
                val sessionsDef = async { a.watchList() }
                val reopenJob = openKey?.let { key -> launch { reopen(key) } }
                val plist = plistDef.await()
                val sessions = sessionsDef.await()
                val allowAll = plist.allowAllProjects ?: false
                _inbox.value = InboxState(sessions, plist.projects, loaded = true, allowAllProjects = allowAll)
                mutateMeta { it.copy(projects = plist.projects, allowAllProjects = allowAll) }
                persistInbox()
                reopenJob?.join()
            }
        }.onFailure { _notices.tryEmit(it.message ?: "list failed") }
        scope.launch {
            drainCanvasOutbox()
            _canvasEvents.tryEmit(RemoteCanvasEvent.Reconnected)
        }
        scope.launch { drainOutbox() }
        // Defer non-essential background telemetry RPCs so weak-network reconnects dedicate 100% of pipe to active chat & canvas!
        scope.launch {
            delay(1800)
            if (_linkQuality.value.tier == dev.pi.remote.net.LinkTier.SURVIVAL) return@launch
            runCatching { a.purge(null) }.getOrNull()?.let { p -> mutateMeta { it.copy(purge = p) } }
            runCatching { a.cacheWarming() }.getOrNull()?.let { w -> mutateMeta { it.copy(cacheWarming = w) } }
            runCatching { a.usageSummary(30) }.getOrNull()?.let { u ->
                mutateMeta { it.copy(usage30d = u) }
                notifier?.refreshWidgets()
            }
        }
        notifier?.refreshWidgets()
    }

    private fun persistInbox() {
        val host = _active.value ?: return
        val sessions = _inbox.value.sessions
        scope.launch(Dispatchers.IO) { cache.saveInbox(host.hostId, sessions) }
    }

    private fun onEvent(e: HostConnection.Event) {
        when (e.method) {
            "sessions.update" -> {
                val u = RemoteJson.decodeFromJsonElement(SessionsUpdate.serializer(), e.payload)
                val before = _inbox.value.sessions.associateBy { it.sessionKey }
                _inbox.update { inbox ->
                    val byKey = inbox.sessions.associateBy { it.sessionKey }.toMutableMap()
                    u.sessions.forEach { byKey[it.sessionKey] = it }
                    u.removed?.forEach { byKey.remove(it) }
                    inbox.copy(sessions = byKey.values.sortedByDescending { it.updatedAt })
                }
                u.removed?.takeIf { it.isNotEmpty() }?.let { removed ->
                    val hostId = _active.value?.hostId
                    _timelines.update { it - removed.toSet() }
                    setUnread(_unread.value - removed.toSet())
                    removed.forEach { k -> if (hostId != null) scope.launch(Dispatchers.IO) { cache.removeTimeline(hostId, k) } }
                }
                persistInbox()
                noticeTransitions(before, u.sessions)
            }
            "turn.patch" -> {
                val evt = RemoteJson.decodeFromJsonElement(TurnPatchEvent.serializer(), e.payload)
                enqueueTurnPatches(evt.sessionKey, evt.patches)
            }
            "ui.request" -> {
                val req = RemoteJson.decodeFromJsonElement(UiRequest.serializer(), e.payload)
                _timelines.value[req.sessionKey]?.let {
                    putTimeline(TurnStore.addUi(it, req))
                    persistTimeline(req.sessionKey)
                }
            }
            "ui.dismiss" -> {
                val d = RemoteJson.decodeFromJsonElement(UiDismiss.serializer(), e.payload)
                _timelines.value[d.sessionKey]?.let {
                    putTimeline(TurnStore.removeUi(it, d.id))
                    persistTimeline(d.sessionKey)
                }
            }
            "settings.changed" -> {
                val chg = RemoteJson.decodeFromJsonElement(SettingsChanged.serializer(), e.payload)
                val sk = chg.sessionKey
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
    private val draftJobs = ConcurrentHashMap<String, Job>()
    private val pendingPatchQueues = ConcurrentHashMap<String, ArrayList<dev.pi.remote.protocol.TurnPatch>>()
    private val patchDrainJobs = ConcurrentHashMap<String, Job>()
    private val patchLock = Any()

    /**
     * Adaptive micro-batch stream coalescer + off-main-thread Markdown AST pre-warmer:
     * - Collapses TCP burst packets arriving back-to-back after weak-network stalls into 1 single Compose frame
     * - Pre-warms newly settled Markdown blocks on `Dispatchers.Default` BEFORE emitting to `_timelines`,
     *   eliminating main-thread Markdown AST parse stutter during 60fps streaming!
     */
    private fun enqueueTurnPatches(sessionKey: String, incoming: List<dev.pi.remote.protocol.TurnPatch>) {
        if (incoming.isEmpty()) return
        if (incoming.any { it is TimelineReset }) {
            synchronized(patchLock) {
                pendingPatchQueues.remove(sessionKey)
                patchDrainJobs.remove(sessionKey)?.cancel()
            }
            scope.launch { reopen(sessionKey, fresh = true) }
            return
        }
        val flushImmediately = incoming.any { it is TurnSettle }
        synchronized(patchLock) {
            val q = pendingPatchQueues.getOrPut(sessionKey) { ArrayList(incoming.size + 4) }
            q.addAll(incoming)
            if (flushImmediately) {
                patchDrainJobs.remove(sessionKey)?.cancel()
            } else if (patchDrainJobs[sessionKey]?.isActive == true) {
                return
            }
            val job = scope.launch(Dispatchers.Default) {
                if (!flushImmediately) {
                    val windowMs = when (_linkQuality.value.tier) {
                        dev.pi.remote.net.LinkTier.TURBO -> 10L
                        dev.pi.remote.net.LinkTier.GOOD -> 16L
                        dev.pi.remote.net.LinkTier.CONSTRAINED -> 28L
                        dev.pi.remote.net.LinkTier.SURVIVAL -> 42L
                    }
                    delay(windowMs)
                }
                val batch: List<dev.pi.remote.protocol.TurnPatch>
                synchronized(patchLock) {
                    patchDrainJobs.remove(sessionKey)
                    val qNow = pendingPatchQueues.remove(sessionKey)
                    batch = qNow?.toList().orEmpty()
                }
                if (batch.isEmpty()) return@launch
                val current = _timelines.value[sessionKey] ?: return@launch
                val settled = batch.any { it is TurnSettle }
                when (val r = TurnStore.applyAll(current, batch)) {
                    is ApplyResult.Applied -> {
                        // Pre-warm settled Markdown blocks off the UI thread so main-thread composition hits LruCache in O(1)!
                        r.timeline.turns.lastOrNull()?.answer?.takeIf { it.isNotBlank() }?.let { ans ->
                            runCatching { dev.pi.remote.app.ui.rich.MarkdownCache.prewarm(ans) }
                        }
                        putTimeline(r.timeline)
                        persistTimeline(sessionKey, immediate = settled)
                    }
                    is ApplyResult.Gap -> {
                        putTimeline(r.timeline)
                        reopen(sessionKey)
                    }
                }
            }
            patchDrainJobs[sessionKey] = job
        }
    }

    private fun persistTimeline(key: String, immediate: Boolean = false) {
        val host = _active.value ?: return
        saveJobs.remove(key)?.cancel()
        if (immediate) {
            val snap = _timelines.value[key] ?: return
            scope.launch(Dispatchers.IO) { cache.saveTimeline(host.hostId, snap) }
        } else {
            val job = scope.launch(Dispatchers.IO) {
                delay(1200)
                saveJobs.remove(key)
                _timelines.value[key]?.let { cache.saveTimeline(host.hostId, it) }
            }
            saveJobs[key] = job
        }
    }

    private fun flushPendingSaves() {
        val host = _active.value ?: return
        val keys = saveJobs.keys.toList()
        saveJobs.values.forEach { it.cancel() }
        saveJobs.clear()
        for (k in keys) {
            _timelines.value[k]?.let { snap -> scope.launch(Dispatchers.IO) { cache.saveTimeline(host.hostId, snap) } }
        }
    }

    private fun setUnread(next: Set<String>) {
        if (_unread.value == next) return
        _unread.value = next
        mutateMeta { it.copy(unreadSessions = next) }
    }

    fun markRead(key: String) {
        if (key in _unread.value) setUnread(_unread.value - key)
    }

    fun markUnread(key: String) {
        if (key !in _unread.value) setUnread(_unread.value + key)
    }

    fun draftOf(key: String): String = _drafts.value[key].orEmpty()

    fun saveDraft(key: String, text: String) {
        val cur = _drafts.value[key].orEmpty()
        if (cur == text) return
        val nextMap = if (text.isEmpty()) _drafts.value - key else _drafts.value + (key to text)
        _drafts.value = nextMap
        draftJobs.remove(key)?.cancel()
        draftJobs[key] = scope.launch {
            delay(350)
            draftJobs.remove(key)
            mutateMeta { meta ->
                val map = if (text.isEmpty()) meta.drafts - key else meta.drafts + (key to text)
                meta.copy(drafts = map)
            }
        }
    }

    // ── Sessions ──

    /** Show cache immediately, then sync (replay from cursor when possible). */
    suspend fun openSession(key: String) {
        openKey = key
        // The session screen stays composed in the background and re-opens on reconnects;
        // only an actual look at it (foreground) should clear its notification and unread badge.
        if (foreground) {
            notifier?.clear(key)
            markRead(key)
        }
        val host = _active.value
        if (_timelines.value[key] == null && host != null) {
            withContext(Dispatchers.IO) { cache.loadTimeline(host.hostId, key) }?.let { putTimeline(it) }
        }
        reopen(key)
    }

    private suspend fun reopen(key: String, fresh: Boolean = false) {
        val a = api ?: return
        if (conn?.isReady != true) return
        val prev = _timelines.value[key]
        val cursor = if (fresh) null else prev?.cursor?.takeIf { it.epoch == hello?.epoch }
        runCatching { a.open(key, cursor) }
            .onSuccess { r ->
                // A rewind happened while we were away: the replayed patches describe a stale branch.
                if (r.kind == "replay" && r.patches.orEmpty().any { it is TimelineReset }) {
                    reopen(key, fresh = true)
                    return@onSuccess
                }
                putTimeline(TurnStore.fromOpen(prev?.takeIf { r.kind == "replay" }, r))
                persistTimeline(key, immediate = true)
            }
            .onFailure { _notices.tryEmit(it.message ?: "open failed") }
    }

    fun closeSession(key: String) {
        if (openKey == key) openKey = null
        persistTimeline(key, immediate = true)
        val a = api ?: return
        scope.launch { runCatching { a.close(key) } }
    }

    suspend fun loadOlder(key: String) {
        val a = api ?: return
        val t = _timelines.value[key] ?: return
        val first = t.turns.firstOrNull() ?: return
        runCatching { a.page(key, first.anchor) }.onSuccess { r ->
            _timelines.value[key]?.let { putTimeline(TurnStore.prependOlder(it, r.turns, r.hasOlder)) }
        }
    }

    private var drainingOutbox = false

    private fun setOutbox(next: List<OutboxEntry>) {
        _outbox.value = next
        mutateMeta { it.copy(outbox = next) }
    }

    private fun enqueueOutbox(entry: OutboxEntry) {
        val deduped = _outbox.value.filterNot { it.id == entry.id } + entry
        setOutbox(deduped)
    }

    fun removeOutbox(id: String): OutboxEntry? {
        val hit = _outbox.value.firstOrNull { it.id == id } ?: return null
        setOutbox(_outbox.value.filterNot { it.id == id })
        return hit
    }

    private suspend fun drainOutbox() {
        if (drainingOutbox) return
        drainingOutbox = true
        try {
            while (true) {
                val a = api ?: break
                if (conn?.isReady != true) break
                val head = _outbox.value.firstOrNull() ?: break
                try {
                    if (head.mode == "prompt") _pendingSends.update { it + (head.sessionKey to head.text.trim()) }
                    a.send(head.sessionKey, head.text, head.mode, head.id, head.agentPurge)
                    setOutbox(_outbox.value.filterNot { it.id == head.id })
                } catch (_: HostConnection.ConnectionLost) {
                    _pendingSends.update { it - head.sessionKey }
                    break
                } catch (e: Exception) {
                    // Permanent rejection (auth/forbidden/not_found): restore into draft so text is never lost.
                    _pendingSends.update { it - head.sessionKey }
                    setOutbox(_outbox.value.filterNot { it.id == head.id })
                    val existing = draftOf(head.sessionKey).trim()
                    val merged = listOf(head.text.trim(), existing).filter { it.isNotEmpty() }.joinToString("\n")
                    saveDraft(head.sessionKey, merged)
                    _notices.tryEmit(e.message ?: "send failed")
                }
            }
        } finally {
            drainingOutbox = false
        }
    }

    suspend fun send(key: String, text: String, mode: String, agentPurge: PurgeSend? = null): SendOutcome {
        val msgId = "m_${UUID.randomUUID()}"
        val a = api
        if (a == null || conn?.isReady != true) {
            enqueueOutbox(OutboxEntry(msgId, key, text, mode, agentPurge, System.currentTimeMillis()))
            saveDraft(key, "")
            retry()
            return SendOutcome.Queued
        }
        if (mode == "prompt") _pendingSends.update { it + (key to text.trim()) }
        return try {
            a.send(key, text, mode, msgId, agentPurge)
            saveDraft(key, "")
            SendOutcome.Sent
        } catch (e: HostConnection.ConnectionLost) {
            _pendingSends.update { it - key }
            enqueueOutbox(OutboxEntry(msgId, key, text, mode, agentPurge, System.currentTimeMillis()))
            saveDraft(key, "")
            SendOutcome.Queued
        } catch (e: Exception) {
            _pendingSends.update { it - key }
            SendOutcome.Failed(e.message ?: "send failed")
        }
    }

    /** Queued texts the host pulled back, or null when the stop did not reach it. */
    suspend fun abort(key: String): List<String>? = runCatching { api?.abort(key)?.let { it.restored.orEmpty() } }.getOrNull()

    private val commandCache = HashMap<String, Pair<Long, List<CommandInfo>>>()

    /** Slash commands for the session's project; cached briefly so the panel opens instantly. */
    suspend fun commands(key: String, maxAgeMs: Long = 15_000): List<CommandInfo>? {
        commandCache[key]?.let { (at, list) -> if (System.currentTimeMillis() - at < maxAgeMs) return list }
        val list = runCatching { api?.commands(key) }.getOrNull() ?: return commandCache[key]?.second
        commandCache[key] = System.currentTimeMillis() to list
        return list
    }

    fun cachedCommands(key: String): List<CommandInfo>? = commandCache[key]?.second

    suspend fun listFiles(key: String, path: String): FileListResult? = runCatching { api?.listFiles(key, path) }.getOrNull()

    suspend fun searchFiles(key: String, query: String): List<FileEntry>? = runCatching { api?.searchFiles(key, query) }.getOrNull()

    suspend fun readFile(key: String, path: String): Result<FileReadResult> =
        runCatching { (api ?: error("offline")).readFile(key, path) }

    suspend fun usageSummary(days: Int = 30): Result<UsageSummaryResult> = runCatching {
        val res = (api ?: error("offline")).usageSummary(days)
        if (days == 30) {
            mutateMeta { it.copy(usage30d = res) }
            notifier?.refreshWidgets()
        }
        res
    }

    /** Rewind before the turn's user message; the message text on success, failure message otherwise. */
    suspend fun rewind(key: String, anchor: String): Result<String> = runCatching {
        val a = api ?: error("offline")
        a.rewind(key, anchor).editorText.orEmpty()
    }.onSuccess { reopen(key, fresh = true) }

    suspend fun branches(key: String): Result<List<BranchInfo>> = runCatching { api?.branches(key) ?: error("offline") }

    /** Make another branch active; viewers re-open like after a rewind. */
    suspend fun switchBranch(key: String, leafId: String): Result<Unit> = runCatching {
        (api ?: error("offline")).switchBranch(key, leafId)
        Unit
    }.onSuccess { reopen(key, fresh = true) }

    /** Fork before a user message: the new session's key and the message to edit there. */
    suspend fun fork(key: String, anchor: String): Result<ForkResult> = runCatching { (api ?: error("offline")).fork(key, anchor) }

    /** `review.diff`: file list (no [path]) or one file's lines; failure carries the host's message. */
    suspend fun reviewDiff(key: String, scope: String, turnId: String? = null, path: String? = null): Result<ReviewDiffResult> =
        runCatching { api?.reviewDiff(key, scope, turnId, path) ?: error("offline") }

    suspend fun sessionStats(key: String): SessionStatsResult? = runCatching { api?.stats(key) }.getOrNull()

    suspend fun dequeue(key: String, index: Int? = null): List<String>? = runCatching { api?.dequeue(key, index)?.restored }.getOrNull()

    suspend fun respondUi(key: String, response: UiResponse): Boolean {
        val ok = runCatching { api?.respondUi(response) ?: false }.getOrDefault(false)
        _timelines.value[key]?.let { putTimeline(TurnStore.removeUi(it, response.id)) }
        return ok
    }

    suspend fun cancelUi(key: String, id: String) {
        runCatching { api?.cancelUi(id) }
        _timelines.value[key]?.let { putTimeline(TurnStore.removeUi(it, id)) }
    }

    suspend fun models(key: String): ModelListResult? =
        runCatching { api?.models(key) }.getOrNull()?.also { m -> mutateMeta { it.copy(models = m) } } ?: _hostMeta.value.models
    suspend fun setModel(key: String, id: String) = runCatching { api?.setModel(key, id) }.onSuccess {
        _hostMeta.value.models?.let { m -> mutateMeta { it.copy(models = m.copy(current = id)) } }
    }
    private val _pendingShare = MutableStateFlow<SharedContent?>(null)
    /** Shared from another app; the next opened session takes it into its composer. */
    val pendingShare: StateFlow<SharedContent?> = _pendingShare
    fun share(content: SharedContent) { _pendingShare.value = content }
    fun takeShare(): SharedContent? = _pendingShare.value.also { _pendingShare.value = null }

    /** Set by [dev.pi.remote.app.AppGraph]: run notifications and the background keep-alive. */
    var notifier: RunNotifier? = null
    private var keptAlive = false

    /** Notify on running → done/failed and on a new question, unless the user is looking at it. */
    private fun noticeTransitions(before: Map<String, SessionSummary>, after: List<SessionSummary>) {
        val n = notifier
        val hostId = _active.value?.hostId
        var unreadNext = _unread.value
        for (s in after) {
            val was = before[s.sessionKey]?.status ?: continue
            val settled = was == "running" && s.status != "running"
            val asks = s.status == "needsInput" && was != "needsInput"
            val viewing = foreground && openKey == s.sessionKey
            if ((settled || asks) && !viewing) {
                n?.notifySession(hostId, s)
                if (s.status == "idle") unreadNext = unreadNext + s.sessionKey
            }
        }
        setUnread(unreadNext)
        updateKeepAlive()
        n?.refreshWidgets()
    }

    /** In the background, stay connected while something is still running; drop 30 s after the last run ends. */
    private fun updateKeepAlive() {
        val sessions = _inbox.value.sessions
        val runningList = sessions.filter { it.status == "running" }
        val needsList = sessions.filter { it.status == "needsInput" }
        val running = runningList.size
        val want = !foreground && running > 0
        if (want) {
            stopJob?.cancel()
            stopJob = null
            val primary = needsList.firstOrNull() ?: runningList.firstOrNull()
            notifier?.keepAlive(
                ActiveRunDigest(
                    hostId = _active.value?.hostId,
                    runningCount = running,
                    needsCount = needsList.size,
                    sessionKey = primary?.sessionKey,
                    title = primary?.title?.ifBlank { "pi" } ?: "pi",
                    detail = when {
                        primary == null -> ""
                        primary.status == "needsInput" -> primary.preview.orEmpty()
                        !primary.live.isNullOrBlank() -> primary.live!!
                        else -> ""
                    },
                    phase = primary?.status ?: "running",
                    startedAt = primary?.startedAt ?: 0L,
                ),
            )
            keptAlive = true
        } else if (keptAlive) {
            notifier?.keepAlive(null)
            keptAlive = false
            if (!foreground) scheduleDisconnect()
        }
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
            if (!foreground && !keptAlive) {
                disconnect()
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
    ): TransferUploadChunkResult {
        val initialChunkSize = _linkQuality.value.tier.chunkBytes
        if (!supportsChunkedTransfer || bytes.size <= initialChunkSize) {
            val a = api ?: throw HostConnection.ConnectionLost()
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

        while (offset < bytes.size) {
            val a = api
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
                // Server reports authoritative receivedBytes (handles duplicate/rewind seamlessly)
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
    ): ByteArray? {
        val a = api ?: return null
        if (!supportsChunkedTransfer) {
            return if (target == "attachment") {
                val r = runCatching { a.attachment(path) }.getOrNull() ?: return null
                withContext(Dispatchers.Default) { android.util.Base64.decode(r.data, android.util.Base64.NO_WRAP) }
            } else {
                val r = runCatching { a.canvasGetAsset(sessionKey ?: return null, path) }.getOrNull() ?: return null
                withContext(Dispatchers.Default) { android.util.Base64.decode(r.data, android.util.Base64.NO_WRAP) }
            }
        }

        val out = java.io.ByteArrayOutputStream()
        var offset = 0
        while (true) {
            val curApi = api ?: return null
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

            if (res.data.isNotEmpty()) {
                val decoded = withContext(Dispatchers.Default) {
                    android.util.Base64.decode(res.data, android.util.Base64.NO_WRAP)
                }
                out.write(decoded)
                offset += decoded.size
            }
            if (res.eof || offset >= res.totalBytes || res.data.isEmpty()) break
        }
        return out.toByteArray()
    }

    /** Uploads one prepared attachment; returns the host path the prompt should reference. */
    suspend fun upload(prepared: PreparedAttachment): Result<String> = runCatching {
        val res = uploadBytesAdaptive("attachment", null, prepared.name, prepared.mime, prepared.bytes)
        val path = res.path ?: error("missing attachment path")
        attachmentStore?.put(path, prepared.bytes)
        path
    }

    suspend fun downloadAttachment(path: String): ByteArray? =
        downloadBytesAdaptive("attachment", null, path)
    suspend fun setThinking(key: String, level: String) = runCatching { api?.setThinking(key, level) }.onSuccess {
        _hostMeta.value.models?.let { m -> mutateMeta { it.copy(models = m.copy(thinking = level)) } }
    }
    suspend fun capabilities(key: String): List<CapabilityRow> =
        runCatching { api?.capabilities(key) }.getOrNull()?.also { list ->
            mutateMeta { meta ->
                val trimmed = (meta.capabilitiesBySession + (key to list)).entries.toList().takeLast(20).associate { it.key to it.value }
                meta.copy(capabilitiesBySession = trimmed)
            }
        } ?: _hostMeta.value.capabilitiesBySession[key].orEmpty()
    suspend fun setCapability(key: String, id: String, on: Boolean) = runCatching { api?.setCapability(key, id, on) }
    suspend fun cacheWarming(): String? =
        runCatching { api?.cacheWarming() }.getOrNull()?.also { w -> mutateMeta { it.copy(cacheWarming = w) } } ?: _hostMeta.value.cacheWarming
    suspend fun setCacheWarming(mode: String) = runCatching { api?.setCacheWarming(mode) }.onSuccess {
        mutateMeta { it.copy(cacheWarming = mode) }
    }
    suspend fun purgeState(sessionKey: String? = null): PurgeStateResult? =
        runCatching { api?.purge(sessionKey) }.getOrNull()?.also { p ->
            mutateMeta { meta -> meta.copy(purge = p.copy(session = null)) }
        } ?: _hostMeta.value.purge
    suspend fun setPurge(sessionKey: String, enabled: Boolean, personaId: String?, mode: String?): PurgeStateResult? =
        runCatching { api?.setPurge(sessionKey, enabled, personaId, mode) }.getOrNull()?.also { p ->
            mutateMeta { meta -> meta.copy(purge = p.copy(session = null)) }
        }
    suspend fun browseHostDir(path: String? = null, dotfiles: Boolean = false): Result<HostBrowseResult> =
        runCatching { (api ?: error("offline")).browseHostDir(path, dotfiles) }
    suspend fun renameSession(key: String, title: String): Result<String> = runCatching {
        val next = (api ?: error("offline")).renameSession(key, title).title
        _inbox.update { inbox -> inbox.copy(sessions = inbox.sessions.map { if (it.sessionKey == key) it.copy(title = next) else it }) }
        _timelines.value[key]?.let { putTimeline(it.copy(title = next)); persistTimeline(key, immediate = true) }
        persistInbox()
        next
    }
    suspend fun deleteSession(key: String): Result<Boolean> = runCatching {
        val deleted = (api ?: error("offline")).deleteSession(key).deleted
        if (deleted) {
            val hostId = _active.value?.hostId
            _inbox.update { inbox -> inbox.copy(sessions = inbox.sessions.filterNot { it.sessionKey == key }) }
            _timelines.update { it - key }
            setUnread(_unread.value - key)
            saveDraft(key, "")
            if (hostId != null) withContext(Dispatchers.IO) { cache.removeTimeline(hostId, key) }
            persistInbox()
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
            attachmentStore?.clear()
        }
        _timelines.value = emptyMap()
        if (_connection.value is HostConnection.State.Ready) refreshInbox()
    }
    suspend fun toolDetail(key: String, toolCallId: String): ToolDetailResult? = runCatching { api?.toolDetail(key, toolCallId) }.getOrNull()
    suspend fun createSession(projectId: String, caps: List<String>?): String? = runCatching { api?.create(projectId, caps)?.sessionKey }.getOrNull()

    // Default to writable while connecting/offline unless host explicitly assigned read-only `viewer` role
    val canWrite: Boolean get() = (hello?.role ?: _active.value?.role ?: "operator") != "viewer"
    val supportsCanvas: Boolean get() = hello?.features?.contains("canvas") != false

    // ── Local-First Per-Session Canvas Snapshot Cache ──

    /** Synchronous 0ms memory peek for Frame-0 instant `NativeInkStage` mounting. */
    fun peekLocalCanvasBoardsSync(sessionKey: String): List<CanvasBoardSnapshot> {
        val hostId = _active.value?.hostId ?: return emptyList()
        return cache.peekCanvasBoardsMemory(hostId, sessionKey)
    }

    suspend fun loadLocalCanvasBoards(sessionKey: String): List<CanvasBoardSnapshot> {
        val hostId = _active.value?.hostId ?: return emptyList()
        return withContext(Dispatchers.IO) { cache.loadCanvasBoards(hostId, sessionKey) }
    }

    fun saveLocalCanvasBoard(sessionKey: String, board: CanvasBoardSnapshot) {
        val hostId = _active.value?.hostId ?: return
        // Update hot memory map synchronously on the caller thread so re-entering Canvas is always 0ms!
        cache.updateCanvasBoardMemoryOnly(hostId, sessionKey, board)
        scope.launch(Dispatchers.IO) {
            runCatching { cache.saveCanvasBoard(hostId, sessionKey, board) }
        }
    }

    fun removeLocalCanvasBoard(sessionKey: String, boardId: String) {
        val hostId = _active.value?.hostId ?: return
        scope.launch(Dispatchers.IO) {
            runCatching { cache.removeCanvasBoard(hostId, sessionKey, boardId) }
        }
    }

    /**
     * Queue creation of a locally-created board (e.g. drawn while connecting/offline) so it
     * automatically materializes on Desktop `CanvasHub` as soon as the encrypted link comes up.
     */
    fun enqueueCanvasCreate(sessionKey: String, board: CanvasBoardSnapshot) {
        saveLocalCanvasBoard(sessionKey, board)
        val opId = "create-${board.id}-${UUID.randomUUID().toString().take(8)}"
        val entry = CanvasOutboxEntry(
            id = opId,
            sessionKey = sessionKey,
            boardId = board.id,
            patch = CanvasPatchBody(
                opId = opId,
                actor = "mobile",
                title = board.title,
                background = board.background,
                upsertNodes = board.nodes.takeIf { it.isNotEmpty() },
                upsertStrokes = board.strokes.takeIf { it.isNotEmpty() },
                upsertPages = board.pages?.takeIf { it.isNotEmpty() },
            ),
            createdAt = System.currentTimeMillis(),
            createTitle = board.title,
            createBackground = board.background,
        )
        setCanvasOutbox(_canvasOutbox.value + entry)
        if (conn?.isReady == true) {
            canvasFlushJob?.cancel()
            canvasFlushJob = scope.launch(Dispatchers.Default) { drainCanvasOutbox() }
        } else {
            retry()
        }
    }

    // ── Spatial Canvas Sync & Assets ──

    suspend fun canvasList(sessionKey: String, allSessions: Boolean = false): Result<CanvasListResult> =
        runCatching { (api ?: error("offline")).canvasList(sessionKey, allSessions) }

    suspend fun canvasOpen(sessionKey: String, boardId: String, cursor: Cursor? = null): Result<CanvasOpenResult> =
        runCatching { (api ?: error("offline")).canvasOpen(sessionKey, boardId, cursor) }

    fun canvasUnwatch(boardId: String? = null) {
        val a = api ?: return
        scope.launch { runCatching { a.canvasUnwatch(boardId) } }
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
    ): Result<CanvasCreateResult> = runCatching {
        (api ?: error("offline")).canvasCreate(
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

    private var drainingCanvasOutbox = false
    private var canvasFlushJob: Job? = null
    private var canvasDiskSaveJob: Job? = null

    private fun setCanvasOutbox(next: List<CanvasOutboxEntry>) {
        _canvasOutbox.value = next
        // Debounce disk meta.json persistence off the UI thread (500ms) so rapid multi-stroke handwriting
        // never blocks on JSON serialization or flash storage I/O between pen strokes.
        canvasDiskSaveJob?.cancel()
        val host = _active.value ?: return
        canvasDiskSaveJob = scope.launch(Dispatchers.IO) {
            delay(500)
            cache.updateMeta(host.hostId) { it.copy(canvasOutbox = _canvasOutbox.value) }
        }
    }

    /**
     * Durable, local-first, adaptive-batched canvas patch dispatcher:
     * 1. Updates in-memory [canvasOutbox] in O(1) and debounces disk persistence to background IO.
     * 2. Uses a minimum 80 ms quiet micro-batch window (or [LinkTier.canvasBatchWindowMs] on weak links)
     *    so rapid consecutive strokes coalesce cleanly without contending with active 120/144Hz stylus input.
     */
    fun enqueueCanvasPatch(sessionKey: String, boardId: String, patch: CanvasPatchBody) {
        val opId = patch.opId ?: "mob-${UUID.randomUUID().toString().take(12)}"
        val entry = CanvasOutboxEntry(
            id = opId,
            sessionKey = sessionKey,
            boardId = boardId,
            patch = patch.copy(opId = opId, actor = patch.actor ?: "mobile"),
            createdAt = System.currentTimeMillis(),
        )
        val updated = (_canvasOutbox.value + entry).let { list ->
            if (list.size <= 256) list else compactCanvasOutboxList(list)
        }
        setCanvasOutbox(updated)

        if (conn?.isReady != true) {
            retry()
            return
        }

        val batchMs = maxOf(80L, _linkQuality.value.tier.canvasBatchWindowMs)
        canvasFlushJob?.cancel()
        canvasFlushJob = scope.launch(Dispatchers.Default) {
            delay(batchMs)
            drainCanvasOutbox()
        }
    }

    private fun compactCanvasOutboxList(entries: List<CanvasOutboxEntry>): List<CanvasOutboxEntry> {
        if (entries.size <= 1) return entries
        val out = ArrayList<CanvasOutboxEntry>()
        var i = 0
        while (i < entries.size) {
            val head = entries[i]
            val group = mutableListOf(head.patch)
            var j = i + 1
            while (j < entries.size && entries[j].sessionKey == head.sessionKey && entries[j].boardId == head.boardId) {
                group += entries[j].patch
                j++
            }
            val merged = CanvasPatchCoalescer.merge(group, mergedOpId = entries[j - 1].id) ?: head.patch
            out += head.copy(id = merged.opId ?: head.id, patch = merged)
            i = j
        }
        return out
    }

    private suspend fun drainCanvasOutbox() {
        if (drainingCanvasOutbox) return
        drainingCanvasOutbox = true
        try {
            while (true) {
                val a = api ?: break
                if (conn?.isReady != true) break
                val list = _canvasOutbox.value
                val head = list.firstOrNull() ?: break

                // Coalesce all contiguous queued patches targeting the exact same (sessionKey, boardId)
                val batchIds = HashSet<String>()
                val batchPatches = ArrayList<CanvasPatchBody>()
                var pendingCreateTitle: String? = null
                var pendingCreateBg: CanvasBoardBg? = null
                for (item in list) {
                    if (item.sessionKey == head.sessionKey && item.boardId == head.boardId && batchPatches.size < 64) {
                        batchIds += item.id
                        batchPatches += item.patch
                        if (pendingCreateTitle == null && item.createTitle != null) {
                            pendingCreateTitle = item.createTitle
                            pendingCreateBg = item.createBackground
                        }
                    } else {
                        break
                    }
                }
                val mergedPatch = CanvasPatchCoalescer.merge(batchPatches, mergedOpId = batchPatches.last().opId) ?: break

                try {
                    if (pendingCreateTitle != null) {
                        val created = a.canvasCreate(
                            sessionKey = head.sessionKey,
                            title = pendingCreateTitle,
                            boardId = head.boardId,
                            background = pendingCreateBg ?: mergedPatch.background,
                            nodes = mergedPatch.upsertNodes,
                            pages = mergedPatch.upsertPages,
                            strokes = mergedPatch.upsertStrokes,
                        )
                        setCanvasOutbox(_canvasOutbox.value.filterNot { it.id in batchIds })
                        _canvasEvents.tryEmit(RemoteCanvasEvent.PatchAcked(head.boardId, created.epoch, created.seq))
                    } else {
                        val ack = a.canvasPatch(head.sessionKey, head.boardId, mergedPatch)
                        setCanvasOutbox(_canvasOutbox.value.filterNot { it.id in batchIds })
                        _canvasEvents.tryEmit(RemoteCanvasEvent.PatchAcked(head.boardId, ack.epoch, ack.seq))
                    }
                } catch (_: HostConnection.ConnectionLost) {
                    break
                } catch (e: HostConnection.CallException) {
                    if (e.retryable) break
                    // If host says `not_found` for a locally cached offline board, materialize it on host seamlessly!
                    val isNotFound = e.message?.contains("not found", ignoreCase = true) == true
                    if (isNotFound) {
                        val hostId = _active.value?.hostId
                        val localSnap = if (hostId != null) {
                            withContext(Dispatchers.IO) {
                                cache.loadCanvasBoards(hostId, head.sessionKey).firstOrNull { it.id == head.boardId }
                            }
                        } else null
                        if (localSnap != null) {
                            val recovered = runCatching {
                                a.canvasCreate(
                                    sessionKey = head.sessionKey,
                                    title = localSnap.title,
                                    boardId = localSnap.id,
                                    background = localSnap.background,
                                    nodes = localSnap.nodes.takeIf { it.isNotEmpty() },
                                    pages = localSnap.pages?.takeIf { it.isNotEmpty() },
                                    strokes = localSnap.strokes.takeIf { it.isNotEmpty() },
                                )
                            }.getOrNull()
                            if (recovered != null) {
                                setCanvasOutbox(_canvasOutbox.value.filterNot { it.id in batchIds })
                                _canvasEvents.tryEmit(RemoteCanvasEvent.PatchAcked(head.boardId, recovered.epoch, recovered.seq))
                                continue
                            }
                        }
                    }
                    // Non-retryable error (e.g. board deleted on desktop): drop stale batch so queue doesn't jam
                    setCanvasOutbox(_canvasOutbox.value.filterNot { it.id in batchIds })
                    _notices.tryEmit(e.message ?: "canvas sync skipped")
                } catch (_: Exception) {
                    break
                }
            }
        } finally {
            drainingCanvasOutbox = false
        }
    }

    suspend fun canvasPatch(sessionKey: String, boardId: String, patch: CanvasPatchBody): Result<CanvasPatchResult> =
        runCatching { (api ?: error("offline")).canvasPatch(sessionKey, boardId, patch) }

    suspend fun canvasClose(sessionKey: String, boardId: String? = null, clearNonPinned: Boolean? = null): Result<CanvasCloseResult> =
        runCatching { (api ?: error("offline")).canvasClose(sessionKey, boardId, clearNonPinned) }

    suspend fun canvasUploadAsset(sessionKey: String, name: String, mime: String, bytes: ByteArray): Result<CanvasAssetUploadResult> =
        runCatching {
            val res = uploadBytesAdaptive("canvasAsset", sessionKey, name, mime, bytes)
            val assetPath = res.path ?: error("missing canvas asset path")
            val out = CanvasAssetUploadResult(
                assetPath = assetPath,
                sha256 = res.sha256.orEmpty(),
                size = bytes.size.toLong(),
                mime = res.mime ?: mime,
            )
            canvasAssetCache.put(out.assetPath, bytes)
            out
        }

    suspend fun canvasGetAssetBytes(sessionKey: String, path: String): ByteArray? {
        canvasAssetCache.get(path)?.let { return it }
        return downloadBytesAdaptive("canvasAsset", sessionKey, path)?.also { bytes ->
            canvasAssetCache.put(path, bytes)
        }
    }

    fun canvasEphemeralFireAndForget(frame: CanvasEphemeralFrame) {
        conn?.sendEphemeralLatest(frame)
    }

    fun canvasCaptureRespond(requestId: String, pngBytes: ByteArray?, mime: String = "image/webp") {
        val a = api ?: return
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
    suspend fun sendCanvasSnapshotToAi(
        sessionKey: String,
        promptText: String,
        pngBytes: ByteArray?,
        imageName: String = "canvas-snapshot.webp",
        imageMime: String = "image/webp",
    ): SendOutcome {
        drainCanvasOutbox()
        val a = api
        if (a != null && conn?.isReady == true) {
            val currentCaps = _hostMeta.value.capabilitiesBySession[sessionKey].orEmpty()
            val canvasEnabled = currentCaps.firstOrNull { it.id == "canvas" }?.enabled == true
            if (!canvasEnabled) {
                runCatching { a.setCapability(sessionKey, "canvas", true) }
            }
        }
        var uploadedPath: String? = null
        if (pngBytes != null && pngBytes.isNotEmpty() && conn?.isReady == true) {
            uploadedPath = runCatching {
                uploadBytesAdaptive("attachment", null, imageName, imageMime, pngBytes).path?.also { p ->
                    attachmentStore?.put(p, pngBytes)
                }
            }.getOrNull()
        }
        val composed = PromptAttachments.compose(promptText, listOfNotNull(uploadedPath))
        val tl = _timelines.value[sessionKey]
        val isRunning = tl?.state?.running == true || tl?.turns?.lastOrNull()?.running == true
        return send(sessionKey, composed, mode = if (isRunning) "followUp" else "prompt")
    }

    /** mermaid.min.js served by the desktop, verified against the hash from the encrypted hello. */
    suspend fun mermaidScript(): File? = withContext(Dispatchers.IO) {
        val info = hello?.assets?.firstOrNull { it.name == "mermaid.min.js" } ?: return@withContext null
        val file = File(assetDir, "${info.sha256}.js")
        if (file.exists()) return@withContext file
        val endpoint = (conn?.state?.value as? HostConnection.State.Ready)?.endpoint ?: return@withContext null
        val u = URI(endpoint)
        runCatching {
            val bytes = URI("http", null, u.host, u.port, "/assets/mermaid.min.js", null, null).toURL().openStream().use { it.readBytes() }
            val sha = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
            if (sha != info.sha256) return@runCatching null
            assetDir.mkdirs()
            file.writeBytes(bytes)
            file
        }.getOrNull()
    }

    companion object {
        private const val BACKGROUND_GRACE_MS = 180_000L
    }
}
