package dev.pi.remote.net

import dev.pi.remote.protocol.CanvasBoardBg
import dev.pi.remote.protocol.CanvasEdgeWire
import dev.pi.remote.protocol.CanvasNodeWire
import dev.pi.remote.protocol.CanvasPageFrame
import dev.pi.remote.protocol.CanvasPatchBody
import dev.pi.remote.protocol.CanvasStroke
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Four-tier adaptive link profile driven by real-time EWMA RTT, jitter, and outbound queue backlog.
 * Degrades fast (2 samples / immediate congestion) to keep the connection alive under packet loss,
 * and upgrades conservatively (3 calm samples with hysteresis) to prevent oscillation.
 */
enum class LinkTier(
    val level: Int,
    val patchFlushMs: Int,
    val ephemeralIntervalMs: Long,
    val canvasBatchWindowMs: Long,
    val chunkBytes: Int,
    val imageMaxEdgePx: Int,
    val imageQuality: Int,
    val heartbeatTimeoutMs: Long,
) {
    /** LAN direct (< 25 ms, zero backlog): 60fps streaming & wet ink, high-res assets, 256 KB chunks. */
    TURBO(
        level = 0,
        patchFlushMs = 16,
        ephemeralIntervalMs = 16L,
        canvasBatchWindowMs = 0L,
        chunkBytes = 256 * 1024,
        imageMaxEdgePx = 2048,
        imageQuality = 92,
        heartbeatTimeoutMs = 31_000L,
    ),

    /** Good Wi-Fi / direct Tailscale (25..90 ms): ~22fps text, 30fps wet ink, WebP 88, 128 KB chunks. */
    GOOD(
        level = 1,
        patchFlushMs = 45,
        ephemeralIntervalMs = 33L,
        canvasBatchWindowMs = 0L,
        chunkBytes = 128 * 1024,
        imageMaxEdgePx = 1800,
        imageQuality = 88,
        heartbeatTimeoutMs = 36_000L,
    ),

    /** Constrained cellular / DERP relay (90..260 ms): coalesced text, 10fps nib, 250ms stroke batch, WebP 80. */
    CONSTRAINED(
        level = 2,
        patchFlushMs = 120,
        ephemeralIntervalMs = 100L,
        canvasBatchWindowMs = 250L,
        chunkBytes = 64 * 1024,
        imageMaxEdgePx = 1440,
        imageQuality = 80,
        heartbeatTimeoutMs = 46_000L,
    ),

    /** Extreme packet loss / high-latency survival (> 260 ms): pauses ephemeral ink, 800ms batch, 32 KB chunks. */
    SURVIVAL(
        level = 3,
        patchFlushMs = 260,
        ephemeralIntervalMs = 0L,
        canvasBatchWindowMs = 800L,
        chunkBytes = 32 * 1024,
        imageMaxEdgePx = 1080,
        imageQuality = 72,
        heartbeatTimeoutMs = 65_000L,
    ),
    ;

    val allowEphemeral: Boolean get() = ephemeralIntervalMs > 0L

    companion object {
        fun fromLevel(level: Int): LinkTier = entries.firstOrNull { it.level == level.coerceIn(0, 3) } ?: GOOD
    }
}

data class LinkQualitySnapshot(
    val tier: LinkTier = LinkTier.GOOD,
    val rttMs: Int = 40,
    val jitterMs: Int = 8,
    val isLan: Boolean = false,
    val queuedFrames: Int = 0,
)

class LinkQualityEngine(initialLan: Boolean = false) {
    private var srtt: Double = if (initialLan) 12.0 else 45.0
    private var rttVar: Double = 6.0
    private var isLan: Boolean = initialLan
    private var currentTier: LinkTier = if (initialLan) LinkTier.TURBO else LinkTier.GOOD
    private var degradeStreak = 0
    private var upgradeStreak = 0
    private var hasSample = false

    var snapshot: LinkQualitySnapshot = LinkQualitySnapshot(
        tier = currentTier,
        rttMs = srtt.roundToInt(),
        jitterMs = rttVar.roundToInt(),
        isLan = initialLan,
    )
        private set

    fun resetForEndpoint(endpoint: String): LinkQualitySnapshot {
        isLan = isDirectLanEndpoint(endpoint)
        srtt = if (isLan) 14.0 else 55.0
        rttVar = 8.0
        hasSample = false
        degradeStreak = 0
        upgradeStreak = 0
        currentTier = if (isLan) LinkTier.TURBO else LinkTier.GOOD
        snapshot = LinkQualitySnapshot(
            tier = currentTier,
            rttMs = srtt.roundToInt(),
            jitterMs = rttVar.roundToInt(),
            isLan = isLan,
            queuedFrames = 0,
        )
        return snapshot
    }

