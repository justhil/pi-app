package dev.pi.remote.app.ui.canvas

import android.annotation.SuppressLint
import android.view.KeyEvent
import android.view.MotionEvent
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import dev.pi.remote.app.theme.Pi
import dev.pi.remote.app.theme.PiIcon
import dev.pi.remote.app.theme.PiIcons
import dev.pi.remote.app.ui.Hairline
import dev.pi.remote.app.ui.IconAction
import dev.pi.remote.app.ui.PiSheet
import dev.pi.remote.app.ui.QuietButton
import dev.pi.remote.app.ui.QuietSwitch
import dev.pi.remote.app.ui.Segmented
import dev.pi.remote.canvas.CanvasStrokeEngine
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

private enum class ActionPickerKind {
    DOUBLE_TAP,
    SINGLE_CLICK,
    TRIPLE_CLICK,
    LONG_PRESS,
    HOLD,
    SLIDE,
}

@SuppressLint("ClickableViewAccessibility")
@Composable
fun StylusSettingsScreen(
    bridge: StylusHardwareBridge,
    onBack: () -> Unit,
) {
    BackHandler(onBack = onBack)
    val prefs = bridge.prefs
    val hostView = LocalView.current
    val scope = rememberCoroutineScope()

    val doubleTapAction by prefs.doubleTapAction.collectAsState()
    val singleClickAction by prefs.singleClickAction.collectAsState()
    val tripleClickAction by prefs.tripleClickAction.collectAsState()
    val longPressAction by prefs.longPressAction.collectAsState()
    val holdAction by prefs.holdAction.collectAsState()
    val slideAction by prefs.slideAction.collectAsState()
    val customKeyCode by prefs.customRecordedKeyCode.collectAsState()

    val hapticsEnabled by prefs.hapticsEnabled.collectAsState()
    val writingFrictionHaptics by prefs.writingFrictionHaptics.collectAsState()
    val writingFrictionSound by prefs.writingFrictionSound.collectAsState()
    val hapticLevel by prefs.hapticLevel.collectAsState()

    val penFingerMode by prefs.penFingerMode.collectAsState()
    val pressureGamma by prefs.pressureGamma.collectAsState()
    val twoFingerUndo by prefs.twoFingerUndo.collectAsState()
    val holdShapeSnap by prefs.holdShapeSnap.collectAsState()
    val defaultStabilizeLevel by prefs.defaultStabilizeLevel.collectAsState()
    val defaultRawInput by prefs.defaultRawInput.collectAsState()

    val lastDiagEvent by bridge.lastDiagnosticEvent.collectAsState()
    var devices by remember { mutableStateOf(bridge.inspectConnectedStylusDevices()) }
    var sysStatus by remember { mutableStateOf(bridge.inspectLenovoSystemPenStatus()) }
    var recordingCustomKey by remember { mutableStateOf(false) }
    var liveRawPressure by remember { mutableFloatStateOf(0f) }
    var liveMappedPressure by remember { mutableFloatStateOf(0f) }
    var liveToolLabel by remember { mutableStateOf("未接触") }
    var pickerKind by remember { mutableStateOf<ActionPickerKind?>(null) }

    DisposableEffect(Unit) {
        onDispose {
            bridge.captureNextCustomKey = false
            bridge.haptics.stopContinuous()
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(Pi.c.bg),
    ) {
        // Top Header Bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp)
                .padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconAction(PiIcons.ChevronLeft, description = "返回", onClick = onBack)
            Text(
                text = "手写笔与书写设置",
                style = Pi.t.title.copy(color = Pi.c.fg),
                modifier = Modifier.weight(1f).padding(horizontal = 6.dp),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            QuietButton(
                text = "刷新硬件",
                onClick = {
                    devices = bridge.inspectConnectedStylusDevices()
                    sysStatus = bridge.inspectLenovoSystemPenStatus()
                },
            )
        }
        Hairline()

        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            // ── Section 1: Hardware Diagnostics & Live Signal/Pressure/Haptic Test Bench ──
            SettingsGroupCard(title = "已识别手写笔与硬件测试台") {
                if (devices.isEmpty()) {
                    Text(
                        text = "当前未检测到外置蓝牙笔（请用笔尖轻触屏幕激活电容采样层）",
                        style = Pi.t.secondary.copy(color = Pi.c.fg3),
                    )
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        for (d in devices) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(8.dp))
                                    .background(Pi.c.bg)
                                    .border(0.8.dp, Pi.c.line, RoundedCornerShape(8.dp))
                                    .padding(horizontal = 10.dp, vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Box(
                                    Modifier
                                        .size(7.dp)
                                        .clip(CircleShape)
                                        .background(Pi.c.ok),
                                )
                                Spacer(Modifier.width(8.dp))
                                Column(Modifier.weight(1f)) {
                                    Text(
                                        text = d.name,
                                        style = Pi.t.body.copy(color = Pi.c.fg, fontWeight = FontWeight.Medium),
                                    )
                                    val caps = buildList {
                                        add(d.vendorProduct)
                                        if (d.isBluetooth) add("蓝牙连接")
                                        if (d.supportsPressure) add("4096级压感")
                                        if (d.supportsTilt) add("倾角感应")
                                    }.joinToString(" · ")
                                    Text(text = caps, style = Pi.t.meta.copy(color = Pi.c.fg3))
                                }
                            }
                        }
                    }
                }

                if (sysStatus.hasLenovoPenService) {
                    val hapticReady = remember(devices, sysStatus) { bridge.haptics.isPenHapticReady() }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Column(Modifier.weight(1f)) {
                            val modelTag = sysStatus.penModelCodename?.let { " ($it)" }.orEmpty()
                            Text(
                                text = "联想手写笔服务已接入$modelTag",
                                style = Pi.t.secondary.copy(color = Pi.c.fg),
                            )
                            val sub = buildString {
                                append(if (sysStatus.doubleTapSystemEnabled) "系统双击已开启" else "系统双击未开启")
                                append(" · ")
                                append(
                                    when {
                                        hapticReady -> "笔身线性马达已就绪"
                                        bridge.haptics.hasZuiPenHapticService -> "马达服务已加载（请确认笔蓝牙已连）"
                                        else -> "标准触觉回退"
                                    },
                                )
                            }
                            Text(text = sub, style = Pi.t.meta.copy(color = Pi.c.fg3))
                        }
                        QuietButton(text = "系统笔设置", onClick = { bridge.openLenovoSystemPenSettings() })
                    }
                }

                Hairline(Modifier.padding(vertical = 4.dp))

                // Live Signal Monitor + Haptic & Pressure Pad
                Text(
                    text = "最近硬件信号：$lastDiagEvent",
                    style = Pi.t.meta.copy(color = Pi.c.blue),
                )

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    QuietButton(
                        text = if (recordingCustomKey) "请按一下笔键…" else if (customKeyCode > 0) "重录笔键 (${KeyEvent.keyCodeToString(customKeyCode)})" else "录制自定义笔键",
                        onClick = {
                            val next = !recordingCustomKey
                            recordingCustomKey = next
                            bridge.captureNextCustomKey = next
                        },
                    )
                    if (customKeyCode > 0) {
                        QuietButton(
                            text = "清除自定义键",
                            onClick = {
                                recordingCustomKey = false
                                bridge.captureNextCustomKey = false
                                prefs.setCustomRecordedKeyCode(-1)
                            },
                        )
                    }
                    QuietButton(
                        text = "试振：切笔脉冲",
                        onClick = { bridge.haptics.pulseImpact(4, hapticLevel, 1, hostView) },
                    )
                    if (bridge.haptics.hasZuiPenHapticService) {
                        QuietButton(
                            text = "试振：纸面摩擦",
                            onClick = {
                                scope.launch {
                                    bridge.haptics.startWritingContinuous("pen", "gel", hapticLevel, writingFrictionSound)
                                    delay(480)
                                    bridge.haptics.stopContinuous()
                                }
                            },
                        )
                    }
                }

                // Interactive Stylus Pressure & Friction Test Strip
                AndroidView(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(54.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .background(Pi.c.bg)
                        .border(0.8.dp, Pi.c.line, RoundedCornerShape(8.dp)),
                    factory = { ctx ->
                        ViewCompatTestPad(ctx) { ev ->
                            val tool = ev.getToolType(0)
                            val isPen = tool == MotionEvent.TOOL_TYPE_STYLUS || tool == MotionEvent.TOOL_TYPE_ERASER
                            when (ev.actionMasked) {
                                MotionEvent.ACTION_DOWN, MotionEvent.ACTION_MOVE -> {
                                    val raw = ev.pressure.coerceIn(0f, 1f)
                                    liveRawPressure = raw
                                    liveMappedPressure = prefs.applyPressureCurve(raw)
                                    liveToolLabel = when {
                                        tool == MotionEvent.TOOL_TYPE_ERASER -> "笔尾橡皮"
                                        bridge.isSideButtonHeldForMotion(ev) -> "手写笔（侧键按住）"
                                        isPen -> "手写笔落墨"
                                        else -> "手指触控"
                                    }
                                    if (ev.actionMasked == MotionEvent.ACTION_DOWN && isPen && hapticsEnabled && writingFrictionHaptics) {
                                        bridge.haptics.startWritingContinuous("pen", "gel", hapticLevel, writingFrictionSound)
                                    }
                                }
                                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                                    bridge.haptics.stopContinuous()
                                    liveRawPressure = 0f
                                    liveMappedPressure = 0f
                                    liveToolLabel = "未接触"
                                }
                            }
                        }
                    },
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = "在此框内用笔试划测压感：$liveToolLabel",
                        style = Pi.t.meta.copy(color = Pi.c.fg3),
                        modifier = Modifier.weight(1f),
                    )
                    Text(
                        text = "原始 ${(liveRawPressure * 100).roundToInt()}% → 出墨 ${(liveMappedPressure * 100).roundToInt()}%",
                        style = Pi.t.mono.copy(color = Pi.c.fg2),
                    )
                }
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(4.dp)
                        .clip(RoundedCornerShape(2.dp))
                        .background(Pi.c.line),
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxHeight()
                            .fillMaxWidth(liveMappedPressure.coerceIn(0f, 1f))
                            .background(Pi.c.blue),
                    )
                }
            }

            // ── Section 2: Side Button & Capacitive Touch Gesture Mappings ──
            SettingsGroupCard(title = "侧边按键与笔身手势映射") {
                MappingRow(
                    title = "双击笔身 / 侧键双击",
                    subtitle = "适配 Lenovo Tab Pen Pro 触控区双击与蓝牙笔双击",
                    valueLabel = doubleTapAction.label,
                    onClick = { pickerKind = ActionPickerKind.DOUBLE_TAP },
                )
                Hairline()
                MappingRow(
                    title = "单击侧键",
                    subtitle = "悬空单击实体侧键或蓝牙笔一键触发",
                    valueLabel = singleClickAction.label,
                    onClick = { pickerKind = ActionPickerKind.SINGLE_CLICK },
                )
                Hairline()
                MappingRow(
                    title = "按住侧键落笔（Hold）",
                    subtitle = "按住实体侧键接触屏幕时临时切换，松手自动恢复原笔刷",
                    valueLabel = holdAction.label,
                    onClick = { pickerKind = ActionPickerKind.HOLD },
                )
                Hairline()
                MappingRow(
                    title = "三击笔身",
                    subtitle = "快速连按三次侧键或触控区",
                    valueLabel = tripleClickAction.label,
                    onClick = { pickerKind = ActionPickerKind.TRIPLE_CLICK },
                )
                Hairline()
                MappingRow(
                    title = "长按笔身",
                    subtitle = "悬空长按侧键或触控区触发",
                    valueLabel = longPressAction.label,
                    onClick = { pickerKind = ActionPickerKind.LONG_PRESS },
                )
                Hairline()
                MappingRow(
                    title = "笔身上下滑动",
                    subtitle = "Lenovo Tab Pen Pro 触控区上下轻滑动作",
                    valueLabel = slideAction.label,
                    onClick = { pickerKind = ActionPickerKind.SLIDE },
                )
            }

            // ── Section 3: Lenovo Pen Linear Motor Haptics ──
            SettingsGroupCard(title = "手写笔振动反馈（联想线性马达）") {
                SwitchSettingRow(
                    title = "开启手写笔振动反馈",
                    subtitle = "侧键切换笔刷/橡皮、停顿图形规整、长按抓取时触发清脆脉冲振感",
                    checked = hapticsEnabled,
                    onCheckedChange = {
                        prefs.setHapticsEnabled(it)
                        bridge.haptics.setHardwareEnabled(it)
                        if (it) bridge.haptics.pulseImpact(3, hapticLevel, 1, hostView)
                    },
                )
                if (hapticsEnabled) {
                    Hairline()
                    SwitchSettingRow(
                        title = "连续书写与擦除纸面阻尼振感",
                        subtitle = "按钢笔、走珠笔、针管笔、荧光笔与橡皮自动切换不同笔尖摩擦波形",
                        checked = writingFrictionHaptics,
                        onCheckedChange = prefs::setWritingFrictionHaptics,
                    )
                    if (writingFrictionHaptics && bridge.haptics.hasZuiPenHapticService) {
                        Hairline()
                        SwitchSettingRow(
                            title = "伴随纸面书写轻拟音",
                            subtitle = "关闭时仅驱动笔身静音线性马达，开启后同步播放极轻微纸张摩擦声",
                            checked = writingFrictionSound,
                            onCheckedChange = prefs::setWritingFrictionSound,
                        )
                    }
                    Hairline()
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text("振动强度档位", style = Pi.t.body.copy(color = Pi.c.fg))
                            val lvName = when (hapticLevel) {
                                1 -> "1 · 极轻"
                                2 -> "2 · 柔和"
                                3 -> "3 · 标准"
                                4 -> "4 · 偏强"
                                else -> "5 · 强烈"
                            }
                            Text(lvName, style = Pi.t.meta.copy(color = Pi.c.blue))
                        }
                        Segmented(
                            options = listOf(
                                "1" to "极轻",
                                "2" to "柔和",
                                "3" to "标准",
                                "4" to "偏强",
                                "5" to "强烈",
                            ),
                            selected = hapticLevel.toString(),
                            onSelect = { s ->
                                val lv = s.toIntOrNull() ?: 3
                                prefs.setHapticLevel(lv)
                                bridge.haptics.pulseImpact(4, lv, 1, hostView)
                            },
                        )
                    }
                }
            }

            // ── Section 4: Handwriting Latency, Pressure Curve & Palm Rejection ──
            SettingsGroupCard(title = "书写手感、低延迟与防误触") {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("手写笔与手指分工", style = Pi.t.body.copy(color = Pi.c.fg))
                    Text(
                        "自动识别模式下，识别到手写笔后自动切为「笔落墨 · 单指平移 · 双指缩放」且落笔全程屏蔽手掌误触",
                        style = Pi.t.meta.copy(color = Pi.c.fg3),
                    )
                    Segmented(
                        options = listOf(
                            "0" to "自动识别",
                            "1" to "仅手写笔",
                            "2" to "手指可写",
                        ),
                        selected = penFingerMode.toString(),
                        onSelect = { prefs.setPenFingerMode(it.toIntOrNull() ?: 0) },
                    )
                }

                Hairline()

                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("压感灵敏度曲线", style = Pi.t.body.copy(color = Pi.c.fg))
                        val feel = when {
                            pressureGamma < 0.82f -> "轻柔省力 (γ=${"%.2f".format(pressureGamma)})"
                            pressureGamma > 1.12f -> "硬朗控锋 (γ=${"%.2f".format(pressureGamma)})"
                            else -> "均衡自然 (γ=${"%.2f".format(pressureGamma)})"
                        }
                        Text(feel, style = Pi.t.meta.copy(color = Pi.c.fg2))
                    }
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text("轻", style = Pi.t.meta.copy(color = Pi.c.fg3))
                        Slider(
                            value = pressureGamma,
                            onValueChange = { prefs.setPressureGamma((it * 20f).roundToInt() / 20f) },
                            valueRange = 0.60f..1.45f,
                            modifier = Modifier.weight(1f).height(26.dp),
                            colors = SliderDefaults.colors(
                                thumbColor = Pi.c.fg,
                                activeTrackColor = Pi.c.fg,
                                inactiveTrackColor = Pi.c.line,
                            ),
                        )
                        Text("硬", style = Pi.t.meta.copy(color = Pi.c.fg3))
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        QuietButton(text = "轻柔 (0.72)", onClick = { prefs.setPressureGamma(0.72f) })
                        QuietButton(text = "标准 (0.92)", onClick = { prefs.setPressureGamma(0.92f) })
                        QuietButton(text = "线性 (1.00)", onClick = { prefs.setPressureGamma(1.00f) })
                        QuietButton(text = "硬朗 (1.25)", onClick = { prefs.setPressureGamma(1.25f) })
                    }
                }

                Hairline()

                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("默认笔迹防抖强度", style = Pi.t.body.copy(color = Pi.c.fg))
                    Text(
                        "关（0 延迟硬件前缓冲直写，平板手写笔推荐）· 轻/稳/强（1-Euro 自适应平滑）",
                        style = Pi.t.meta.copy(color = Pi.c.fg3),
                    )
                    Segmented(
                        options = CanvasStrokeEngine.StabilizePreset.entries.map { it.level.toString() to it.label },
                        selected = defaultStabilizeLevel.toString(),
                        onSelect = { prefs.setDefaultStabilizeLevel(it.toIntOrNull() ?: 0) },
                    )
                }

                Hairline()

                SwitchSettingRow(
                    title = "默认启用「原生输入」1:1 直通",
                    subtitle = "关闭全部轨迹平滑、几何规整、涂抹擦除与抽稀，100% 保留硬件原始采样点",
                    checked = defaultRawInput,
                    onCheckedChange = prefs::setDefaultRawInput,
                )
                Hairline()
                SwitchSettingRow(
                    title = "运笔末尾停顿 0.28 秒自动几何规整",
                    subtitle = "画直线、箭头、圆、矩形、三角形后笔尖停住不动自动规整为标准几何图形",
                    checked = holdShapeSnap,
                    onCheckedChange = prefs::setHoldShapeSnap,
                )
                Hairline()
                SwitchSettingRow(
                    title = "双指轻点撤销 / 三指轻点重做",
                    subtitle = "书写中无需寻找按钮，手指轻敲画布即可极速回退",
                    checked = twoFingerUndo,
                    onCheckedChange = prefs::setTwoFingerUndo,
                )
            }

            Spacer(Modifier.height(24.dp))
        }
    }

    pickerKind?.let { kind ->
        PiSheet(onDismiss = { pickerKind = null }) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 18.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                val sheetTitle = when (kind) {
                    ActionPickerKind.DOUBLE_TAP -> "双击笔身 / 侧键双击"
                    ActionPickerKind.SINGLE_CLICK -> "单击侧键"
                    ActionPickerKind.TRIPLE_CLICK -> "三击笔身"
                    ActionPickerKind.LONG_PRESS -> "长按笔身"
                    ActionPickerKind.HOLD -> "按住侧键落笔（Hold）"
                    ActionPickerKind.SLIDE -> "笔身触控区上下滑动"
                }
                Text(sheetTitle, style = Pi.t.title.copy(color = Pi.c.fg), modifier = Modifier.padding(bottom = 4.dp))

                when (kind) {
                    ActionPickerKind.HOLD -> {
                        for (opt in StylusHoldAction.entries) {
                            OptionPickRow(
                                label = opt.label,
                                subtitle = opt.subtitle,
                                selected = holdAction == opt,
                            ) {
                                prefs.setHoldAction(opt)
                                pickerKind = null
                            }
                        }
                    }
                    ActionPickerKind.SLIDE -> {
                        for (opt in StylusSlideAction.entries) {
                            OptionPickRow(
                                label = opt.label,
                                subtitle = opt.subtitle,
                                selected = slideAction == opt,
                            ) {
                                prefs.setSlideAction(opt)
                                pickerKind = null
                            }
                        }
                    }
                    else -> {
                        val cur = when (kind) {
                            ActionPickerKind.DOUBLE_TAP -> doubleTapAction
                            ActionPickerKind.SINGLE_CLICK -> singleClickAction
                            ActionPickerKind.TRIPLE_CLICK -> tripleClickAction
                            else -> longPressAction
                        }
                        for (opt in StylusButtonAction.entries) {
                            OptionPickRow(
                                label = opt.label,
                                subtitle = opt.subtitle,
                                selected = cur == opt,
                            ) {
                                when (kind) {
                                    ActionPickerKind.DOUBLE_TAP -> prefs.setDoubleTapAction(opt)
                                    ActionPickerKind.SINGLE_CLICK -> prefs.setSingleClickAction(opt)
                                    ActionPickerKind.TRIPLE_CLICK -> prefs.setTripleClickAction(opt)
                                    ActionPickerKind.LONG_PRESS -> prefs.setLongPressAction(opt)
                                    else -> {}
                                }
                                pickerKind = null
                            }
                        }
                    }
                }
                Spacer(Modifier.height(10.dp))
            }
        }
    }
}

