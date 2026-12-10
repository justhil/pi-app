package dev.pi.remote.net

import dev.pi.remote.crypto.ClientHandshake
import dev.pi.remote.crypto.HandshakeException
import dev.pi.remote.crypto.Hs2Payload
import dev.pi.remote.crypto.KeyPair
import dev.pi.remote.crypto.SecureChannel
import dev.pi.remote.protocol.CanvasEphemeralFrame
import dev.pi.remote.protocol.Frame
import dev.pi.remote.protocol.HelloParams
import dev.pi.remote.protocol.HelloResult
import dev.pi.remote.protocol.PROTOCOL_VERSION
import dev.pi.remote.protocol.PingTelemetry
import dev.pi.remote.protocol.RemoteJson
import io.ktor.client.HttpClient
import io.ktor.client.engine.okhttp.OkHttp
import io.ktor.client.plugins.websocket.WebSockets
import io.ktor.client.plugins.websocket.webSocket
import io.ktor.websocket.Frame as WsFrame
import io.ktor.websocket.close
import io.ktor.websocket.readBytes
import io.ktor.websocket.readText
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import javax.net.SocketFactory
import kotlin.math.max
import kotlin.random.Random
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.onTimeout
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/**
 * Resilient, adaptive phone ↔ desktop link:
 * - Happy Eyeballs (RFC 8305) staggered parallel endpoint racing: first reachable socket starts handshake
 *   within milliseconds instead of waiting for dead NICs to time out.
 * - Seamless background LAN hot-upgrade when returning to home Wi-Fi while on a slower Tailscale/WAN path.
 * - Three-tier outbound priority scheduler (`P0` control/heartbeats -> `P1` interactive RPCs/strokes ->
 *   `CONFLATED` latest ephemeral nib -> `P2` bulk asset chunks) preventing head-of-line heartbeat suicide.
 * - All inbound encrypted traffic refreshes link liveness (`lastRxAt`), and idempotent queries transparently
 *   survive sub-second socket transitions.
 */
