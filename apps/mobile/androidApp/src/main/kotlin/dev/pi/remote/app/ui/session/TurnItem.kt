package dev.pi.remote.app.ui.session

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import dev.pi.remote.app.ui.QuietButton
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.runtime.remember
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import dev.pi.remote.R
import dev.pi.remote.app.data.PromptAttachments
import dev.pi.remote.canvas.CanvasQuote
import dev.pi.remote.app.data.ImageSource
import dev.pi.remote.app.data.LocalAttachmentImages
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.linkify
import dev.pi.remote.app.ui.ShimmerText
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.app.ui.countsLine
import dev.pi.remote.app.ui.dividerLabel
import dev.pi.remote.app.ui.rich.MermaidSource
import dev.pi.remote.app.ui.rich.RichContent
import dev.pi.remote.app.ui.verbFor
import dev.pi.remote.app.ui.workedLine
import dev.pi.remote.protocol.ProseStep
import dev.pi.remote.protocol.Step
import dev.pi.remote.protocol.ThinkingStep
import dev.pi.remote.protocol.ToolStep
import dev.pi.remote.protocol.Turn
import dev.pi.remote.text.formatClock
import dev.pi.remote.text.formatDuration
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull

@Immutable
data class TurnCallbacks(
    val onToggle: (String) -> Unit,
    val onStep: (Turn, ToolStep) -> Unit,
    val onFile: (Turn, String) -> Unit,
    /** Tap on a message: open it full screen. */
    val onOpen: (Turn, MessagePart) -> Unit = { _, _ -> },
    /** Long-press on a message: copy / select / share / edit. */
    val onActions: (Turn, MessagePart) -> Unit = { _, _ -> },
    val onCanvas: ((CanvasQuote) -> Unit)? = null,
    val onActivity: (String) -> Unit = {},
)

enum class MessagePart { User, Answer }

fun categoryIcon(category: String): ImageVector = when (category) {
    "read" -> PiIcons.Eye
    "edit" -> PiIcons.Pencil
    "write" -> PiIcons.File
    "run" -> PiIcons.Terminal
    "search" -> PiIcons.Search
    else -> PiIcons.Sparkles
}

/**
 * One turn: user message → collapsed activity → answer → files touched. Completed turns show one
 * activity line (expand on tap); the running turn shows live status plus its last three steps.
 */
@Composable
fun TurnItem(
    turn: Turn,
    expanded: Boolean,
    divider: Long?,
    now: Long,
    mermaid: MermaidSource?,
    cb: TurnCallbacks,
    showIntermediateMessages: Boolean = false,
) {
    val haptic = LocalHapticFeedback.current
    Column(Modifier.fillMaxWidth().padding(horizontal = 18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        divider?.let {
            Text(dividerLabel(it), style = Pi.t.small.copy(color = Pi.c.fg3), modifier = Modifier.align(Alignment.CenterHorizontally).padding(top = 4.dp))
        }
        if (turn.user.text.isNotBlank()) {
            UserBubble(
                turn.user.text,
                Modifier.combinedClickable(
                    interactionSource = null,
                    indication = null,
                    onClick = { cb.onOpen(turn, MessagePart.User) },
                    onLongClick = {
                        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                        cb.onActions(turn, MessagePart.User)
                    },
                ),
                onCanvas = cb.onCanvas,
            )
        }
        if (turn.steps.isNotEmpty() || turn.running) {
            if (turn.running) LiveActivity(turn, now, cb, showIntermediateMessages) else ActivityRow(turn, expanded, cb)
            if (expanded && !turn.running) {
                StepList(turn, turn.steps, cb, showIntermediateMessages = showIntermediateMessages)
            } else if (!turn.running) {
                val proseSteps = settledIntermediateProse(turn.steps, showIntermediateMessages)
                if (proseSteps.isNotEmpty()) {
                    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        for (prose in proseSteps) {
                            RichContent(prose.text, streaming = false, mermaid = mermaid)
                        }
                    }
                }
            }
        }
        if (turn.answer.isNotBlank()) {
            // Links, code-copy and pi-ui controls inside consume their own taps first.
            RichContent(
                turn.answer, streaming = turn.running, mermaid = mermaid,
                modifier = Modifier.combinedClickable(
                    interactionSource = null,
                    indication = null,
                    onClick = { cb.onOpen(turn, MessagePart.Answer) },
                    onLongClick = {
                        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                        cb.onActions(turn, MessagePart.Answer)
                    },
                ),
            )
        }
        turn.error?.let { e ->
            Row(verticalAlignment = Alignment.Top) {
                PiIcon(if (e.kind == "aborted") PiIcons.Pause else PiIcons.Alert, if (e.kind == "aborted") Pi.c.fg3 else Pi.c.bad, 14.dp, Modifier.padding(top = 2.dp))
                Spacer(Modifier.width(7.dp))
                Text(e.text, style = Pi.t.secondary.copy(color = if (e.kind == "aborted") Pi.c.fg3 else Pi.c.bad), maxLines = 4, overflow = TextOverflow.Ellipsis)
            }
        }
        if (!turn.running && turn.files.isNotEmpty()) FileList(turn, cb)
        if (!turn.running) {
            val duration = turn.durationMs?.takeIf { turn.steps.isEmpty() }?.let(::formatDuration)
            val meta = listOfNotNull(turn.meta?.model?.substringAfter('/'), turn.meta?.thinking?.replaceFirstChar { it.uppercase() }, duration).joinToString(" · ")
            if (meta.isNotEmpty()) Text(meta, style = Pi.t.meta.copy(color = Pi.c.fg3))
        }
    }
}

