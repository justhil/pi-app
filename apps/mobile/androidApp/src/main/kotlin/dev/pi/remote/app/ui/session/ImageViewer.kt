package dev.pi.remote.app.ui.session

import android.content.Intent
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.FileProvider
import dev.pi.remote.R
import dev.pi.remote.app.data.ImageSource
import dev.pi.remote.app.data.LocalAttachmentImages
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.app.ui.reducedMotion
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

private const val BASE_ZOOM_LIMIT = 5f

/** Full-screen images: swipe between them, pinch or double-tap to zoom, pan while zoomed, share. */
@Composable
fun ImageViewer(images: List<ImageSource>, start: Int, onDismiss: () -> Unit) {
    if (images.isEmpty()) return
    val loader = LocalAttachmentImages.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val pager = rememberPagerState(initialPage = start.coerceIn(images.indices)) { images.size }
    var zoomedPage by remember { mutableIntStateOf(-1) }
    var showControls by rememberSaveable { mutableStateOf(true) }
    var sharing by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }

    fun share(src: ImageSource) {
        if (sharing) return
        sharing = true
        scope.launch {
            failed = false
            try {
                val uri = when (src) {
                    is ImageSource.Local -> src.uri
                    is ImageSource.Remote -> loader?.file(src)?.let { FileProvider.getUriForFile(context, "${context.packageName}.files", it) }
                }
                if (uri == null) {
                    failed = true
                    return@launch
                }
                val mime = context.contentResolver.getType(uri)?.takeIf { it.startsWith("image/") } ?: "image/*"
                val send = Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, uri)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                context.startActivity(Intent.createChooser(send, null))
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                failed = true
            } finally {
                sharing = false
            }
        }
    }
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        dev.pi.remote.app.ui.DialogBars(dark = true)
        Box(Modifier.fillMaxSize().background(Color.Black)) {
            // Let the pager compose the incoming page on demand. The same file may occur twice.
            HorizontalPager(pager, Modifier.fillMaxSize(), userScrollEnabled = zoomedPage != pager.currentPage) { page ->
                val src = images[page]
                var attempt by remember(src) { mutableIntStateOf(0) }
                var loading by remember(src) { mutableStateOf(true) }
                var bitmap by remember(src) { mutableStateOf<ImageBitmap?>(null) }
                LaunchedEffect(src, attempt, loader) {
                    loading = true
                    bitmap = loader?.full(src)
                    loading = false
                }
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    val visual = bitmap
                    when {
                        visual != null -> ZoomableImage(
                            visual, onZoomed = { zoomed ->
                                if (page == pager.currentPage) zoomedPage = if (zoomed) page else -1
                            }, onTap = { showControls = !showControls }, showControls = showControls,
                            description = stringResource(R.string.photo_open, page + 1, images.size),
                        )
                        loading -> Spinner(Color.White, 22.dp)
                        else -> Column(Modifier.padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                            Text(stringResource(R.string.photo_error), style = Pi.t.body, color = Color.White, textAlign = TextAlign.Center)
                            QuietButton(stringResource(R.string.conn_retry), { attempt++ }, color = Color.White, icon = PiIcons.Redo)
                        }
                    }
                }
            }
            if (showControls) Row(Modifier.fillMaxWidth().background(Color.Black.copy(alpha = 0.58f))
                .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Top))
                .heightIn(min = 52.dp).padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                IconAction(PiIcons.X, stringResource(R.string.close), onDismiss, tint = Color.White)
                Text(
                    if (images.size > 1) "${pager.currentPage + 1} / ${images.size}" else "",
                    style = Pi.t.secondary, color = Color.White, textAlign = TextAlign.Center, modifier = Modifier.weight(1f),
                )
                if (sharing) Box(Modifier.size(48.dp), contentAlignment = Alignment.Center) { Spinner(Color.White) }
                else IconAction(PiIcons.Share, stringResource(R.string.msg_share), {
                    images.getOrNull(pager.currentPage)?.let(::share)
                }, tint = Color.White)
            }
            if (failed) {
                Row(Modifier.align(Alignment.BottomCenter).background(Color.Black.copy(alpha = .8f))
                    .systemBarsPadding().padding(start = 16.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.photo_share_failed), style = Pi.t.secondary, color = Color.White, modifier = Modifier.weight(1f))
                    IconAction(PiIcons.X, stringResource(R.string.close), { failed = false }, tint = Color.White)
                }
            }
        }
    }
}

private fun IntSize.fitScale(pixels: IntSize) =
    minOf(width.toFloat() / pixels.width, height.toFloat() / pixels.height)

/** Offset is measured from the center of the viewport. Fit letterboxes don't contribute to pan. */
internal data class ImagePose(val scale: Float = 1f, val offset: Offset = Offset.Zero) {
    fun moved(size: IntSize, pixels: IntSize, pivot: Offset, pan: Offset, zoom: Float): ImagePose {
        if (size.width <= 0 || size.height <= 0 || pixels.width <= 0 || pixels.height <= 0) return ImagePose()
        val fit = size.fitScale(pixels)
        // A long screenshot needs more than 5x on a narrow screen to reach its decoded resolution.
        val next = (scale * zoom).coerceIn(1f, (1f / fit).coerceIn(BASE_ZOOM_LIMIT, 32f))
        if (next <= 1f) return ImagePose()
        val limitX = ((pixels.width * fit * next - size.width) / 2f).coerceAtLeast(0f)
        val limitY = ((pixels.height * fit * next - size.height) / 2f).coerceAtLeast(0f)
        val fromCenter = pivot - Offset(size.width / 2f, size.height / 2f)
        val point = fromCenter + (offset - fromCenter) * (next / scale) + pan
        return ImagePose(next, Offset(point.x.coerceIn(-limitX, limitX), point.y.coerceIn(-limitY, limitY)))
    }
}

