package dev.pi.remote.app.data

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import dev.pi.remote.crypto.KeyPair
import dev.pi.remote.protocol.CanvasBoardBg
import dev.pi.remote.protocol.CanvasBoardSnapshot
import dev.pi.remote.protocol.CanvasPatchBody
import dev.pi.remote.protocol.CapabilityRow
import dev.pi.remote.protocol.ModelListResult
import dev.pi.remote.protocol.ProjectInfo
import dev.pi.remote.protocol.PurgeSend
import dev.pi.remote.protocol.PurgeStateResult
import dev.pi.remote.protocol.RemoteJson
import dev.pi.remote.protocol.SessionState
import dev.pi.remote.protocol.SessionSummary
import dev.pi.remote.protocol.Turn
import dev.pi.remote.protocol.UsageSummaryResult
import dev.pi.remote.sync.SessionTimeline
import java.io.File
import java.security.KeyStore
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicLong
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer

/** Seals the device's X25519 private key at rest. */
interface KeyWrapper {
    fun wrap(plain: ByteArray): ByteArray
    fun unwrap(sealed: ByteArray): ByteArray
}

/** AES-256-GCM key that never leaves the Android Keystore. */
class KeystoreKeyWrapper(private val alias: String = "pi-remote-identity") : KeyWrapper {
    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getEntry(alias, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return gen.generateKey()
    }

    override fun wrap(plain: ByteArray): ByteArray {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, key())
        return c.iv + c.doFinal(plain)
    }

    override fun unwrap(sealed: ByteArray): ByteArray {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, sealed.copyOfRange(0, 12)))
        return c.doFinal(sealed.copyOfRange(12, sealed.size))
    }
}

/** One static identity per install; hosts recognise the phone by its public key. */
class KeyVault(private val dir: File, private val wrapper: KeyWrapper) {
    private val file get() = File(dir, "identity.bin")
    @Volatile private var cached: KeyPair? = null

    @Synchronized
    fun identity(): KeyPair {
        cached?.let { return it }
        val kp = runCatching { KeyPair.fromPrivate(wrapper.unwrap(file.readBytes())) }.getOrNull() ?: KeyPair.generate().also {
            dir.mkdirs()
            file.writeBytes(wrapper.wrap(it.priv))
        }
        cached = kp
        return kp
    }
}

@Serializable
data class SavedHost(
    val hostId: String,
    val hostName: String,
    val hostPub: String,
    val endpoints: List<String>,
    val deviceId: String,
    val role: String,
    val lastConnectedAt: Long = 0,
    /** Addresses the user typed in (overlay VPN, other networks); always tried, never pruned. */
    val manualEndpoints: List<String> = emptyList(),
) {
    /** Everything to probe: what worked and what the host announced, then the user's own addresses. */
    val allEndpoints: List<String> get() = (endpoints + manualEndpoints).distinct()
}

@Serializable
private data class HostFile(val hosts: List<SavedHost> = emptyList(), val activeHostId: String? = null)

class HostStore(private val dir: File) {
    private val file get() = File(dir, "hosts.json")
    private var data: HostFile = runCatching { RemoteJson.decodeFromString(HostFile.serializer(), file.readText()) }.getOrDefault(HostFile())

    val hosts: List<SavedHost> get() = data.hosts
    val activeHostId: String? get() = data.activeHostId

    @Synchronized
    fun upsert(host: SavedHost, makeActive: Boolean = true) {
        data = data.copy(hosts = listOf(host) + data.hosts.filter { it.hostId != host.hostId }, activeHostId = if (makeActive) host.hostId else data.activeHostId)
        save()
    }

    /** Replace a saved host in place (keeps list order and the active host). */
    @Synchronized
    fun update(host: SavedHost) {
        data = data.copy(hosts = data.hosts.map { if (it.hostId == host.hostId) host else it })
        save()
    }

    @Synchronized
    fun setActive(hostId: String?) {
        data = data.copy(activeHostId = hostId)
        save()
    }

