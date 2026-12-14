package dev.pi.remote.app.ui.session

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.data.Attachment
import dev.pi.remote.app.data.LocalAttachmentImages
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.Spinner

/** Separate preview/retry and remove targets, including for small photo thumbnails. */
@Composable
internal fun ComposerFiles(rows: List<Attachment>, onRemove: (String) -> Unit, onRetry: (String) -> Unit) {
    val images = rows.filter { it.source != null && it.status == Attachment.Status.Ready }
    var viewing by rememberSaveable { mutableStateOf<String?>(null) }
    val start = images.indexOfFirst { it.id == viewing }
    if (start >= 0) ImageViewer(images.mapNotNull { it.source }, start, onDismiss = { viewing = null })
    val loader = LocalAttachmentImages.current
    LazyRow(Modifier.fillMaxWidth().padding(horizontal = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        items(rows, key = { it.id }) { row ->
            val source = row.source
            val ready = row.status == Attachment.Status.Ready
            val failed = row.status == Attachment.Status.Failed
            val thumb by produceState(row.thumb, row.thumb, source) {
                value = row.thumb ?: if (source != null && ready) loader?.thumb(source) else null
            }
            val shape = RoundedCornerShape(13.dp)
            Row(
                Modifier.clip(shape).background(Pi.c.surface).border(1.dp, if (failed) Pi.c.bad else Pi.c.line, shape),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val name = row.name.ifBlank { stringResource(R.string.attach_files) }
                Row(
                    Modifier.heightIn(min = 56.dp).widthIn(min = 56.dp, max = 210.dp)
                        .clickable(enabled = (failed && !row.tooLarge) || (ready && source != null), role = Role.Button,
                            onClickLabel = if (failed) stringResource(R.string.chat_retry_file, name)
                            else stringResource(R.string.chat_view_files)) {
                            if (failed) onRetry(row.id) else viewing = row.id
                        }.padding(start = 8.dp, end = 4.dp, top = 5.dp, bottom = 5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    val bitmap = thumb
                    if (ready && bitmap != null) {
                        Image(bitmap, name, contentScale = ContentScale.Crop, modifier = Modifier.size(44.dp).clip(RoundedCornerShape(8.dp)))
                    } else {
                        when {
                            failed -> PiIcon(PiIcons.Alert, Pi.c.bad, 16.dp)
                            !ready -> Spinner()
                            else -> PiIcon(if (row.isImage) PiIcons.Image else PiIcons.File, Pi.c.fg2, 17.dp)
                        }
                        Column(Modifier.widthIn(max = 150.dp)) {
                            Text(name, style = Pi.t.secondary, color = Pi.c.fg, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            if (failed) Text(stringResource(if (row.tooLarge) R.string.attach_too_large else R.string.chat_failed, name),
                                style = Pi.t.meta, color = Pi.c.bad, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
                IconAction(PiIcons.X, stringResource(R.string.chat_remove, name), { onRemove(row.id) }, size = 16.dp)
            }
        }
    }
}
