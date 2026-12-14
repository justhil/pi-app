package dev.pi.remote.app.ui.canvas

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.data.CanvasOutboxEntry
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.Dot
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.PrimaryButton
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.QuietSwitch
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.net.LinkTier
import dev.pi.remote.protocol.CanvasBoardBg
import dev.pi.remote.protocol.CanvasBoardSnapshot
import dev.pi.remote.protocol.CanvasPageFrame
import dev.pi.remote.protocol.CanvasNodeWire
import dev.pi.remote.protocol.CanvasSummary

internal enum class BoardAction(val label: Int, val hint: Int) {
    CLOSE(R.string.canvas_close, R.string.canvas_close_hint),
    CLEAR(R.string.canvas_clear, R.string.canvas_clear_hint),
    CLEAR_INK(R.string.canvas_clear_ink, R.string.canvas_clear_ink_hint),
    CLEAR_AI(R.string.canvas_clear_grading, R.string.canvas_clear_grade_hint),
    DISCARD(R.string.canvas_discard, R.string.canvas_discard_hint),
}

internal data class CanvasDecision(
    val action: BoardAction, val board: CanvasSummary, val edits: List<CanvasOutboxEntry> = emptyList(),
)

@Composable
internal fun CanvasHeader(
    board: CanvasBoardSnapshot?, draft: Boolean, canWrite: Boolean, ready: Boolean, held: Boolean, stale: Boolean,
    busy: String?, pending: Int, added: Int, peers: Int, tier: LinkTier, canUndo: Boolean, canRedo: Boolean,
    onBack: () -> Unit, onBoards: () -> Unit, onUndo: () -> Unit, onRedo: () -> Unit,
    onSettings: () -> Unit, onAsk: () -> Unit,
) {
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val wide = maxWidth >= 480.dp
        val showAskText = maxWidth >= 354.dp && androidx.compose.ui.platform.LocalDensity.current.fontScale < 1.25f
        Row(
            Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(start = 2.dp, end = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconAction(PiIcons.ChevronLeft, stringResource(R.string.back), onBack)
            val listTitle = stringResource(R.string.canvas_open_list)
            Column(
                Modifier.weight(1f).clip(RoundedCornerShape(10.dp)).clickable(role = Role.Button, onClickLabel = listTitle, onClick = onBoards)
                    .heightIn(min = 48.dp).padding(horizontal = 4.dp, vertical = 4.dp),
                verticalArrangement = Arrangement.Center,
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        if (draft) stringResource(R.string.canvas_title) else board?.title ?: stringResource(R.string.canvas_title),
                        Modifier.weight(1f, false), style = Pi.t.title, color = Pi.c.fg, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    )
                    Spacer(Modifier.width(4.dp))
                    PiIcon(PiIcons.ChevronDown, if (added > 0) Pi.c.blue else Pi.c.fg2, 14.dp)
                }
                val (color, state) = when {
                    busy != null -> Pi.c.blue to busy
                    held -> Pi.c.warn to stringResource(R.string.canvas_held)
                    stale -> Pi.c.warn to stringResource(R.string.canvas_stopped)
                    !canWrite -> Pi.c.fg2 to stringResource(R.string.canvas_read_only)
                    pending > 0 -> (if (ready) Pi.c.blue else Pi.c.warn) to stringResource(R.string.canvas_unsent, pending)
                    !ready -> Pi.c.warn to stringResource(R.string.canvas_cached)
                    added == 1 -> Pi.c.blue to stringResource(R.string.canvas_added)
                    added > 1 -> Pi.c.blue to stringResource(R.string.canvas_many_added, added)
                    tier == LinkTier.SURVIVAL -> Pi.c.warn to stringResource(R.string.canvas_weak)
                    tier == LinkTier.CONSTRAINED -> Pi.c.fg2 to stringResource(R.string.canvas_compact)
                    peers >= 2 -> Pi.c.ok to stringResource(R.string.canvas_peers_live, peers)
                    board == null || draft -> Pi.c.fg3 to stringResource(R.string.canvas_blank)
                    else -> Pi.c.ok to stringResource(R.string.canvas_connected)
                }
                val version = board?.version?.takeIf { it > 1 }?.let { stringResource(R.string.canvas_short_version, it) }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    if (busy != null) Spinner(color, 11.dp) else Dot(color, 6.dp)
                    Text(listOfNotNull(version, state).joinToString(" · "), style = Pi.t.small,
                        color = if (held || stale || !ready) Pi.c.warn else if (added > 0 && color == Pi.c.blue) color else Pi.c.fg2,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            if (board != null) {
                if (canWrite) {
                    IconAction(PiIcons.Undo, stringResource(R.string.canvas_undo), onUndo, enabled = canUndo, size = 19.dp)
                    IconAction(PiIcons.Redo, stringResource(R.string.canvas_redo), onRedo, enabled = canRedo, size = 19.dp)
                }
                if (wide || !canWrite) IconAction(PiIcons.Sliders, stringResource(R.string.canvas_settings), onSettings)
                if (canWrite) {
                    val action = stringResource(if (held) R.string.canvas_handle else R.string.canvas_submit_ai)
                    Box(
                        Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp).clip(RoundedCornerShape(14.dp))
                            .clickable(enabled = busy == null, role = Role.Button, onClick = onAsk)
                            .semantics { contentDescription = action },
                        contentAlignment = Alignment.Center,
                    ) {
                        Row(
                            Modifier.clip(RoundedCornerShape(12.dp)).background(Pi.c.fg).padding(horizontal = 12.dp, vertical = 9.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            PiIcon(if (held) PiIcons.Copy else PiIcons.Question, Pi.c.bg, 17.dp)
                            if (showAskText) Text(action, style = Pi.t.secondary, color = Pi.c.bg, maxLines = 1)
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun CanvasSettings(
    board: CanvasBoardSnapshot, canWrite: Boolean, editing: String, onEdit: (String) -> Unit, onSave: (String) -> Unit,
    penOnly: Boolean, autoPen: Boolean, showGrading: Boolean, onPen: (Boolean) -> Unit, onToggleAi: (Boolean) -> Unit,
    onInvert: (Boolean) -> Unit, onPaper: (CanvasBoardBg) -> Unit, onStylus: () -> Unit, onFit: () -> Unit,
    onClear: (BoardAction) -> Unit, onDismiss: () -> Unit,
) {
    PiSheet(onDismiss) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, top = 12.dp, bottom = 16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(stringResource(R.string.canvas_settings), style = Pi.t.title, color = Pi.c.fg)
            if (canWrite) {
                val shape = RoundedCornerShape(12.dp)
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 48.dp).clip(shape).background(Pi.c.surface).padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    val label = stringResource(R.string.canvas_title)
                    BasicTextField(
                        value = editing, onValueChange = { onEdit(it.take(256)) }, textStyle = Pi.t.body.copy(color = Pi.c.fg),
                        cursorBrush = SolidColor(Pi.c.blue), singleLine = true,
                        modifier = Modifier.weight(1f).semantics { contentDescription = label }.padding(vertical = 12.dp),
                    )
                    if (editing.trim().isNotEmpty() && editing.trim() != board.title) {
                        QuietButton(stringResource(R.string.review_save), { onSave(editing.trim()) }, color = Pi.c.blue)
                    } else PiIcon(PiIcons.Pencil, Pi.c.fg3, 16.dp)
                }
                PaperOptions(board.background ?: CanvasBoardBg(), onPaper)
                Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(stringResource(R.string.canvas_pen_only), style = Pi.t.body, color = Pi.c.fg)
                        Text(stringResource(if (autoPen) R.string.canvas_pen_auto else R.string.canvas_pen_mode), style = Pi.t.meta, color = Pi.c.fg2)
                    }
                    QuietSwitch(penOnly, onPen, stringResource(R.string.canvas_pen_only))
                }
                if (!board.pages.isNullOrEmpty()) {
                    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                        val label = stringResource(R.string.canvas_dark_paper)
                        Text(label, Modifier.weight(1f), style = Pi.t.body, color = Pi.c.fg)
                        QuietSwitch(board.pages.orEmpty().any { it.invertInDark == true }, onInvert, label)
                    }
                }
            }
            val hasAi = board.strokes.any { it.author == "ai" || it.layer == "grading" }
            if (hasAi || !showGrading) {
                Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                    val label = stringResource(R.string.canvas_grading_visible)
                    Text(label, Modifier.weight(1f), style = Pi.t.body, color = Pi.c.fg)
                    QuietSwitch(showGrading, onToggleAi, label)
                }
            }
            Column(Modifier.fillMaxWidth()) {
                Hairline()
                if (canWrite) QuietButton(stringResource(R.string.canvas_pen_settings), onStylus, Modifier.fillMaxWidth(), icon = PiIcons.Sliders)
                QuietButton(stringResource(R.string.canvas_fit), onFit, Modifier.fillMaxWidth(), icon = PiIcons.Expand)
                if (canWrite && hasAi) QuietButton(stringResource(R.string.canvas_clear_grading), { onClear(BoardAction.CLEAR_AI) },
                    Modifier.fillMaxWidth(), icon = PiIcons.Eraser)
                if (canWrite && (board.strokes.isNotEmpty() || board.nodes.isNotEmpty() || !board.pages.isNullOrEmpty())) {
                    QuietButton(stringResource(R.string.canvas_clear), { onClear(BoardAction.CLEAR) }, Modifier.fillMaxWidth(), Pi.c.bad, PiIcons.Trash)
                }
            }
        }
    }
}

