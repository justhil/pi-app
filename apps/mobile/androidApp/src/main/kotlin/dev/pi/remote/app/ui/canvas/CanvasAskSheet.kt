package dev.pi.remote.app.ui.canvas

import android.graphics.BitmapFactory
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isMetaPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import dev.pi.remote.app.ui.DialogBars
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.app.ui.copyText
import dev.pi.remote.app.ui.session.ZoomableImage
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.QuietSwitch
import dev.pi.remote.app.ui.Segmented
import dev.pi.remote.protocol.CanvasBoardSnapshot
import dev.pi.remote.protocol.CanvasPageFrame
import dev.pi.remote.protocol.CanvasStrokeBBox

internal data class AiAskRequest(
    val region: CanvasStrokeBBox? = null,
    val page: CanvasPageFrame? = null,
    val focusNodeIds: List<String> = emptyList(),
)

internal fun AiAskRequest.includes(box: CanvasStrokeBBox): Boolean =
    region == null || (box.maxX >= region.minX && box.minX <= region.maxX && box.maxY >= region.minY && box.minY <= region.maxY)

internal fun AiAskRequest.needsAssets(board: CanvasBoardSnapshot): Set<String> =
    board.media().filter { includes(it.bounds) }.mapTo(linkedSetOf()) { it.path }