    @Synchronized
    fun remove(hostId: String) {
        data = data.copy(hosts = data.hosts.filter { it.hostId != hostId }, activeHostId = data.activeHostId.takeIf { it != hostId })
        save()
    }

    private fun save() {
        dir.mkdirs()
        val tmp = File(dir, "hosts.json.tmp")
        tmp.writeText(RemoteJson.encodeToString(HostFile.serializer(), data))
        tmp.renameTo(file)
    }
}

@Serializable
data class CachedTimeline(
    val sessionKey: String,
    val title: String,
    val epoch: String,
    val seq: Long,
    val turns: List<Turn>,
    val hasOlder: Boolean,
    val state: SessionState,
) {
    fun toTimeline() = SessionTimeline(sessionKey, title, epoch, seq, turns, hasOlder, state)

    companion object {
        const val KEEP_TURNS = 50
        fun of(t: SessionTimeline) = CachedTimeline(t.sessionKey, t.title, t.epoch, t.seq, t.turns.takeLast(KEEP_TURNS), t.hasOlder || t.turns.size > KEEP_TURNS, t.state)
    }
}

/** A desktop reference is durable across process death. Transient Uri permissions and
 * decoded bitmaps are deliberately never serialized. */
@Serializable
data class DraftFile(val id: String, val name: String, val image: Boolean, val path: String)

@Serializable
enum class DeliveryIssue { REJECTED, UNCERTAIN, CANVAS_CHANGED }

@Serializable
data class OutboxEntry(
    val id: String,
    val sessionKey: String,
    val text: String,
    val mode: String,
    val agentPurge: PurgeSend? = null,
    val createdAt: Long,
    val issue: DeliveryIssue? = null,
    val attemptedEpoch: String? = null,
    val files: List<DraftFile> = emptyList(),
    val canvasBoardId: String? = null,
)

@Serializable
internal data class CanvasReading(
    val boardId: String, val x: Double, val y: Double, val zoom: Float,
    val item: String? = null, val overview: Boolean = false,
    val title: String = "", val version: Int? = null, val openedAt: Long = 0L,
    val pages: Int = 0, val cards: Int = 0, val strokes: Int = 0,
)

@Serializable
data class CanvasOutboxEntry(
    val id: String,
    val sessionKey: String,
    val boardId: String,
    val patch: CanvasPatchBody,
    val createdAt: Long,
    /** Non-null when this board was created locally while offline/connecting and must be created on host first. */
    val createTitle: String? = null,
    val createBackground: CanvasBoardBg? = null,
    /** Local only. Preserve input order before dispatching simplification to the sender. */
    val simplifyScale: Double? = null,
    /** Rejected edits are kept locally until the author saves a copy or discards them. */
    val needsRecovery: Boolean = false,
)

@Serializable
data class HostMetaCache(
    val projects: List<ProjectInfo> = emptyList(),
    val allowAllProjects: Boolean = false,
    val cacheWarming: String? = null,
    val models: ModelListResult? = null,
    val purge: PurgeStateResult? = null,
    val usage30d: UsageSummaryResult? = null,
    val capabilitiesBySession: Map<String, List<CapabilityRow>> = emptyMap(),
    val unreadSessions: Set<String> = emptySet(),
    val drafts: Map<String, String> = emptyMap(),
    val attachmentDrafts: Map<String, List<DraftFile>> = emptyMap(),
    val outbox: List<OutboxEntry> = emptyList(),
    val canvasOutbox: List<CanvasOutboxEntry> = emptyList(),
    val updatedAt: Long = 0,
)

internal fun HostMetaCache.pendingSessions() = buildSet {
    addAll(drafts.filterValues { it.isNotBlank() }.keys)
    addAll(attachmentDrafts.filterValues { it.isNotEmpty() }.keys)
    outbox.mapTo(this) { it.sessionKey }
    canvasOutbox.mapTo(this) { it.sessionKey }
}

/**
 * Persistent local cache under filesDir/remote-cache: hydrates inbox, projects, composer drafts,
 * unread markers and recent session timelines on frame 0 before the encrypted link comes up.
 */
