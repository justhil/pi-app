package dev.pi.remote.app.ui.canvas

import android.graphics.Bitmap
import androidx.compose.foundation.Image
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.pi.remote.app.ui.copyText
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.ConfirmActionSheet
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.PrimaryButton
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.app.ui.rich.CodeBlock
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.rich.HtmlCard
import dev.pi.remote.app.ui.rich.MermaidBlock
import dev.pi.remote.app.ui.rich.MermaidSource
import dev.pi.remote.app.ui.rich.RichContent
import dev.pi.remote.app.ui.session.PicturePreview
import dev.pi.remote.protocol.CanvasNodeWire

private val tones = listOf(
    "neutral" to R.string.canvas_note_tone_neutral, "blue" to R.string.canvas_note_tone_blue,
    "emerald" to R.string.canvas_note_tone_emerald, "amber" to R.string.canvas_note_tone_amber,
    "rose" to R.string.canvas_note_tone_rose, "violet" to R.string.canvas_note_violet,
)

// Only the editable draft belongs in the saved state bundle, not a second copy of a
// 200k-character note. A normal String hash can collide even for "Aa" and "BB".
internal fun noteKey(title: String, body: String, tone: String): ByteArray {
    val digest = java.security.MessageDigest.getInstance("SHA-256")
    for (part in listOf(title, body, tone)) {
        digest.update((part.length.toString() + ":").toByteArray())
        digest.update(part.toByteArray())
    }
    return digest.digest()
}