@Composable
internal fun CanvasAskSheet(
    board: CanvasBoardSnapshot, question: CanvasQuestion, marks: Boolean, unavailable: Boolean,
    ready: Boolean, sending: Boolean, onDraft: (String) -> Unit, onAttach: (Boolean) -> Unit,
    onConversation: (() -> Unit)?,
    onCapture: suspend (AiAskRequest) -> ByteArray?, onRefresh: () -> Unit, onRetry: () -> Unit,
    onSend: (Boolean) -> Unit, onDismiss: () -> Unit,
) {
    val target = question.focus
    val request = question.request
    val changed = !question.matches(board, marks)
    val blank = board.isEmptySheet
    val multiple = remember(board.pages, request) { request.spansPages(board) }
    val default = remember(question, request) { request.defaultImage(board, marks) }
    val image = !blank && (question.imageChoice ?: default)
    val scopeTitle = when {
        request.page != null -> request.page.displayTitle()
        request.focusNodeIds.size == 1 -> board.nodes.firstOrNull { it.id == request.focusNodeIds.first() }?.title
        !blank -> board.title
        else -> null
    }?.takeIf { it.isNotBlank() }
    val appliedPresets = remember(question.text) { question.text.lineSequence().map { it.trim() }.toSet() }
    val presets = if (blank) listOf(
        R.string.canvas_ask_plan to R.string.canvas_ask_flow_prompt,
        R.string.canvas_ask_compare to R.string.canvas_ask_compare_prompt,
        R.string.canvas_ask_organize to R.string.canvas_ask_organize_prompt,
    ) else listOf(
        R.string.canvas_submit_hint to R.string.canvas_ask_hint,
        R.string.canvas_submit_grade to R.string.canvas_ask_grade,
        R.string.canvas_submit_diagram to R.string.canvas_ask_diagram,
        R.string.canvas_submit_ui to R.string.canvas_ask_ui,
    )
    val error = when {
        unavailable -> R.string.canvas_ask_stale
        changed -> R.string.canvas_ask_changed
        !ready -> R.string.canvas_ask_offline
        else -> question.error
    }
    val canSend = !sending && !unavailable && !changed && (question.text.isNotBlank() || !ready)
    fun send() {
        if (canSend) {
            if (ready) onSend(image) else onRetry()
        }
    }
    PiSheet(onDismiss, dismissEnabled = !sending) {
        BoxWithConstraints(Modifier.fillMaxWidth().imePadding()) {
            val tight = maxHeight < 285.dp
            val tiny = maxHeight < 154.dp
            val showHelper = maxHeight >= 376.dp
            val columns = if (maxWidth > 530.dp) 4 else if (blank && maxWidth > 360.dp) 3 else 2
            Column(
                Modifier.fillMaxWidth().padding(horizontal = if (tight) 12.dp else 18.dp)
                    .padding(bottom = if (tight) 4.dp else 14.dp),
                verticalArrangement = Arrangement.spacedBy(if (tight) 4.dp else 10.dp),
            ) {
                if (!tight) Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f).padding(top = 5.dp)) {
                        Text(stringResource(R.string.canvas_ask_title), style = Pi.t.title, color = Pi.c.fg)
                        if (scopeTitle != null) Text(scopeTitle, style = Pi.t.meta, color = Pi.c.fg2,
                            maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    IconAction(PiIcons.X, stringResource(R.string.close), onDismiss, enabled = !sending)
                }
                if (!tiny) Column(Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (error != null) {
                        Text(stringResource(error), style = Pi.t.secondary, color = Pi.c.warn)
                        if (!unavailable && changed) QuietButton(stringResource(R.string.canvas_ask_renew),
                            onRefresh, color = Pi.c.blue, icon = PiIcons.Refresh, enabled = !sending)
                        if (error == R.string.canvas_ask_blocked && onConversation != null) {
                            QuietButton(stringResource(R.string.workspace_go_chat), onConversation,
                                color = Pi.c.blue, icon = PiIcons.ChevronRight)
                        }
                    }
                    if (unavailable) {
                        val context = LocalContext.current
                        QuietButton(stringResource(R.string.canvas_ask_copy), { context.copyText(question.text) },
                            color = Pi.c.blue, icon = PiIcons.Copy, enabled = question.text.isNotBlank())
                    } else if (blank) {
                        Text(stringResource(R.string.canvas_ask_no_content), style = Pi.t.secondary, color = Pi.c.fg2)
                    } else {
                        val options = buildList {
                            if (target.region != null) {
                                val label = when {
                                    target.page != null -> stringResource(R.string.canvas_ask_page, target.page.index + 1)
                                    target.focusNodeIds.size == 1 -> stringResource(R.string.canvas_ask_focus)
                                    else -> stringResource(R.string.canvas_ask_area)
                                }
                                add(AskScope.FOCUS.name to label)
                            }
                            add(AskScope.VIEW.name to stringResource(R.string.canvas_ask_visible))
                            add(AskScope.ALL.name to stringResource(R.string.canvas_ask_whole))
                        }
                        val scopeLabel = stringResource(R.string.canvas_ask_scope)
                        Segmented(options, question.scope.name, { question.select(AskScope.valueOf(it)) },
                            Modifier.semantics { contentDescription = scopeLabel }, fill = true, enabled = !sending)
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            val label = stringResource(R.string.canvas_ask_attach)
                            Text(label, Modifier.weight(1f), style = Pi.t.body, color = Pi.c.fg)
                            if (image) QuietButton(stringResource(R.string.canvas_ask_preview),
                                { question.previewOpen = true }, color = Pi.c.blue, icon = PiIcons.Eye,
                                enabled = !sending && !unavailable && !changed)
                            QuietSwitch(image, onAttach, label, enabled = !sending)
                        }
                        if (showHelper || image && multiple) Text(stringResource(when {
                            !image -> R.string.canvas_ask_no_image
                            multiple -> R.string.canvas_ask_crop_hint
                            else -> R.string.canvas_ask_attached
                        }), style = Pi.t.meta, color = if (multiple && image) Pi.c.warn else Pi.c.fg2)
                    }
                    if (!tight && !unavailable) {
                        if (showHelper) Text(stringResource(R.string.canvas_ask_presets), Modifier.padding(top = 4.dp), style = Pi.t.meta, color = Pi.c.fg2)
                        for (line in presets.chunked(columns)) {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                for ((label, preset) in line) {
                                    val prompt = stringResource(preset)
                                    val already = prompt in appliedPresets
                                    Row(Modifier.weight(1f).clip(RoundedCornerShape(12.dp)).background(Pi.c.surface)
                                        .clickable(enabled = !sending && !already, role = Role.Button) {
                                            onDraft(if (question.text.isBlank()) prompt else question.text.trimEnd() + "\n" + prompt)
                                        }.heightIn(min = 48.dp).padding(horizontal = 10.dp, vertical = 6.dp),
                                        verticalAlignment = Alignment.CenterVertically) {
                                        Text(stringResource(label), Modifier.weight(1f), style = Pi.t.secondary, color = Pi.c.fg)
                                        PiIcon(if (already) PiIcons.Check else PiIcons.Plus, if (already) Pi.c.blue else Pi.c.fg2, 15.dp)
                                    }
                                }
                            }
                        }
                    }
                }
                val hint = stringResource(if (blank) R.string.canvas_ask_drafting else R.string.canvas_ask_message)
                val draft = question.text
                val corner = RoundedCornerShape(16.dp)
                Row(Modifier.fillMaxWidth().clip(corner).background(Pi.c.bg).border(1.dp, Pi.c.line, corner)
                    .padding(start = 12.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
                    verticalAlignment = Alignment.Bottom) {
                    BasicTextField(
                        value = draft, onValueChange = onDraft, readOnly = sending,
                        maxLines = if (tiny) 1 else if (tight) 2 else 5,
                        modifier = Modifier.weight(1f).semantics { contentDescription = hint }
                            .onPreviewKeyEvent {
                                if (it.key == Key.Enter && (it.isCtrlPressed || it.isMetaPressed)) {
                                    if (it.type == KeyEventType.KeyUp) send()
                                    true
                                } else false
                            }.padding(vertical = 12.dp).heightIn(min = if (tight) 23.dp else 46.dp),
                        cursorBrush = SolidColor(Pi.c.blue), textStyle = Pi.t.body.copy(color = Pi.c.fg),
                        decorationBox = { field ->
                            Box(Modifier.fillMaxWidth()) {
                                if (draft.isEmpty()) Text(hint, style = Pi.t.body, color = Pi.c.fg3, maxLines = if (tiny) 1 else 2)
                                field()
                            }
                        },
                    )
                    val description = stringResource(if (!ready) R.string.conn_retry else if (sending) R.string.sending else R.string.send)
                    Box(Modifier.size(48.dp).clip(RoundedCornerShape(14.dp)).semantics { contentDescription = description }
                        .clickable(enabled = canSend, role = Role.Button, onClick = ::send).padding(4.dp)
                        .clip(RoundedCornerShape(12.dp)).background(if (canSend || sending) Pi.c.fg else Pi.c.surface),
                        contentAlignment = Alignment.Center) {
                        if (sending) Spinner(Pi.c.bg, 17.dp)
                        else PiIcon(if (ready) PiIcons.ArrowUp else PiIcons.Refresh, if (canSend) Pi.c.bg else Pi.c.fg3, 20.dp)
                    }
                }
            }
        }
    }
    if (question.previewOpen && image && !unavailable && !changed) {
        ShotPreview(question, request, onCapture, onDismiss = { question.previewOpen = false })
    }
}

