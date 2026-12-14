package dev.pi.remote.app.ui.session

import android.widget.Toast
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.data.MessageExport
import dev.pi.remote.app.data.PromptAttachments
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.ConfirmActionContent
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.OptionAction
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.Segmented
import dev.pi.remote.app.ui.copyText
import dev.pi.remote.app.ui.inbox.compactPreview
import dev.pi.remote.app.ui.rich.MermaidSource
import dev.pi.remote.app.ui.rich.RichContent
import dev.pi.remote.canvas.CanvasQuote
import dev.pi.remote.protocol.Turn
import kotlinx.coroutines.launch

/** Keep the exact wire text accessible. A regular share must not append private attachment paths
 * or canvas tool instructions to what the reader saw. Markdown replies stay untouched. */
internal data class MessageBody(
    val original: String, val text: String, val files: List<String> = emptyList(), val quote: CanvasQuote? = null,
) {
    val display = text.ifBlank { files.joinToString("\n") }
    val extra get() = quote != null || files.isNotEmpty()
}

internal fun Turn.messageBody(part: MessagePart): MessageBody {
    if (part == MessagePart.Answer) return MessageBody(answer, answer)
    val (body, files) = PromptAttachments.split(user.text)
    val (prompt, quote) = CanvasQuote.split(body)
    return MessageBody(user.text, prompt, files.map { it.name }, quote)
}

@Composable
private fun shareLabel(text: String, extra: Boolean) = stringResource(when {
    MessageExport.asFile(text) -> R.string.message_share_file
    extra -> R.string.message_share_body
    else -> R.string.msg_share
})

@Composable
private fun shareAction(text: String, onShared: () -> Unit = {}): () -> Unit {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    return {
        if (!busy) {
            busy = true
            scope.launch {
                try {
                    if (MessageExport.share(context, text)) onShared()
                    else Toast.makeText(context, R.string.message_share_failed, Toast.LENGTH_SHORT).show()
                } finally { busy = false }
            }
        }
    }
}

/** Live reading and plain-source selection share the same turn. Never save a message in the bundle. */
@Composable
fun MessageViewer(
    turn: Turn, part: MessagePart, mermaid: MermaidSource?, onDismiss: () -> Unit,
    onCanvas: ((CanvasQuote) -> Unit)? = null,
) {
    val context = LocalContext.current
    val body = remember(turn.user.text, turn.answer, part) { turn.messageBody(part) }
    var raw by rememberSaveable(turn.id, part) { mutableStateOf(false) }
    val canSwitch = body.extra || part == MessagePart.Answer
    val text = if (raw) body.original else body.display
    ReaderDialog(onDismiss) {
        Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
            Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                IconAction(PiIcons.X, stringResource(R.string.close), onDismiss)
                ReaderTitle(
                    stringResource(if (part == MessagePart.User) R.string.msg_user else R.string.msg_answer),
                    turn.meta?.model?.substringAfterLast('/')?.takeIf { part == MessagePart.Answer },
                    Modifier.weight(1f).padding(start = 6.dp),
                )
                IconAction(PiIcons.Copy, stringResource(if (raw) R.string.message_copy_raw else R.string.copy),
                    { context.copyText(text) }, enabled = text.isNotBlank())
                IconAction(PiIcons.Share, shareLabel(text, !raw && body.extra), shareAction(text), enabled = text.isNotBlank())
            }
            Hairline()
            if (canSwitch) {
                Segmented(
                    listOf("body" to stringResource(if (part == MessagePart.Answer) R.string.message_formatted else R.string.message_display),
                        "raw" to stringResource(R.string.message_raw)),
                    if (raw) "raw" else "body", { raw = it == "raw" },
                    Modifier.widthIn(max = 400.dp).fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp), fill = true,
                )
            }
            key(raw) {
                Column(
                    Modifier.widthIn(max = 760.dp).fillMaxSize().verticalScroll(rememberScrollState())
                        .padding(horizontal = 18.dp, vertical = 14.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    if (raw && body.extra) Text(stringResource(R.string.message_raw_hint), style = Pi.t.secondary, color = Pi.c.fg2)
                    if (!raw && body.text.isNotBlank() && body.files.isNotEmpty()) {
                        Text(body.files.joinToString(" · "), style = Pi.t.secondary, color = Pi.c.fg2)
                    }
                    SelectionContainer {
                        if (!raw && part == MessagePart.Answer) RichContent(text, streaming = turn.running, mermaid = mermaid)
                        else Text(text, style = if (raw) Pi.t.mono else Pi.t.body, color = Pi.c.fg)
                    }
                    val quote = body.quote
                    if (!raw && quote != null && onCanvas != null) {
                        QuietButton(stringResource(R.string.quote_label, quote.version), {
                            onDismiss()
                            onCanvas(quote)
                        }, icon = PiIcons.Board, color = Pi.c.blue)
                    }
                }
            }
        }
    }
}

@Composable
fun MessageActionsSheet(
    turn: Turn,
    part: MessagePart,
    canEdit: Boolean,
    onFullscreen: () -> Unit,
    onEdit: (String) -> Unit,
    onDismiss: () -> Unit,
    rewindLater: Int? = null,
    onRewind: () -> Unit = {},
    onFork: (() -> Unit)? = null,
) {
    var confirm by remember(turn.anchor, rewindLater) { mutableStateOf(false) }
    val context = LocalContext.current
    val body = remember(turn.user.text, turn.answer, part) { turn.messageBody(part) }
    val text = body.display
    PiSheet(onDismiss) {
        if (confirm && rewindLater != null) {
            val hint = if (rewindLater > 0) stringResource(R.string.msg_rewind_hint_more, rewindLater)
                else stringResource(R.string.msg_rewind_hint)
            ConfirmActionContent(
                stringResource(R.string.message_rewind_check),
                hint + "\n\n" + stringResource(R.string.message_rewind_note),
                stringResource(R.string.msg_rewind_confirm), { onRewind(); onDismiss() }, { confirm = false },
                enabled = composerTouchReady(true),
            )
        } else Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 10.dp)) {
            val preview = remember(text) { compactPreview(text.take(260)) }
            if (preview.isNotEmpty()) Text(
                preview, style = Pi.t.secondary, color = Pi.c.fg2, maxLines = 2, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(bottom = 12.dp),
            )
            Hairline()
            OptionAction(PiIcons.Copy, stringResource(if (body.extra) R.string.message_copy_body else R.string.copy),
                { if (context.copyText(text)) onDismiss() }, enabled = text.isNotBlank())
            OptionAction(PiIcons.TextSelect, stringResource(R.string.msg_select), onFullscreen, navigate = true)
            OptionAction(PiIcons.Share, shareLabel(text, body.extra), shareAction(text, onDismiss), enabled = text.isNotBlank())
            if (part == MessagePart.User && canEdit && body.text.isNotBlank()) {
                OptionAction(PiIcons.Pencil, stringResource(R.string.message_edit_text), { onEdit(body.text); onDismiss() })
            }
            if (onFork != null || rewindLater != null) Hairline()
            if (onFork != null) OptionAction(PiIcons.Fork, stringResource(R.string.msg_fork), { onFork(); onDismiss() })
            if (rewindLater != null) OptionAction(PiIcons.Undo, stringResource(R.string.msg_rewind),
                { confirm = true }, tint = Pi.c.bad)
        }
    }
}
