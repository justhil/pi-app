package dev.pi.remote.app.data

import android.graphics.ImageDecoder
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.URI
import java.nio.ByteBuffer
import java.util.Base64
import javax.net.ssl.HttpsURLConnection
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext

/** Message-supplied gallery URLs are unrelated to host attachment paths. External content is
 * fetched only on explicit action for that image, never during precomposition or paging. */
internal sealed interface PictureReference {
    class Embedded(val format: String, val source: String, val first: Int) : PictureReference
    class Web(val address: URI) : PictureReference {
        val secure get() = address.scheme.equals("https", true)
        val host get() = address.rawAuthority
    }

    companion object {
        private val formats = setOf("png", "jpeg", "jpg", "webp", "gif", "avif", "svg+xml")
        fun web(text: String?): Web? {
            if (text.isNullOrBlank() || text.length > 8192) return null
            val url = runCatching { URI(text.trim()) }.getOrNull() ?: return null
            if (url.scheme?.lowercase() !in setOf("https", "http") || url.host.isNullOrBlank() ||
                url.rawUserInfo != null || url.port == 0 || url.port > 65535) return null
            return Web(url)
        }

        fun parse(text: String): PictureReference? {
            if (!text.startsWith("data:image/", ignoreCase = true)) return web(text)
            if (text.length > ReportPictures.LIMIT * 4 / 3 + 64) return null
            val first = text.take(56).indexOf(";base64,", ignoreCase = true)
            if (first <= 11 || first + 8 >= text.length) return null
            val format = text.substring(11, first).lowercase()
            return if (format in formats) Embedded(format, text, first + 8) else null
        }
    }
}

internal sealed interface ReportPicture {
    class Pixels(val value: ImageBitmap) : ReportPicture
    class Drawing(val svg: String) : ReportPicture
}

internal object ReportPictures {
    const val LIMIT = 8 * 1024 * 1024
    private val decoders = Semaphore(2)

    internal suspend fun read(stream: InputStream, max: Int = LIMIT): ByteArray {
        val buffer = ByteArray(16 * 1024)
        val bytes = ByteArrayOutputStream()
        val start = System.nanoTime()
        while (true) {
            currentCoroutineContext().ensureActive()
            check(System.nanoTime() - start < 15_000_000_000L)
            val n = stream.read(buffer)
            if (n < 0) break
            check(n > 0 && n <= max - bytes.size())
            bytes.write(buffer, 0, n)
        }
        return bytes.toByteArray()
    }

    private suspend fun fetch(link: PictureReference.Web): ByteArray {
        require(link.secure)
        val connection = link.address.toURL().openConnection() as HttpsURLConnection
        return try {
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.connectTimeout = 6000
            connection.readTimeout = 8000
            connection.setRequestProperty("Accept", "image/avif,image/webp,image/png,image/jpeg,image/gif")
            check(connection.responseCode == 200)
            check(connection.contentLengthLong <= LIMIT)
            val type = connection.contentType?.substringBefore(';')?.trim()?.lowercase()
            check(type in setOf("image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif", "image/avif"))
            connection.inputStream.use { read(it) }
        } finally {
            connection.disconnect()
        }
    }

    suspend fun load(ref: PictureReference, allowWeb: Boolean, full: Boolean): ReportPicture? = withContext(Dispatchers.IO) {
        decoders.withPermit {
            try {
                val data = when (ref) {
                    is PictureReference.Embedded -> Base64.getDecoder().decode(ref.source.substring(ref.first))
                    is PictureReference.Web -> if (allowWeb && ref.secure) fetch(ref) else return@withPermit null
                }
                check(data.isNotEmpty() && data.size <= LIMIT)
                if (ref is PictureReference.Embedded && ref.format == "svg+xml") {
                    check(data.size <= 512 * 1024)
                    val svg = data.decodeToString(throwOnInvalidSequence = true)
                    check(svg.trimStart().startsWith("<svg", ignoreCase = true))
                    return@withPermit ReportPicture.Drawing(svg)
                }
                val source = ImageDecoder.createSource(ByteBuffer.wrap(data))
                val bitmap = ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
                    val (width, height) = imageDecodeSize(info.size.width, info.size.height,
                        Runtime.getRuntime().maxMemory(), thumbnail = !full)
                    decoder.setTargetSize(width, height)
                    decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                }
                ReportPicture.Pixels(bitmap.asImageBitmap())
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            } catch (_: OutOfMemoryError) {
                null
            }
        }
    }
}