class TimelineCache(private val root: File) {
    private val tmpSeq = AtomicLong()
    private val metaLock = Any()
    private val conversationLock = Any()
    private val inboxWrites = java.util.concurrent.ConcurrentHashMap<String, List<SessionSummary>>()

    // A host switch can beat a debounced write. Keep the immutable snapshot under the
    // originating host so readers never hydrate a stale draft or another PC's outbox.
    private class PendingWork(
        val drafts: Map<String, String>,
        val outbox: List<OutboxEntry>,
        val canvas: List<CanvasOutboxEntry>,
        val files: Map<String, List<DraftFile>>,
    )

    private val staged = java.util.concurrent.ConcurrentHashMap<String, PendingWork>()

    fun stagePendingWork(
        hostId: String, drafts: Map<String, String>, outbox: List<OutboxEntry>, canvas: List<CanvasOutboxEntry>,
        files: Map<String, List<DraftFile>> = emptyMap(),
    ) {
        staged[hostId] = PendingWork(drafts, outbox, canvas, files)
    }

    fun flushPendingWork(hostId: String) = synchronized(metaLock) {
        val work = staged[hostId] ?: return@synchronized
        updateMeta(hostId) { it }
        staged.remove(hostId, work)
        Unit
    }

    private fun hostDir(hostId: String) = File(root, hostId.replace(Regex("[^A-Za-z0-9_-]"), "_"))
    private fun name(key: String): String = MessageDigest.getInstance("SHA-256").digest(key.encodeToByteArray()).joinToString("") { "%02x".format(it) }.take(32)

    fun loadInbox(hostId: String): List<SessionSummary> = inboxWrites[hostId] ?: runCatching {
        RemoteJson.decodeFromString(ListSerializer(SessionSummary.serializer()), File(hostDir(hostId), "inbox.json").readText())
    }.getOrDefault(emptyList())

    /** A disk writer may be slower than the next sessions.update. Never write an older
     * snapshot after a newer one or recreate a forgotten computer's cache. */
    fun stageInbox(hostId: String, rows: List<SessionSummary>) {
        inboxWrites[hostId] = rows
    }

    fun flushInbox(hostId: String) = synchronized(conversationLock) {
        val rows = inboxWrites[hostId] ?: return@synchronized
        write(File(hostDir(hostId), "inbox.json"), RemoteJson.encodeToString(ListSerializer(SessionSummary.serializer()), rows))
        inboxWrites.remove(hostId, rows)
        Unit
    }

    fun loadMeta(hostId: String): HostMetaCache = synchronized(metaLock) {
        runCatching { RemoteJson.decodeFromString(HostMetaCache.serializer(), File(hostDir(hostId), "meta.json").readText()) }.getOrDefault(HostMetaCache()).let { meta ->
            val work = staged[hostId] ?: return@synchronized meta
            meta.copy(drafts = work.drafts, outbox = work.outbox, canvasOutbox = work.canvas, attachmentDrafts = work.files)
        }
    }

    fun updateMeta(hostId: String, transform: (HostMetaCache) -> HostMetaCache): HostMetaCache = synchronized(metaLock) {
        val next = transform(loadMeta(hostId)).copy(updatedAt = System.currentTimeMillis())
        write(File(hostDir(hostId), "meta.json"), RemoteJson.encodeToString(HostMetaCache.serializer(), next))
        next
    }

    fun loadTimeline(hostId: String, key: String): SessionTimeline? =
        runCatching {
            val file = File(hostDir(hostId), "turns/${name(key)}.json")
            if (!file.exists()) return null
            RemoteJson.decodeFromString(CachedTimeline.serializer(), file.readText()).toTimeline()
        }.getOrNull()

    fun saveTimeline(hostId: String, t: SessionTimeline, current: () -> Boolean = { true }) = synchronized(conversationLock) {
        if (!current()) return@synchronized
        val turnsDir = File(hostDir(hostId), "turns")
        write(File(turnsDir, "${name(t.sessionKey)}.json"), RemoteJson.encodeToString(CachedTimeline.serializer(), CachedTimeline.of(t)))
        pruneTimelines(turnsDir)
    }