@Composable
internal fun RecoverySheet(
    title: String, canWrite: Boolean, onSave: () -> Unit, onDiscard: () -> Unit, onDismiss: () -> Unit,
) {
    PiSheet(onDismiss) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(stringResource(R.string.canvas_rec_title), style = Pi.t.title, color = Pi.c.fg)
            Text(title, style = Pi.t.bodyMedium, color = Pi.c.fg, maxLines = 3, overflow = TextOverflow.Ellipsis)
            Text(stringResource(R.string.canvas_pending_hint), style = Pi.t.secondary, color = Pi.c.fg2)
            if (canWrite) {
                Text(stringResource(R.string.canvas_copy_hint), style = Pi.t.secondary, color = Pi.c.fg2)
                PrimaryButton(stringResource(R.string.canvas_save_copy), onSave, Modifier.fillMaxWidth(), PiIcons.Copy)
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                QuietButton(stringResource(R.string.cancel), onDismiss)
                QuietButton(stringResource(R.string.canvas_discard), onDiscard, color = Pi.c.bad)
            }
        }
    }
}

internal fun CanvasPageFrame.displayTitle(): String {
    val title = title?.takeIf { it.isNotBlank() } ?: return "P${index + 1}"
    val source = title.substringAfterLast(" · P", "")
    return if (source.isNotEmpty() && source.all(Char::isDigit)) "P$source · ${title.substringBeforeLast(" · P")}" else title
}

