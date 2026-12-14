package dev.pi.remote.app.data

import android.content.Context
import android.graphics.ImageDecoder
import android.net.Uri
import android.util.LruCache
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import java.io.File
import kotlin.math.sqrt
import kotlin.math.max
import kotlin.math.roundToInt

/** Where a viewable image comes from: a host attachment path, or a local uri still in the composer. */
sealed interface ImageSource {
    data class Remote(val path: String) : ImageSource
    data class Local(val uri: Uri) : ImageSource
}

/** Image access for the timeline; null in previews and screenshot tests (chips are shown instead). */
interface AttachmentImages {
    suspend fun thumb(src: ImageSource): ImageBitmap?
    suspend fun full(src: ImageSource): ImageBitmap?
    /** A local file with the original bytes (for sharing). */
    suspend fun file(src: ImageSource): File?
}

val LocalAttachmentImages = staticCompositionLocalOf<AttachmentImages?> { null }

/** An access object is tied to the computer that opened the screen, even during navigation. */
class AttachmentStore(
    private val context: Context,
    private val root: File,
    active: () -> String?,
    private val fetch: suspend (host: String, path: String) -> ByteArray?,
) {
    private val cache = AttachmentCache(root, active)
    private val heap = Runtime.getRuntime().maxMemory()
    private val thumbs = object : LruCache<String, ImageBitmap>((heap / 18).coerceAtMost(12L * 1024 * 1024).toInt()) {
        override fun sizeOf(key: String, value: ImageBitmap): Int = value.width * value.height * 8
    }
    private val decoders = Semaphore(2)
    private val downloads = Semaphore(2)

    fun totalBytes(): Long = TimelineCache.dirBytes(root)

    fun clear(host: String? = null) {
        cache.clear(host)
        thumbs.evictAll()
    }

    /** Cache own uploads, including canvas crops, without a download. */
    suspend fun put(host: String, path: String, bytes: ByteArray) {
        val epoch = cache.epoch()
        withContext(Dispatchers.IO) { cache.put(host, path, bytes, epoch) }
    }

    fun forHost(host: String): AttachmentImages = object : AttachmentImages {
        override suspend fun file(src: ImageSource): File? = withContext(Dispatchers.IO) {
            if (src !is ImageSource.Remote) return@withContext null
            val epoch = cache.epoch()
            safely {
                cache.file(host, src.path) {
                    downloads.withPermit { if (cache.valid(host, epoch)) fetch(host, src.path) else null }
                }?.takeIf { cache.valid(host, epoch) }
            }
        }

        override suspend fun thumb(src: ImageSource): ImageBitmap? {
            val epoch = cache.epoch()
            if (!cache.valid(host, epoch)) return null
            val key = if (src is ImageSource.Remote) cache.key(host, src.path) else null
            if (key != null) thumbs.get(key)?.let { return it }
            val result = decoded(src, thumbnail = true) ?: return null
            synchronized(thumbs) {
                if (!cache.valid(host, epoch)) return null
                if (key != null) thumbs.put(key, result)
            }
            return result
        }

        override suspend fun full(src: ImageSource): ImageBitmap? = decoded(src, thumbnail = false)

        private suspend fun decoded(src: ImageSource, thumbnail: Boolean): ImageBitmap? = withContext(Dispatchers.IO) {
            val epoch = cache.epoch()
            if (!cache.valid(host, epoch)) return@withContext null
            safely {
                val source = when (src) {
                    is ImageSource.Local -> ImageDecoder.createSource(context.contentResolver, src.uri)
                    is ImageSource.Remote -> ImageDecoder.createSource(file(src) ?: return@safely null)
                }
                decoders.withPermit {
                    ImageDecoder.decodeBitmap(source) { d, info, _ ->
                        val (w, h) = imageDecodeSize(info.size.width, info.size.height, heap, thumbnail)
                        if (w != info.size.width || h != info.size.height) d.setTargetSize(w, h)
                        d.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                    }.asImageBitmap().takeIf { cache.valid(host, epoch) }
                }
            }
        }
    }

    private suspend inline fun <T> safely(block: () -> T?): T? = try {
        block()
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    } catch (_: OutOfMemoryError) {
        thumbs.evictAll()
        null
    }
}

/** Budget for wide-gamut images and the second page being decoded during a swipe. */
internal fun imageDecodeSize(w: Int, h: Int, heap: Long, thumbnail: Boolean): Pair<Int, Int> {
    require(w > 0 && h > 0)
    val edge = if (thumbnail) 320 else 4096
    val area = heap.coerceAtLeast(64) / 8.0 / 8
    val ratio = minOf(1.0, edge.toDouble() / max(w, h), sqrt(area / w / h))
    return (w * ratio).roundToInt().coerceAtLeast(1) to (h * ratio).roundToInt().coerceAtLeast(1)
}
