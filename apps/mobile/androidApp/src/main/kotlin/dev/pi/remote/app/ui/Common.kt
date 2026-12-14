package dev.pi.remote.app.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import android.provider.Settings
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons

/** True when the user asked the system for reduced motion (animator scale 0). */
@Composable
fun reducedMotion(): Boolean {
    val ctx = LocalContext.current
    return runCatching { Settings.Global.getFloat(ctx.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE) == 0f }.getOrDefault(false)
}

@Composable
fun Hairline(modifier: Modifier = Modifier) {
    Box(modifier.fillMaxWidth().height(1.dp).background(Pi.c.line))
}

@Composable
fun Dot(color: Color, size: Dp = 7.dp, modifier: Modifier = Modifier) {
    Box(modifier.size(size).clip(CircleShape).background(color))
}

/** Use the same 48dp action target in app bars, sheets, and toolbars. */
@Composable
fun IconAction(icon: ImageVector, description: String, onClick: () -> Unit, tint: Color = Pi.c.fg2, size: Dp = 20.dp, enabled: Boolean = true) {
    Box(
        Modifier.size(48.dp).clip(RoundedCornerShape(12.dp)).clickable(enabled = enabled, role = Role.Button, onClick = onClick).semantics { contentDescription = description },
        contentAlignment = Alignment.Center,
    ) { PiIcon(icon, tint.copy(alpha = if (enabled) 1f else 0.4f), size) }
}

@Composable
fun Spinner(color: Color = Pi.c.blue, size: Dp = 14.dp) {
    if (reducedMotion()) {
        PiIcon(PiIcons.Loader, color, size)
        return
    }
    val angle by rememberInfiniteTransition(label = "spin").animateFloat(0f, 360f, infiniteRepeatable(tween(1000, easing = LinearEasing)), label = "spin")
    PiIcon(PiIcons.Loader, color, size, Modifier.rotate(angle))
}

/** Desktop-style shimmer on live text (static under reduced motion). */
@Composable
fun ShimmerText(text: String, style: TextStyle, modifier: Modifier = Modifier) {
    val base = Pi.c.fg2
    val hi = Pi.c.fg3.copy(alpha = 0.55f)
    if (reducedMotion()) {
        Text(text, style = style.copy(color = base), modifier = modifier, maxLines = 1, overflow = TextOverflow.Ellipsis)
        return
    }
    val x by rememberInfiniteTransition(label = "shimmer").animateFloat(-1f, 2f, infiniteRepeatable(tween(2400, easing = LinearEasing), RepeatMode.Restart), label = "shimmer")
    val brush = Brush.linearGradient(listOf(base, hi, base), start = Offset(x * 400f - 200f, 0f), end = Offset(x * 400f + 200f, 0f))
    Text(text, style = style.copy(brush = brush), modifier = modifier, maxLines = 1, overflow = TextOverflow.Ellipsis)
}

@Composable
fun TopBar(
    title: String,
    subtitle: (@Composable () -> Unit)? = null,
    onBack: (() -> Unit)? = null,
    backLabel: String = "",
    onTitle: (() -> Unit)? = null,
    titleActionLabel: String? = null,
    actions: @Composable RowScope.() -> Unit = {},
) {
    Column {
        Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            if (onBack != null) IconAction(PiIcons.ChevronLeft, backLabel.ifBlank { androidx.compose.ui.res.stringResource(dev.pi.remote.R.string.back) }, onBack) else Spacer(Modifier.width(14.dp))
            val target = if (onTitle == null) Modifier else Modifier
                .clip(RoundedCornerShape(10.dp))
                .clickable(role = Role.Button, onClickLabel = titleActionLabel, onClick = onTitle)
            Column(Modifier.weight(1f).then(target).heightIn(min = 48.dp), verticalArrangement = Arrangement.Center) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    Text(title, style = Pi.t.title.copy(color = Pi.c.fg), maxLines = 1, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false).semantics { heading() })
                    if (onTitle != null) PiIcon(PiIcons.ChevronDown, Pi.c.fg2, 14.dp)
                }
                subtitle?.invoke()
            }
            actions()
        }
        Hairline()
    }
}

@Composable
fun SectionLabel(text: String, modifier: Modifier = Modifier) {
    Text(text, style = Pi.t.secondary.copy(color = Pi.c.fg2), modifier = modifier.semantics { heading() }
        .padding(start = 18.dp, end = 18.dp, top = 18.dp, bottom = 6.dp))
}

@Composable
fun PrimaryButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, icon: ImageVector? = null, enabled: Boolean = true, destructive: Boolean = false) {
    Row(
        modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(12.dp)).background((if (destructive) Pi.c.bad else Pi.c.fg).copy(alpha = if (enabled) 1f else 0.4f)).clickable(enabled = enabled, role = Role.Button, onClick = onClick).padding(horizontal = 18.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) {
            PiIcon(icon, Pi.c.bg, 18.dp)
            Spacer(Modifier.width(9.dp))
        }
        Text(text, style = Pi.t.bodyMedium.copy(color = Pi.c.bg), modifier = Modifier.padding(vertical = 8.dp))
    }
}