internal fun CanvasNodeWire.kindLabel() = when (type) {
    "note" -> R.string.canvas_note_name
    "image" -> R.string.canvas_new_photo
    "diagram" -> R.string.canvas_diagram
    else -> R.string.canvas_file_label
}

internal fun centeredPage(pages: List<CanvasPageFrame>, view: CanvasViewport, size: IntSize): CanvasPageFrame? {
    if (size.width <= 0 || size.height <= 0) return null
    val (x, y) = view.screenToWorld(size.width / 2f, size.height / 2f)
    return pages.firstOrNull { page ->
        page.w * view.zoom >= size.width * .58f && x >= page.x && x < page.x + page.w &&
            y >= page.y && y < page.y + page.h
    }
}

@Composable
internal fun CanvasNavigator(
    board: CanvasBoardSnapshot, viewport: State<CanvasViewport>, focused: String?,
    size: IntSize, directoryOpen: Boolean, onDirectory: (Boolean) -> Unit,
    thumbnail: suspend (String) -> android.graphics.Bitmap?,
    onActual: () -> Unit, onFit: () -> Unit, onFocus: (String) -> Unit, onRead: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val density = androidx.compose.ui.platform.LocalDensity.current.density
    val percent by remember(viewport, density) { derivedStateOf { zoomPercent(viewport.value.zoom, density) } }
    val pages = remember(board.pages) { board.pages.orEmpty().sortedBy { it.index } }
    val cards = remember(board.nodes) { board.nodes.sortedWith(compareBy({ it.y }, { it.x })) }
    val order = remember(cards, pages) { pages.map { it.id } + cards.map { it.id } }
    val currentPage by remember(pages, viewport, size) { derivedStateOf { centeredPage(pages, viewport.value, size)?.id } }
    val index = order.indexOf(focused ?: currentPage)
    if (directoryOpen) CanvasDirectory(pages, cards, index, thumbnail,
        onFocus = { onDirectory(false); onFocus(it) }, onRead = { onDirectory(false); onRead(it) },
        onDismiss = { onDirectory(false) },
    )
    val shape = RoundedCornerShape(16.dp)
    val capsule = Modifier.clip(shape).background(Pi.c.bg.copy(alpha = .97f)).border(1.dp, Pi.c.line, shape)
    Row(
        modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(capsule, verticalAlignment = Alignment.CenterVertically) {
            val actual = stringResource(R.string.canvas_actual)
            Box(Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp).clickable(role = Role.Button, onClickLabel = actual, onClick = onActual)
                .padding(horizontal = 12.dp), contentAlignment = Alignment.Center) {
                Text("$percent%", style = Pi.t.meta, color = Pi.c.fg2, maxLines = 1)
            }
            Box(Modifier.width(1.dp).height(16.dp).background(Pi.c.line))
            IconAction(PiIcons.Expand, stringResource(R.string.canvas_fit), onFit, size = 16.dp)
        }
        Spacer(Modifier.weight(1f))
        if (order.isNotEmpty()) {
            val scale = androidx.compose.ui.platform.LocalDensity.current.fontScale
            if (order.size > 1 && index >= pages.size && size.width / density >= 346f + 130f * (scale - 1f).coerceAtLeast(0f)) {
                Box(capsule) {
                    IconAction(PiIcons.Eye, stringResource(R.string.canvas_view), { onRead(order[index]) }, size = 18.dp)
                }
            }
            Row(capsule, verticalAlignment = Alignment.CenterVertically) {
                if (index < 0) {
                    QuietButton(
                        stringResource(when {
                            order.size > 2 -> R.string.canvas_outline
                            pages.isEmpty() -> R.string.canvas_read_cards
                            else -> R.string.canvas_read_pages
                        }),
                        { if (order.size > 2) onDirectory(true) else onFocus(order.first()) }, color = Pi.c.blue, icon = PiIcons.Layers,
                    )
                } else {
                    if (order.size > 1) IconAction(PiIcons.ChevronLeft, stringResource(R.string.canvas_previous),
                        { onFocus(order[index - 1]) }, size = 16.dp, enabled = index > 0)
                    val desc = stringResource(R.string.canvas_item, index + 1, order.size)
                    val isCard = index >= pages.size
                    val label = stringResource(when {
                        order.size > 1 -> R.string.canvas_outline
                        isCard -> R.string.canvas_view
                        else -> R.string.canvas_fit
                    })
                    Box(Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .clickable(role = Role.Button, onClickLabel = label) {
                            when {
                                order.size > 1 -> onDirectory(true)
                                isCard -> onRead(order[index])
                                else -> onFit()
                            }
                        }.semantics { contentDescription = desc }
                        .padding(horizontal = 8.dp), contentAlignment = Alignment.Center) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(if (order.size == 1) label else "${index + 1}/${order.size}",
                                style = Pi.t.secondary, color = Pi.c.fg, maxLines = 1)
                            if (order.size > 1) PiIcon(PiIcons.ChevronDown, Pi.c.fg2, 12.dp)
                        }
                    }
                    if (order.size > 1) IconAction(PiIcons.ChevronRight, stringResource(R.string.canvas_next),
                        { onFocus(order[index + 1]) }, size = 16.dp, enabled = index < order.lastIndex)
                }
            }
        }
    }
}