@Composable
private fun ShotPreview(
    question: CanvasQuestion, request: AiAskRequest, capture: suspend (AiAskRequest) -> ByteArray?, onDismiss: () -> Unit,
) {
    var bitmap by remember { mutableStateOf<ImageBitmap?>(null) }
    var size by remember { mutableStateOf(0) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(question, request) {
        val bytes = capture(request)
        if (bytes != null) {
            bitmap = withContext(Dispatchers.Default) {
                runCatching { BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap() }.getOrNull()
            }
            size = (bytes.size + 1023) / 1024
        }
        failed = bitmap == null
    }
    Dialog(onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        DialogBars(dark = true)
        Column(Modifier.fillMaxSize().background(Color.Black).safeDrawingPadding()) {
            val title = stringResource(R.string.canvas_ask_preview)
            val visual = bitmap
            Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(if (visual == null) title else stringResource(R.string.canvas_ask_preview_size, visual.width, visual.height, size),
                    Modifier.weight(1f), style = Pi.t.secondary, color = Color.White)
                IconAction(PiIcons.X, stringResource(R.string.close), onDismiss, Color.White)
            }
            Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
                when {
                    visual != null -> ZoomableImage(visual, {}, onDismiss, title)
                    failed -> Text(stringResource(question.error ?: R.string.canvas_ask_bad_image),
                        Modifier.padding(22.dp), style = Pi.t.body, color = Color.White)
                    else -> Text(stringResource(R.string.canvas_ask_loading), style = Pi.t.body, color = Color.White)
                }
            }
        }
    }
}