@Composable
fun QuietButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, color: Color = Pi.c.fg2, icon: ImageVector? = null, enabled: Boolean = true) {
    Row(
        modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(10.dp)).clickable(enabled = enabled, role = Role.Button, onClick = onClick).padding(horizontal = 10.dp).alpha(if (enabled) 1f else 0.4f),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) {
            PiIcon(icon, color, 14.dp)
            Spacer(Modifier.width(6.dp))
        }
        Text(text, style = Pi.t.secondary.copy(color = color))
    }
}

/** Compact segmented control (views, scales). Selected = background lift, no bold. */
@Composable
fun Segmented(
    options: List<Pair<String, String>>, selected: String, onSelect: (String) -> Unit,
    modifier: Modifier = Modifier, fill: Boolean = false, enabled: Boolean = true,
    disabledOptions: Set<String> = emptySet(),
) {
    Row(modifier.selectableGroup().clip(RoundedCornerShape(12.dp)).background(Pi.c.surface).padding(3.dp)) {
        for ((id, label) in options) {
            val on = id == selected
            val available = enabled && id !in disabledOptions
            Box(
                (if (fill) Modifier.weight(1f) else Modifier).heightIn(min = 48.dp)
                    .clip(RoundedCornerShape(9.dp)).background(if (on) Pi.c.bg else Color.Transparent)
                    .selectable(on, enabled = available, role = Role.RadioButton) { if (!on) onSelect(id) }
                    .padding(horizontal = if (fill) 5.dp else 10.dp, vertical = 4.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(label, style = Pi.t.secondary.copy(color = when {
                    on -> Pi.c.fg
                    !available -> Pi.c.fg3.copy(alpha = .65f)
                    else -> Pi.c.fg2
                }),
                    textAlign = androidx.compose.ui.text.style.TextAlign.Center)
            }
        }
    }
}

/** Small quiet switch (38×22) with critically damped thumb motion (no bounce overshoot). */
@Composable
fun QuietSwitch(on: Boolean, onChange: ((Boolean) -> Unit)?, description: String, enabled: Boolean = true) {
    val still = reducedMotion()
    val haptic = androidx.compose.ui.platform.LocalHapticFeedback.current
    val startPad by animateDpAsState(
        targetValue = if (on) 19.dp else 3.dp,
        animationSpec = if (still) snap() else spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = Spring.StiffnessMedium),
        label = "switch",
    )
    // A parent with toggleable semantics owns the interaction for a whole setting row.
    val action = if (onChange == null) Modifier else Modifier.semantics { contentDescription = description }
        .toggleable(value = on, enabled = enabled, role = Role.Switch) {
            haptic.performHapticFeedback(androidx.compose.ui.hapticfeedback.HapticFeedbackType.TextHandleMove)
            onChange(it)
        }
    Box(
        Modifier.size(48.dp).alpha(if (enabled) 1f else .5f).then(action),
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.size(width = 38.dp, height = 22.dp).clip(RoundedCornerShape(11.dp))
            .background(if (on) Pi.c.blue else Pi.c.fg3.copy(alpha = .52f))) {
            Box(Modifier.padding(start = startPad, top = 3.dp).size(16.dp).clip(CircleShape).background(Pi.c.bg))
        }
    }
}

