package dev.pi.remote.app.ui.session

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.DialogBars
import dev.pi.remote.app.ui.IconAction
import kotlin.math.roundToInt

/** Fullscreen preview for a single attachment or an explicit image pair in one board card.
 * Both layers keep their aspect ratios. Only a centred 48 dp handle steals one-finger drags. */
@Composable
internal fun PicturePreview(
    bitmap: ImageBitmap, title: String, onDismiss: () -> Unit,
    second: ImageBitmap? = null, labels: Pair<String, String>? = null,
) {
    var controls by rememberSaveable { mutableStateOf(true) }
    var split by rememberSaveable { mutableFloatStateOf(.5f) }
    val camera = rememberSaveable(bitmap, saver = ImageCamera.Saver) { ImageCamera() }
    Dialog(onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        DialogBars(dark = true)
        Box(Modifier.fillMaxSize().background(Color.Black)) {
            ZoomableImage(bitmap, {}, { controls = !controls }, title, controls, second, split, camera)
            if (second != null && split > 0f && split < 1f) {
                val fit = minOf(camera.size.width.toFloat() / bitmap.width, camera.size.height.toFloat() / bitmap.height)
                val contentHeight = (bitmap.height * fit * camera.pose.scale).coerceAtMost(camera.size.height.toFloat())
                DividerHandle(split, controls, contentHeight) { split = it.coerceIn(.06f, .94f) }
            }
            if (controls) {
                Row(Modifier.fillMaxWidth().background(Color.Black.copy(alpha = .72f))
                    .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Top))
                    .heightIn(min = 54.dp).padding(start = 10.dp, end = 6.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    if (second == null || labels == null) {
                        Text(title, modifier = Modifier.weight(1f).padding(start = 8.dp), style = Pi.t.secondary,
                            color = Color.White, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    } else {
                        Row(Modifier.weight(1f).selectableGroup(), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                            val choices = listOf(labels.first, stringResource(R.string.photo_split), labels.second)
                            val selected = when (split) { 1f -> 0; 0f -> 2; else -> 1 }
                            choices.forEachIndexed { index, label ->
                                val active = selected == index
                                Box(Modifier.weight(1f).heightIn(min = 48.dp).clip(RoundedCornerShape(12.dp))
                                    .selectable(active, role = Role.RadioButton) { split = 1f - .5f * index }
                                    .padding(vertical = 5.dp).clip(RoundedCornerShape(10.dp))
                                    .background(if (active) Color.White.copy(alpha = .2f) else Color.Transparent)
                                    .padding(horizontal = 5.dp), contentAlignment = Alignment.Center) {
                                    Text(label, color = Color.White, style = if (active) Pi.t.bodyMedium else Pi.t.secondary,
                                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                                }
                            }
                        }
                    }
                    IconAction(PiIcons.X, stringResource(R.string.close), onDismiss, Color.White)
                }
            }
        }
    }
}

@Composable
private fun DividerHandle(split: Float, visible: Boolean, contentHeight: Float, move: (Float) -> Unit) {
    val latest by rememberUpdatedState(split)
    val update by rememberUpdatedState(move)
    val description = stringResource(R.string.photo_divider)
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val width = constraints.maxWidth.toFloat().coerceAtLeast(1f)
        val half = with(LocalDensity.current) { 24.dp.roundToPx() }
        val center = (width * split).roundToInt()
        val height = with(LocalDensity.current) { contentHeight.toDp() }
        val line = with(LocalDensity.current) { 2.dp.roundToPx() }
        Box(Modifier.align(Alignment.CenterStart).height(height).offset { IntOffset(center - line / 2, 0) }
            .width(2.dp).background(Color.White).border(.5.dp, Color.Black.copy(alpha = .65f)))
        if (visible) Box(Modifier.align(Alignment.CenterStart).offset { IntOffset(center - half, 0) }
            .size(48.dp).semantics {
                contentDescription = description
                progressBarRangeInfo = ProgressBarRangeInfo(split, 0.06f..0.94f)
                setProgress { update(it); true }
            }.onKeyEvent {
                if (it.type != KeyEventType.KeyDown) return@onKeyEvent false
                when (it.key) {
                    Key.DirectionLeft -> { update(latest - .05f); true }
                    Key.DirectionRight -> { update(latest + .05f); true }
                    else -> false
                }
            }.focusable().pointerInput(width) {
                var value = latest
                detectHorizontalDragGestures(onDragStart = { value = latest }) { change, delta ->
                    change.consume()
                    value = (value + delta / width).coerceIn(.06f, .94f)
                    update(value)
                }
            }, contentAlignment = Alignment.Center) {
            Row(Modifier.clip(CircleShape).background(Color.White).border(1.dp, Color.LightGray, CircleShape)
                .size(36.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.Center) {
                PiIcon(PiIcons.ChevronLeft, Color.Black, 14.dp)
                PiIcon(PiIcons.ChevronRight, Color.Black, 14.dp)
            }
        }
    }
}
