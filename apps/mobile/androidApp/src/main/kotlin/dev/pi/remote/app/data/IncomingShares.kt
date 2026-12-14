package dev.pi.remote.app.data

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import androidx.core.content.IntentCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.util.UUID

internal data class SharedFile(val uri: Uri, val name: String, val mime: String, val size: Long) {
    val pdf get() = mime == "application/pdf"
    val picture get() = AttachmentPrep.isStillImage(mime)
}

internal data class SharedContent(
    val text: String = "",
    val files: List<SharedFile> = emptyList(),
    val skipped: Int = 0,
    val id: String = UUID.randomUUID().toString(),
) {
    val empty get() = text.isBlank() && files.isEmpty()
    val boardFile get() = files.singleOrNull()?.takeIf { (it.picture || it.pdf) && text.isBlank() }
    val draftAllowed get() = !empty && files.none { it.size > AttachmentPrep.MAX_BYTES && !it.picture }
}

/** Incoming shares never follow a notification, fork or computer change into an editor automatically.
 * Acknowledgement is by id, so repeated taps cannot consume the next share. */
internal class IncomingShares(private val scope: CoroutineScope) {
    private val gate = Mutex()
    private val queue = MutableStateFlow<List<SharedContent>>(emptyList())
    val waiting: StateFlow<List<SharedContent>> = queue
    private val copying = MutableStateFlow(0)
    val preparing: StateFlow<Int> = copying

    @Synchronized
    fun receive(context: Context, source: Intent) {
        copying.value++
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                gate.withLock {
                    val content = withContext(Dispatchers.IO) {
                        runCatching { ShareIntake.read(context, source) }.getOrElse { SharedContent(skipped = 1) }
                    }
                    add(content)
                }
            } finally {
                synchronized(this@IncomingShares) { copying.value-- }
            }
        }
    }

    @Synchronized
    internal fun add(content: SharedContent) { queue.value = queue.value + content }

    @Synchronized
    fun take(id: String): SharedContent? {
        val item = queue.value.firstOrNull()?.takeIf { it.id == id } ?: return null
        queue.value = queue.value.drop(1)
        return item
    }
}

internal object ShareIntake {
    private const val MIB = 1024L * 1024
    private const val MAX_FILES = 9
    private const val MAX_CACHE = 256 * MIB
    private const val MAX_BATCH = 96 * MIB
    private const val EXPIRY = 24 * 3600_000L

    fun read(context: Context, intent: Intent): SharedContent {
        require(intent.action == Intent.ACTION_SEND || intent.action == Intent.ACTION_SEND_MULTIPLE)
        val streams = if (intent.action == Intent.ACTION_SEND_MULTIPLE) {
            IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
        } else {
            listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
        }.ifEmpty {
            val clip = intent.clipData
            List(clip?.itemCount ?: 0) { clip?.getItemAt(it)?.uri }.filterNotNull()
        }.distinct()
        val folder = File(context.cacheDir, "shared").apply { mkdirs() }
        val cutoff = System.currentTimeMillis() - EXPIRY
        // Each file owns its directory. Never use a sender-controlled name as a directory.
        folder.listFiles()?.forEach { child ->
            if (child.lastModified() < cutoff) {
                if (child.isDirectory) child.listFiles()?.forEach { it.delete() }
                child.delete()
            }
        }
        var remaining = minOf(MAX_BATCH, MAX_CACHE - TimelineCache.dirBytes(folder))
        val copied = streams.take(MAX_FILES).mapNotNull { uri ->
            if (uri.scheme != "content" || remaining <= 0) return@mapNotNull null
            runCatching {
                val name = runCatching { AttachmentPrep.displayName(context, uri) }.getOrDefault("file")
                val type = AttachmentPrep.mimeOf(context, uri, name).lowercase()
                val ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(type)
                val destName = safeName(name, ext)
                val limit = when {
                    type == "application/pdf" && streams.size == 1 -> MAX_BATCH
                    AttachmentPrep.isStillImage(type) -> 32 * MIB
                    else -> AttachmentPrep.MAX_BYTES.toLong()
                }
                val sub = File(folder, UUID.randomUUID().toString())
                val out = File(sub, destName)
                try {
                    check(sub.mkdir())
                    val bytes = context.contentResolver.openInputStream(uri)?.use { input ->
                        out.outputStream().use { copyBounded(input, it, minOf(remaining, limit)) }
                    } ?: error("No input stream")
                    val local = FileProvider.getUriForFile(context, "${context.packageName}.files", out)
                    remaining -= bytes
                    SharedFile(local, destName, type, bytes)
                } catch (e: Exception) {
                    out.delete()
                    sub.delete()
                    throw e
                }
            }.getOrNull()
        }
        val text = listOfNotNull(intent.getStringExtra(Intent.EXTRA_SUBJECT), intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString())
            .filter { value -> value.isNotBlank() && copied.none { it.name == value } }.distinct().joinToString("\n")
        return SharedContent(text, copied, streams.size - copied.size)
    }

    fun safeName(raw: String, defaultExtension: String?): String {
        val clean = raw.replace(Regex("""[\\/\p{Cc}\p{Cf}]"""), "_").trim(' ', '.').ifBlank { "file" }
        val ext = clean.substringAfterLast('.', "").takeIf { it.matches(Regex("[a-zA-Z0-9]{1,12}")) }
        val suffix = ext ?: defaultExtension?.takeIf { it.matches(Regex("[a-zA-Z0-9]{1,12}")) }
        val stem = if (ext == null) clean else clean.substringBeforeLast('.')
        // 56 Unicode characters plus suffix stay below the 255 byte filename limit.
        return stem.take(56).trimEnd { it.isHighSurrogate() } + suffix?.let { ".$it" }.orEmpty()
    }

    fun copyBounded(input: InputStream, output: OutputStream, limit: Long): Long {
        var length = 0L
        val buffer = ByteArray(64 * 1024)
        while (true) {
            val n = input.read(buffer)
            if (n < 0) break
            require(n > 0 && n <= limit - length)
            output.write(buffer, 0, n)
            length += n
        }
        require(length > 0)
        return length
    }
}
