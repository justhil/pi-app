package dev.pi.remote.app.data

import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicLong

/** The same clipboard path can exist on two computers. Keys never contain a raw path or device id. */
internal class AttachmentCache(
    private val root: File,
    private val active: () -> String?,
    private val limit: Long = 200L * 1024 * 1024,
) {
    private val generation = AtomicLong()
    private val lanes = Array(32) { Mutex() }

    fun epoch() = generation.get()
    fun valid(host: String, epoch: Long) = epoch == generation.get() && host == active()

    private fun hash(s: String) = MessageDigest.getInstance("SHA-256").digest(s.toByteArray()).toHexString()
    private fun prefix(host: String) = hash(host) + "-"
    fun key(host: String, path: String): String {
        val ext = path.substringAfterLast('.', "").lowercase().takeIf { it in imageExtensions }
        return prefix(host) + hash(path) + (ext?.let { ".$it" } ?: "")
    }

    /** Call on IO. Only serialize duplicate downloads and occasional stripe collisions. */
    suspend fun file(host: String, path: String, fetch: suspend () -> ByteArray?): File? {
        val epoch = epoch()
        if (!valid(host, epoch)) return null
        val name = key(host, path)
        return lanes[name.hashCode() and (lanes.size - 1)].withLock {
            if (!valid(host, epoch)) return@withLock null
            val hit = File(root, name)
            if (hit.length() in 1..limit) {
                hit.setLastModified(System.currentTimeMillis())
                return@withLock hit
            }
            val bytes = fetch() ?: return@withLock null
            put(host, path, bytes, epoch)
        }
    }

    // Publish in one rename. Forget / clear also invalidate downloads already in flight.
    @Synchronized
    fun put(host: String, path: String, bytes: ByteArray, epoch: Long = epoch()): File? {
        if (!valid(host, epoch) || bytes.isEmpty() || bytes.size > limit) return null
        return runCatching {
            root.mkdirs()
            val dest = File(root, key(host, path))
            val temp = File.createTempFile(".part-", null, root)
            try {
                temp.writeBytes(bytes)
                if (!valid(host, epoch) || !temp.renameTo(dest)) return null
            } finally {
                temp.delete()
            }
            val files = root.listFiles().orEmpty().filter { it.isFile }.sortedBy { it.lastModified() }
            var size = files.sumOf { it.length() }
            for (old in files) {
                if (size <= limit) break
                if (old == dest) continue
                val length = old.length()
                if (old.delete()) size -= length
            }
            dest
        }.getOrNull()
    }

    @Synchronized
    fun clear(host: String?) {
        generation.incrementAndGet()
        val prefix = host?.let(::prefix)
        // Legacy, unscoped SHA-1 entries cannot be attributed to any one computer.
        root.listFiles()?.forEach {
            if (prefix == null || it.name.startsWith(prefix) || it.name.length == 40 || it.name.startsWith(".part-")) {
                it.delete()
            }
        }
    }

    private companion object {
        val imageExtensions = setOf("png", "jpg", "jpeg", "webp", "gif", "bmp", "heic", "heif", "avif")
    }
}
