package dev.pi.remote.app.data

import android.content.ClipData
import android.content.Context
import android.content.Intent
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.util.UUID

internal object MessageExport {
    // Stay well below parcel limits, including the chooser's own copy and preview.
    const val INLINE_CHARS = 48 * 1024
    private const val KEEP_MS = 24L * 60 * 60 * 1000
    private const val MAX_TOTAL = 48L * 1024 * 1024

    fun asFile(text: String) = text.length > INLINE_CHARS

    @Synchronized
    internal fun save(dir: File, text: String, now: Long): File {
        dir.mkdirs()
        val existing = dir.listFiles().orEmpty().filter { it.isFile && it.name.startsWith("Pi-") }
        val bytes = text.toByteArray()
        require(bytes.size <= MAX_TOTAL)
        var remaining = existing.sumOf { it.length() } + bytes.size
        for (f in existing.sortedBy { it.lastModified() }) {
            if (now - f.lastModified() <= KEEP_MS && remaining <= MAX_TOTAL) break
            val length = f.length()
            if (f.delete()) remaining -= length
        }
        check(remaining <= MAX_TOTAL)
        val out = File(dir, "Pi-${UUID.randomUUID().toString().take(8)}.txt")
        check(out.createNewFile())
        return try {
            out.writeBytes(bytes)
            out
        } catch (failure: Exception) {
            out.delete()
            throw failure
        }
    }

    /** No URI from the remote host is ever forwarded. Only grant access to this local text. */
    suspend fun share(context: Context, text: String): Boolean {
        if (text.isBlank()) return false
        return try {
            val send = Intent(Intent.ACTION_SEND).setType("text/plain")
            if (asFile(text)) {
                val uri = withContext(Dispatchers.IO) {
                    val file = save(File(context.cacheDir, "exports"), text, System.currentTimeMillis())
                    FileProvider.getUriForFile(context, "${context.packageName}.files", file)
                }
                send.putExtra(Intent.EXTRA_STREAM, uri)
                send.clipData = ClipData.newRawUri("Pi", uri)
                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            } else send.putExtra(Intent.EXTRA_TEXT, text)
            context.startActivity(Intent.createChooser(send, null))
            true
        } catch (cancelled: kotlinx.coroutines.CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            false
        }
    }
}
