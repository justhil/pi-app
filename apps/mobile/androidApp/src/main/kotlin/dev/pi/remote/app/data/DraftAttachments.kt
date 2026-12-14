package dev.pi.remote.app.data

import android.content.Context
import android.net.Uri
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit

/** Uploads belong to a computer and a chat, not a particular composition or Activity. The small
 * metadata operations share the draft lock so sending a draft and consuming its files is atomic. */
internal class DraftAttachments(
    private val owner: RemoteRepository,
    private val scope: CoroutineScope,
    private val persist: () -> Unit,
) {
    private val slots = Semaphore(2)
    private val uploads = mutableMapOf<String, Job>()
    private val state = MutableStateFlow<Map<String, List<Attachment>>>(emptyMap())
    val files: StateFlow<Map<String, List<Attachment>>> = state

    fun hydrate(saved: Map<String, List<DraftFile>>) = synchronized(owner) {
        uploads.values.forEach { it.cancel() }
        uploads.clear()
        state.value = saved.mapValues { (_, rows) ->
            rows.map { Attachment(it.id, null, it.name, it.image, path = it.path, status = Attachment.Status.Ready) }
        }
    }

    fun stored(): Map<String, List<DraftFile>> = state.value
        .mapValues { (_, rows) -> rows.mapNotNull { it.stored() } }.filterValues { it.isNotEmpty() }

    fun list(key: String) = state.value[key].orEmpty()

    private fun replace(key: String, rows: List<Attachment>) {
        state.value = if (rows.isEmpty()) state.value - key else state.value + (key to rows)
    }

    /** Caller transfers the desktop references to the outbox before persisting. */
    fun consume(key: String) { replace(key, emptyList()) }

    fun restore(key: String, files: List<DraftFile>) = synchronized(owner) {
        if (files.isEmpty()) return@synchronized
        val existing = list(key)
        val paths = existing.mapNotNull { it.path }.toSet()
        val restored = files.filterNot { it.path in paths }
            .map { Attachment(it.id, null, it.name, it.image, status = Attachment.Status.Ready, path = it.path) }
        replace(key, restored + existing)
    }

    fun add(context: Context, key: String, uris: List<Uri>) = synchronized(owner) {
        if (!owner.canWrite || uris.isEmpty()) return@synchronized
        val added = uris.map { Attachment(uri = it, name = it.lastPathSegment?.substringAfterLast('/').orEmpty(), isImage = false) }
        replace(key, list(key) + added)
        for (row in added) start(context.applicationContext, key, row)
    }

    fun retry(context: Context, key: String, id: String) = synchronized(owner) {
        if (!owner.canWrite) return@synchronized
        val row = list(key).firstOrNull { it.id == id && it.status == Attachment.Status.Failed } ?: return@synchronized
        if (row.uri == null) return@synchronized
        val next = row.copy(status = Attachment.Status.Uploading, error = null, tooLarge = false)
        replace(key, list(key).map { if (it.id == id) next else it })
        start(context.applicationContext, key, next)
    }

    fun remove(key: String, id: String) = synchronized(owner) {
        uploads.remove(id)?.cancel()
        replace(key, list(key).filterNot { it.id == id })
        persist()
    }

    private fun start(context: Context, key: String, row: Attachment) {
        val uri = row.uri ?: return
        val host = owner.active.value?.hostId ?: return
        val job = scope.launch(Dispatchers.IO, start = CoroutineStart.LAZY) {
            val self = currentCoroutineContext()[Job]
            fun update(f: (Attachment) -> Attachment) = synchronized(owner) {
                if (uploads[row.id] !== self || owner.active.value?.hostId != host) return@synchronized
                replace(key, list(key).map { if (it.id == row.id) f(it) else it })
            }
            try {
                // Bound decoded pixel buffers and wire payloads across all chats, including multi-select.
                slots.withPermit {
                    val name = AttachmentPrep.displayName(context, uri)
                    val image = AttachmentPrep.mimeOf(context, uri, name).startsWith("image/")
                    update { it.copy(name = name, isImage = image) }
                    val tier = owner.linkQuality.value.tier
                    val prep = AttachmentPrep.prepare(context, uri, tier.imageMaxEdgePx, tier.imageQuality)
                    currentCoroutineContext().ensureActive()
                    update { it.copy(name = prep.name, thumb = prep.thumb) }
                    val path = owner.upload(prep, host).getOrThrow()
                    currentCoroutineContext().ensureActive()
                    synchronized(owner) {
                        update { it.copy(status = Attachment.Status.Ready, path = path, uri = null, thumb = null) }
                        if (uploads[row.id] === self) persist()
                    }
                }
            } catch (cancelled: CancellationException) {
                currentCoroutineContext().ensureActive()
                update { it.copy(status = Attachment.Status.Failed) }
            } catch (error: Exception) {
                update { it.copy(status = Attachment.Status.Failed, tooLarge = error is AttachmentTooLarge) }
            } finally {
                synchronized(owner) { if (uploads[row.id] === self) uploads.remove(row.id) }
            }
        }
        uploads[row.id] = job
        job.start()
    }
}
