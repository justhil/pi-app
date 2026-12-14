package dev.pi.remote.app.ui.canvas

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.unit.IntSize
import dev.pi.remote.app.data.RemoteRepository
import dev.pi.remote.protocol.CanvasBoardSnapshot
import dev.pi.remote.protocol.CanvasStrokeBBox
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.withContext

internal data class BoardMedia(val path: String, val bounds: CanvasStrokeBBox)

internal fun CanvasBoardSnapshot.media(): List<BoardMedia> = buildList {
    fun asset(path: String?, bounds: CanvasStrokeBBox) {
        if (!path.isNullOrBlank()) add(BoardMedia(path, bounds))
    }
    for (page in pages.orEmpty()) asset(page.backgroundFilePath, page.bounds())
    for (node in nodes) {
        if (node.type != "image") continue
        asset(node.filePath, node.bounds())
        if (node.imageMode == "compare") asset(node.compareFilePath, node.bounds())
    }
}

/** Allow headroom for the compressed input, the canvas capture, and the previous display list. */
private val pixelBudget = min(48L * 1024 * 1024, Runtime.getRuntime().maxMemory() / 6) / 4

internal fun canvasSampleSize(width: Int, height: Int, pixels: Long): Int {
    if (width <= 0 || height <= 0 || pixels <= 0) return 0
    var sample = 1L
    while (((width + sample - 1) / sample) * ((height + sample - 1) / sample) > pixels) {
        if (sample >= 1L shl 30) return 0
        sample *= 2
    }
    return sample.toInt()
}

private suspend fun RemoteRepository.loadMedia(
    host: String, session: String, path: String, pixels: Long, cacheOnly: Boolean = false,
): Bitmap? {
    if (active.value?.hostId != host) return null
    val bytes = runCatching { canvasGetAssetBytes(host, session, path, cacheOnly) }.getOrNull()
    currentCoroutineContext().ensureActive()
    if (bytes == null || active.value?.hostId != host) return null
    return withContext(Dispatchers.Default) {
        val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
        val sample = canvasSampleSize(opts.outWidth, opts.outHeight, pixels)
        if (sample == 0) return@withContext null
        opts.inJustDecodeBounds = false
        opts.inSampleSize = sample
        runCatching { BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts) }.getOrNull()
            ?.takeIf { it.allocationByteCount <= pixels * 4 }
    }
}

internal suspend fun RemoteRepository.canvasThumbnail(host: String, session: String, path: String): Bitmap? =
    loadMedia(host, session, path, pixels = 32_768L, cacheOnly = true)

/** A zoomed-out board may only hold a thumbnail. A card reader needs its own budget. */
internal suspend fun RemoteRepository.canvasPicture(
    host: String, session: String, path: String, preview: Bitmap?, paired: Boolean,
): Bitmap? {
    val pixels = min(4_194_304L, pixelBudget / if (paired) 4 else 2)
    if (preview != null && preview.width.toLong() * preview.height >= pixels / 2) return preview
    return loadMedia(host, session, path, pixels) ?: preview
}

/** Quantise the camera, not the artwork. Tiny pen movements should never restart an in-flight request. */
private data class MediaWindow(val x: Int, val y: Int, val scale: Int) {
    fun paths(items: List<BoardMedia>, size: IntSize): Set<String> {
        val unit = 128.0 * Math.pow(2.0, -scale / 8.0)
        val cx = (x + 0.5) * unit
        val cy = (y + 0.5) * unit
        val rx = (size.width / 220.0 + 2) * unit
        val ry = (size.height / 220.0 + 2) * unit
        fun distance(item: BoardMedia) = with(item.bounds) {
            max(max(minX - cx, cx - maxX) / rx, max(minY - cy, cy - maxY) / ry)
        }
        return items.filter { distance(it) <= 1 }.sortedBy { distance(it) }.mapTo(linkedSetOf()) { it.path }
    }

    companion object {
        fun from(v: CanvasViewport, size: IntSize): MediaWindow {
            val (x, y) = v.screenToWorld(size.width * .5f, size.height * .5f)
            val scale = (kotlin.math.log2(v.zoom.toDouble()) * 8).roundToInt()
            val unit = 128.0 * Math.pow(2.0, -scale / 8.0)
            return MediaWindow(floor(x / unit).toInt(), floor(y / unit).toInt(), scale)
        }
    }
}

internal class CanvasMediaState {
    val images = mutableStateMapOf<String, Bitmap>()
    var unavailable by mutableStateOf(false)
    var retry by mutableIntStateOf(0)
}

/** The drawing layer reads this map only in its draw pass. Offscreen pages stay compressed on disk. */
@Composable
internal fun rememberCanvasImages(
    repo: RemoteRepository, host: String, session: String, board: CanvasBoardSnapshot?,
    viewport: State<CanvasViewport>, size: IntSize, online: Boolean,
): CanvasMediaState {
    val state = remember(host, session, board?.id) { CanvasMediaState() }
    val images = state.images
    val media = remember(board?.pages, board?.nodes) { board?.media().orEmpty() }
    val loadedAt = remember(state) { hashMapOf<String, Long>() }
    LaunchedEffect(host, session, board?.id, media, size, online, state.retry) {
        state.unavailable = false
        if (media.isEmpty()) {
            images.clear()
            loadedAt.clear()
            return@LaunchedEffect
        }
        if (size.width == 0 || size.height == 0) return@LaunchedEffect
        snapshotFlow { MediaWindow.from(viewport.value, size) }.collectLatest { view ->
            delay(55)
            val paths = view.paths(media, size)
            val share = min(4_194_304L, pixelBudget / paths.size.coerceAtLeast(1))
            for (path in images.keys.toList()) {
                val bitmap = images[path] ?: continue
                if (path !in paths || bitmap.allocationByteCount > share * 4) {
                    images.remove(path)
                    loadedAt.remove(path)
                }
            }
            var missing = false
            for (path in paths) {
                if (images[path] != null && (loadedAt[path] ?: 0) * 2 >= share) continue
                val bitmap = repo.loadMedia(host, session, path, share)
                if (bitmap == null) {
                    missing = true
                    continue
                }
                images[path] = bitmap
                loadedAt[path] = share
            }
            state.unavailable = missing
        }
    }
    return state
}

/** A complete capture has its own small budget. Never send a partial document as a successful capture. */
internal suspend fun RemoteRepository.captureMedia(
    host: String, session: String, paths: Set<String>, existing: Map<String, Bitmap>,
): Map<String, Bitmap>? {
    if (paths.isEmpty()) return emptyMap()
    val pixels = min(4_194_304L, pixelBudget / 2 / paths.size)
    val result = hashMapOf<String, Bitmap>()
    for (path in paths) {
        currentCoroutineContext().ensureActive()
        result[path] = existing[path] ?: loadMedia(host, session, path, pixels) ?: return null
    }
    return result
}