    fun removeTimeline(hostId: String, key: String) = synchronized(conversationLock) {
        runCatching { File(hostDir(hostId), "turns/${name(key)}.json").delete() }
    }

    // ── Local-First Per-Session Canvas Board Cache (In-Memory Hot Map + Persistent Disk) ──

    private val canvasMemCache = java.util.concurrent.ConcurrentHashMap<String, List<CanvasBoardSnapshot>>()
    private val readings = java.util.concurrent.ConcurrentHashMap<String, CanvasReading>()

    private fun canvasMemKey(hostId: String, sessionKey: String): String = "$hostId|${name(sessionKey)}"

    private fun canvasSessionDir(hostId: String, sessionKey: String): File =
        File(hostDir(hostId), "canvas/${name(sessionKey)}")

    private val boardDiskLock = Any()
    private val boardMemoryLock = Any()

    private fun legacyName(boardId: String): String =
        boardId.replace(Regex("[^A-Za-z0-9_-]"), "_").take(80).ifEmpty { "board" } + ".json"

    private fun readBoard(file: File) =
        runCatching { RemoteJson.decodeFromString(CanvasBoardSnapshot.serializer(), file.readText()) }.getOrNull()

    private fun removeLegacy(dir: File, id: String) {
        val legacy = File(dir, legacyName(id))
        // Different identifiers can have the same old sanitized name.
        if (legacy.exists() && readBoard(legacy)?.id == id) legacy.delete()
    }

    fun peekCanvasBoardsMemory(hostId: String, sessionKey: String): List<CanvasBoardSnapshot> =
        canvasMemCache[canvasMemKey(hostId, sessionKey)].orEmpty()

    fun loadCanvasBoards(hostId: String, sessionKey: String): List<CanvasBoardSnapshot> = synchronized(boardDiskLock) {
        val dir = canvasSessionDir(hostId, sessionKey)
        val files = dir.listFiles { f -> f.isFile && f.name.endsWith(".json") }.orEmpty()
        val loaded = files.sortedByDescending { it.name.startsWith("v2.") }.mapNotNull(::readBoard)
        val key = canvasMemKey(hostId, sessionKey)
        synchronized(boardMemoryLock) {
            // A stroke may have been committed while decoding a large page in the background.
            (canvasMemCache[key].orEmpty() + loaded).distinctBy { it.id }.sortedByDescending { it.updatedAt }
                .also { canvasMemCache[key] = it }
        }
    }

    fun updateCanvasBoardMemoryOnly(hostId: String, sessionKey: String, board: CanvasBoardSnapshot) {
        val key = canvasMemKey(hostId, sessionKey)
        synchronized(boardMemoryLock) {
            val prev = canvasMemCache[key].orEmpty()
            canvasMemCache[key] = (listOf(board) + prev.filterNot { it.id == board.id }).sortedByDescending { it.updatedAt }
        }
    }

    /** Only a snapshot still owned by the hot cache may commit to disk. */
    fun persistCanvasBoard(hostId: String, sessionKey: String, board: CanvasBoardSnapshot) = synchronized(boardDiskLock) {
        if (peekCanvasBoardsMemory(hostId, sessionKey).none { it === board }) return@synchronized
        val dir = canvasSessionDir(hostId, sessionKey)
        write(File(dir, "v2.${name(board.id)}.json"), RemoteJson.encodeToString(CanvasBoardSnapshot.serializer(), board))
        removeLegacy(dir, board.id)
    }

    fun removeCanvasBoard(
        hostId: String, sessionKey: String, boardId: String,
        expected: CanvasBoardSnapshot? = peekCanvasBoardsMemory(hostId, sessionKey).firstOrNull { it.id == boardId },
    ) = synchronized(boardDiskLock) disk@{
        val key = canvasMemKey(hostId, sessionKey)
        synchronized(boardMemoryLock) {
            // A pending prune must not delete a restored or reopened revision of the same board.
            if (canvasMemCache[key]?.firstOrNull { it.id == boardId } !== expected) return@disk
            canvasMemCache[key] = canvasMemCache[key].orEmpty().filterNot { it.id == boardId }
        }
        val dir = canvasSessionDir(hostId, sessionKey)
        File(dir, "v2.${name(boardId)}.json").delete()
        if (loadReading(hostId, sessionKey)?.boardId == boardId) {
            readings.remove(key)
            File(dir, "reading").delete()
        }
        removeLegacy(dir, boardId)
    }

