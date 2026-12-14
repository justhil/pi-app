package dev.pi.remote.app.ui.canvas

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.QuietSwitch
import dev.pi.remote.app.ui.Segmented
import kotlin.math.abs
import kotlin.math.roundToInt

private val INK_COLOR_PRESETS = listOf(
    "ink" to Color(0xFF18181B),
    "#2563EB" to Color(0xFF2563EB),
    "#E11D48" to Color(0xFFE11D48),
    "#16A34A" to Color(0xFF16A34A),
    "#D97706" to Color(0xFFD97706),
    "#9333EA" to Color(0xFF9333EA),
)

private val HIGHLIGHTER_COLOR_PRESETS = listOf(
    "#FACC15" to Color(0xFFFACC15),
    "#4ADE80" to Color(0xFF4ADE80),
    "#38BDF8" to Color(0xFF38BDF8),
    "#FB7185" to Color(0xFFFB7185),
    "#C084FC" to Color(0xFFC084FC),
)

internal val MOBILE_PEN_BRUSHES = listOf(
    "gel" to R.string.ink_gel, "fountain" to R.string.ink_fountain, "speed" to R.string.ink_speed,
    "taper" to R.string.ink_taper, "fineliner" to R.string.ink_fineliner, "dashed" to R.string.ink_dashed,
)

private val PEN_WIDTH_PRESETS = listOf(2.4f, 3.8f, 6.2f)
private val HIGHLIGHTER_WIDTH_PRESETS = listOf(14f, 22f, 32f)
private val ERASER_RADIUS_PRESETS = listOf(10f, 22f, 38f, 56f)

private val toolChoices = listOf(
    Triple(MobileCanvasTool.HAND, R.string.ink_move, PiIcons.Hand),
    Triple(MobileCanvasTool.SELECT, R.string.ink_select, PiIcons.Pointer),
    Triple(MobileCanvasTool.PEN, R.string.ink_draw, PiIcons.Pencil),
    Triple(MobileCanvasTool.HIGHLIGHTER, R.string.ink_highlight, PiIcons.Highlighter),
    Triple(MobileCanvasTool.ERASER, R.string.ink_erase, PiIcons.Eraser),
    Triple(MobileCanvasTool.LASSO, R.string.ink_lasso, PiIcons.Lasso),
    Triple(MobileCanvasTool.RECT, R.string.ink_shape, PiIcons.Shapes),
    Triple(MobileCanvasTool.LASER, R.string.ink_laser, PiIcons.Sparkles),
)

@Composable
private fun DockAction(
    icon: ImageVector, label: String, active: Boolean = false, marker: Color? = null,
    modifier: Modifier = Modifier, onClick: () -> Unit,
) {
    Box(
        modifier.size(48.dp).clip(RoundedCornerShape(14.dp))
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { selected = active; contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.size(42.dp).clip(RoundedCornerShape(13.dp))
            .background(if (active) Pi.c.blue.copy(alpha = .12f) else Color.Transparent), contentAlignment = Alignment.Center) {
            PiIcon(icon, if (active) Pi.c.blue else Pi.c.fg2, 21.dp)
            if (marker != null) {
                Box(Modifier.align(Alignment.BottomCenter).padding(bottom = 5.dp)
                    .size(13.dp, 3.dp).clip(CircleShape).background(marker))
            }
        }
    }
}

@Composable
private fun ToggleLine(text: String, on: Boolean, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 46.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text, Modifier.weight(1f), style = Pi.t.secondary, color = Pi.c.fg)
        QuietSwitch(on, { onClick() }, text)
    }
}

@Composable
private fun RowScope.WidthChoice(width: Float, current: Float, onSelect: (Float) -> Unit) {
    val active = abs(current - width) < .45f
    val label = stringResource(R.string.ink_weight, width.toString())
    Box(Modifier.weight(1f).height(44.dp).clip(RoundedCornerShape(12.dp))
        .background(if (active) Pi.c.blue.copy(alpha = .10f) else Color.Transparent)
        .clickable(role = Role.RadioButton) { onSelect(width) }.semantics { selected = active; contentDescription = label },
        contentAlignment = Alignment.Center) {
        Box(Modifier.fillMaxWidth(.58f).height((width * if (width >= 10f) .38f else 1f).coerceIn(1.4f, 14f).dp)
            .clip(CircleShape).background(if (active) Pi.c.blue else Pi.c.fg))
    }
}