    /**
     * Record a control/query RTT measurement and current outbound queue depth.
     * Returns `true` when [snapshot]'s [LinkTier] transitioned.
     */
    fun recordRttSample(sampleMs: Long, queuedFrames: Int = 0): Boolean {
        val clamped = sampleMs.coerceIn(1L, 15_000L).toDouble()
        if (!hasSample) {
            srtt = clamped
            rttVar = clamped * 0.25
            hasSample = true
        } else {
            val err = abs(srtt - clamped)
            val alpha = if (clamped < srtt) 0.38 else 0.25
            rttVar = (1.0 - alpha) * rttVar + alpha * err
            srtt = (1.0 - alpha) * srtt + alpha * clamped
        }
        return evaluateTier(queuedFrames)
    }

    /** Immediately re-evaluate tier when outbound backlog spikes or drains between RTT samples. */
    fun updateBacklog(queuedFrames: Int): Boolean = evaluateTier(queuedFrames)

    private fun evaluateTier(queuedFrames: Int): Boolean {
        val effectiveRtt = srtt + rttVar * 0.5
        val rawTarget = when {
            effectiveRtt > 260.0 || queuedFrames >= 12 -> LinkTier.SURVIVAL
            effectiveRtt > 90.0 || queuedFrames >= 5 -> LinkTier.CONSTRAINED
            effectiveRtt > 25.0 || !isLan || queuedFrames >= 2 -> LinkTier.GOOD
            else -> LinkTier.TURBO
        }

        val prev = currentTier
        if (rawTarget.level > currentTier.level) {
            upgradeStreak = 0
            degradeStreak++
            // Immediate drop on severe congestion/spike (> 450ms or >= 12 queued), else 2 samples
            if (degradeStreak >= 2 || effectiveRtt > 450.0 || queuedFrames >= 12) {
                currentTier = rawTarget
                degradeStreak = 0
            }
        } else if (rawTarget.level < currentTier.level) {
            degradeStreak = 0
            // Step up one tier at a time: check hysteresis against the immediate next better tier
            val nextBetter = LinkTier.fromLevel(currentTier.level - 1)
            val passesUpgradeHysteresis = when (nextBetter) {
                LinkTier.TURBO -> isLan && effectiveRtt <= 21.0 && queuedFrames == 0
                LinkTier.GOOD -> effectiveRtt <= 75.0 && queuedFrames <= 1
                LinkTier.CONSTRAINED -> effectiveRtt <= 215.0 && queuedFrames <= 3
                LinkTier.SURVIVAL -> true
            }
            if (passesUpgradeHysteresis) {
                upgradeStreak++
                if (upgradeStreak >= 3) {
                    currentTier = nextBetter
                    upgradeStreak = 0
                }
            } else {
                upgradeStreak = 0
            }
        } else {
            degradeStreak = 0
            upgradeStreak = 0
        }

        snapshot = LinkQualitySnapshot(
            tier = currentTier,
            rttMs = max(1, srtt.roundToInt()),
            jitterMs = max(0, rttVar.roundToInt()),
            isLan = isLan,
            queuedFrames = queuedFrames,
        )
        return currentTier != prev
    }

    companion object {
        /**
         * True for RFC1918 LAN IPv4 addresses (`192.168.*`, `10.*`, `172.16-31.*`) and loopback.
         * False for Tailscale CGNAT (`100.64..127.*`), `.ts.net` MagicDNS, or WAN tunnel domains.
         */
        fun isDirectLanEndpoint(endpoint: String): Boolean {
            val host = endpoint
                .substringAfter("://", endpoint)
                .substringBefore('/')
                .substringBeforeLast(':', missingDelimiterValue = endpoint)
                .trim('[', ']')
                .lowercase()
            if (host == "127.0.0.1" || host == "localhost" || host == "::1") return true
            if (host.startsWith("192.168.") || host.startsWith("10.")) return true
            if (host.startsWith("172.")) {
                val second = host.removePrefix("172.").substringBefore('.').toIntOrNull()
                if (second != null && second in 16..31) return true
            }
            return false
        }
    }
}

/**
 * Losslessly merges multiple queued `CanvasPatchBody` operations for the same board into a single
 * compact patch (used both by 250ms/800ms weak-link batching and offline `CanvasPatchOutbox` replay).
 */