    internal fun peekReading(host: String, session: String): CanvasReading? = readings[canvasMemKey(host, session)]

    internal fun loadReading(host: String, session: String): CanvasReading? = synchronized(boardDiskLock) {
        val key = canvasMemKey(host, session)
        readings[key] ?: runCatching {
            val file = File(canvasSessionDir(host, session), "reading")
            val saved = RemoteJson.decodeFromString(CanvasReading.serializer(), file.readText())
            readings.putIfAbsent(key, saved) ?: saved
        }.getOrNull()
    }

    /** Read only small per-session bookmarks, never full board JSON, PDF pages or stroke
     * arrays. The caller supplies the session keys visible on this computer. */
    internal fun recentReadings(host: String, allowed: Set<String>): Map<String, CanvasReading> {
        val names = File(hostDir(host), "canvas").list()?.toHashSet().orEmpty()
        val warm = readings.keys.filter { it.startsWith("$host|") }.mapTo(mutableSetOf()) { it.substringAfter('|') }
        if (names.isEmpty() && warm.isEmpty()) return emptyMap()
        return buildMap {
            for (session in allowed) {
                val directory = name(session)
                if (directory !in names && directory !in warm) continue
                val reading = loadReading(host, session) ?: continue
                if (reading.boardId.isNotBlank()) put(session, reading)
            }
        }
    }

    internal fun stageReading(host: String, session: String, reading: CanvasReading): Boolean =
        readings.put(canvasMemKey(host, session), reading) != reading

    internal fun persistReading(host: String, session: String, reading: CanvasReading) = synchronized(boardDiskLock) {
        if (peekReading(host, session) != reading) return@synchronized
        write(File(canvasSessionDir(host, session), "reading"), RemoteJson.encodeToString(CanvasReading.serializer(), reading))
    }

    private fun canvasAsset(hostId: String, sessionKey: String, path: String): File =
        File(canvasSessionDir(hostId, sessionKey), "media/${name(path)}")

    fun readCanvasAsset(hostId: String, sessionKey: String, path: String): ByteArray? = synchronized(boardDiskLock) {
        val file = canvasAsset(hostId, sessionKey, path)
        if (!file.isFile || file.length() !in 1L..MAX_ASSET_BYTES) return@synchronized null
        runCatching {
            file.setLastModified(System.currentTimeMillis())
            file.readBytes()
        }.getOrNull()
    }

    /** A bounded cache of the same compressed bytes already shared with this session. */
    fun writeCanvasAsset(hostId: String, sessionKey: String, path: String, bytes: ByteArray) = synchronized(boardDiskLock) {
        if (bytes.isEmpty() || bytes.size > MAX_ASSET_BYTES) return@synchronized
        val file = canvasAsset(hostId, sessionKey, path)
        file.parentFile?.mkdirs()
        val tmp = File("${file.path}.${tmpSeq.incrementAndGet()}.tmp")
        try {
            tmp.writeBytes(bytes)
            java.nio.file.Files.move(tmp.toPath(), file.toPath(), java.nio.file.StandardCopyOption.REPLACE_EXISTING)
        } finally {
            tmp.delete()
        }
        val assets = File(hostDir(hostId), "canvas").walkTopDown()
            .filter { it.isFile && it.parentFile?.name == "media" }.toList()
        var size = assets.sumOf { it.length() }
        if (size > MAX_MEDIA_CACHE) {
            for (old in assets.sortedBy { it.lastModified() }) {
                if (size <= MAX_MEDIA_CACHE) break
                val len = old.length()
                if (old.delete()) size -= len
            }
        }
    }

