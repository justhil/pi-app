package dev.pi.remote.app.ui.piui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.data.PictureReference
import dev.pi.remote.app.data.ReportPicture
import dev.pi.remote.app.data.ReportPictures
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.BlockCard
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.app.ui.rich.HtmlCard
import dev.pi.remote.app.ui.session.PicturePreview
import kotlinx.serialization.json.JsonObject

@Composable
private fun OpenSource(link: PictureReference.Web, label: String) {
    val browser = LocalUriHandler.current
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clip(RoundedCornerShape(10.dp)).clickable(role = Role.Button) {
        browser.openUri(link.address.toASCIIString())
    }.padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        PiIcon(PiIcons.Globe, Pi.c.blue, 16.dp)
        Text(label, style = Pi.t.secondary, color = Pi.c.blue)
        Text(link.host, style = Pi.t.meta, color = Pi.c.fg2, modifier = Modifier.weight(1f),
            maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun RequestPicture(ref: PictureReference.Web?, retry: Boolean, allow: () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        val title = when {
            retry -> stringResource(R.string.gallery_failed)
            ref == null -> stringResource(R.string.gallery_denied)
            !ref.secure -> stringResource(R.string.gallery_only_web)
            else -> stringResource(R.string.gallery_external, ref.host)
        }
        Text(title, style = Pi.t.secondary, color = Pi.c.fg, maxLines = 3, overflow = TextOverflow.Ellipsis)
        if (ref?.secure == true) Text(stringResource(R.string.gallery_limit), style = Pi.t.meta, color = Pi.c.fg2)
        if (ref?.secure == true || retry) QuietButton(stringResource(if (retry) R.string.conn_retry else R.string.gallery_load),
            allow, icon = if (retry) PiIcons.Refresh else PiIcons.Image, color = Pi.c.blue)
        if (ref != null) OpenSource(ref, stringResource(R.string.gallery_browser))
    }
}

/** A remote picture always starts as a named, explicit action. The URI never goes through
 * the paired host. Inline previews are sampled separately from the full reader. */
@Composable
internal fun PictureSlot(src: String, alt: String) {
    val ref = remember(src) { PictureReference.parse(src) }
    val web = ref as? PictureReference.Web
    var request by remember(src) { mutableIntStateOf(0) }
    var expanded by rememberSaveable(src) { mutableStateOf(false) }
    var image by remember(src) { mutableStateOf<ReportPicture?>(null) }
    var failed by remember(src) { mutableStateOf(false) }
    val inline = ref is PictureReference.Embedded
    val fetch = inline || request > 0
    val full = expanded || web != null
    LaunchedEffect(ref, request, full) {
        if (ref != null && fetch) {
            failed = false
            image = ReportPictures.load(ref, allowWeb = request > 0, full = full)
            failed = image == null
        }
    }
    Column(Modifier.fillMaxWidth()) {
        when (val picture = image) {
            is ReportPicture.Drawing -> HtmlCard(picture.svg, "svg")
            is ReportPicture.Pixels -> {
                Box(Modifier.fillMaxWidth().height(222.dp).clip(RoundedCornerShape(10.dp)).background(Pi.c.surface)
                    .clickable(role = Role.Button, onClickLabel = stringResource(R.string.gallery_open)) {
                        expanded = true
                    }) {
                    Image(picture.value, alt, Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
                    Box(Modifier.align(Alignment.BottomEnd).padding(8.dp).clip(RoundedCornerShape(9.dp))
                        .background(Color.Black.copy(alpha = .62f)).padding(8.dp)) {
                        PiIcon(PiIcons.Expand, Color.White, 16.dp)
                    }
                }
                if (web != null) OpenSource(web, stringResource(R.string.gallery_browser))
            }
            null -> if (failed || !fetch || ref == null) {
                RequestPicture(web, failed) { request++ }
            } else Box(Modifier.fillMaxWidth().height(112.dp), contentAlignment = Alignment.Center) { Spinner() }
        }
    }
    val pixels = image as? ReportPicture.Pixels
    if (expanded && pixels != null) {
        PicturePreview(pixels.value, listOfNotNull(alt, web?.host).joinToString(" · "), { expanded = false })
    }
}

@Composable
fun Gallery(props: JsonObject) {
    val images = props.objs("images")
    if (images.size !in 1..30 || images.any { it.str("src").isNullOrBlank() }) {
        Fallback(stringResource(R.string.piui_invalid), props.toString())
        return
    }
    var index by rememberSaveable(props) { mutableIntStateOf(0) }
    val current = index.coerceIn(images.indices)
    BlockCard {
        Column(Modifier.fillMaxWidth()) {
            BlockHeader(props.str("title") ?: stringResource(R.string.gallery_title)) {
                if (images.size > 1) {
                    IconAction(PiIcons.ChevronLeft, stringResource(R.string.detail_prev),
                        { index = current - 1 }, size = 16.dp, enabled = current > 0)
                    Text("${current + 1} / ${images.size}", style = Pi.t.meta, color = Pi.c.fg2)
                    IconAction(PiIcons.ChevronRight, stringResource(R.string.detail_next),
                        { index = current + 1 }, size = 16.dp, enabled = current < images.lastIndex)
                }
            }
            key(current) {
                val item = images[current]
                val caption = item.str("caption") ?: item.str("alt")
                Column(Modifier.fillMaxWidth().padding(start = 10.dp, end = 10.dp, bottom = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    PictureSlot(item.str("src").orEmpty(), item.str("alt") ?: caption ?: stringResource(R.string.gallery_item, current + 1))
                    if (caption != null) Text(caption, style = Pi.t.secondary, color = Pi.c.fg)
                    item.str("source")?.let { Text(it, style = Pi.t.meta, color = Pi.c.fg2) }
                    PictureReference.web(item.str("url"))?.let { OpenSource(it, stringResource(R.string.gallery_source)) }
                }
            }
        }
    }
}

@Composable
fun CardGrid(props: JsonObject) {
    val items = props.objs("items")
    if (items.size !in 1..60) return Fallback(stringResource(R.string.piui_invalid), props.toString())
    val tags = remember(items) { items.mapNotNull { it.str("tag") }.distinct() }
    var tag by rememberSaveable(props) { mutableIntStateOf(-1) }
    var page by rememberSaveable(props) { mutableIntStateOf(0) }
    val entries = remember(items, tag) { items.filter { tag < 0 || it.str("tag") == tags.getOrNull(tag) } }
    val first = (page.coerceIn(0, entries.lastIndex.coerceAtLeast(0) / 4)) * 4
    val end = minOf(entries.size, first + 4)
    BlockCard {
        Column(Modifier.fillMaxWidth()) {
            BlockHeader(props.str("title") ?: stringResource(R.string.gallery_card))
            if (tags.size >= 2) {
                Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).selectableGroup().padding(horizontal = 6.dp),
                    horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                    for (i in -1..tags.lastIndex) {
                        Box(Modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(9.dp))
                            .background(if (tag == i) Pi.c.surface else Color.Transparent)
                            .selectable(tag == i, role = Role.Tab) { tag = i; page = 0 }
                            .padding(horizontal = 12.dp), contentAlignment = Alignment.Center) {
                            Text(tags.getOrNull(i) ?: stringResource(R.string.inbox_all), style = Pi.t.secondary,
                                color = if (tag == i) Pi.c.blue else Pi.c.fg2)
                        }
                    }
                }
            }
            for (i in first until end) key(tag, i) {
                val item = entries[i]
                val title = item.str("title").orEmpty()
                val link = PictureReference.web(item.str("url"))
                val body = item.str("summary")
                var open by rememberSaveable(item) { mutableStateOf(false) }
                Hairline()
                Column(Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(title, style = Pi.t.bodyMedium, color = Pi.c.fg)
                    item.str("image")?.let { PictureSlot(it, title) }
                    if (!body.isNullOrEmpty()) {
                        Text(body, style = Pi.t.secondary, color = Pi.c.fg2,
                            maxLines = if (!open && body.length > 140) 3 else Int.MAX_VALUE, overflow = TextOverflow.Ellipsis)
                        if (body.length > 140) QuietButton(stringResource(if (open) R.string.gallery_collapse else R.string.gallery_read),
                            { open = !open }, color = Pi.c.blue)
                    }
                    val meta = listOfNotNull(item.str("tag"), item.str("source")).joinToString(" · ")
                    if (meta.isNotEmpty()) Text(meta, style = Pi.t.meta, color = Pi.c.fg2)
                    if (link != null) OpenSource(link, stringResource(R.string.gallery_source))
                }
            }
            if (entries.size > 4) Column(Modifier.padding(horizontal = 12.dp)) {
                ChartPager(first, end, entries.size) { page = first / 4 + it }
            }
        }
    }
}