/** Keep the same point under the centre when the device rotates or enters split screen. */
internal class ImageCamera {
    var size by mutableStateOf(IntSize.Zero)
        private set
    var pose by mutableStateOf(ImagePose())

    fun resize(next: IntSize, pixels: IntSize) {
        if (size == next || next.width <= 0 || next.height <= 0) return
        if (size != IntSize.Zero && pose.scale > 1f) {
            val relative = next.fitScale(pixels) / size.fitScale(pixels)
            pose = ImagePose(pose.scale, pose.offset * relative)
                .moved(next, pixels, Offset(next.width / 2f, next.height / 2f), Offset.Zero, 1f)
        }
        size = next
    }

    companion object {
        val Saver = listSaver<ImageCamera, Float>(
            save = { listOf(it.size.width.toFloat(), it.size.height.toFloat(), it.pose.scale, it.pose.offset.x, it.pose.offset.y) },
            restore = {
                ImageCamera().apply {
                    size = IntSize(it[0].toInt(), it[1].toInt())
                    pose = ImagePose(it[2], Offset(it[3], it[4]))
                }
            },
        )
    }
}

@Composable
internal fun ZoomableImage(
    bitmap: ImageBitmap, onZoomed: (Boolean) -> Unit, onTap: () -> Unit, description: String? = null,
    showControls: Boolean = true, comparison: ImageBitmap? = null, split: Float = .5f,
    camera: ImageCamera = rememberSaveable(bitmap, saver = ImageCamera.Saver) { ImageCamera() },
) {
    val pixels = remember(bitmap) { IntSize(bitmap.width, bitmap.height) }
    val size = camera.size
    val scope = rememberCoroutineScope()
    var animation by remember { mutableStateOf<Job?>(null) }
    val zoomed = camera.pose.scale > 1.01f
    val still = reducedMotion()
    val tap by rememberUpdatedState(onTap)
    LaunchedEffect(zoomed) { onZoomed(zoomed) }

    fun toggle(at: Offset) {
        animation?.cancel()
        val start = camera.pose
        val end = if (start.scale > 1.01f) ImagePose() else start.moved(size, pixels, at, Offset.Zero, 2.5f)
        if (still) camera.pose = end else {
            animation = scope.launch {
                animate(0f, 1f, animationSpec = tween(175)) { t, _ ->
                    camera.pose = ImagePose(start.scale + (end.scale - start.scale) * t, start.offset + (end.offset - start.offset) * t)
                }
            }
        }
    }

    Box(Modifier.fillMaxSize().clipToBounds().onSizeChanged { animation?.cancel(); camera.resize(it, pixels) }
        .pointerInput(bitmap, size, still) {
            detectTapGestures(onTap = { tap() }, onDoubleTap = { toggle(it) })
        }
        .pointerInput(bitmap, size) {
            awaitEachGesture {
                awaitFirstDown(requireUnconsumed = false)
                animation?.cancel()
                do {
                    val event = awaitPointerEvent()
                    if (event.changes.count { it.pressed } > 1 || camera.pose.scale > 1.01f) {
                        val focus = event.calculateCentroid(useCurrent = false)
                        if (focus != Offset.Unspecified) {
                            camera.pose = camera.pose.moved(size, pixels, focus, event.calculatePan(), event.calculateZoom())
                        }
                        event.changes.forEach { if (it.positionChanged()) it.consume() }
                    }
                } while (event.changes.any { it.pressed })
                if (camera.pose.scale <= 1.01f) camera.pose = ImagePose()
            }
        }, contentAlignment = Alignment.Center,
    ) {
        val transform = Modifier.fillMaxSize().graphicsLayer {
            scaleX = camera.pose.scale
            scaleY = camera.pose.scale
            translationX = camera.pose.offset.x
            translationY = camera.pose.offset.y
        }
        Image(bitmap, description, contentScale = ContentScale.Fit, modifier = transform)
        if (comparison != null && split < 1f) {
            // Clip after applying a common transform. The divider stays under the finger at any zoom.
            Box(Modifier.fillMaxSize().drawWithContent {
                clipRect(left = this.size.width * split) { this@drawWithContent.drawContent() }
            }.background(Color.Black)) {
                Image(comparison, null, contentScale = ContentScale.Fit, modifier = transform)
            }
        }
        if (showControls) Row(
            Modifier.align(Alignment.BottomEnd).systemBarsPadding().padding(12.dp)
                .background(Color.Black.copy(alpha = .6f), RoundedCornerShape(24.dp)),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (zoomed) Text("${(camera.pose.scale * 100).roundToInt()}%", style = Pi.t.secondary, color = Color.White, modifier = Modifier.padding(start = 14.dp))
            IconAction(
                if (zoomed) PiIcons.Expand else PiIcons.Plus,
                stringResource(if (zoomed) R.string.photo_fit else R.string.photo_enlarge),
                { toggle(Offset(size.width / 2f, size.height / 2f)) }, tint = Color.White,
            )
        }
    }
}