/** Keep the draft independent of the live card. A collaborator moving it is safe, a text edit is a conflict. */
@Composable
internal fun NoteSheet(
    creating: Boolean, live: CanvasNodeWire?, canSave: Boolean, stopped: Boolean,
    onSave: (CanvasNodeWire?, String, String, String) -> Unit, onDismiss: () -> Unit,
) {
    val currentTitle = live?.title.orEmpty()
    val currentBody = live?.markdown ?: live?.caption.orEmpty()
    val currentTone = live?.tone ?: "neutral"
    val context = LocalContext.current
    val currentKey = remember(currentTitle, currentBody, currentTone) { noteKey(currentTitle, currentBody, currentTone) }
    val original = rememberSaveable { currentKey }
    var title by rememberSaveable { mutableStateOf(currentTitle) }
    var body by rememberSaveable { mutableStateOf(currentBody) }
    var tone by rememberSaveable { mutableStateOf(currentTone) }
    var discard by rememberSaveable { mutableStateOf(false) }
    val conflict = !creating && (live == null || !currentKey.contentEquals(original) || live.locked == true)
    val tooLong = title.length > 512 || body.length > 200_000
    val hasContent = title.isNotBlank() || body.isNotBlank()
    fun close() {
        if (!original.contentEquals(noteKey(title, body, tone)) && (!creating || hasContent)) discard = true else onDismiss()
    }

    if (discard) {
        ConfirmActionSheet(stringResource(R.string.canvas_note_discard), stringResource(R.string.canvas_note_warning),
            stringResource(R.string.canvas_note_drop), onDismiss, { discard = false })
        return
    }
    PiSheet(onDismiss = ::close) {
        Column(Modifier.fillMaxWidth().imePadding()) {
            Row(Modifier.fillMaxWidth().padding(start = 8.dp, end = 16.dp, bottom = 6.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                IconAction(PiIcons.X, stringResource(R.string.cancel), ::close)
                Text(stringResource(if (creating) R.string.canvas_note_create else R.string.canvas_note_update),
                    color = Pi.c.fg, style = Pi.t.title, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (canSave) PrimaryButton(
                    stringResource(when {
                        stopped -> R.string.canvas_note_new_board
                        conflict -> R.string.canvas_note_copy
                        else -> R.string.canvas_note_save
                    }),
                    { onSave(live.takeUnless { conflict || stopped }, title, body, tone) },
                    enabled = hasContent && !tooLong,
                ) else IconAction(PiIcons.Copy, stringResource(R.string.copy), {
                    context.copyText(listOf(title, body).filter { it.isNotBlank() }.joinToString("\n\n"))
                }, enabled = hasContent)
            }
            Column(
                Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState())
                    .padding(horizontal = 18.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                if (!canSave || stopped || conflict) Text(stringResource(when {
                    !canSave -> R.string.canvas_read_only
                    stopped -> R.string.canvas_note_stopped
                    else -> R.string.canvas_note_changed
                }), style = Pi.t.secondary, color = Pi.c.warn)
                if (tooLong) Text(stringResource(R.string.canvas_note_limit), style = Pi.t.secondary, color = Pi.c.bad)
                val (fill, edge) = toneColors(tone, Pi.c.dark, false)
                val shape = RoundedCornerShape(16.dp)
                Column(Modifier.fillMaxWidth().clip(shape).background(Color(fill)).border(1.dp, Color(edge), shape)) {
                    val titleHint = stringResource(R.string.canvas_note_title)
                    val bodyHint = stringResource(R.string.canvas_note_text)
                    BasicTextField(
                        title, { title = it }, Modifier.fillMaxWidth().heightIn(min = 48.dp)
                            .semantics { contentDescription = titleHint }.padding(16.dp, 12.dp),
                        textStyle = Pi.t.bodyMedium.copy(color = Pi.c.fg), singleLine = true, cursorBrush = SolidColor(Pi.c.blue),
                        decorationBox = { field ->
                            Box { if (title.isEmpty()) Text(titleHint, style = Pi.t.bodyMedium, color = Pi.c.fg2); field() }
                        },
                    )
                    BasicTextField(
                        body, { body = it }, Modifier.fillMaxWidth().heightIn(min = 156.dp, max = 290.dp)
                            .semantics { contentDescription = bodyHint }.padding(start = 16.dp, end = 16.dp, bottom = 16.dp),
                        textStyle = Pi.t.body.copy(color = Pi.c.fg), cursorBrush = SolidColor(Pi.c.blue),
                        decorationBox = { field ->
                            Box { if (body.isEmpty()) Text(bodyHint, style = Pi.t.body, color = Pi.c.fg2); field() }
                        },
                    )
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    for ((key, resource) in tones) {
                        val label = stringResource(resource)
                        val active = key == tone
                        val (swatch, border) = toneColors(key, Pi.c.dark, false)
                        Box(Modifier.weight(1f).heightIn(min = 48.dp).clip(CircleShape)
                            .semantics { contentDescription = label; selected = active }
                            .clickable(role = Role.RadioButton) { tone = key }, contentAlignment = Alignment.Center) {
                            Box(Modifier.size(34.dp).clip(CircleShape).background(Color(swatch))
                                .border(if (active) 2.dp else 1.dp, if (active) Pi.c.fg else Color(border), CircleShape),
                                contentAlignment = Alignment.Center) {
                                if (active) PiIcon(PiIcons.Check, Pi.c.fg, 16.dp)
                            }
                        }
                    }
                }
            }
        }
    }
}

/** Retain the exact content the user is reading through rotation and live changes.
 * Never put a 200 kB note, diagram or inline image into the activity bundle. */
internal class CardInspection : androidx.lifecycle.ViewModel() {
    private var selected by mutableStateOf<Pair<String, CanvasNodeWire>?>(null)
    val node: CanvasNodeWire? get() = selected?.second
    fun open(boardId: String, card: CanvasNodeWire) { selected = boardId to card }
    fun close() { selected = null }
    fun reading(id: String?) = id != null && selected?.first == id
}

@Composable
internal fun CanvasCardReader(
    node: CanvasNodeWire, live: CanvasNodeWire?, mermaid: MermaidSource,
    onDismiss: () -> Unit, onRefresh: () -> Unit, onLocate: () -> Unit,
    onEdit: (() -> Unit)?, onAsk: (() -> Unit)?,
    image: suspend (String) -> Bitmap?,
) {
    val context = LocalContext.current
    val changed = live != null && node != live.copy(x = node.x, y = node.y, w = node.w, h = node.h)
    val title = node.title?.takeIf { it.isNotBlank() } ?: node.alt ?: stringResource(node.kindLabel())
    val body = listOfNotNull(node.markdown, node.caption).filter(String::isNotBlank).distinct().joinToString("\n\n")
    val fullText = listOfNotNull(body, node.code).filter(String::isNotBlank).joinToString("\n\n")
    val pictures = if (node.type == "image") listOfNotNull(
        node.filePath, node.compareFilePath.takeIf { node.imageMode == "compare" },
    ) else emptyList()
    val loaded = remember(pictures) { androidx.compose.runtime.mutableStateMapOf<String, Bitmap>() }
    val labels = (node.leftLabel ?: stringResource(R.string.canvas_image_pair_a)) to
        (node.rightLabel ?: stringResource(R.string.canvas_image_pair_b))
    val paired = pictures.size == 2
    var comparing by rememberSaveable(pictures) { mutableStateOf(false) }
    PiSheet(onDismiss) {
        Column(Modifier.fillMaxWidth().heightIn(max = 680.dp)) {
            Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 8.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Text(title, style = Pi.t.title, color = Pi.c.fg, maxLines = 2,
                    overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                if (fullText.isNotBlank()) IconAction(PiIcons.Copy, stringResource(R.string.copy), {
                    context.copyText(fullText)
                })
                IconAction(PiIcons.X, stringResource(R.string.close), onDismiss)
            }
            Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).fillMaxWidth().padding(18.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp)) {
                if (live == null || changed) {
                    Text(stringResource(if (changed) R.string.canvas_reader_change else R.string.canvas_reader_gone),
                        color = Pi.c.warn, style = Pi.t.secondary)
                    if (changed) QuietButton(stringResource(R.string.canvas_reader_refresh), onRefresh,
                        color = Pi.c.blue, icon = PiIcons.Refresh)
                }
                if (paired) QuietButton(stringResource(R.string.photo_compare), { comparing = true },
                    color = Pi.c.blue, icon = PiIcons.Layers, enabled = pictures.all { it in loaded })
                pictures.forEachIndexed { index, path ->
                    val label = if (index == 0) labels.first else labels.second
                    if (paired) Text(label, style = Pi.t.secondary, color = Pi.c.fg2)
                    CardPicture(path, if (paired) label else node.alt ?: title, image) { loaded[path] = it }
                }
                if (body.isNotEmpty()) SelectionContainer { RichContent(body, streaming = false, mermaid) }
                node.code?.takeIf { it.isNotBlank() }?.let { code ->
                    when (node.diagramFormat) {
                        "mermaid" -> MermaidBlock(code, mermaid)
                        "svg" -> HtmlCard(code, language = "svg")
                        else -> CodeBlock(node.diagramFormat.orEmpty(), code)
                    }
                }
                if (pictures.isEmpty() && fullText.isEmpty()) {
                    Text(stringResource(if (node.filePath == null && node.src == null) R.string.canvas_no_text else R.string.canvas_file_local),
                        style = Pi.t.body, color = Pi.c.fg2)
                }
            }
            if (live != null && !changed) {
                Hairline()
                Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())
                    .padding(horizontal = 8.dp, vertical = 5.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    QuietButton(stringResource(R.string.canvas_locate), onLocate, icon = PiIcons.Board)
                    if (onEdit != null) QuietButton(stringResource(R.string.canvas_edit), onEdit, icon = PiIcons.Pencil)
                    if (onAsk != null) QuietButton(stringResource(R.string.canvas_submit_ai), onAsk,
                        icon = PiIcons.Question, color = Pi.c.blue)
                }
            }
        }
    }
    if (paired && comparing) {
        val first = loaded[pictures[0]]
        val second = loaded[pictures[1]]
        if (first != null && second != null) PicturePreview(
            remember(first) { first.asImageBitmap() }, title, { comparing = false },
            remember(second) { second.asImageBitmap() }, labels,
        )
    }
}