/** The phone's own message before the host echoes it back as a turn. */
@Composable
fun PendingBubble(text: String) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 18.dp), horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        UserBubble(text, dim = true)
        Text(stringResource(R.string.sending), style = Pi.t.meta.copy(color = Pi.c.fg3))
    }
}

/** User message, right-aligned; attachment paths render as small chips above the text. */
@Composable
fun UserBubble(
    text: String, modifier: Modifier = Modifier, dim: Boolean = false, onCanvas: ((CanvasQuote) -> Unit)? = null,
) {
    val (message, refs) = remember(text) { PromptAttachments.split(text) }
    val (body, quote) = remember(message) { CanvasQuote.split(message) }
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.End) {
      Column(modifier, horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        val loader = LocalAttachmentImages.current
        val images = if (loader != null) refs.filter { it.isImage } else emptyList()
        val chips = refs - images.toSet()
        if (images.isNotEmpty()) {
            var viewing by rememberSaveable(text) { mutableStateOf<Int?>(null) }
            Row(Modifier.widthIn(max = 318.dp).horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                images.take(4).forEachIndexed { i, r ->
                    val src = remember(r.path) { ImageSource.Remote(r.path) }
                    val thumb by produceState<ImageBitmap?>(null, src, loader) {
                        value = null
                        value = loader?.thumb(src)
                    }
                    Box(
                        (if (images.size == 1) Modifier.size(206.dp, 126.dp) else Modifier.size(68.dp))
                            .clip(RoundedCornerShape(10.dp)).background(Pi.c.surface)
                            .border(1.dp, Pi.c.line, RoundedCornerShape(10.dp)).clickable(role = Role.Image) { viewing = i }
                            .semantics { contentDescription = r.name },
                        contentAlignment = Alignment.Center,
                    ) {
                        thumb?.let { Image(it, null, contentScale = if (images.size == 1) ContentScale.Fit else ContentScale.Crop, modifier = Modifier.fillMaxSize()) }
                            ?: PiIcon(PiIcons.Image, Pi.c.fg3, 16.dp)
                        if (i == 3 && images.size > 4) {
                            Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.45f)), contentAlignment = Alignment.Center) {
                                Text("+${images.size - 4}", style = Pi.t.bodyMedium.copy(color = Color.White))
                            }
                        }
                    }
                }
            }
            viewing?.let { start -> ImageViewer(images.map { ImageSource.Remote(it.path) }, start, onDismiss = { viewing = null }) }
        }
        if (chips.isNotEmpty()) {
            Row(Modifier.widthIn(max = 318.dp).horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                for (r in chips) {
                    Row(
                        Modifier.clip(RoundedCornerShape(8.dp)).border(1.dp, Pi.c.line, RoundedCornerShape(8.dp)).padding(horizontal = 8.dp, vertical = 5.dp).widthIn(max = 140.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        PiIcon(if (r.isImage) PiIcons.Image else PiIcons.File, Pi.c.fg3, 13.dp)
                        Spacer(Modifier.width(5.dp))
                        Text(r.name, style = Pi.t.meta.copy(color = Pi.c.fg2), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
        if (body.isNotBlank() || quote != null) {
            Column(Modifier.widthIn(max = 382.dp).clip(RoundedCornerShape(18.dp)).background(Pi.c.surface)
                .padding(horizontal = 14.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                if (body.isNotBlank()) Text(remember(body) { linkify(body) }, style = Pi.t.body,
                    color = if (dim) Pi.c.fg2 else Pi.c.fg)
                if (quote != null) {
                    val detail = when {
                        quote.page != null -> stringResource(R.string.quote_page, requireNotNull(quote.page))
                        quote.cards.size == 1 -> stringResource(R.string.quote_single)
                        quote.cards.isNotEmpty() -> stringResource(R.string.quote_card, quote.cards.size)
                        quote.region != null -> stringResource(R.string.quote_area)
                        else -> stringResource(R.string.quote_board)
                    }
                    val action = stringResource(R.string.chat_open_canvas)
                    Row(Modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(10.dp))
                        .then(if (onCanvas == null) Modifier else Modifier.clickable(
                            role = Role.Button, onClickLabel = action, onClick = { onCanvas(quote) })),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        PiIcon(PiIcons.Board, Pi.c.blue, 18.dp)
                        Text(stringResource(R.string.quote_label, quote.version) + " · " + detail,
                            style = Pi.t.secondary, color = Pi.c.blue, modifier = Modifier.weight(1f, fill = false))
                        if (onCanvas != null) PiIcon(PiIcons.ChevronRight, Pi.c.blue, 14.dp)
                    }
                }
            }
        }
      }
    }
}

@Composable
private fun DiffStat(add: Int, del: Int) {
    Row {
        if (add > 0) Text("+$add", style = Pi.t.monoSmall.copy(color = Pi.c.ok))
        if (add > 0 && del > 0) Spacer(Modifier.width(5.dp))
        if (del > 0) Text("−$del", style = Pi.t.monoSmall.copy(color = Pi.c.bad))
    }
}

@Composable
private fun ActivityRow(turn: Turn, expanded: Boolean, cb: TurnCallbacks) {
    val angle by animateFloatAsState(if (expanded) 90f else 0f, label = "chev")
    val add = turn.files.sumOf { it.add }
    val del = turn.files.sumOf { it.del }
    val large = turn.steps.size > INLINE_STEPS
    val failed = maxOf(turn.activity.failed, remember(turn.steps) { turn.steps.count { it is ToolStep && it.failed } })
    val state = if (large) stringResource(R.string.detail_summary, turn.steps.size)
        else stringResource(if (expanded) R.string.collapse else R.string.expand)
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Button) {
            if (large) cb.onActivity(turn.id) else cb.onToggle(turn.id)
        }.semantics { stateDescription = state },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        PiIcon(PiIcons.ChevronRight, Pi.c.fg3, 14.dp, Modifier.rotate(angle))
        Spacer(Modifier.width(6.dp))
        Text(workedLine(turn.durationMs, turn.activity.counts), style = Pi.t.secondary.copy(color = Pi.c.fg2), modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (failed > 0) Text(stringResource(R.string.detail_failures, failed), style = Pi.t.meta, color = Pi.c.bad,
            modifier = Modifier.padding(horizontal = 6.dp))
        DiffStat(add, del)
    }
}

internal fun liveActivitySteps(steps: List<Step>, showIntermediateMessages: Boolean): List<Step> {
    val recentStepIds = steps.asReversed()
        .asSequence()
        .filter { it !is ProseStep }
        .take(3)
        .map { it.id }
        .toSet()
    return steps.filter {
        it.id in recentStepIds || (showIntermediateMessages && it is ProseStep && it.text.isNotBlank())
    }
}

internal fun settledIntermediateProse(steps: List<Step>, showIntermediateMessages: Boolean): List<ProseStep> {
    if (!showIntermediateMessages) return emptyList()
    return steps.filterIsInstance<ProseStep>().filter { it.text.isNotBlank() }
}

@Composable
private fun LiveActivity(turn: Turn, now: Long, cb: TurnCallbacks, showIntermediateMessages: Boolean) {
    val elapsed = turn.startedAt?.let { formatClock(now - it) }
    Row(Modifier.fillMaxWidth().heightIn(min = 30.dp), verticalAlignment = Alignment.CenterVertically) {
        Spinner()
        Spacer(Modifier.width(6.dp))
        val counts = countsLine(turn.activity.counts)
        Text(listOf(stringResource(R.string.act_working), counts).filter { it.isNotEmpty() }.joinToString(" · "), style = Pi.t.secondary.copy(color = Pi.c.fg2), modifier = Modifier.weight(1f), maxLines = 1)
        elapsed?.let { Text(it, style = Pi.t.monoSmall.copy(color = Pi.c.fg3)) }
    }
    val recent = remember(turn.steps, showIntermediateMessages) { liveActivitySteps(turn.steps, showIntermediateMessages) }
    if (recent.isNotEmpty()) StepList(turn, recent, cb, liveId = turn.activity.live, showIntermediateMessages = showIntermediateMessages)
    if (turn.steps.size > INLINE_STEPS) {
        QuietButton(stringResource(R.string.detail_summary, turn.steps.size), { cb.onActivity(turn.id) }, color = Pi.c.blue)
    }
}

@Composable
private fun StepList(
    turn: Turn,
    steps: List<Step>,
    cb: TurnCallbacks,
    liveId: String? = null,
    showIntermediateMessages: Boolean = false,
) {
    Column(Modifier.fillMaxWidth().padding(start = 16.dp)) {
        for (s in steps) key(s.id) {
            ActivityStep(s, liveId, showIntermediateMessages) { cb.onStep(turn, it) }
        }
    }
}

@Composable
internal fun ActivityStep(s: Step, liveId: String?, showIntermediateMessages: Boolean, onTool: (ToolStep) -> Unit) {
    when (s) {
        is ThinkingStep -> ThinkingRow(s, live = s.id == liveId)
        is ToolStep -> {
            val right: String? = when {
                s.status == "running" -> null
                s.category == "run" -> {
                    val ok = !s.failed
                    stringResource(if (ok) R.string.step_ok else R.string.step_failed) + (s.ms?.let { " · ${formatDuration(it)}" } ?: "")
                }
                s.status == "error" -> stringResource(R.string.step_failed)
                else -> null
            }
            val add = (s.node.fields["add"] as? JsonPrimitive)?.intOrNull
            val del = (s.node.fields["del"] as? JsonPrimitive)?.intOrNull
            StepRow(
                categoryIcon(s.category),
                if (s.category == "other") s.toolName else verbFor(s.category),
                s.node.title,
                right,
                live = s.status == "running",
                add = add,
                del = del,
                failed = s.failed,
                onClick = { onTool(s) },
            )
        }
        is ProseStep -> if (s.text.isNotBlank()) Text(
            if (showIntermediateMessages) s.text else s.text.lineSequence().firstOrNull { it.isNotBlank() }.orEmpty(),
            style = Pi.t.secondary.copy(color = if (showIntermediateMessages) Pi.c.fg2 else Pi.c.fg3),
            maxLines = if (showIntermediateMessages) Int.MAX_VALUE else 2,
            overflow = if (showIntermediateMessages) TextOverflow.Clip else TextOverflow.Ellipsis,
            modifier = Modifier.padding(vertical = 4.dp, horizontal = 0.dp),
        )
    }
}

/** Thinking step: tap to read the reasoning; while live, its last lines show underneath. */
@Composable
private fun ThinkingRow(s: ThinkingStep, live: Boolean) {
    var open by rememberSaveable(s.id) { mutableStateOf(false) }
    val hasText = s.text.isNotBlank()
    val angle by animateFloatAsState(if (open) 90f else 0f, label = "think")
    val line = Pi.c.line
    Column(Modifier.fillMaxWidth()) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = if (hasText) 48.dp else 32.dp).clickable(enabled = hasText, role = Role.Button) { open = !open },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            PiIcon(PiIcons.Bulb, Pi.c.fg3, 14.dp)
            Spacer(Modifier.width(9.dp))
            val label = if (live) stringResource(R.string.thinking_live) else stringResource(R.string.thought_for, s.ms?.let(::formatDuration) ?: "…")
            if (live) ShimmerText(label, Pi.t.secondary) else Text(label, style = Pi.t.secondary.copy(color = Pi.c.fg2))
            Spacer(Modifier.weight(1f))
            if (hasText) PiIcon(PiIcons.ChevronRight, Pi.c.fg3, 12.dp, Modifier.rotate(angle))
        }
        when {
            open -> SelectionContainer {
                Text(
                    s.text.trim(), style = Pi.t.secondary.copy(color = Pi.c.fg3),
                    modifier = Modifier.padding(start = 23.dp, bottom = 6.dp).drawBehind {
                        drawLine(line, Offset(-9.dp.toPx(), 0f), Offset(-9.dp.toPx(), size.height), 1.dp.toPx())
                    },
                )
            }
            live && hasText -> Text(
                s.text.trim().lines().filter { it.isNotBlank() }.takeLast(2).joinToString("\n"),
                style = Pi.t.meta.copy(color = Pi.c.fg3), maxLines = 2, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(start = 23.dp, bottom = 4.dp),
            )
        }
    }
}

