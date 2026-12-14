package dev.pi.remote.app.ui.session

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isMetaPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.OptionAction
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.SheetTitle
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.content.MediaType
import androidx.compose.foundation.content.consume
import androidx.compose.foundation.content.contentReceiver
import androidx.compose.foundation.content.hasMediaType
import dev.pi.remote.R
import dev.pi.remote.app.data.Attachment
import dev.pi.remote.app.data.OutboxEntry
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.protocol.PromptQueue

@Composable
internal fun composerTouchReady(focused: Boolean): Boolean {
    var ready by remember(focused) { mutableStateOf(false) }
    LaunchedEffect(focused) {
        if (focused) {
            kotlinx.coroutines.delay(android.view.ViewConfiguration.getDoubleTapTimeout().toLong() + 80L)
            ready = true
        }
    }
    return ready
}

/**
 * Bottom composer. Idle: send = new prompt. Running: send steers the run, long-press queues a
 * follow-up, and the stop button aborts. Model · thinking and tools open their sheets.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun Composer(
    text: TextFieldValue,
    onText: (TextFieldValue) -> Unit,
    running: Boolean,
    /** Connected and allowed to write: sending and stopping need it. */
    enabled: Boolean,
    /** Allowed to write at all (operator role). Typing and attaching work while reconnecting. */
    editable: Boolean = enabled,
    modelLabel: String,
    thinkingLabel: String? = null,
    onThinking: () -> Unit = {},
    toolsOn: Int,
    queue: PromptQueue?,
    onSend: (mode: String) -> Unit,
    onStop: () -> Unit,
    /** Stop sent, run not settled yet. */
    stopping: Boolean = false,
    /** Pull queued messages back into the composer. */
    onDequeue: () -> Unit = {},
    /** Commands for inline `/` suggestions. */
    slashItems: List<SlashItem> = emptyList(),
    onSlashPick: (SlashItem) -> Unit = {},
    /** Open the full command panel. */
    onCommands: () -> Unit = {},
    /** Open the project file picker (`@` mentions). */
    onFiles: () -> Unit = {},
    onModel: () -> Unit,
    onTools: () -> Unit,
    attachments: List<Attachment> = emptyList(),
    onAttach: () -> Unit = {},
    onRemoveAttachment: (String) -> Unit = {},
    onRetryAttachment: (String) -> Unit = {},
    /** Images pasted or inserted from the keyboard (GIF/sticker keyboards, clipboard). */
    onReceiveUris: (List<android.net.Uri>) -> Unit = {},
    /** Active persona has an explicit shortcut. Inactive personas remain in the add menu. */
    purgeDraft: Boolean = false,
    purgeLabel: String? = null,
    onTogglePurge: (() -> Unit)? = null,
    onOpenPurge: (() -> Unit)? = null,
    onEditQueued: ((Int) -> Unit)? = null,
    onRemoveQueued: ((Int) -> Unit)? = null,
    outbox: List<OutboxEntry> = emptyList(),
    onEditOutbox: ((String) -> Unit)? = null,
    onCancelOutbox: ((String) -> Unit)? = null,
    onRetryOutbox: ((String) -> Unit)? = null,
    sendingId: String? = null,
    /** Drafts with completed uploads can queue too: they already have a host path. */
    canQueueOffline: Boolean = false,
) {
    // Sheets can place an "Add to draft" action right over Send. Ignore the second
    // tap of the same gesture after this window regains focus, including Stop.
    val touchReady = composerTouchReady(LocalWindowInfo.current.isWindowFocused)
    var focused by remember { mutableStateOf(false) }
    var later by rememberSaveable(running) { mutableStateOf(false) }
    var timing by remember { mutableStateOf(false) }
    var showFiles by rememberSaveable { mutableStateOf(false) }
    val haptic = LocalHapticFeedback.current
    val uploading = attachments.count { it.status == Attachment.Status.Uploading }
    val failed = attachments.any { it.status == Attachment.Status.Failed }
    val offline = !enabled && canQueueOffline && editable && attachments.all { it.stored() != null }
    val canSend = (enabled || offline) && editable && !stopping && !failed && uploading == 0 &&
        (text.text.isNotBlank() || attachments.isNotEmpty())
    val mode = when {
        !running -> "prompt"
        later -> "followUp"
        else -> "steer"
    }
    val sendDesc = stringResource(when {
        offline -> R.string.chat_offline
        !running -> R.string.send
        later -> R.string.chat_follow_up
        else -> R.string.send_steer
    })
    val alternative = stringResource(if (later) R.string.chat_steer else R.string.chat_follow_up)
    fun send(alternate: Boolean = false) {
        if (!canSend) return
        haptic.performHapticFeedback(if (alternate) HapticFeedbackType.LongPress else HapticFeedbackType.TextHandleMove)
        onSend(if (!alternate) mode else if (later) "steer" else "followUp")
        later = false
    }

    BoxWithConstraints(Modifier.fillMaxWidth().background(Pi.c.bg).padding(horizontal = 12.dp)) {
        val short = maxHeight < 215.dp
        val wide = maxWidth >= 500.dp
        val availableHeight = maxHeight
        val availableWidth = maxWidth
        Column(Modifier.fillMaxWidth().padding(vertical = if (maxHeight < 68.dp) 2.dp else 6.dp)) {
            val token = if (focused) slashToken(text) else null
            val suggestions = remember(token, text.text, slashItems) {
                token?.let { filterSlash(slashItems, text.text.substring(it.first, text.selection.end)) }.orEmpty()
            }
            // Give the editor and the send button first claim on height, including a landscape IME.
            Column(Modifier.weight(1f, fill = false).heightIn(max = if (short) 64.dp else 240.dp)) {
                if (token != null && suggestions.isNotEmpty()) {
                    SlashSuggestions(editable, suggestions, onSlashPick)
                } else Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                    MessageQueue(outbox, queue, sendingId, editable, enabled, onEditOutbox, onCancelOutbox, onRetryOutbox,
                        onDequeue, onEditQueued, onRemoveQueued)
                    if (!short && attachments.isNotEmpty()) Box(Modifier.padding(bottom = 8.dp)) {
                        ComposerFiles(attachments, onRemoveAttachment, onRetryAttachment)
                    }
                    if (purgeDraft && onOpenPurge != null && onTogglePurge != null && !short) {
                        Row(Modifier.fillMaxWidth().padding(start = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                            Row(Modifier.weight(1f).heightIn(min = 48.dp).clickable(enabled = editable, role = Role.Button,
                                onClick = onOpenPurge), verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                PiIcon(PiIcons.User, Pi.c.blue, 16.dp)
                                Text(purgeLabel ?: stringResource(R.string.chat_persona), style = Pi.t.secondary,
                                    color = Pi.c.blue, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                            IconAction(PiIcons.X, stringResource(R.string.chat_disable_persona), onTogglePurge,
                                size = 16.dp, enabled = editable)
                        }
                    }
                }
            }

            val shape = RoundedCornerShape(22.dp)
            val surface = Modifier.fillMaxWidth().clip(shape).background(Pi.c.card)
                .border(1.dp, if (focused) Pi.c.blue.copy(alpha = .6f) else Pi.c.line, shape)
            val label = stringResource(R.string.composer_label)
            val hint = stringResource(when {
                offline -> R.string.chat_offline_hint
                running && later -> R.string.chat_follow_hint
                running -> R.string.chat_running_hint
                else -> R.string.chat_empty_prompt
            })
            val editorHeight = minOf(if (short) 64.dp else 148.dp,
                (availableHeight - if (short) 12.dp else 116.dp).coerceAtLeast(48.dp))
            @Composable
            fun Editor(modifier: Modifier) {
                BasicTextField(
                    text, onText, enabled = editable, textStyle = Pi.t.body.copy(color = Pi.c.fg),
                    cursorBrush = SolidColor(Pi.c.blue),
                    modifier = modifier.heightIn(min = 48.dp, max = editorHeight)
                        .semantics { contentDescription = label }.onFocusChanged { focused = it.isFocused }
                        .onPreviewKeyEvent {
                            if (it.key == Key.Enter && (it.isCtrlPressed || it.isMetaPressed)) {
                                if (it.type == KeyEventType.KeyUp) send()
                                true
                            } else false
                        }
                        .contentReceiver { content ->
                            if (!content.hasMediaType(MediaType.Image)) return@contentReceiver content
                            val uris = mutableListOf<android.net.Uri>()
                            val rest = content.consume { item -> item.uri?.also { uris += it } != null }
                            if (uris.isNotEmpty()) onReceiveUris(uris)
                            rest
                        }.padding(horizontal = if (short) 4.dp else 16.dp, vertical = 12.dp),
                    decorationBox = { field ->
                        Box(contentAlignment = Alignment.CenterStart) {
                            if (text.text.isEmpty()) Text(hint, style = Pi.t.body, color = Pi.c.fg3,
                                maxLines = 1, overflow = TextOverflow.Ellipsis)
                            field()
                        }
                    },
                )
            }
            @Composable
            fun AddButton() {
                IconAction(PiIcons.Plus, stringResource(R.string.chat_more), onAttach,
                    size = 22.dp, enabled = editable)
            }
            @Composable
            fun SendButtons() {
                if (running) {
                    val stopDesc = stringResource(if (stopping) R.string.stopping else R.string.stop)
                    Box(Modifier.size(48.dp).clip(CircleShape)
                        .clickable(enabled = touchReady && enabled && !stopping, role = Role.Button) {
                            haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                            onStop()
                        }.semantics { contentDescription = stopDesc }
                        .padding(5.dp).border(1.dp, Pi.c.line, CircleShape),
                        contentAlignment = Alignment.Center) {
                        if (stopping) Spinner() else PiIcon(PiIcons.Stop, Pi.c.fg, 15.dp)
                    }
                }
                val uploadDesc = if (uploading != 0) stringResource(R.string.chat_upload, uploading) else sendDesc
                Box(Modifier.size(48.dp).clip(CircleShape)
                    .combinedClickable(enabled = touchReady && canSend, role = Role.Button, onClick = { send() },
                        onLongClickLabel = if (running) alternative else null,
                        onLongClick = if (running) ({ send(alternate = true) }) else null)
                    .semantics { contentDescription = uploadDesc }.padding(5.dp)
                    .clip(CircleShape).background(if (canSend && touchReady) Pi.c.fg else Pi.c.line),
                    contentAlignment = Alignment.Center) {
                    if (uploading > 0) Spinner(Pi.c.fg2, 17.dp)
                    else PiIcon(if (offline || (later && running)) PiIcons.Queue else PiIcons.ArrowUp,
                        if (canSend && touchReady) Pi.c.bg else Pi.c.fg3, 20.dp)
                }
            }

            Column(surface.padding(bottom = if (short) 0.dp else 5.dp)) {
                // Preserve the input connection when the keyboard changes the available height.
                Row(Modifier.fillMaxWidth().padding(horizontal = if (short) 4.dp else 0.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    if (short) {
                        AddButton()
                        if (attachments.isNotEmpty()) {
                            val label = stringResource(R.string.chat_chip_files, attachments.size)
                            Row(Modifier.heightIn(min = 48.dp).widthIn(min = 48.dp).clip(RoundedCornerShape(10.dp))
                                .clickable(role = Role.Button) { showFiles = true }
                                .semantics { contentDescription = label },
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterHorizontally)) {
                                PiIcon(if (failed) PiIcons.Alert else PiIcons.Paperclip, if (failed) Pi.c.bad else Pi.c.blue, 16.dp)
                                Text(attachments.size.toString(), style = Pi.t.bodyMedium, color = if (failed) Pi.c.bad else Pi.c.blue)
                            }
                        }
                    }
                    Editor(Modifier.weight(1f))
                    if (short) SendButtons()
                }
                if (!short) Row(Modifier.fillMaxWidth().padding(horizontal = 5.dp), verticalAlignment = Alignment.CenterVertically) {
                    AddButton()
                    if (wide) {
                        IconAction(PiIcons.Slash, stringResource(R.string.slash_open), onCommands, size = 18.dp)
                        IconAction(PiIcons.At, stringResource(R.string.files_open), onFiles, size = 18.dp, enabled = enabled)
                    }
                    Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
                        Row(Modifier.weight(1f, fill = false).heightIn(min = 48.dp).clip(RoundedCornerShape(12.dp))
                            .clickable(role = Role.Button, onClick = onModel).padding(horizontal = 6.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                            Text(modelLabel, style = Pi.t.secondary, color = Pi.c.fg2, maxLines = 1,
                                overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                            PiIcon(PiIcons.ChevronDown, Pi.c.fg3, 13.dp)
                        }
                        if (thinkingLabel != null && (!running || availableWidth >= 420.dp)) {
                            val desc = stringResource(R.string.chat_thinking, thinkingLabel)
                            Row(Modifier.heightIn(min = 48.dp).widthIn(min = 48.dp, max = if (wide) 106.dp else 85.dp)
                                .clip(RoundedCornerShape(12.dp)).clickable(role = Role.Button, onClick = onThinking)
                                .semantics { contentDescription = desc }.padding(horizontal = 8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterHorizontally)) {
                                PiIcon(PiIcons.Bulb, Pi.c.fg2, 16.dp)
                                if (availableWidth >= 324.dp) Text(thinkingLabel, style = Pi.t.secondary, color = Pi.c.fg2,
                                    maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                        if (wide) IconAction(PiIcons.Sliders, stringResource(R.string.tools_count, toolsOn), onTools, size = 18.dp)
                    }
                    if (running) {
                        val desc = stringResource(R.string.chat_mode)
                        Row(Modifier.heightIn(min = 48.dp).widthIn(min = 48.dp, max = 80.dp)
                            .clip(RoundedCornerShape(10.dp)).clickable(role = Role.Button) { timing = true }
                            .semantics { contentDescription = desc }.padding(horizontal = 8.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(stringResource(if (later) R.string.chat_later else R.string.chat_now),
                                style = Pi.t.secondary, color = Pi.c.blue, maxLines = 1, overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false))
                            PiIcon(PiIcons.ChevronDown, Pi.c.blue, 12.dp)
                        }
                    }
                    SendButtons()
                }
            }
        }
    }
    if (showFiles) PiSheet({ showFiles = false }) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                SheetTitle(stringResource(R.string.chat_chip_files, attachments.size), Modifier.weight(1f))
                IconAction(PiIcons.X, stringResource(R.string.close), { showFiles = false })
            }
            ComposerFiles(attachments, { if (attachments.size == 1) showFiles = false; onRemoveAttachment(it) }, onRetryAttachment)
        }
    }
    if (timing && running) PiSheet({ timing = false }) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp)) {
            SheetTitle(stringResource(R.string.chat_mode))
            OptionAction(PiIcons.ArrowUp, stringResource(R.string.chat_now), { later = false; timing = false },
                description = stringResource(R.string.chat_now_detail), tint = if (!later) Pi.c.blue else Pi.c.fg)
            OptionAction(PiIcons.Queue, stringResource(R.string.chat_later), { later = true; timing = false },
                description = stringResource(R.string.chat_later_detail), tint = if (later) Pi.c.blue else Pi.c.fg)
        }
    }
}