@Composable
private fun CardPicture(path: String, title: String, load: suspend (String) -> Bitmap?, onLoad: (Bitmap) -> Unit) {
    var attempt by remember(path) { mutableIntStateOf(0) }
    var loading by remember(path) { mutableStateOf(true) }
    var picture by remember(path) { mutableStateOf<Bitmap?>(null) }
    var full by rememberSaveable(path) { mutableStateOf(false) }
    LaunchedEffect(path, attempt) {
        loading = true
        picture = load(path)?.also(onLoad)
        loading = false
    }
    val bitmap = picture
    val zoom = stringResource(R.string.canvas_note_zoom)
    when {
        loading -> Spinner()
        bitmap == null -> {
            Text(stringResource(R.string.canvas_asset_error), style = Pi.t.body, color = Pi.c.fg2)
            QuietButton(stringResource(R.string.canvas_asset_retry), { attempt++ }, color = Pi.c.blue)
        }
        else -> {
            val visual = remember(bitmap) { bitmap.asImageBitmap() }
            Image(visual, title, Modifier.fillMaxWidth().heightIn(max = 420.dp)
                .clip(RoundedCornerShape(12.dp)).clickable(onClickLabel = zoom) { full = true })
            if (full) PicturePreview(visual, title, { full = false })
        }
    }
}