@Composable
internal fun BottomCanvasToolDock(
    activeTool: MobileCanvasTool,
    lastShapeTool: MobileCanvasTool,
    collapsed: Boolean,
    openSubBelow: Boolean,
    showSubDock: Boolean,
    inkBrush: String,
    stabilizeLevel: Int,
    rawInputMode: Boolean,
    highlighterStraight: Boolean,
    eraserMode: String,
    eraserRadius: Float,
    allowEraseAi: Boolean,
    scribbleErase: Boolean,
    inkColorHex: String,
    strokeSize: Float,
    penOnlyDraw: Boolean,
    canWrite: Boolean,
    userStrokeCount: Int,
    hasBoardContent: Boolean,
    onClearUserStrokes: () -> Unit,
    onClearBoard: () -> Unit,
    onToggleCollapsed: () -> Unit,
    onDragDelta: (Float, Float) -> Unit,
    onResetPosition: () -> Unit,
    onSelectTool: (MobileCanvasTool) -> Unit,
    onOpenShapeMenu: () -> Unit,
    onSelectBrush: (String) -> Unit,
    onSelectStabilize: (Int) -> Unit,
    onToggleRawInput: () -> Unit,
    onToggleHlStraight: () -> Unit,
    onSelectEraserMode: (String) -> Unit,
    onSelectEraserRadius: (Float) -> Unit,
    onToggleAllowEraseAi: () -> Unit,
    onToggleScribbleErase: () -> Unit,
    onSelectColor: (String) -> Unit,
    onSelectWidth: (Float) -> Unit,
    onTogglePenOnly: () -> Unit,
    stageHeightDp: Float,
    onSettings: () -> Unit,
    onOpenInsert: () -> Unit,
    modifier: Modifier = Modifier,
) {
    var more by remember { mutableStateOf(false) }
    val focus = if (activeTool.isGeometricShape) MobileCanvasTool.RECT else activeTool
    val palette = if (activeTool == MobileCanvasTool.HIGHLIGHTER) HIGHLIGHTER_COLOR_PRESETS else INK_COLOR_PRESETS
    val widths = if (activeTool == MobileCanvasTool.HIGHLIGHTER) HIGHLIGHTER_WIDTH_PRESETS else PEN_WIDTH_PRESETS
    val inkColor = if (inkColorHex == "ink") Pi.c.fg else palette.firstOrNull { it.first == inkColorHex }?.second
    val latestDrag by rememberUpdatedState(onDragDelta)
    val reset by rememberUpdatedState(onResetPosition)
    val drag = Modifier.pointerInput(Unit) {
        detectDragGestures { change, delta -> change.consume(); latestDrag(delta.x, delta.y) }
    }

    @Composable
    fun Options() {
        if (!canWrite || !showSubDock || collapsed || !(activeTool.isFreehandInk || activeTool == MobileCanvasTool.ERASER)) return
        val shape = RoundedCornerShape(20.dp)
        Column(
            Modifier.widthIn(max = 380.dp).fillMaxWidth().heightIn(max = (stageHeightDp - 96).coerceIn(80f, 336f).dp)
                .clip(shape).background(Pi.c.bg).border(1.dp, Pi.c.line, shape)
                .verticalScroll(rememberScrollState()).padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            if (activeTool == MobileCanvasTool.ERASER) {
                Segmented(
                    listOf("stroke" to stringResource(R.string.ink_erase_stroke), "area" to stringResource(R.string.ink_erase_area)),
                    eraserMode, onSelectEraserMode, fill = true,
                )
                if (eraserMode == "area") {
                    val label = stringResource(R.string.ink_erase_size)
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Slider(
                            value = eraserRadius.coerceIn(8f, 64f), onValueChange = { onSelectEraserRadius(it.roundToInt().toFloat()) },
                            valueRange = 8f..64f,
                            modifier = Modifier.weight(1f).semantics { contentDescription = label },
                            colors = SliderDefaults.colors(thumbColor = Pi.c.blue, activeTrackColor = Pi.c.blue, inactiveTrackColor = Pi.c.line),
                        )
                        Text("${eraserRadius.roundToInt()} dp", Modifier.padding(start = 8.dp), style = Pi.t.monoSmall, color = Pi.c.fg2)
                    }
                    Row(Modifier.fillMaxWidth()) {
                        ERASER_RADIUS_PRESETS.forEach { WidthChoice(it, eraserRadius, onSelectEraserRadius) }
                    }
                }
                ToggleLine(stringResource(R.string.ink_scribble), scribbleErase, onToggleScribbleErase)
                ToggleLine(stringResource(R.string.ink_erase_ai), allowEraseAi, onToggleAllowEraseAi)
                Hairline()
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    QuietButton(stringResource(R.string.canvas_clear_ink), onClearUserStrokes, enabled = userStrokeCount > 0)
                    QuietButton(stringResource(R.string.canvas_clear), onClearBoard, color = Pi.c.bad, enabled = hasBoardContent)
                }
            } else {
                if (activeTool == MobileCanvasTool.PEN) {
                    val options = MOBILE_PEN_BRUSHES.map { it.first to stringResource(it.second) }
                    // Two rows keep the last nib visible even at 320 dp or with large fonts.
                    for (line in options.chunked(3)) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            for ((key, title) in line) {
                                val chosen = key == inkBrush
                                Box(Modifier.weight(1f).heightIn(min = 42.dp).clip(RoundedCornerShape(12.dp))
                                    .background(if (chosen) Pi.c.blue.copy(alpha = .10f) else Pi.c.surface)
                                    .clickable(role = Role.RadioButton) { onSelectBrush(key) }.semantics { selected = chosen },
                                    contentAlignment = Alignment.Center) {
                                    Text(title, style = Pi.t.secondary, color = if (chosen) Pi.c.blue else Pi.c.fg)
                                }
                            }
                        }
                    }
                }
                Row(Modifier.fillMaxWidth()) {
                    for ((i, value) in palette.withIndex()) {
                        val (key, swatch) = value
                        val chosen = inkColorHex.equals(key, true)
                        val label = stringResource(R.string.ink_color, i + 1)
                        Box(Modifier.weight(1f).height(46.dp).clip(CircleShape)
                            .clickable(role = Role.RadioButton) { onSelectColor(key) }.semantics { selected = chosen; contentDescription = label },
                            contentAlignment = Alignment.Center) {
                            val color = if (key == "ink") Pi.c.fg else swatch
                            Box(Modifier.size(32.dp).border(if (chosen) 2.dp else 0.dp,
                                if (chosen) Pi.c.blue else Color.Transparent, CircleShape)
                                .padding(4.dp).clip(CircleShape).background(color))
                        }
                    }
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    widths.forEach { WidthChoice(it, strokeSize, onSelectWidth) }
                }
                if (activeTool == MobileCanvasTool.PEN) {
                    if (!rawInputMode) {
                        val smoothing = stringResource(R.string.ink_anti_shake)
                        Text(smoothing, color = Pi.c.fg2, style = Pi.t.meta)
                        val labels = listOf(R.string.ink_stab_off, R.string.ink_stab_light, R.string.ink_stab_mid, R.string.ink_stab_high)
                        Segmented(labels.mapIndexed { i, label -> i.toString() to stringResource(label) },
                            stabilizeLevel.toString(), { onSelectStabilize(it.toInt()) }, fill = true,
                            modifier = Modifier.semantics { contentDescription = smoothing })
                    }
                    ToggleLine(stringResource(R.string.ink_raw), rawInputMode, onToggleRawInput)
                } else ToggleLine(stringResource(R.string.ink_straight), highlighterStraight, onToggleHlStraight)
            }
        }
    }

    @Composable
    fun Tools() {
        BoxWithConstraints(Modifier.widthIn(max = 700.dp)) {
            val showInsert = maxWidth >= 208.dp
            val large = maxWidth >= 556.dp
            val regular = maxWidth >= 348.dp
            val compact = maxWidth < 300.dp
            val slots = when {
                !canWrite -> listOf(MobileCanvasTool.HAND, MobileCanvasTool.SELECT)
                collapsed -> listOf(focus)
                large -> toolChoices.map { it.first }
                else -> buildList {
                    add(MobileCanvasTool.HAND)
                    if (regular) add(MobileCanvasTool.SELECT)
                    add(MobileCanvasTool.PEN)
                    if (regular) add(MobileCanvasTool.HIGHLIGHTER)
                    add(MobileCanvasTool.ERASER)
                    if (!compact || regular) {
                        val shortcut = if (focus !in this) focus else MobileCanvasTool.LASSO
                        if (!regular || maxWidth >= 404.dp) add(shortcut)
                        else if (focus !in this) set(3, focus)
                    }
                }
            }
            val shown = if (maxWidth < 252.dp && !collapsed) slots.take(2) else slots
            val pill = RoundedCornerShape(21.dp)
            Row(
                Modifier.clip(pill).background(Pi.c.bg.copy(alpha = .99f)).border(1.dp, Pi.c.line, pill).padding(5.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (large || collapsed) {
                    val handle = stringResource(R.string.ink_drag_tools)
                    Column(
                        Modifier.size(28.dp, 46.dp).then(drag).pointerInput(Unit) { detectTapGestures(onDoubleTap = { reset() }) }
                            .semantics { contentDescription = handle },
                        verticalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterVertically),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        repeat(3) {
                            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                repeat(2) { Box(Modifier.size(3.dp).clip(CircleShape).background(Pi.c.fg3)) }
                            }
                        }
                    }
                }
                for (tool in shown) {
                    val (_, label, icon) = toolChoices.first { it.first == tool }
                    DockAction(icon, stringResource(label), focus == tool, if (focus == tool && tool.isFreehandInk) inkColor else null) {
                        when {
                            collapsed -> onToggleCollapsed()
                            tool == MobileCanvasTool.RECT && activeTool.isGeometricShape -> onOpenShapeMenu()
                            tool == MobileCanvasTool.RECT -> onSelectTool(lastShapeTool)
                            else -> onSelectTool(tool)
                        }
                    }
                }
                if (collapsed) {
                    DockAction(PiIcons.Expand, stringResource(R.string.ink_show_tools), onClick = onToggleCollapsed)
                } else {
                    if (canWrite && showInsert) {
                        DockAction(PiIcons.Plus, stringResource(R.string.canvas_add_page), onClick = onOpenInsert)
                    }
                    DockAction(PiIcons.More, stringResource(R.string.ink_tools), modifier = if (large) Modifier else drag) { more = true }
                }
            }
        }
    }

    Column(
        modifier = modifier,
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (openSubBelow) Tools()
        Options()
        if (!openSubBelow) Tools()
    }

    if (more) PiSheet(onDismiss = { more = false }) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp)) {
            Text(stringResource(R.string.ink_tools), style = Pi.t.title, color = Pi.c.fg)
            if (canWrite) {
                Text(stringResource(R.string.ink_tool_hint), Modifier.padding(top = 4.dp, bottom = 14.dp),
                    style = Pi.t.secondary, color = Pi.c.fg2)
                for (line in toolChoices.chunked(2)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        for ((tool, label, icon) in line) {
                            QuietButton(stringResource(label), {
                                more = false
                                if (tool == MobileCanvasTool.RECT) onOpenShapeMenu() else onSelectTool(tool)
                            }, Modifier.weight(1f).heightIn(min = 48.dp), if (focus == tool) Pi.c.blue else Pi.c.fg, icon)
                        }
                    }
                }
                Hairline(Modifier.padding(vertical = 8.dp))
                ToggleLine(stringResource(R.string.canvas_pen_only), penOnlyDraw, onTogglePenOnly)
                QuietButton(stringResource(R.string.canvas_add_page), { more = false; onOpenInsert() },
                    Modifier.fillMaxWidth(), icon = PiIcons.Plus)
            }
            QuietButton(stringResource(R.string.canvas_settings), { more = false; onSettings() }, Modifier.fillMaxWidth(), icon = PiIcons.Sliders)
            QuietButton(stringResource(R.string.ink_hide_tools), { more = false; onToggleCollapsed() }, Modifier.fillMaxWidth(), icon = PiIcons.ChevronDown)
            QuietButton(stringResource(R.string.ink_reset_tools), { more = false; onResetPosition() }, Modifier.fillMaxWidth(), icon = PiIcons.Undo)
        }
    }
}