/** Dialogs have their own window. Match its icons to the app, including a forced theme. */
@Composable
internal fun DialogBars(dark: Boolean = Pi.c.dark) {
    val view = androidx.compose.ui.platform.LocalView.current
    val window = (view.parent as? androidx.compose.ui.window.DialogWindowProvider)?.window
    androidx.compose.runtime.LaunchedEffect(window, dark) {
        if (window != null) {
            val controller = androidx.core.view.WindowCompat.getInsetsController(window, window.decorView)
            controller.isAppearanceLightStatusBars = !dark
            controller.isAppearanceLightNavigationBars = !dark
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PiSheet(onDismiss: () -> Unit, dismissEnabled: Boolean = true, content: @Composable () -> Unit) {
    val dismissible by rememberUpdatedState(dismissEnabled)
    // An editor can handle Back by leaving a confirmation step inside the same sheet.
    // Give that next step a visible sheet without resetting the editor's own state.
    var generation by remember { mutableIntStateOf(0) }
    val state = key(generation) {
        rememberModalBottomSheetState(skipPartiallyExpanded = true,
            confirmValueChange = { it != SheetValue.Hidden || dismissible })
    }
    var openingHeight by remember(state) { mutableIntStateOf(0) }
    LaunchedEffect(state, openingHeight) {
        // Material 1.4 can finish animating to an obsolete position if cached content
        // expands during entry. Never restart a dismissal or an interactive drag.
        if (openingHeight != 0 && state.isAnimationRunning && state.targetValue == SheetValue.Expanded) {
            state.expand()
        }
    }
    ModalBottomSheet(
        modifier = Modifier.onSizeChanged {
            if (state.isAnimationRunning && state.targetValue == SheetValue.Expanded) openingHeight = it.height
        },
        onDismissRequest = {
            if (dismissible) {
                generation++
                onDismiss()
            }
        },
        sheetState = state,
        containerColor = Pi.c.bg,
        contentColor = Pi.c.fg,
        scrimColor = Pi.c.scrim,
        shape = RoundedCornerShape(topStart = 18.dp, topEnd = 18.dp),
        tonalElevation = 0.dp,
        dragHandle = { Box(Modifier.padding(top = 8.dp, bottom = 4.dp).size(width = 36.dp, height = 4.dp).clip(RoundedCornerShape(2.dp)).background(Pi.c.line)) },
    ) { content() }
}

@Composable
fun ConfirmActionSheet(
    title: String, message: String, confirm: String, onConfirm: () -> Unit, onDismiss: () -> Unit,
    destructive: Boolean = true, enabled: Boolean = true,
) {
    PiSheet(onDismiss) { ConfirmActionContent(title, message, confirm, onConfirm, onDismiss, destructive, enabled) }
}

@Composable
internal fun ConfirmActionContent(
    title: String, message: String, confirm: String, onConfirm: () -> Unit, onDismiss: () -> Unit,
    destructive: Boolean = true, enabled: Boolean = true,
) {
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Text(title, style = Pi.t.title, color = Pi.c.fg)
        Text(message, style = Pi.t.body, color = Pi.c.fg2)
        PrimaryButton(confirm, onConfirm, Modifier.fillMaxWidth(), destructive = destructive, enabled = enabled)
        QuietButton(
            androidx.compose.ui.res.stringResource(dev.pi.remote.R.string.cancel), onDismiss,
            Modifier.align(Alignment.CenterHorizontally),
        )
    }
}

/** Plain bordered card used by rich blocks. */
@Composable
fun BlockCard(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    val shape = RoundedCornerShape(14.dp)
    Box(modifier.fillMaxWidth().clip(shape).background(Pi.c.card).border(1.dp, Pi.c.line, shape)) { content() }
}

@Composable
fun Banner(text: String, action: String? = null, onAction: () -> Unit = {}) {
    Row(
        Modifier.fillMaxWidth().background(Pi.c.surface).semantics { liveRegion = LiveRegionMode.Polite }
            .padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(text, style = Pi.t.secondary, color = Pi.c.fg2, modifier = Modifier.weight(1f).padding(vertical = 10.dp))
        if (action != null) QuietButton(action, onAction, color = Pi.c.blue)
    }
}

@Composable
fun MaxWidth(content: @Composable () -> Unit) = Box(Modifier.widthIn(max = 720.dp)) { content() }

/** Re-reads the clock every [periodMs] while [active] (live elapsed times). */
@Composable
fun useTicker(active: Boolean, periodMs: Long = 1000): Long {
    var now by androidx.compose.runtime.remember { androidx.compose.runtime.mutableLongStateOf(System.currentTimeMillis()) }
    androidx.compose.runtime.LaunchedEffect(active, periodMs) {
        while (active) {
            kotlinx.coroutines.delay(periodMs)
            now = System.currentTimeMillis()
        }
    }
    return now
}

/**
 * Thin top banner only while genuinely disconnected — transient sub-second foreground reconnects
 * are debounced so the list below never jumps on resume.
 */
@Composable
fun ConnectionBanner(state: dev.pi.remote.net.HostConnection.State, onRetry: () -> Unit) {
    var debouncedConnecting by androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf(false) }
    androidx.compose.runtime.LaunchedEffect(state) {
        if (state is dev.pi.remote.net.HostConnection.State.Connecting && state.attempt > 0) {
            kotlinx.coroutines.delay(650)
            debouncedConnecting = true
        } else {
            debouncedConnecting = false
        }
    }
    val show = when (state) {
        is dev.pi.remote.net.HostConnection.State.Backoff,
        is dev.pi.remote.net.HostConnection.State.Refused,
        -> true
        is dev.pi.remote.net.HostConnection.State.Connecting -> debouncedConnecting
        else -> false
    }
    var lastKind by androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf<dev.pi.remote.net.HostConnection.State>(state) }
    if (show) lastKind = state
    val still = reducedMotion()
    AnimatedVisibility(
        visible = show,
        enter = if (still) fadeIn(snap()) else expandVertically(spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = Spring.StiffnessMediumLow)) + fadeIn(tween(140)),
        exit = if (still) fadeOut(snap()) else shrinkVertically(spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = Spring.StiffnessMedium)) + fadeOut(tween(110)),
    ) {
        when (lastKind) {
            is dev.pi.remote.net.HostConnection.State.Refused -> Banner(androidx.compose.ui.res.stringResource(dev.pi.remote.R.string.conn_refused))
            is dev.pi.remote.net.HostConnection.State.Backoff -> Banner(
                androidx.compose.ui.res.stringResource(dev.pi.remote.R.string.conn_reconnecting),
                androidx.compose.ui.res.stringResource(dev.pi.remote.R.string.conn_retry),
                onRetry,
            )
            else -> Banner(androidx.compose.ui.res.stringResource(dev.pi.remote.R.string.conn_reconnecting))
        }
    }
}
