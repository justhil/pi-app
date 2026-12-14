package dev.pi.remote.app.data

import dev.pi.remote.protocol.AssetInfo
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/** Different cards in one answer often need the same 5 MiB script. Publish it once,
 * after a complete transfer. A cancelled or partial load must remain retryable. */
internal class DiagramAsset(private val root: File) {
    private val lock = Mutex()
    private var verified: Pair<String, Long>? = null

    suspend fun resolve(info: AssetInfo, open: () -> InputStream?): File? = withContext(Dispatchers.IO) {
        if (info.name != "mermaid.min.js" || info.size !in 1L..16L * 1024 * 1024 ||
            !Regex("[a-f0-9]{64}").matches(info.sha256)) return@withContext null
        lock.withLock {
            val file = File(root, "${info.sha256}.js")
            try {
                if (file.isFile && file.length() == info.size && (verified == (info.sha256 to file.lastModified()) ||
                        file.inputStream().use { transfer(info, it) })) {
                    verified = info.sha256 to file.lastModified()
                    return@withLock file
                }
                root.mkdirs()
                val pending = File.createTempFile("diagram-", ".part", root)
                try {
                    val valid = open()?.use { input -> pending.outputStream().use { transfer(info, input, it) } }
                    if (valid != true) return@withLock null
                    currentCoroutineContext().ensureActive()
                    if (!pending.renameTo(file)) {
                        Files.move(pending.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING)
                    }
                    verified = info.sha256 to file.lastModified()
                    file
                } finally {
                    pending.delete()
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                null
            }
        }
    }

    private suspend fun transfer(info: AssetInfo, input: InputStream, output: OutputStream? = null): Boolean {
        val digest = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(32 * 1024)
        var size = 0L
        while (true) {
            currentCoroutineContext().ensureActive()
            val count = input.read(buffer)
            if (count == -1) break
            size += count
            if (size > info.size) return false
            digest.update(buffer, 0, count)
            output?.write(buffer, 0, count)
        }
        return size == info.size && digest.digest().joinToString("") { "%02x".format(it) } == info.sha256
    }
}