@Composable
private fun StepRow(icon: ImageVector, verb: String, target: String?, right: String?, live: Boolean, add: Int? = null, del: Int? = null, failed: Boolean = false, onClick: (() -> Unit)? = null) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = if (onClick == null) 32.dp else 48.dp).then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        PiIcon(icon, if (failed) Pi.c.bad else Pi.c.fg3, 14.dp)
        Spacer(Modifier.width(9.dp))
        val label = Modifier.widthIn(max = 112.dp)
        if (live) ShimmerText(verb, Pi.t.secondary, label)
        else Text(verb, style = Pi.t.secondary, color = Pi.c.fg2, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = label)
        if (target != null) {
            Spacer(Modifier.width(9.dp))
            val path = Modifier.weight(1f).padding(end = 6.dp)
            if (live) ShimmerText(target, Pi.t.monoSmall, path)
            else Text(target, style = Pi.t.mono, color = Pi.c.fg, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = path)
        } else Spacer(Modifier.weight(1f))
        if (add != null || del != null) DiffStat(add ?: 0, del ?: 0)
        right?.let { Text(it, style = Pi.t.meta.copy(color = if (failed) Pi.c.bad else Pi.c.fg3)) }
    }
}

@Composable
private fun FileList(turn: Turn, cb: TurnCallbacks) {
    var visible by rememberSaveable(turn.id) { mutableIntStateOf(5) }
    Column {
        Hairline()
        for (f in turn.files.take(visible)) {
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Button) { cb.onFile(turn, f.path) }, verticalAlignment = Alignment.CenterVertically) {
                PiIcon(PiIcons.File, Pi.c.fg3, 14.dp)
                Spacer(Modifier.width(9.dp))
                Text(f.path, style = Pi.t.mono, color = Pi.c.fg, maxLines = 2,
                    overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f).padding(end = 8.dp))
                DiffStat(f.add, f.del)
            }
            Hairline()
        }
        if (turn.files.size > visible) {
            QuietButton(stringResource(R.string.detail_more_files, turn.files.size - visible),
                { visible += 16 }, color = Pi.c.blue, icon = PiIcons.ChevronDown)
        }
    }
}