object CanvasPatchCoalescer {
    fun merge(patches: List<CanvasPatchBody>, mergedOpId: String? = null): CanvasPatchBody? {
        if (patches.isEmpty()) return null
        if (patches.size == 1) {
            return if (mergedOpId != null) patches[0].copy(opId = mergedOpId) else patches[0]
        }

        var title: String? = null
        var subtitle: String? = null
        var pinned: Boolean? = null
        var background: CanvasBoardBg? = null
        var hideGradingLayer: Boolean? = null
        var expandedNodeId: String? = null
        var focus: Boolean? = null

        val upsertedNodes = LinkedHashMap<String, CanvasNodeWire>()
        val removedNodeIds = LinkedHashSet<String>()

        val upsertedEdges = LinkedHashMap<String, CanvasEdgeWire>()
        val removedEdgeIds = LinkedHashSet<String>()

        var replacedStrokes: MutableList<CanvasStroke>? = null
        var clearAuthorStrokes: String? = null
        val upsertedStrokes = LinkedHashMap<String, CanvasStroke>()
        val removedStrokeIds = LinkedHashSet<String>()

        val upsertedPages = LinkedHashMap<String, CanvasPageFrame>()
        val removedPageIds = LinkedHashSet<String>()

        for (p in patches) {
            if (p.title != null) title = p.title
            if (p.subtitle != null) subtitle = p.subtitle
            if (p.pinned != null) pinned = p.pinned
            if (p.background != null) background = CanvasBoardBg(
                pattern = p.background.pattern ?: background?.pattern,
                tone = p.background.tone ?: background?.tone,
            )
            if (p.hideGradingLayer != null) hideGradingLayer = p.hideGradingLayer
            if (p.expandedNodeId != null) expandedNodeId = p.expandedNodeId
            if (p.focus != null) focus = p.focus

            // Both reducers remove before upsert. Retain the removal on reinsert:
            // it resets paint order and drops incident edges even when the ID survives.
            if (!p.removeNodeIds.isNullOrEmpty()) {
                val ids = p.removeNodeIds.toSet()
                upsertedNodes.keys.removeAll(ids)
                removedNodeIds.addAll(ids)
                upsertedEdges.values.removeAll { edge ->
                    if (edge.from !in ids && edge.to !in ids) false else {
                        removedEdgeIds.add(edge.id)
                        true
                    }
                }
            }
            p.upsertNodes?.forEach { upsertedNodes[it.id] = it }

            p.removeEdgeIds?.forEach { id ->
                upsertedEdges.remove(id)
                removedEdgeIds.add(id)
            }
            p.upsertEdges?.forEach { upsertedEdges[it.id] = it }

            if (p.replaceStrokes != null) {
                replacedStrokes = p.replaceStrokes.toMutableList()
                clearAuthorStrokes = null
                upsertedStrokes.clear()
                removedStrokeIds.clear()
            } else {
                val rep = replacedStrokes
                when (p.clearAuthorStrokes) {
                    "all" -> {
                        if (rep != null) {
                            rep.clear()
                        } else {
                            clearAuthorStrokes = "all"
                            upsertedStrokes.clear()
                            removedStrokeIds.clear()
                        }
                    }
                    "ai" -> {
                        if (rep != null) {
                            rep.removeAll { it.author == "ai" || it.layer == "grading" }
                        } else {
                            if (clearAuthorStrokes != "all") {
                                clearAuthorStrokes = if (clearAuthorStrokes == "user") "all" else "ai"
                            }
                            upsertedStrokes.entries.removeAll { it.value.author == "ai" || it.value.layer == "grading" }
                        }
                    }
                    "user" -> {
                        if (rep != null) {
                            rep.removeAll { it.author != "ai" && it.layer != "grading" }
                        } else {
                            if (clearAuthorStrokes != "all") {
                                clearAuthorStrokes = if (clearAuthorStrokes == "ai") "all" else "user"
                            }
                            upsertedStrokes.entries.removeAll { it.value.author != "ai" && it.value.layer != "grading" }
                        }
                    }
                }

                p.removeStrokeIds?.forEach { id ->
                    if (rep != null) {
                        rep.removeAll { it.id == id }
                    } else {
                        upsertedStrokes.remove(id)
                        removedStrokeIds.add(id)
                    }
                }
                p.upsertStrokes?.forEach { s ->
                    if (rep != null) {
                        val idx = rep.indexOfFirst { it.id == s.id }
                        if (idx >= 0) rep[idx] = s else rep.add(s)
                    } else {
                        upsertedStrokes[s.id] = s
                    }
                }
            }

            p.removePageIds?.forEach { id ->
                upsertedPages.remove(id)
                removedPageIds.add(id)
            }
            p.upsertPages?.forEach { upsertedPages[it.id] = it }
        }

        return CanvasPatchBody(
            opId = mergedOpId ?: patches.last().opId,
            actor = patches.last().actor ?: "mobile",
            title = title,
            subtitle = subtitle,
            pinned = pinned,
            upsertNodes = upsertedNodes.values.toList().takeIf { it.isNotEmpty() },
            removeNodeIds = removedNodeIds.toList().takeIf { it.isNotEmpty() },
            upsertEdges = upsertedEdges.values.toList().takeIf { it.isNotEmpty() },
            removeEdgeIds = removedEdgeIds.toList().takeIf { it.isNotEmpty() },
            upsertStrokes = if (replacedStrokes == null) upsertedStrokes.values.toList().takeIf { it.isNotEmpty() } else null,
            removeStrokeIds = if (replacedStrokes == null) removedStrokeIds.toList().takeIf { it.isNotEmpty() } else null,
            clearAuthorStrokes = if (replacedStrokes == null) clearAuthorStrokes else null,
            replaceStrokes = replacedStrokes,
            upsertPages = upsertedPages.values.toList().takeIf { it.isNotEmpty() },
            removePageIds = removedPageIds.toList().takeIf { it.isNotEmpty() },
            background = background,
            hideGradingLayer = hideGradingLayer,
            expandedNodeId = expandedNodeId,
            focus = focus,
        )
    }
}
