package dev.pi.remote.app.ui.canvas

import android.view.KeyEvent
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import dev.pi.remote.R
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.ConfirmActionSheet
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.OptionAction
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.PrimaryButton
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.Segmented
import dev.pi.remote.app.ui.SheetTitle
import dev.pi.remote.app.ui.Spinner
import dev.pi.remote.app.ui.SwitchOption
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.roundToInt

private enum class PenPane(val title: Int) {
    WRITE(R.string.pen_handwriting), BUTTONS(R.string.pen_shortcuts), DEVICE(R.string.pen_device),
}

private data class Hardware(
    val devices: List<ConnectedStylusDeviceInfo>,
    val system: LenovoSystemPenStatus,
    val motorReady: Boolean,
)

@Composable
fun StylusSettingsScreen(bridge: StylusHardwareBridge, onBack: () -> Unit) {
    val prefs = bridge.prefs
    var page by rememberSaveable { mutableStateOf(PenPane.WRITE) }
    var reset by rememberSaveable { mutableStateOf(false) }
    var scan by remember { mutableIntStateOf(0) }
    var hardware by remember(bridge) { mutableStateOf<Hardware?>(null) }
    val candidate by bridge.keyCandidate.collectAsState()
    val raw by prefs.defaultRawInput.collectAsState()
    val level by prefs.defaultStabilizeLevel.collectAsState()
    val saved by prefs.pressureGamma.collectAsState()
    var curve by remember(saved) { mutableFloatStateOf(saved) }

    fun back() {
        if (candidate != null) bridge.record(false) else onBack()
    }
    BackHandler { back() }
    LifecycleResumeEffect(bridge) {
        bridge.enter(StylusHardwareBridge.Surface.SETTINGS)
        scan++
        onPauseOrDispose { bridge.leave(StylusHardwareBridge.Surface.SETTINGS) }
    }
    LaunchedEffect(scan) {
        if (scan == 0) return@LaunchedEffect
        hardware = withContext(Dispatchers.IO) {
            Hardware(bridge.inspectConnectedStylusDevices(), bridge.inspectLenovoSystemPenStatus(), bridge.haptics.isPenHapticReady())
        }
    }

    BoxWithConstraints(Modifier.fillMaxSize().background(Pi.c.bg), contentAlignment = Alignment.TopCenter) {
        val split = maxWidth >= 700.dp && maxHeight >= 260.dp
        val short = maxHeight < 520.dp
        val padHeight = when {
            split && !short -> (maxHeight * .36f).coerceIn(170.dp, 300.dp)
            short -> 104.dp
            else -> 146.dp
        }
        Column(Modifier.widthIn(max = if (split) 1080.dp else 650.dp).fillMaxWidth()) {
            Row(Modifier.fillMaxWidth().heightIn(min = 54.dp).padding(horizontal = 4.dp),
                verticalAlignment = Alignment.CenterVertically) {
                IconAction(PiIcons.ChevronLeft, stringResource(R.string.back), ::back)
                Text(stringResource(R.string.inbox_stylus), style = Pi.t.title, color = Pi.c.fg, modifier = Modifier.weight(1f))
                IconAction(PiIcons.Undo, stringResource(R.string.pen_reset), { bridge.record(false); reset = true }, size = 18.dp)
            }
            Row(Modifier.fillMaxSize()) {
                if (split) {
                    Column(Modifier.weight(.92f).verticalScroll(rememberScrollState()).padding(horizontal = 24.dp, vertical = 10.dp),
                        verticalArrangement = Arrangement.spacedBy(14.dp)) {
                        PenPractice(bridge, if (raw) 1f else curve, if (raw) 0 else level, padHeight) { scan++ }
                        if (!raw) Pressure(curve, { curve = it }) { prefs.setPressureGamma(curve) }
                        else PenHint(R.string.pen_raw_hint)
                    }
                }
                Column(Modifier.weight(1f)) {
                    Segmented(PenPane.entries.map { it.name to stringResource(it.title) }, page.name,
                        { bridge.record(false); page = PenPane.valueOf(it) },
                        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp), fill = true)
                    key(page) {
                        Column(Modifier.fillMaxWidth().verticalScroll(
                            key(candidate != null) { rememberScrollState() },
                        ).padding(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 32.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            when (page) {
                                PenPane.WRITE -> {
                                    if (!split) {
                                        PenPractice(bridge, if (raw) 1f else curve, if (raw) 0 else level, padHeight) { scan++ }
                                        if (!raw) Pressure(curve, { curve = it }) { prefs.setPressureGamma(curve) }
                                        Hairline()
                                    }
                                    WritingOptions(prefs, level, raw)
                                }
                                PenPane.BUTTONS -> PenButtons(bridge, candidate)
                                PenPane.DEVICE -> {
                                    DeviceDetails(bridge, hardware, { scan++ })
                                    Feedback(bridge)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    if (reset) ConfirmActionSheet(
        stringResource(R.string.pen_reset), stringResource(R.string.pen_reset_prompt),
        stringResource(R.string.pen_reset_apply), {
            prefs.restoreDefaults()
            bridge.haptics.setHardwareEnabled(true)
            curve = prefs.pressureGamma.value
            reset = false
        }, { reset = false },
    )
}

@Composable
private fun PenLabel(text: Int, modifier: Modifier = Modifier) {
    Text(stringResource(text), style = Pi.t.bodyMedium, color = Pi.c.fg, modifier = modifier
        .padding(top = 6.dp).semantics { heading() })
}

@Composable
private fun PenHint(text: Int) {
    Text(stringResource(text), style = Pi.t.secondary, color = Pi.c.fg2)
}

@Composable
private fun Pressure(gamma: Float, change: (Float) -> Unit, save: () -> Unit) {
    val description = stringResource(R.string.pen_pressure)
    val label = "%.2f".format(gamma)
    val presets = listOf(.72f to R.string.pen_light, .92f to R.string.pen_normal, 1f to R.string.pen_linear, 1.25f to R.string.pen_hard)
    Column {
        Row(verticalAlignment = Alignment.CenterVertically) {
            PenLabel(R.string.pen_pressure, Modifier.weight(1f))
            Text("γ $label", style = Pi.t.secondary, color = Pi.c.fg2)
        }
        Slider(
            gamma, { change((it * 100).roundToInt() / 100f) },
            modifier = Modifier.fillMaxWidth().semantics { contentDescription = description; stateDescription = label },
            valueRange = .55f..1.6f, onValueChangeFinished = save,
        )
        Segmented(presets.map { it.first.toString() to stringResource(it.second) }, gamma.toString(),
            { change(it.toFloat()); save() }, Modifier.fillMaxWidth(), fill = true)
    }
    PenHint(R.string.pen_pressure_hint)
}

@Composable
private fun WritingOptions(prefs: StylusPrefs, level: Int, raw: Boolean) {
    val finger by prefs.penFingerMode.collectAsState()
    val shape by prefs.holdShapeSnap.collectAsState()
    val taps by prefs.twoFingerUndo.collectAsState()
    PenLabel(R.string.pen_mode)
    val modes = listOf(R.string.pen_auto, R.string.canvas_pen_only, R.string.canvas_touch_draw)
    Segmented(modes.mapIndexed { i, s -> i.toString() to stringResource(s) }, finger.toString(),
        { prefs.setPenFingerMode(it.toInt()) }, Modifier.fillMaxWidth(), fill = true)
    PenHint(listOf(R.string.pen_auto_hint, R.string.pen_pen_hint, R.string.pen_finger_hint)[finger])
    Hairline()
    SwitchOption(stringResource(R.string.ink_raw), raw, prefs::setDefaultRawInput, description = stringResource(R.string.pen_raw_hint))
    if (!raw) {
        PenLabel(R.string.ink_anti_shake)
        val labels = listOf(R.string.ink_stab_off, R.string.ink_stab_light, R.string.ink_stab_mid, R.string.ink_stab_high)
        Segmented(labels.mapIndexed { i, s -> i.toString() to stringResource(s) }, level.toString(),
            { prefs.setDefaultStabilizeLevel(it.toInt()) }, Modifier.fillMaxWidth(), fill = true)
        PenHint(R.string.pen_smooth_hint)
        SwitchOption(stringResource(R.string.pen_shapes), shape, prefs::setHoldShapeSnap, description = stringResource(R.string.pen_shapes_hint))
    }
    SwitchOption(stringResource(R.string.pen_taps), taps, prefs::setTwoFingerUndo, description = stringResource(R.string.pen_taps_hint))
}

@Composable
private fun PenButtons(bridge: StylusHardwareBridge, candidate: Int?) {
    val prefs = bridge.prefs
    val single by prefs.singleClickAction.collectAsState()
    val double by prefs.doubleTapAction.collectAsState()
    val triple by prefs.tripleClickAction.collectAsState()
    val long by prefs.longPressAction.collectAsState()
    val hold by prefs.holdAction.collectAsState()
    val slide by prefs.slideAction.collectAsState()
    val custom by prefs.customRecordedKeyCode.collectAsState()
    var timedOut by rememberSaveable { mutableStateOf(false) }
    val binding = candidate != null
    LaunchedEffect(candidate) {
        if (candidate == KeyEvent.KEYCODE_UNKNOWN) {
            delay(12_000L)
            if (bridge.keyCandidate.value == KeyEvent.KEYCODE_UNKNOWN) {
                bridge.record(false)
                timedOut = true
            }
        }
    }
    if (!binding) {
        PenHint(R.string.pen_keys_hint)
        Column {
            PenButton(R.string.pen_single, single, StylusButtonAction.entries, prefs::setSingleClickAction)
            PenButton(R.string.pen_double, double, StylusButtonAction.entries, prefs::setDoubleTapAction)
            PenButton(R.string.pen_hold, hold, StylusHoldAction.entries, prefs::setHoldAction)
            PenButton(R.string.pen_long, long, StylusButtonAction.entries, prefs::setLongPressAction)
            PenButton(R.string.pen_triple, triple, StylusButtonAction.entries, prefs::setTripleClickAction)
            PenButton(R.string.pen_slide, slide, StylusSlideAction.entries, prefs::setSlideAction)
        }
        Hairline()
    }
    PenLabel(R.string.pen_custom)
    PenHint(R.string.pen_custom_hint)
    if (timedOut) Text(stringResource(R.string.pen_custom_timeout), style = Pi.t.secondary, color = Pi.c.warn)
    when (candidate) {
        null -> {
            if (custom > 0) Text(KeyEvent.keyCodeToString(custom), color = Pi.c.fg, style = Pi.t.bodyMedium)
            OptionAction(PiIcons.Pencil, stringResource(if (custom > 0) R.string.pen_custom_again else R.string.pen_custom_start),
                { timedOut = false; bridge.record(true) }, tint = Pi.c.blue)
            if (custom > 0) OptionAction(PiIcons.X, stringResource(R.string.pen_custom_forget),
                { prefs.setCustomRecordedKeyCode(-1) }, tint = Pi.c.bad)
        }
        KeyEvent.KEYCODE_UNKNOWN -> {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Spinner()
                Text(stringResource(R.string.pen_custom_wait), color = Pi.c.blue, style = Pi.t.bodyMedium)
            }
        }
        else -> {
            Text(KeyEvent.keyCodeToString(candidate), color = Pi.c.blue, style = Pi.t.bodyMedium)
            PrimaryButton(stringResource(R.string.pen_custom_save), bridge::confirmButton, Modifier.fillMaxWidth())
        }
    }
    if (binding) QuietButton(stringResource(R.string.pen_custom_cancel), { bridge.record(false) })
}

@Composable
private fun <T : PenShortcut> PenButton(title: Int, choice: T, options: List<T>, onSelect: (T) -> Unit) {
    var open by rememberSaveable { mutableStateOf(false) }
    Row(
        Modifier.fillMaxWidth().heightIn(min = 54.dp)
            .clickable(role = Role.Button) { open = true }.padding(vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(stringResource(title), style = Pi.t.body, color = Pi.c.fg, modifier = Modifier.weight(1.15f))
        Text(stringResource(choice.label), style = Pi.t.secondary, color = Pi.c.fg2, modifier = Modifier.weight(1f),
            textAlign = androidx.compose.ui.text.style.TextAlign.End)
        PiIcon(PiIcons.ChevronRight, Pi.c.fg2, 14.dp)
    }
    if (open) PiSheet({ open = false }) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).selectableGroup()
            .padding(start = 20.dp, end = 20.dp, bottom = 18.dp)) {
            SheetTitle(stringResource(title))
            for (action in options) {
                val selected = action == choice
                Row(Modifier.fillMaxWidth().heightIn(min = 54.dp).selectable(selected, role = Role.RadioButton) {
                    onSelect(action)
                    open = false
                }.padding(vertical = 11.dp), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        Text(stringResource(action.label), style = Pi.t.bodyMedium, color = if (selected) Pi.c.blue else Pi.c.fg)
                        Text(stringResource(action.subtitle), style = Pi.t.secondary, color = Pi.c.fg2)
                    }
                    if (selected) PiIcon(PiIcons.Check, Pi.c.blue, 18.dp)
                }
            }
        }
    }
}

@Composable
private fun DeviceDetails(bridge: StylusHardwareBridge, hardware: Hardware?, refresh: () -> Unit) {
    val signal by bridge.lastDiagnosticEvent.collectAsState()
    var failed by remember { mutableStateOf(false) }
    Row(verticalAlignment = Alignment.CenterVertically) {
        PenLabel(R.string.pen_connected, Modifier.weight(1f))
        IconAction(PiIcons.Redo, stringResource(R.string.pen_detect), refresh, tint = Pi.c.blue)
    }
    if (hardware == null) Spinner()
    else {
        val devices = hardware.devices.filter { it.external || it.supportsPressure || it.supportsTilt || looksLikePen(it.name) }
        if (devices.isEmpty()) {
            Text(stringResource(R.string.pen_no_device), style = Pi.t.body, color = Pi.c.fg)
            PenHint(R.string.pen_device_prompt)
        }
        for (device in devices) {
            val named = device.external || looksLikePen(device.name)
            Text(if (named) device.name else stringResource(R.string.pen_input_screen),
                style = Pi.t.body, color = Pi.c.fg)
            val details = listOfNotNull(
                if (named) stringResource(if (device.external) R.string.pen_external else R.string.pen_builtin) else null,
                if (device.supportsPressure) stringResource(R.string.pen_has_pressure) else null,
                if (device.supportsTilt) stringResource(R.string.pen_tilt) else null,
                if (named) device.vendorProduct.ifEmpty { null } else null,
            )
            Text(details.joinToString(" · "), style = Pi.t.secondary, color = Pi.c.fg2)
        }
        if (devices.any { !it.external && !looksLikePen(it.name) }) PenHint(R.string.pen_device_prompt)
        if (hardware.system.hasLenovoPenService) {
            val system = hardware.system
            Text(listOfNotNull(stringResource(R.string.pen_system_hint), system.penModelCodename).joinToString(" · "),
                style = Pi.t.bodyMedium, color = Pi.c.fg)
            PenHint(if (system.doubleTapSystemEnabled) R.string.pen_system_double else R.string.pen_system_no_double)
            PenHint(if (hardware.motorReady) R.string.pen_motor_ready else R.string.pen_motor_pending)
            OptionAction(PiIcons.Sliders, stringResource(R.string.pen_system), { failed = !bridge.openLenovoSystemPenSettings() }, navigate = true)
            if (failed) Text(stringResource(R.string.pen_no_settings), style = Pi.t.secondary, color = Pi.c.warn)
        }
    }
    PenLabel(R.string.pen_signal)
    Text(signal.ifBlank { stringResource(R.string.pen_no_signal) }, style = Pi.t.secondary,
        color = if (signal.isBlank()) Pi.c.fg2 else Pi.c.blue)
    Hairline()
}

@Composable
private fun Feedback(bridge: StylusHardwareBridge) {
    val prefs = bridge.prefs
    val enabled by prefs.hapticsEnabled.collectAsState()
    val friction by prefs.writingFrictionHaptics.collectAsState()
    val sound by prefs.writingFrictionSound.collectAsState()
    val level by prefs.hapticLevel.collectAsState()
    val view = LocalView.current
    val scope = rememberCoroutineScope()
    var testing by remember { mutableStateOf(false) }
    fun pulse(strength: Int) = bridge.haptics.pulseImpact(4, strength, 1, view)
    PenLabel(R.string.pen_feedback)
    SwitchOption(stringResource(R.string.pen_vibration), enabled, { on ->
        prefs.setHapticsEnabled(on)
        bridge.haptics.setHardwareEnabled(on)
        if (on) pulse(level)
    }, description = stringResource(R.string.pen_vibration_hint))
    if (enabled) {
        PenLabel(R.string.pen_intensity)
        Segmented((1..5).map { it.toString() to it.toString() }, level.toString(), { next ->
            prefs.setHapticLevel(next.toInt())
            pulse(next.toInt())
        }, Modifier.fillMaxWidth(), fill = true)
        QuietButton(stringResource(R.string.pen_test_pulse), { pulse(level) }, color = Pi.c.blue)
        if (bridge.haptics.hasZuiPenHapticService) {
            SwitchOption(stringResource(R.string.pen_friction), friction, {
                prefs.setWritingFrictionHaptics(it)
                if (!it) bridge.haptics.stopContinuous()
            }, description = stringResource(R.string.pen_friction_hint))
            if (friction) {
                SwitchOption(stringResource(R.string.pen_sound), sound, prefs::setWritingFrictionSound)
                QuietButton(stringResource(R.string.pen_test_paper), {
                    if (!testing) scope.launch {
                        testing = true
                        try {
                            bridge.haptics.startWritingContinuous("pen", "gel", level, sound)
                            delay(450L)
                        } finally {
                            bridge.haptics.stopContinuous()
                            testing = false
                        }
                    }
                }, color = Pi.c.blue, enabled = !testing)
            }
        }
    }
}