    private fun clearSyncedBoards(dir: File, pending: List<CanvasOutboxEntry>) = synchronized(boardDiskLock) {
        val keep = pending.mapTo(hashSetOf()) { name(it.sessionKey) }
        // Keep the source pages needed to restore pending edits even when the PC is offline.
        synchronized(boardMemoryLock) {
            fun discard(key: String) = hostDir(key.substringBefore('|')) == dir && key.substringAfter('|') !in keep
            canvasMemCache.keys.removeAll(::discard)
            readings.keys.removeAll(::discard)
        }
        File(dir, "canvas").listFiles()?.filter { it.name !in keep }?.forEach { it.deleteRecursively() }
    }

    private fun pruneTimelines(turnsDir: File) {
        val files = turnsDir.listFiles { f -> f.isFile && f.name.endsWith(".json") } ?: return
        if (files.size <= MAX_CACHED_TIMELINES) return
        files.sortedByDescending { it.lastModified() }.drop(MAX_CACHED_TIMELINES).forEach { runCatching { it.delete() } }
    }

    fun clearHost(hostId: String) {
        synchronized(metaLock) {
            staged.remove(hostId)
            clearSyncedBoards(hostDir(hostId), emptyList())
            synchronized(conversationLock) {
                inboxWrites.remove(hostId)
                hostDir(hostId).deleteRecursively()
            }
        }
    }

    /** Wipe cached timelines and metadata previews while preserving unsent composer drafts. */
    fun clearCachedContent() {
        synchronized(metaLock) {
            val hostDirs = root.listFiles { f -> f.isDirectory } ?: return
            for (dir in hostDirs) {
                synchronized(conversationLock) {
                    inboxWrites.keys.removeAll { hostDir(it) == dir }
                    File(dir, "turns").deleteRecursively()
                    File(dir, "inbox.json").delete()
                }
                val metaFile = File(dir, "meta.json")
                val stagedHost = staged.keys.firstOrNull { hostDir(it) == dir }
                val kept = if (stagedHost != null) loadMeta(stagedHost) else
                    runCatching { RemoteJson.decodeFromString(HostMetaCache.serializer(), metaFile.readText()) }.getOrNull()
                // Don't destroy the only copy of unreadable work during a cache clean.
                if (metaFile.exists() && kept == null) continue
                clearSyncedBoards(dir, kept?.canvasOutbox.orEmpty())
                if (kept != null && (kept.drafts.isNotEmpty() || kept.unreadSessions.isNotEmpty() ||
                    kept.outbox.isNotEmpty() || kept.canvasOutbox.isNotEmpty() || kept.attachmentDrafts.isNotEmpty())) {
                    val slim = HostMetaCache(
                        drafts = kept.drafts,
                        attachmentDrafts = kept.attachmentDrafts,
                        unreadSessions = kept.unreadSessions,
                        outbox = kept.outbox,
                        canvasOutbox = kept.canvasOutbox,
                        updatedAt = System.currentTimeMillis(),
                    )
                    write(metaFile, RemoteJson.encodeToString(HostMetaCache.serializer(), slim))
                } else {
                    metaFile.delete()
                }
            }
        }
    }

    fun totalBytes(): Long = dirBytes(root)

    private fun write(file: File, text: String) {
        file.parentFile?.mkdirs()
        val tmp = File("${file.path}.${tmpSeq.incrementAndGet()}.tmp")
        try {
            tmp.writeText(text)
            if (!tmp.renameTo(file)) {
                java.nio.file.Files.move(tmp.toPath(), file.toPath(), java.nio.file.StandardCopyOption.REPLACE_EXISTING)
            }
        } finally {
            tmp.delete()
        }
    }

    companion object {
        const val MAX_CACHED_TIMELINES = 40
        private const val MAX_ASSET_BYTES = 32L * 1024 * 1024
        private const val MAX_MEDIA_CACHE = 128L * 1024 * 1024

        fun dirBytes(dir: File): Long {
            if (!dir.exists()) return 0L
            return dir.walkTopDown().filter { it.isFile }.sumOf { it.length() }
        }
    }
}