class HostConnection(
    private val scope: CoroutineScope,
    endpoints: List<String>,
    private val hostPub: ByteArray,
    private val identity: KeyPair,
    private val deviceName: String,
    private val platform: String,
    private val hello: HelloParams,
    pairToken: String? = null,
    private val onPaired: (Hs2Payload) -> Unit = {},
    private val client: HttpClient = defaultHttpClient(),
    private val pingIntervalMs: Long = 15_000,
) {
    sealed interface State {
        data object Idle : State
        data class Connecting(val endpoint: String, val attempt: Int) : State
        data class Ready(val endpoint: String, val identity: Hs2Payload, val hello: HelloResult) : State
        data class Backoff(val attempt: Int, val retryAtMs: Long, val lastError: String?) : State
        /** Host refused this device; reconnecting would not help. */
        data class Refused(val code: String) : State
    }

    enum class Priority { P0_CONTROL, P1_INTERACTIVE, P2_BULK }

    data class Event(val method: String, val payload: JsonElement)

    class CallException(val code: String, message: String, val retryable: Boolean) : Exception(message)
    class ConnectionLost : Exception("connection lost")

    private class OutboundPacket(
        val frame: Frame,
        val skipCompression: Boolean,
        val sampleRtt: Boolean,
        val sentSignal: CompletableDeferred<Unit>? = null,
    )

    private val _state = MutableStateFlow<State>(State.Idle)
    val state: StateFlow<State> = _state
    private val _events = MutableSharedFlow<Event>(extraBufferCapacity = 256)
    val events: SharedFlow<Event> = _events

    private val linkEngine = LinkQualityEngine()
    private val _linkQuality = MutableStateFlow(linkEngine.snapshot)
    val linkQuality: StateFlow<LinkQualitySnapshot> = _linkQuality

    @Volatile private var endpoints = endpoints
    private var pairToken = pairToken
    private var loop: Job? = null
    private val kicks = Channel<Unit>(Channel.CONFLATED)
    private val probes = Channel<Boolean>(Channel.CONFLATED)
    private val resetBackoff = AtomicBoolean(false)
    private val pending = ConcurrentHashMap<String, CompletableDeferred<Frame>>()
    private val sentAtById = ConcurrentHashMap<String, Long>()
    private val ids = AtomicLong()

    // Per-session priority queues (swapped atomically per active WebSocket session)
    @Volatile private var p0Queue: Channel<OutboundPacket>? = null
    @Volatile private var p1Queue: Channel<OutboundPacket>? = null
    @Volatile private var p2Queue: Channel<OutboundPacket>? = null
    @Volatile private var ephemeralSlot: Channel<Frame>? = null
    private val outboundBacklog = AtomicInteger(0)
    @Volatile private var supportsAdaptiveLink = false
    @Volatile private var preferredSwitchEndpoint: String? = null

    val isReady: Boolean get() = _state.value is State.Ready

    fun start() {
        if (loop?.isActive == true) return
        loop = scope.launch { runLoop() }
    }

    fun stop() {
        loop?.cancel()
        loop = null
        clearSessionQueues()
        failPending()
        _state.value = State.Idle
    }

    /**
     * Skip backoff wait (foreground resume, network route change, manual retry).
     * When [immediateProbe] is true on a [State.Ready] link, dispatches a P0 high-priority ping
     * (jumping ahead of any bulk uploads!) AND checks if a direct LAN path just became reachable
     * while currently on a slower Tailscale/WAN relay.
     */
    fun kick(immediateProbe: Boolean = false, checkLanUpgrade: Boolean = false) {
        resetBackoff.set(true)
        kicks.trySend(Unit)
        if ((immediateProbe || checkLanUpgrade) && _state.value is State.Ready) {
            probes.trySend(checkLanUpgrade)
        }
        if (loop?.isActive != true && _state.value !is State.Refused) start()
    }

    /** Adopt the host's current endpoint list (from `host.hello`), keeping active endpoint first. */
    fun updateEndpoints(list: List<String>) {
        if (list.isNotEmpty()) endpoints = list.distinct()
    }

    /**
     * Enqueue a transient live stylus nib frame into the single-slot CONFLATED channel:
     * never blocks, never queues behind stale move frames, and auto-drops on Tier 3 Survival links.
     */
    fun sendEphemeralLatest(frame: CanvasEphemeralFrame) {
        if (!isReady || !_linkQuality.value.tier.allowEphemeral) return
        val slot = ephemeralSlot ?: return
        val reqFrame = Frame(
            v = PROTOCOL_VERSION,
            k = "req",
            id = "eph_${ids.incrementAndGet()}",
            m = "canvas.ephemeral",
            p = RemoteJson.encodeToJsonElement(CanvasEphemeralFrame.serializer(), frame),
        )
        slot.trySend(reqFrame)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    private suspend fun runLoop() {
        var attempt = 0
        while (true) {
            if (resetBackoff.getAndSet(false)) attempt = 0
            var lastError: String? = null

            val snapList = preferredSwitchEndpoint?.let { pref ->
                preferredSwitchEndpoint = null
                listOf(pref) + endpoints.filter { it != pref }
            } ?: endpoints.toList()

            val orderedCandidates = raceEndpointsHappyEyeballs(snapList)
            for (ep in orderedCandidates) {
                _state.value = State.Connecting(ep, attempt)
                try {
                    session(ep)
                    attempt = 0
                    lastError = null
                    break
                } catch (e: CancellationException) {
                    throw e
                } catch (e: HandshakeException) {
                    if (e.code != "bad") {
                        _state.value = State.Refused(e.code)
                        return
                    }
                    lastError = e.code
                } catch (e: Exception) {
                    lastError = e.message ?: e::class.simpleName
                } finally {
                    clearSessionQueues()
                    failPending()
                }
            }

            // If we broke out cleanly ONLY to hot-switch to a newly available LAN endpoint, reconnect immediately (0 ms wait!)
            if (preferredSwitchEndpoint != null) {
                attempt = 0
                continue
            }

            if (resetBackoff.getAndSet(false)) attempt = 0 else attempt++
            val waitMs = computeJitteredBackoffMs(attempt)
            _state.value = State.Backoff(attempt, System.currentTimeMillis() + waitMs, lastError)
            select {
                kicks.onReceive { attempt = 0 }
                onTimeout(waitMs) { }
            }
        }
    }

    /**
     * Happy Eyeballs (RFC 8305) endpoint racing:
     * Launches staggered TCP connect probes (0ms for first, 60ms stagger for subsequent candidates)
     * and returns immediately as soon as the FIRST endpoint connects (instead of waiting 1500ms for
     * unreachable virtual/stale IPs!). Any unprobed/slower endpoints remain appended as fallbacks.
     */
    internal suspend fun raceEndpointsHappyEyeballs(
        list: List<String>,
        tcpProbe: suspend (String, Int) -> Boolean = ::defaultTcpProbe,
    ): List<String> {
        if (list.size < 2) return list
        val winnerChannel = Channel<String>(capacity = list.size)
        val finishedCount = AtomicInteger(0)

        return coroutineScope {
            val probeJobs = list.mapIndexed { idx, ep ->
                launch(Dispatchers.IO) {
                    try {
                        if (idx > 0) delay(minOf(idx * 55L, 220L))
                        if (tcpProbe(ep, PROBE_TIMEOUT_MS)) {
                            winnerChannel.trySend(ep)
                        }
                    } finally {
                        if (finishedCount.incrementAndGet() == list.size) {
                            winnerChannel.close()
                        }
                    }
                }
            }

            val firstWinner = withTimeoutOrNull(PROBE_TIMEOUT_MS.toLong() + 260L) {
                winnerChannel.receiveCatching().getOrNull()
            }
            // Cancel remaining slow/unreachable probes immediately once a fast path is confirmed!
            probeJobs.forEach { it.cancel() }

            if (firstWinner != null) {
                val alsoReady = mutableListOf(firstWinner)
                while (true) {
                    val next = winnerChannel.tryReceive().getOrNull() ?: break
                    if (next !in alsoReady) alsoReady += next
                }
                alsoReady + list.filter { it !in alsoReady }
            } else {
                list
            }
        }
    }

    private suspend fun findReachableLanUpgrade(currentEndpoint: String): String? {
        if (LinkQualityEngine.isDirectLanEndpoint(currentEndpoint)) return null
        val lanCandidates = endpoints.filter { it != currentEndpoint && LinkQualityEngine.isDirectLanEndpoint(it) }
        if (lanCandidates.isEmpty()) return null
        val raced = raceEndpointsHappyEyeballs(lanCandidates) { ep, _ -> defaultTcpProbe(ep, 550) }
        val top = raced.firstOrNull() ?: return null
        return if (withContextIfNeeded { defaultTcpProbe(top, 550) }) top else null
    }

    private suspend fun <T> withContextIfNeeded(block: suspend () -> T): T =
        kotlinx.coroutines.withContext(Dispatchers.IO) { block() }

    private suspend fun session(endpoint: String) {
        val url = endpoint.trimEnd('/') + "/ws"
        client.webSocket(url) {
            val hs = ClientHandshake(hostPub, identity)
            send(WsFrame.Text(hs.hs1(deviceName, platform, pairToken)))
            val reply = withTimeout(10_000) {
                when (val f = incoming.receive()) {
                    is WsFrame.Text -> f.readText()
                    else -> throw HandshakeException("bad")
                }
            }
            val (identityPayload, keys) = hs.finish(reply)
            if (pairToken != null) {
                pairToken = null
                onPaired(identityPayload)
            }
            val ch = SecureChannel.forClient(keys)
            _linkQuality.value = linkEngine.resetForEndpoint(endpoint)
            supportsAdaptiveLink = false

            val p0 = Channel<OutboundPacket>(Channel.UNLIMITED)
            val p1 = Channel<OutboundPacket>(Channel.UNLIMITED)
            val p2 = Channel<OutboundPacket>(capacity = 24)
            val ephem = Channel<Frame>(Channel.CONFLATED)
            outboundBacklog.set(0)
            p0Queue = p0
            p1Queue = p1
            p2Queue = p2
            ephemeralSlot = ephem

            val now0 = System.currentTimeMillis()
            val lastRxAt = AtomicLong(now0)
            val lastPongAt = AtomicLong(now0)
            val rxSignal = Channel<Unit>(Channel.CONFLATED)

            // Single serialized writer coroutine draining strictly P0 -> P1 -> Conflated Ephemeral -> P2
            val writer = launch {
                suspend fun transmit(pkt: OutboundPacket, decrementsBacklog: Boolean) {
                    if (decrementsBacklog) {
                        val rem = outboundBacklog.decrementAndGet().coerceAtLeast(0)
                        if (linkEngine.updateBacklog(rem)) {
                            _linkQuality.value = linkEngine.snapshot
                        }
                    }
                    try {
                        val json = RemoteJson.encodeToString(Frame.serializer(), pkt.frame)
                        val bytes = ch.encrypt(json, skipCompression = pkt.skipCompression)
                        if (pkt.sampleRtt && pkt.frame.id != null) {
                            sentAtById[pkt.frame.id] = System.currentTimeMillis()
                        }
                        send(WsFrame.Binary(true, bytes))
                        pkt.sentSignal?.complete(Unit)
                    } catch (e: Throwable) {
                        pkt.frame.id?.let { sentAtById.remove(it) }
                        pkt.sentSignal?.completeExceptionally(ConnectionLost())
                        throw e
                    }
                }

                while (true) {
                    // Always drain higher-priority control & interactive frames first before touching bulk chunks
                    p0.tryReceive().getOrNull()?.let { transmit(it, false); continue }
                    p1.tryReceive().getOrNull()?.let { transmit(it, true); continue }
                    if (_linkQuality.value.tier.allowEphemeral) {
                        ephem.tryReceive().getOrNull()?.let { ef ->
                            transmit(OutboundPacket(ef, skipCompression = false, sampleRtt = false), false)
                            continue
                        }
                    } else {
                        // Drain stale ephemeral frame silently while in Tier 3 Survival mode
                        ephem.tryReceive()
                    }
                    p2.tryReceive().getOrNull()?.let { transmit(it, true); continue }

                    // Nothing immediately queued: suspend across all channels
                    select<Unit> {
                        p0.onReceive { transmit(it, false) }
                        p1.onReceive { transmit(it, true) }
                        ephem.onReceive { ef ->
                            if (_linkQuality.value.tier.allowEphemeral) {
                                transmit(OutboundPacket(ef, skipCompression = false, sampleRtt = false), false)
                            }
                        }
                        p2.onReceive { transmit(it, true) }
                    }
                }
            }

            fun enqueueP0Ping(prefix: String): String {
                val id = "${prefix}_${ids.incrementAndGet()}"
                val snap = _linkQuality.value
                val telemetry = if (supportsAdaptiveLink) {
                    RemoteJson.encodeToJsonElement(PingTelemetry.serializer(), PingTelemetry(tier = snap.tier.level, rttMs = snap.rttMs))
                } else null
                p0.trySend(
                    OutboundPacket(
                        frame = Frame(v = PROTOCOL_VERSION, k = "ping", id = id, p = telemetry),
                        skipCompression = true,
                        sampleRtt = true,
                    ),
                )
                return id
            }

            val reader = launch {
                for (f in incoming) {
                    if (f !is WsFrame.Binary) continue
                    val text = try {
                        ch.decrypt(f.readBytes())
                    } catch (_: Exception) {
                        close()
                        return@launch
                    }
                    val rxNow = System.currentTimeMillis()
                    lastRxAt.set(rxNow)
                    rxSignal.trySend(Unit)

                    val frame = try {
                        RemoteJson.decodeFromString(Frame.serializer(), text)
                    } catch (_: Exception) {
                        continue
                    }

                    // Update EWMA RTT if this frame completed a sampled P0/P1 request or ping
                    frame.id?.let { fid ->
                        sentAtById.remove(fid)?.let { t0 ->
                            val rtt = (rxNow - t0).coerceAtLeast(1L)
                            val changed = linkEngine.recordRttSample(rtt, outboundBacklog.get().coerceAtLeast(0))
                            _linkQuality.value = linkEngine.snapshot
                            if (changed && supportsAdaptiveLink) {
                                enqueueP0Ping("tier")
                            }
                        }
                    }

                    when (frame.k) {
                        "res" -> frame.id?.let { pending.remove(it)?.complete(frame) }
                        "pong" -> lastPongAt.set(rxNow)
                        "evt" -> if (frame.m != null && frame.p != null) _events.emit(Event(frame.m, frame.p))
                    }
                }
            }

            val heartbeat = launch {
                while (true) {
                    delay(pingIntervalMs)
                    val timeoutWindow = _linkQuality.value.tier.heartbeatTimeoutMs
                    if (System.currentTimeMillis() - lastRxAt.get() > timeoutWindow) {
                        close()
                        return@launch
                    }
                    enqueueP0Ping("p")
                }
            }

            val prober = launch {
                for (wantLanUpgrade in probes) {
                    while (rxSignal.tryReceive().isSuccess) { /* drain stale rx notification */ }
                    val sentAt = System.currentTimeMillis()
                    enqueueP0Ping("probe")
                    val dynamicTimeout = (_linkQuality.value.rttMs * 4L + 3_500L).coerceIn(4_500L, 12_000L)
                    val alive = withTimeoutOrNull(dynamicTimeout) { rxSignal.receive() } != null || lastRxAt.get() >= sentAt
                    if (!alive) {
                        close()
                        return@launch
                    }
                    // Link is alive! If network capabilities changed (e.g. phone just joined home Wi-Fi
                    // while connected via higher-latency Tailscale), silently check if direct LAN is reachable!
                    if (wantLanUpgrade && outboundBacklog.get() == 0) {
                        val betterLan = findReachableLanUpgrade(endpoint)
                        if (betterLan != null) {
                            preferredSwitchEndpoint = betterLan
                            close()
                            return@launch
                        }
                    }
                }
            }

            try {
                while (probes.tryReceive().isSuccess) { /* fresh handshake already verified liveness */ }
                val helloResult = typedCall("host.hello", HelloParams.serializer(), hello, HelloResult.serializer(), 15_000)
                supportsAdaptiveLink = helloResult.features.contains("adaptiveLink")
                if (supportsAdaptiveLink) {
                    enqueueP0Ping("init")
                }
                _state.value = State.Ready(endpoint, identityPayload, helloResult)
                endpoints = listOf(endpoint) + endpoints.filter { it != endpoint }
                reader.join()
            } finally {
                prober.cancel()
                heartbeat.cancel()
                writer.cancel()
                reader.cancel()
                clearSessionQueues()
                sentAtById.clear()
            }
        }
    }

    private fun clearSessionQueues() {
        p0Queue?.close()
        p1Queue?.close()
        p2Queue?.close()
        ephemeralSlot?.close()
        p0Queue = null
        p1Queue = null
        p2Queue = null
        ephemeralSlot = null
        outboundBacklog.set(0)
    }

    private fun failPending() {
        val all = pending.values.toList()
        pending.clear()
        sentAtById.clear()
        for (d in all) d.completeExceptionally(ConnectionLost())
    }

    private suspend fun dispatchOnce(
        method: String,
        params: JsonElement,
        priority: Priority,
        timeoutMs: Long,
    ): JsonElement {
        val id = "c${ids.incrementAndGet()}"
        val d = CompletableDeferred<Frame>()
        val isBulk = priority == Priority.P2_BULK || method in BULK_METHODS
        val effPriority = when {
            priority == Priority.P0_CONTROL || method in P0_METHODS -> Priority.P0_CONTROL
            isBulk -> Priority.P2_BULK
            else -> Priority.P1_INTERACTIVE
        }
        val queue = when (effPriority) {
            Priority.P0_CONTROL -> p0Queue
            Priority.P1_INTERACTIVE -> p1Queue
            Priority.P2_BULK -> p2Queue
        } ?: throw ConnectionLost()

        pending[id] = d
        var incremented = false
        try {
            if (effPriority != Priority.P0_CONTROL) {
                val q = outboundBacklog.incrementAndGet()
                incremented = true
                if (linkEngine.updateBacklog(q)) {
                    _linkQuality.value = linkEngine.snapshot
                }
            }
            val pkt = OutboundPacket(
                frame = Frame(v = PROTOCOL_VERSION, k = "req", id = id, m = method, p = params),
                skipCompression = isBulk,
                sampleRtt = !isBulk,
            )
            return withTimeout(timeoutMs) {
                queue.send(pkt)
                // Once accepted into queue, writer owns decrementing outboundBacklog
                incremented = false
                val res = d.await()
                if (res.ok == true) return@withTimeout res.p ?: JsonObject(emptyMap())
                val err = res.err
                throw CallException(err?.code ?: "internal", err?.message ?: "error", err?.retryable ?: false)
            }
        } catch (e: Throwable) {
            if (incremented) outboundBacklog.decrementAndGet()
            throw e
        } finally {
            pending.remove(id)
            sentAtById.remove(id)
        }
    }

    suspend fun call(
        method: String,
        params: JsonElement,
        timeoutMs: Long = 30_000,
        priority: Priority = Priority.P1_INTERACTIVE,
    ): JsonElement {
        if (method == "host.hello") {
            return dispatchOnce(method, params, Priority.P0_CONTROL, timeoutMs)
        }
        val idempotent = method in IDEMPOTENT_METHODS
        try {
            if (!isReady && idempotent && loop?.isActive == true) {
                val waitWindow = minOf(3_500L, timeoutMs / 2)
                withTimeoutOrNull(waitWindow) { state.first { it is State.Ready || it is State.Refused } }
            }
            return dispatchOnce(method, params, priority, timeoutMs)
        } catch (lost: ConnectionLost) {
            // Transparent single retry for idempotent queries / chunk resumes across sub-second Wi-Fi roams or LAN hot-upgrades
            if (!idempotent || loop?.isActive != true || _state.value is State.Refused) throw lost
            kick()
            val ready = withTimeoutOrNull(minOf(3_800L, timeoutMs)) {
                state.first { it is State.Ready || it is State.Refused }
            }
            if (ready !is State.Ready) throw lost
            return dispatchOnce(method, params, priority, timeoutMs)
        }
    }

    suspend fun <P, R> typedCall(
        method: String,
        ps: KSerializer<P>,
        params: P,
        rs: KSerializer<R>,
        timeoutMs: Long = 30_000,
        priority: Priority = Priority.P1_INTERACTIVE,
    ): R = RemoteJson.decodeFromJsonElement(rs, call(method, RemoteJson.encodeToJsonElement(ps, params), timeoutMs, priority))

    companion object {
        private const val PROBE_TIMEOUT_MS = 1400
        private val BACKOFF_STEPS_MS = longArrayOf(120L, 350L, 900L, 2_000L, 5_000L, 12_000L)

        private val P0_METHODS = setOf(
            "host.hello",
            "turn.abort",
            "ui.respond",
            "ui.cancel",
            "link.configure",
        )

        private val BULK_METHODS = setOf(
            "attachment.upload",
            "attachment.get",
            "canvas.asset.upload",
            "canvas.asset.get",
            "canvas.capture.respond",
            "transfer.uploadChunk",
            "transfer.downloadChunk",
        )

        private val IDEMPOTENT_METHODS = setOf(
            "project.list",
            "host.browseDir",
            "session.watchList",
            "session.open",
            "turn.page",
            "turn.toolDetail",
            "file.list",
            "file.search",
            "file.read",
            "review.diff",
            "usage.summary",
            "session.stats",
            "command.list",
            "session.branches",
            "model.list",
            "capability.list",
            "purge.get",
            "settings.cacheWarming.get",
            "canvas.list",
            "canvas.open",
            "canvas.asset.get",
            "attachment.get",
            "transfer.downloadChunk",
            "link.configure",
        )

        internal fun computeJitteredBackoffMs(attempt: Int): Long {
            val idx = (attempt - 1).coerceIn(0, BACKOFF_STEPS_MS.lastIndex)
            val base = BACKOFF_STEPS_MS[idx]
            val jitterFactor = Random.nextDouble(0.82, 1.18)
            return max(80L, (base * jitterFactor).toLong())
        }

        private fun defaultTcpProbe(endpoint: String, timeoutMs: Int): Boolean {
            val uri = runCatching { URI(endpoint) }.getOrNull() ?: return false
            val host = uri.host ?: return false
            val port = if (uri.port > 0) uri.port else if (uri.scheme == "wss") 443 else 80
            return runCatching {
                Socket().use { sock ->
                    sock.tcpNoDelay = true
                    sock.connect(InetSocketAddress(host, port), timeoutMs)
                }
                true
            }.getOrDefault(false)
        }

        /** OkHttp SocketFactory enabling TCP_NODELAY and OS SO_KEEPALIVE on every socket. */
        private class LowLatencySocketFactory(private val delegate: SocketFactory = getDefault()) : SocketFactory() {
            private fun tune(s: Socket): Socket = s.apply {
                runCatching { tcpNoDelay = true }
                runCatching { keepAlive = true }
            }

            override fun createSocket(): Socket = tune(delegate.createSocket())
            override fun createSocket(host: String?, port: Int): Socket = tune(delegate.createSocket(host, port))
            override fun createSocket(host: String?, port: Int, localHost: InetAddress?, localPort: Int): Socket =
                tune(delegate.createSocket(host, port, localHost, localPort))
            override fun createSocket(host: InetAddress?, port: Int): Socket = tune(delegate.createSocket(host, port))
            override fun createSocket(address: InetAddress?, port: Int, localAddress: InetAddress?, localPort: Int): Socket =
                tune(delegate.createSocket(address, port, localAddress, localPort))
        }

        fun defaultHttpClient(): HttpClient = HttpClient(OkHttp) {
            install(WebSockets)
            engine {
                config {
                    socketFactory(LowLatencySocketFactory())
                    connectTimeout(4, TimeUnit.SECONDS)
                    readTimeout(0, TimeUnit.SECONDS)
                    pingInterval(0, TimeUnit.SECONDS)
                    retryOnConnectionFailure(true)
                }
            }
        }
    }
}