private class ViewCompatTestPad(
    context: android.content.Context,
    private val onMotion: (MotionEvent) -> Unit,
) : android.view.View(context) {
    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        requestUnbufferedDispatch(event)
        onMotion(event)
        return true
    }
}

@Composable
private fun SettingsGroupCard(
    title: String,
    content: @Composable () -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(
            text = title,
            style = Pi.t.meta.copy(color = Pi.c.fg3, fontWeight = FontWeight.SemiBold),
            modifier = Modifier.padding(horizontal = 4.dp),
        )
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(Pi.c.surface)
                .border(0.8.dp, Pi.c.line, RoundedCornerShape(12.dp))
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            content()
        }
    }
}

@Composable
private fun MappingRow(
    title: String,
    subtitle: String,
    valueLabel: String,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clip(RoundedCornerShape(8.dp))
            .clickable(role = Role.Button, onClick = onClick)
            .padding(vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, style = Pi.t.body.copy(color = Pi.c.fg))
            Text(subtitle, style = Pi.t.meta.copy(color = Pi.c.fg3))
        }
        Spacer(Modifier.width(10.dp))
        Text(
            text = valueLabel,
            style = Pi.t.secondary.copy(color = Pi.c.blue, fontWeight = FontWeight.Medium),
        )
    }
}

@Composable
private fun SwitchSettingRow(
    title: String,
    subtitle: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clickable(role = Role.Switch) { onCheckedChange(!checked) }
            .padding(vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, style = Pi.t.body.copy(color = Pi.c.fg))
            Text(subtitle, style = Pi.t.meta.copy(color = Pi.c.fg3))
        }
        Spacer(Modifier.width(12.dp))
        QuietSwitch(on = checked, onChange = onCheckedChange, description = title)
    }
}

@Composable
private fun OptionPickRow(
    label: String,
    subtitle: String,
    selected: Boolean,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(9.dp))
            .background(if (selected) Pi.c.blue.copy(alpha = 0.12f) else Pi.c.surface)
            .border(
                width = if (selected) 1.dp else 0.6.dp,
                color = if (selected) Pi.c.blue else Pi.c.line,
                shape = RoundedCornerShape(9.dp),
            )
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(
                text = label,
                style = Pi.t.body.copy(
                    color = if (selected) Pi.c.blue else Pi.c.fg,
                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                ),
            )
            Text(text = subtitle, style = Pi.t.meta.copy(color = Pi.c.fg3))
        }
        if (selected) {
            PiIcon(PiIcons.Check, Pi.c.blue, 16.dp)
        }
    }
}
