package dev.pi.remote.app.ui.canvas

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.input.InputManager
import android.os.Build
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.provider.Settings
import android.view.HapticFeedbackConstants
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import androidx.compose.runtime.staticCompositionLocalOf
import dev.pi.remote.R
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import java.lang.reflect.Method

private val penName = Regex("""(?<![a-z])(?:pen(?:cil)?|stylus|s[- ]?pen)(?![a-z])""", RegexOption.IGNORE_CASE)
internal fun looksLikePen(name: String): Boolean = penName.containsMatchIn(name)

// A built-in touchscreen can advertise SOURCE_STYLUS without an active pen.
// Only an accessory or an actual pen contact should switch fingers to navigation.
private val InputDevice.isExternalCompat: Boolean
    get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && isExternal

internal fun InputDevice.isPenAccessory() = !isVirtual && (looksLikePen(name) ||
    (isExternalCompat && (sources and InputDevice.SOURCE_STYLUS) == InputDevice.SOURCE_STYLUS))

/**
 * User-configurable actions for stylus hardware buttons & Lenovo Tab Pen Pro capacitive gestures.
 */
interface PenShortcut {
    val label: Int
    val subtitle: Int
}

enum class StylusButtonAction(val id: String, override val label: Int, override val subtitle: Int) : PenShortcut {
    TOGGLE_ERASER("toggle_eraser", R.string.pen_toggle_eraser, R.string.pen_toggle_eraser_hint),
    CYCLE_BRUSH("cycle_brush", R.string.pen_cycle_brush, R.string.pen_cycle_brush_hint),
    TOGGLE_HIGHLIGHTER("toggle_highlighter", R.string.pen_toggle_highlighter, R.string.pen_toggle_highlighter_hint),
    UNDO("undo", R.string.pen_undo, R.string.pen_undo_hint),
    REDO("redo", R.string.pen_redo, R.string.pen_redo_hint),
    LASSO("lasso", R.string.pen_lasso, R.string.pen_lasso_hint),
    LASER("laser", R.string.pen_laser, R.string.pen_laser_hint),
    NONE("none", R.string.pen_none, R.string.pen_none_hint),
    ;

    companion object {
        fun fromId(id: String?, fallback: StylusButtonAction): StylusButtonAction =
            entries.firstOrNull { it.id == id } ?: fallback
    }
}

enum class StylusHoldAction(val id: String, override val label: Int, override val subtitle: Int) : PenShortcut {
    HOLD_ERASER("hold_eraser", R.string.pen_hold_eraser, R.string.pen_hold_eraser_hint),
    HOLD_LASSO("hold_lasso", R.string.pen_hold_lasso, R.string.pen_hold_lasso_hint),
    HOLD_LASER("hold_laser", R.string.pen_hold_laser, R.string.pen_hold_laser_hint),
    NONE("none", R.string.pen_none, R.string.pen_none_hint),
    ;

    companion object {
        fun fromId(id: String?, fallback: StylusHoldAction): StylusHoldAction =
            entries.firstOrNull { it.id == id } ?: fallback
    }
}

enum class StylusSlideAction(val id: String, override val label: Int, override val subtitle: Int) : PenShortcut {
    ADJUST_SIZE("adjust_size", R.string.pen_adjust_size, R.string.pen_adjust_size_hint),
    UNDO_REDO("undo_redo", R.string.pen_undo_redo, R.string.pen_undo_redo_hint),
    CYCLE_BRUSH("cycle_brush", R.string.pen_slide_brush, R.string.pen_slide_brush_hint),
    NONE("none", R.string.pen_none, R.string.pen_none_hint),
    ;

    companion object {
        fun fromId(id: String?, fallback: StylusSlideAction): StylusSlideAction =
            entries.firstOrNull { it.id == id } ?: fallback
    }
}

/**
 * Persistent stylus & handwriting preferences (`SharedPreferences("stylus_prefs")`).
 */
class StylusPrefs(context: Context) {
    private val sp = context.getSharedPreferences("stylus_prefs", Context.MODE_PRIVATE)

    // Button & gesture mappings
    private val _doubleTapAction = MutableStateFlow(
        StylusButtonAction.fromId(sp.getString("doubleTapAction", null), StylusButtonAction.TOGGLE_ERASER),
    )
    val doubleTapAction: StateFlow<StylusButtonAction> = _doubleTapAction
    fun setDoubleTapAction(v: StylusButtonAction) {
        _doubleTapAction.value = v
        sp.edit().putString("doubleTapAction", v.id).apply()
    }

    private val _singleClickAction = MutableStateFlow(
        StylusButtonAction.fromId(sp.getString("singleClickAction", null), StylusButtonAction.TOGGLE_ERASER),
    )
    val singleClickAction: StateFlow<StylusButtonAction> = _singleClickAction
    fun setSingleClickAction(v: StylusButtonAction) {
        _singleClickAction.value = v
        sp.edit().putString("singleClickAction", v.id).apply()
    }

    private val _tripleClickAction = MutableStateFlow(
        StylusButtonAction.fromId(sp.getString("tripleClickAction", null), StylusButtonAction.UNDO),
    )
    val tripleClickAction: StateFlow<StylusButtonAction> = _tripleClickAction
    fun setTripleClickAction(v: StylusButtonAction) {
        _tripleClickAction.value = v
        sp.edit().putString("tripleClickAction", v.id).apply()
    }

    private val _longPressAction = MutableStateFlow(
        StylusButtonAction.fromId(sp.getString("longPressAction", null), StylusButtonAction.LASSO),
    )
    val longPressAction: StateFlow<StylusButtonAction> = _longPressAction
    fun setLongPressAction(v: StylusButtonAction) {
        _longPressAction.value = v
        sp.edit().putString("longPressAction", v.id).apply()
    }

    private val _holdAction = MutableStateFlow(
        StylusHoldAction.fromId(sp.getString("holdAction", null), StylusHoldAction.HOLD_ERASER),
    )
    val holdAction: StateFlow<StylusHoldAction> = _holdAction
    fun setHoldAction(v: StylusHoldAction) {
        _holdAction.value = v
        sp.edit().putString("holdAction", v.id).apply()
    }

    private val _slideAction = MutableStateFlow(
        StylusSlideAction.fromId(sp.getString("slideAction", null), StylusSlideAction.ADJUST_SIZE),
    )
    val slideAction: StateFlow<StylusSlideAction> = _slideAction
    fun setSlideAction(v: StylusSlideAction) {
        _slideAction.value = v
        sp.edit().putString("slideAction", v.id).apply()
    }

    /** Optional user-recorded custom keyCode (`-1` = none) mapped to `doubleTapAction`. */
    private val _customRecordedKeyCode = MutableStateFlow(sp.getInt("customRecordedKeyCode", -1))
    val customRecordedKeyCode: StateFlow<Int> = _customRecordedKeyCode
    fun setCustomRecordedKeyCode(code: Int) {
        _customRecordedKeyCode.value = code
        sp.edit().putInt("customRecordedKeyCode", code).apply()
    }

    // Haptics (Lenovo `zui_pen_haptic` in-pen linear motor + USI/Bluetooth InputDevice vibrator)
    private val _hapticsEnabled = MutableStateFlow(sp.getBoolean("hapticsEnabled", true))
    val hapticsEnabled: StateFlow<Boolean> = _hapticsEnabled
    fun setHapticsEnabled(v: Boolean) {
        _hapticsEnabled.value = v
        sp.edit().putBoolean("hapticsEnabled", v).apply()
    }

    /** Continuous writing/erasing paper-friction haptic inside Lenovo Tab Pen Pro barrel. */
    private val _writingFrictionHaptics = MutableStateFlow(sp.getBoolean("writingFrictionHaptics", true))
    val writingFrictionHaptics: StateFlow<Boolean> = _writingFrictionHaptics
    fun setWritingFrictionHaptics(v: Boolean) {
        _writingFrictionHaptics.value = v
        sp.edit().putBoolean("writingFrictionHaptics", v).apply()
    }

    /** Accompany continuous pen haptics with Lenovo subtle paper friction sound (`false` = `*_NS` silent motor). */
    private val _writingFrictionSound = MutableStateFlow(sp.getBoolean("writingFrictionSound", false))
    val writingFrictionSound: StateFlow<Boolean> = _writingFrictionSound
    fun setWritingFrictionSound(v: Boolean) {
        _writingFrictionSound.value = v
        sp.edit().putBoolean("writingFrictionSound", v).apply()
    }

    /** 1 = 轻柔 (LIGHTLY) .. 5 = 强烈 (INTENSELY), default 3 = 标准 (FIRMLY). */
    private val _hapticLevel = MutableStateFlow(sp.getInt("hapticLevel", 3).coerceIn(1, 5))
    val hapticLevel: StateFlow<Int> = _hapticLevel
    fun setHapticLevel(v: Int) {
        val clamped = v.coerceIn(1, 5)
        _hapticLevel.value = clamped
        sp.edit().putInt("hapticLevel", clamped).apply()
    }

    // Handwriting feel & palm rejection
    /** `0` = 自动识别 (笔书写·手指平移), `1` = 强制仅手写笔落墨, `2` = 允许手指书写 */
    private val _penFingerMode = MutableStateFlow(sp.getInt("penFingerMode", 0).coerceIn(0, 2))
    val penFingerMode: StateFlow<Int> = _penFingerMode
    fun setPenFingerMode(v: Int) {
        val c = v.coerceIn(0, 2)
        _penFingerMode.value = c
        sp.edit().putInt("penFingerMode", c).apply()
    }

    /** Pressure sensitivity gamma: `0.68f` (轻柔易出粗锋) .. `1.0f` (线性标准) .. `1.42f` (硬朗控笔). */
    private val _pressureGamma = MutableStateFlow(sp.getFloat("pressureGamma", 0.92f).coerceIn(0.55f, 1.6f))
    val pressureGamma: StateFlow<Float> = _pressureGamma
    fun setPressureGamma(v: Float) {
        val c = v.coerceIn(0.55f, 1.6f)
        _pressureGamma.value = c
        sp.edit().putFloat("pressureGamma", c).apply()
    }

    private val _twoFingerUndo = MutableStateFlow(sp.getBoolean("twoFingerUndo", true))
    val twoFingerUndo: StateFlow<Boolean> = _twoFingerUndo
    fun setTwoFingerUndo(v: Boolean) {
        _twoFingerUndo.value = v
        sp.edit().putBoolean("twoFingerUndo", v).apply()
    }

    private val _holdShapeSnap = MutableStateFlow(sp.getBoolean("holdShapeSnap", true))
    val holdShapeSnap: StateFlow<Boolean> = _holdShapeSnap
    fun setHoldShapeSnap(v: Boolean) {
        _holdShapeSnap.value = v
        sp.edit().putBoolean("holdShapeSnap", v).apply()
    }

    private val _defaultStabilizeLevel = MutableStateFlow(sp.getInt("defaultStabilizeLevel", 0).coerceIn(0, 3))
    val defaultStabilizeLevel: StateFlow<Int> = _defaultStabilizeLevel
    fun setDefaultStabilizeLevel(v: Int) {
        val c = v.coerceIn(0, 3)
        _defaultStabilizeLevel.value = c
        sp.edit().putInt("defaultStabilizeLevel", c).apply()
    }

    private val _defaultRawInput = MutableStateFlow(sp.getBoolean("defaultRawInput", false))
    val defaultRawInput: StateFlow<Boolean> = _defaultRawInput
    fun setDefaultRawInput(v: Boolean) {
        _defaultRawInput.value = v
        sp.edit().putBoolean("defaultRawInput", v).apply()
    }

    fun applyPressureCurve(rawPressure: Float): Float = inkPressure(rawPressure, _pressureGamma.value)

    fun restoreDefaults() {
        setDoubleTapAction(StylusButtonAction.TOGGLE_ERASER)
        setSingleClickAction(StylusButtonAction.TOGGLE_ERASER)
        setTripleClickAction(StylusButtonAction.UNDO)
        setLongPressAction(StylusButtonAction.LASSO)
        setHoldAction(StylusHoldAction.HOLD_ERASER)
        setSlideAction(StylusSlideAction.ADJUST_SIZE)
        setCustomRecordedKeyCode(-1)
        setHapticsEnabled(true)
        setWritingFrictionHaptics(true)
        setWritingFrictionSound(false)
        setHapticLevel(3)
        setPenFingerMode(0)
        setPressureGamma(.92f)
        setTwoFingerUndo(true)
        setHoldShapeSnap(true)
        setDefaultStabilizeLevel(0)
        setDefaultRawInput(false)
    }
}

/**
 * Native Lenovo `zui_pen_haptic` (`android.app.haptic.ZuiPenHapticManager`) in-pen linear motor driver,
 * with fallback to Android 12+ `InputDevice.vibratorManager` for USI/Bluetooth haptic styluses and
 * View `HapticFeedbackConstants` for crisp button feedback.
 *
 * Byte-exact constants verified from `/system/priv-app/PenService/PenService.apk` on Lenovo TB710FU:
 * - Continuous types: BALL_POINT_PEN=32 (NS=37), PENCIL=33 (NS=38), CHISEL_MARKER=34 (NS=39), ERASER=35 (NS=40), LENOVO_PEN=36 (NS=41)
 * - Impact types: STOP=0, CLICK=1, BLE=2, HAPTIC_ENABLE=3, BRUSH_CHANGE=4, TEXT_BOX_FOCUS=5, RECOGNITION_FINISH=6, PRESS=7
 * - Levels: LIGHTLY=1, SOFTLY=2, FIRMLY=3, STRONGLY=4, INTENSELY=5
 * - Friction: DISABLE=0, ENABLE=1
 */
class LenovoPenHapticDriver(context: Context) {
    private val appContext = context.applicationContext
    private var manager: Any? = null
    private var mIsHapticReady: Method? = null
    private var mSetUseHaptic: Method? = null
    private var mSetContinuous: Method? = null
    private var mSetImpact: Method? = null
    private var mStopHaptic: Method? = null
    private var continuousActive = false
    private var activeContinuousCode = -1

    val hasZuiPenHapticService: Boolean

    init {
        var ok = false
        runCatching {
            val svc = appContext.getSystemService("zui_pen_haptic")
            if (svc != null) {
                val cls = svc.javaClass
                mIsHapticReady = cls.getMethod("isHapticReady")
                mSetUseHaptic = cls.getMethod("setUseHaptic", Boolean::class.javaPrimitiveType)
                mSetContinuous = cls.getMethod(
                    "setHapticContinuousParams",
                    Int::class.javaPrimitiveType,
                    Int::class.javaPrimitiveType,
                    Int::class.javaPrimitiveType,
                )
                mSetImpact = cls.getMethod(
                    "setHapticImpactParams",
                    Int::class.javaPrimitiveType,
                    Int::class.javaPrimitiveType,
                    Int::class.javaPrimitiveType,
                    Int::class.javaPrimitiveType,
                )
                mStopHaptic = cls.getMethod("stopHaptic", Int::class.javaPrimitiveType)
                manager = svc
                ok = true
            }
        }
        hasZuiPenHapticService = ok
    }

    fun isPenHapticReady(): Boolean {
        val mgr = manager ?: return false
        return runCatching { (mIsHapticReady?.invoke(mgr) as? Boolean) == true }.getOrDefault(false)
    }

    private fun findStylusInputVibrator(): Vibrator? {
        if (Build.VERSION.SDK_INT < 31) return null
        val im = appContext.getSystemService(Context.INPUT_SERVICE) as? InputManager ?: return null
        for (id in im.inputDeviceIds) {
            val dev = im.getInputDevice(id) ?: continue
            if (!dev.isPenAccessory()) continue
            val vib = runCatching { dev.vibratorManager.defaultVibrator }.getOrNull()
            if (vib?.hasVibrator() == true) return vib
        }
        return null
    }

    fun setHardwareEnabled(enabled: Boolean) {
        val mgr = manager ?: return
        runCatching { mSetUseHaptic?.invoke(mgr, enabled) }
        if (!enabled) stopContinuous()
    }

    /**
     * Arm continuous paper-friction motor waveform inside Lenovo Tab Pen Pro while pen tip is down!
     */
    fun startWritingContinuous(
        tool: String,
        brushId: String?,
        level: Int,
        withSound: Boolean,
    ) {
        val mgr = manager ?: return
        val code = when {
            tool == "eraser" -> if (withSound) 35 else 40
            tool == "highlighter" -> if (withSound) 34 else 39
            brushId == "speed" -> if (withSound) 32 else 37
            brushId == "fineliner" || brushId == "dashed" -> if (withSound) 33 else 38
            else -> if (withSound) 36 else 41 // LENOVO_PEN / LENOVO_PEN_NS
        }
        val lv = level.coerceIn(1, 5)
        if (continuousActive && activeContinuousCode == code) return
        val ok = runCatching {
            mSetUseHaptic?.invoke(mgr, true)
            (mSetContinuous?.invoke(mgr, code, lv, 1) as? Boolean) == true
        }.getOrDefault(false)
        continuousActive = ok
        activeContinuousCode = if (ok) code else -1
    }

    fun stopContinuous() {
        val mgr = manager
        if (mgr != null && continuousActive) {
            runCatching { mStopHaptic?.invoke(mgr, 0) }
        }
        continuousActive = false
        activeContinuousCode = -1
    }

    /**
     * Fire a crisp impulse haptic inside the stylus barrel (tool switch, shape snap, click, enable test).
     * Impact constants: CLICK=1, HAPTIC_ENABLE=3, BRUSH_CHANGE=4, RECOGNITION_FINISH=6, PRESS=7.
     */
    fun pulseImpact(impactType: Int, level: Int, times: Int = 1, fallbackView: View? = null) {
        val lv = level.coerceIn(1, 5)
        val mgr = manager
        var deliveredToPen = false
        if (mgr != null) {
            deliveredToPen = runCatching {
                mSetUseHaptic?.invoke(mgr, true)
                (mSetImpact?.invoke(mgr, impactType, lv, times.coerceIn(1, 5), 0) as? Boolean) == true
            }.getOrDefault(false)
        }
        if (!deliveredToPen) {
            val devVib = findStylusInputVibrator()
            if (devVib != null && Build.VERSION.SDK_INT >= 29) {
                runCatching {
                    val eff = when (impactType) {
                        4, 6 -> VibrationEffect.createPredefined(VibrationEffect.EFFECT_CLICK)
                        7 -> VibrationEffect.createPredefined(VibrationEffect.EFFECT_HEAVY_CLICK)
                        else -> VibrationEffect.createPredefined(VibrationEffect.EFFECT_TICK)
                    }
                    devVib.vibrate(eff)
                    deliveredToPen = true
                }
            }
        }
        if (!deliveredToPen && fallbackView != null) {
            val constant = when (impactType) {
                7 -> HapticFeedbackConstants.LONG_PRESS
                4, 6 -> if (Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.CLOCK_TICK
                else -> HapticFeedbackConstants.CLOCK_TICK
            }
            runCatching { fallbackView.performHapticFeedback(constant) }
        }
    }
}

/**
 * Hardware stylus gesture event emitted by [StylusHardwareBridge] from EITHER:
 * 1. Lenovo ZUI `lenovo.intent.action.INPUT_DEVICE_CLICK_STATE_CHANGED` / `PEN_ERASER_FIRST` broadcasts, OR
 * 2. Direct Android / OEM `KeyEvent`s (`KEYCODE_STYLUS_BUTTON_*`, `KEYCODE_PEN_TWO_CLICK`, `KEYCODE_PEN_D_*`, etc.).
 */
sealed interface StylusHardwareGesture {
    val sourceTag: String

    data class SingleClick(override val sourceTag: String) : StylusHardwareGesture
    data class DoubleTap(override val sourceTag: String) : StylusHardwareGesture
    data class TripleClick(override val sourceTag: String) : StylusHardwareGesture
    data class LongPress(override val sourceTag: String) : StylusHardwareGesture
    data class SlideUp(override val sourceTag: String) : StylusHardwareGesture
    data class SlideDown(override val sourceTag: String) : StylusHardwareGesture
    data class TailEraserFirst(override val sourceTag: String) : StylusHardwareGesture
    data class RawKeyObserved(val keyCode: Int, val keyName: String, override val sourceTag: String) : StylusHardwareGesture
}

data class ConnectedStylusDeviceInfo(
    val id: Int,
    val name: String,
    val vendorProduct: String,
    val external: Boolean,
    val supportsPressure: Boolean,
    val supportsTilt: Boolean,
)

data class LenovoSystemPenStatus(
    val hasLenovoPenService: Boolean,
    val penModelCodename: String?,
    val doubleTapSystemEnabled: Boolean,
    val systemHapticsEnabled: Boolean,
    val isAppInSystemHapticPackages: Boolean,
)

/**
 * Adapted from MIT `xnotes-android` `StylusButtons.kt` (`StylusButtonLatch` + `ButtonClick`),
 * extended with all 16 Lenovo ZUI `KEYCODE_PEN_*` dynamic codes and `TB710FU` `PenService` broadcasts.
 */
class StylusHardwareBridge(context: Context, val prefs: StylusPrefs) {
    private val appContext = context.applicationContext
    val haptics = LenovoPenHapticDriver(appContext)

    private val _gestures = MutableSharedFlow<StylusHardwareGesture>(extraBufferCapacity = 16)
    val gestures: SharedFlow<StylusHardwareGesture> = _gestures

    private val _lastDiagnosticEvent = MutableStateFlow("")
    val lastDiagnosticEvent: StateFlow<String> = _lastDiagnosticEvent

    // Latch state for physical hold-while-drawing side buttons (MotionEvent + KeyEvent)
    private var motionHeldMask = 0
    private var keyHeldMask = 0
    private var keyPressedAtMs = -1L
    private var penTipTouching = false
    private var penTouchedDuringHold = false
    private var lastDispatchedGestureAtMs = 0L
    private var lastDispatchedKind = ""

    internal enum class Surface { CANVAS, SETTINGS }
    internal var surface: Surface? = null
        private set
    private val candidate = MutableStateFlow<Int?>(null)
    internal val keyCandidate: StateFlow<Int?> = candidate
    private var recordingKeyUp: Int? = null

    internal fun enter(target: Surface) {
        if (surface != target) {
            record(false)
            recordingKeyUp = null
            lastDispatchedKind = ""
        }
        releaseHeldKeys()
        surface = target
    }

    internal fun leave(target: Surface) {
        if (surface != target) return
        surface = null
        record(false)
        recordingKeyUp = null
        releaseHeldKeys()
        haptics.stopContinuous()
    }

    internal fun record(waiting: Boolean) {
        candidate.value = if (waiting && surface == Surface.SETTINGS) KeyEvent.KEYCODE_UNKNOWN else null
    }

    internal fun confirmButton() {
        candidate.value?.takeIf { it > 0 }?.let(prefs::setCustomRecordedKeyCode)
        record(false)
    }

    // Dynamically resolved Lenovo ZUI KeyEvent integer codes via `KeyEvent.keyCodeFromString` (0 / UNKNOWN if absent on ROM)
    private val kcPenOneClick = resolveKeyCode("KEYCODE_PEN_ONE_CLICK")
    private val kcPenTwoClick = resolveKeyCode("KEYCODE_PEN_TWO_CLICK")
    private val kcPenThreeClick = resolveKeyCode("KEYCODE_PEN_THREE_CLICK")
    private val kcPen360ThreeClick = resolveKeyCode("KEYCODE_PEN_360_THREE_CLICK")
    private val kcPenLongClick = resolveKeyCode("KEYCODE_PEN_LONG_CLICK")
    private val kcPenPressClick = resolveKeyCode("KEYCODE_PEN_PRESS_CLICK")
    private val kcPenDClick = resolveKeyCode("KEYCODE_PEN_D_CLICK")
    private val kcPenDLongPress = resolveKeyCode("KEYCODE_PEN_D_LONG_PRESS")
    private val kcPenDSlideUp = resolveKeyCode("KEYCODE_PEN_D_SLIDE_UP")
    private val kcPenDSlideDown = resolveKeyCode("KEYCODE_PEN_D_SLIDE_DOWN")
    private val kcPenSqueezeOne = resolveKeyCode("KEYCODE_PEN_SQUEEZE_ONE")
    private val kcPenSqueezeTwo = resolveKeyCode("KEYCODE_PEN_SQUEEZE_TWO")
    private val kcPenSqueezePressed = resolveKeyCode("KEYCODE_PEN_SQUEEZE_PRESSED")

    private var receiverRegistered = false
    private val zuiPenReceiver = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context?, intent: Intent?) {
            if (surface == null) return
            val action = intent?.action ?: return
            when (action) {
                ACTION_LENOVO_CLICK_STATE_CHANGED -> {
                    val keyTimes = intent.getIntExtra(EXTRA_LENOVO_KEY_TIMES_STATE, -1)
                    val touchFilmHandler = intent.getIntExtra(EXTRA_LENOVO_HANDLER, -1)
                    val devType = intent.getIntExtra(EXTRA_LENOVO_DEVICE_TYPE, -1)
                    val keyType = intent.getIntExtra(EXTRA_LENOVO_KEY_TYPE, -1)
                    val summary = "ZUI · keyTimes=$keyTimes, touchFilm=$touchFilmHandler, keyType=$keyType"
                    _lastDiagnosticEvent.value = summary
                    when {
                        // InputDeviceClickInfo (BtPenEvents.kt): 1 = PEN_KEY_CLICK_TWO, 11 = PEN_KEY_DOUBLE_TAP_OR_CLICK (Lenovo Tab Pen Pro PARKER!)
                        keyTimes == 1 || keyTimes == 11 -> emitDedup("double", StylusHardwareGesture.DoubleTap(summary))
                        // 0 = PEN_KEY_CLICK_ONE, 4 = PEN_KEY_CLICK_PRESS (squeeze/press)
                        keyTimes == 0 || keyTimes == 4 -> emitDedup("single", StylusHardwareGesture.SingleClick(summary))
                        keyTimes == 2 -> emitDedup("triple", StylusHardwareGesture.TripleClick(summary))
                        keyTimes == 3 -> emitDedup("long", StylusHardwareGesture.LongPress(summary))
                        // Lenovo Tab Pen Pro capacitive touch-film slide (`lenovo.intent.extra.LENOVO_HANDLER`: 0 = up/copy, 1 = down/paste)
                        touchFilmHandler == 0 -> emitDedup("slide_up", StylusHardwareGesture.SlideUp(summary))
                        touchFilmHandler == 1 -> emitDedup("slide_down", StylusHardwareGesture.SlideDown(summary))
                        // Legacy LENOVO_KEY_TYPE fallback
                        keyType == 2 -> emitDedup("slide_up", StylusHardwareGesture.SlideUp(summary))
                        keyType == 3 -> emitDedup("slide_down", StylusHardwareGesture.SlideDown(summary))
                        keyType == 1 || keyType == 11 -> emitDedup("double", StylusHardwareGesture.DoubleTap(summary))
                        keyType == 0 && devType >= 0 -> emitDedup("single", StylusHardwareGesture.SingleClick(summary))
                    }
                }
                ACTION_LENOVO_PEN_ERASER_FIRST -> {
                    val summary = "ZUI · PEN_ERASER_FIRST"
                    _lastDiagnosticEvent.value = summary
                    emitDedup("tail", StylusHardwareGesture.TailEraserFirst(summary))
                }
            }
        }
    }

    fun registerBroadcasts() {
        if (receiverRegistered) return
        val filter = IntentFilter().apply {
            addAction(ACTION_LENOVO_CLICK_STATE_CHANGED)
            addAction(ACTION_LENOVO_PEN_ERASER_FIRST)
        }
        runCatching {
            if (Build.VERSION.SDK_INT >= 33) {
                appContext.registerReceiver(zuiPenReceiver, filter, Context.RECEIVER_EXPORTED)
            } else {
                @Suppress("UnspecifiedRegisterReceiverFlag")
                appContext.registerReceiver(zuiPenReceiver, filter)
            }
            receiverRegistered = true
        }
    }

    fun unregisterBroadcasts() {
        if (!receiverRegistered) return
        runCatching { appContext.unregisterReceiver(zuiPenReceiver) }
        receiverRegistered = false
        releaseHeldKeys()
        haptics.stopContinuous()
    }

    private fun emitDedup(kind: String, gesture: StylusHardwareGesture) {
        if (surface != Surface.CANVAS) return
        val now = SystemClock.uptimeMillis()
        // Prevent double-firing if an OEM ROM delivers BOTH a KeyEvent AND a Broadcast for the same physical tap
        if (kind == lastDispatchedKind && now - lastDispatchedGestureAtMs < 160L) return
        lastDispatchedKind = kind
        lastDispatchedGestureAtMs = now
        _gestures.tryEmit(gesture)
    }

    /** True while a physical barrel button is actively held down (from hover/touch `buttonState` OR held `KeyEvent`). */
    val isSideButtonHeld: Boolean
        get() = (motionHeldMask or keyHeldMask) != 0

    fun isSideButtonHeldForMotion(e: MotionEvent): Boolean {
        if (!e.penAt(0)) return false
        return (buttonsInMotion(e.buttonState) or motionHeldMask or keyHeldMask) != 0
    }

    fun onStylusHoverMotion(e: MotionEvent) {
        if (e.getToolType(0) == MotionEvent.TOOL_TYPE_STYLUS || (e.source and InputDevice.SOURCE_STYLUS) == InputDevice.SOURCE_STYLUS) {
            val mask = buttonsInMotion(e.buttonState)
            if (mask != motionHeldMask && mask != 0) {
                _lastDiagnosticEvent.value = "HOVER · buttonState=0x${e.buttonState.toString(16)}"
            }
            motionHeldMask = mask
        }
    }

    fun onStylusTouchMotion(e: MotionEvent) {
        if (!e.penAt(e.actionIndex) && e.actionMasked != MotionEvent.ACTION_CANCEL) return
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN -> {
                penTipTouching = true
                penTouchedDuringHold = true
                motionHeldMask = buttonsInMotion(e.buttonState)
            }
            MotionEvent.ACTION_MOVE -> {
                motionHeldMask = buttonsInMotion(e.buttonState)
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_POINTER_UP, MotionEvent.ACTION_CANCEL -> {
                penTipTouching = false
                motionHeldMask = 0
            }
        }
    }

    fun releaseHeldKeys() {
        motionHeldMask = 0
        keyHeldMask = 0
        keyPressedAtMs = -1L
        penTipTouching = false
        penTouchedDuringHold = false
    }

    /**
     * Intercept stylus hardware `KeyEvent`s in `MainActivity.dispatchKeyEvent`.
     * Returns `true` when consumed so stylus keys never leak spurious characters or close dialogs.
     */
    fun onActivityKeyEvent(event: KeyEvent): Boolean {
        val code = event.keyCode
        if (surface == null || code == KeyEvent.KEYCODE_UNKNOWN || code == KeyEvent.KEYCODE_ESCAPE ||
            code == KeyEvent.KEYCODE_BACK || code == KeyEvent.KEYCODE_VOLUME_UP ||
            code == KeyEvent.KEYCODE_VOLUME_DOWN || code == KeyEvent.KEYCODE_POWER
        ) {
            return false
        }

        val dev = event.device
        val fromPenDevice = dev?.isPenAccessory() == true
        val keyName = KeyEvent.keyCodeToString(code)

        if (recordingKeyUp == code) {
            if (event.action == KeyEvent.ACTION_UP) recordingKeyUp = null
            return true
        }
        val shortcut = !KeyEvent.isModifierKey(code) && code != KeyEvent.KEYCODE_ENTER &&
            code != KeyEvent.KEYCODE_TAB && code != KeyEvent.KEYCODE_DEL &&
            code != KeyEvent.KEYCODE_SPACE && !event.isPrintingKey
        if (candidate.value == KeyEvent.KEYCODE_UNKNOWN && shortcut &&
            event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
            recordingKeyUp = code
            candidate.value = code
            _lastDiagnosticEvent.value = "$keyName ($code)"
            return true
        }

        // 1. User-recorded custom stylus keyCode
        val customCode = prefs.customRecordedKeyCode.value
        if (shortcut && customCode > 0 && code == customCode) {
            if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
                val msg = "CUSTOM · $keyName ($code)"
                _lastDiagnosticEvent.value = msg
                emitDedup("double", StylusHardwareGesture.DoubleTap(msg))
            }
            return true
        }

        // 2. Click-only OEM / Lenovo Tab Pen Pro & Precision Pen keycodes (fire immediately on ACTION_DOWN)
        if (code != KeyEvent.KEYCODE_UNKNOWN) {
            val clickGesture: Pair<String, StylusHardwareGesture>? = when (code) {
                kcPenTwoClick, kcPenDClick, kcPenSqueezeTwo ->
                    "double" to StylusHardwareGesture.DoubleTap("KeyEvent: $keyName")
                kcPenOneClick, kcPenPressClick, kcPenSqueezeOne, kcPenSqueezePressed ->
                    "single" to StylusHardwareGesture.SingleClick("KeyEvent: $keyName")
                kcPenThreeClick, kcPen360ThreeClick ->
                    "triple" to StylusHardwareGesture.TripleClick("KeyEvent: $keyName")
                kcPenLongClick, kcPenDLongPress ->
                    "long" to StylusHardwareGesture.LongPress("KeyEvent: $keyName")
                kcPenDSlideUp ->
                    "slide_up" to StylusHardwareGesture.SlideUp("KeyEvent: $keyName")
                kcPenDSlideDown ->
                    "slide_down" to StylusHardwareGesture.SlideDown("KeyEvent: $keyName")
                // Common Bluetooth pen F19/F20 shortcut codes from Lenovo/Xiaomi/OnePlus Bluetooth Consumer Control
                KeyEvent.KEYCODE_F20 -> if (fromPenDevice) "double" to StylusHardwareGesture.DoubleTap("BT · F20") else null
                KeyEvent.KEYCODE_F19 -> if (fromPenDevice) "single" to StylusHardwareGesture.SingleClick("BT · F19") else null
                else -> null
            }
            if (clickGesture != null) {
                if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
                    _lastDiagnosticEvent.value = clickGesture.second.sourceTag
                    emitDedup(clickGesture.first, clickGesture.second)
                }
                return true
            }
        }

        // 3. Hold-capable standard Android stylus buttons (`STYLUS_BUTTON_PRIMARY/SECONDARY/TERTIARY/TAIL` + `F21`)
        val holdBit = when (code) {
            KeyEvent.KEYCODE_STYLUS_BUTTON_PRIMARY,
            KeyEvent.KEYCODE_STYLUS_BUTTON_TERTIARY,
            KeyEvent.KEYCODE_STYLUS_BUTTON_TAIL,
            -> 1
            KeyEvent.KEYCODE_STYLUS_BUTTON_SECONDARY -> 2
            KeyEvent.KEYCODE_F21 -> if (fromPenDevice) 1 else 0
            else -> 0
        }
        if (holdBit != 0) {
            if (event.action == KeyEvent.ACTION_DOWN) {
                if (event.repeatCount == 0) {
                    keyHeldMask = keyHeldMask or holdBit
                    keyPressedAtMs = event.eventTime
                    penTouchedDuringHold = penTipTouching
                    _lastDiagnosticEvent.value = "DOWN · $keyName"
                }
            } else if (event.action == KeyEvent.ACTION_UP) {
                keyHeldMask = keyHeldMask and holdBit.inv()
                val elapsed = event.eventTime - keyPressedAtMs
                val tapTimeout = ViewConfiguration.getLongPressTimeout().toLong().coerceAtLeast(350L)
                // Air-click (released quickly without touching screen during hold) -> trigger tap action!
                if (keyPressedAtMs > 0L && !penTouchedDuringHold && !event.isCanceled && elapsed >= 0) {
                    val msg = "UP · $keyName"
                    _lastDiagnosticEvent.value = msg
                    if (code == KeyEvent.KEYCODE_STYLUS_BUTTON_TAIL) {
                        emitDedup("tail", StylusHardwareGesture.TailEraserFirst(msg))
                    } else if (elapsed > tapTimeout) {
                        emitDedup("long", StylusHardwareGesture.LongPress(msg))
                    } else {
                        emitDedup("single", StylusHardwareGesture.SingleClick(msg))
                    }
                }
                keyPressedAtMs = -1L
            }
            return true
        }

        if (shortcut && fromPenDevice && event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
            val msg = "$keyName ($code)"
            _lastDiagnosticEvent.value = msg
            _gestures.tryEmit(StylusHardwareGesture.RawKeyObserved(code, keyName, msg))
        }
        return false
    }

    fun inspectConnectedStylusDevices(): List<ConnectedStylusDeviceInfo> {
        val im = appContext.getSystemService(Context.INPUT_SERVICE) as? InputManager ?: return emptyList()
        val out = ArrayList<ConnectedStylusDeviceInfo>()
        for (id in im.inputDeviceIds) {
            val dev = im.getInputDevice(id) ?: continue
            if (dev.isVirtual) continue
            val isStylusSource = (dev.sources and InputDevice.SOURCE_STYLUS) == InputDevice.SOURCE_STYLUS
            if (!isStylusSource && !dev.isPenAccessory()) continue
            val hasPressure = dev.getMotionRange(MotionEvent.AXIS_PRESSURE) != null
            val hasTilt = dev.getMotionRange(MotionEvent.AXIS_TILT) != null
            val vp = if (dev.vendorId > 0 || dev.productId > 0) {
                "%04X:%04X".format(dev.vendorId, dev.productId)
            } else {
                ""
            }
            out.add(
                ConnectedStylusDeviceInfo(
                    id = id,
                    name = dev.name,
                    vendorProduct = vp,
                    external = dev.isExternalCompat,
                    supportsPressure = hasPressure,
                    supportsTilt = hasTilt,
                ),
            )
        }
        return out.distinctBy { "${it.name}|${it.vendorProduct}" }
    }

    fun inspectLenovoSystemPenStatus(): LenovoSystemPenStatus {
        val pm = appContext.packageManager
        val hasService = runCatching {
            pm.getPackageInfo("com.lenovo.penservice", 0)
            true
        }.getOrDefault(false)
        val cr = appContext.contentResolver
        val model = runCatching { Settings.Global.getString(cr, "touch_tp_pen") }.getOrNull()
        val tapTwo = runCatching { Settings.Global.getInt(cr, "pen_touch_film_tap_two", -1) }.getOrDefault(-1)
        val clickTwo = runCatching { Settings.Global.getInt(cr, "pen_button_click_two", -1) }.getOrDefault(-1)
        val hapticOn = runCatching { Settings.Global.getInt(cr, "pen_haptic_feedback", 1) == 1 }.getOrDefault(false)
        val hapticPkgs = runCatching { Settings.Global.getString(cr, "pen_haptic_packages").orEmpty() }.getOrDefault("")
        return LenovoSystemPenStatus(
            hasLenovoPenService = hasService,
            penModelCodename = model,
            doubleTapSystemEnabled = (tapTwo == 1 || clickTwo == 1 || !hasService),
            systemHapticsEnabled = hapticOn,
            isAppInSystemHapticPackages = hapticPkgs.split(';').any { it.trim() == appContext.packageName },
        )
    }

    fun openLenovoSystemPenSettings(): Boolean {
        val intent = Intent("com.lenovo.pen.ACTION_SETTINGS").apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return runCatching {
            appContext.startActivity(intent)
            true
        }.getOrDefault(false)
    }

    companion object {
        private const val ACTION_LENOVO_CLICK_STATE_CHANGED = "lenovo.intent.action.INPUT_DEVICE_CLICK_STATE_CHANGED"
        private const val ACTION_LENOVO_PEN_ERASER_FIRST = "com.lenovo.pen.intent.action.PEN_ERASER_FIRST"
        private const val EXTRA_LENOVO_DEVICE_TYPE = "lenovo.intent.extra.DEVICE_TYPE"
        private const val EXTRA_LENOVO_KEY_TIMES_STATE = "lenovo.intent.extra.DEVICE_KEYTIMES_STATE"
        private const val EXTRA_LENOVO_HANDLER = "lenovo.intent.extra.LENOVO_HANDLER"
        private const val EXTRA_LENOVO_KEY_TYPE = "lenovo.intent.extra.LENOVO_KEY_TYPE"

        private const val BUTTON_1_MASK = MotionEvent.BUTTON_STYLUS_PRIMARY or MotionEvent.BUTTON_SECONDARY
        private const val BUTTON_2_MASK = MotionEvent.BUTTON_STYLUS_SECONDARY or MotionEvent.BUTTON_TERTIARY

        private fun buttonsInMotion(buttonState: Int): Int =
            (if (buttonState and BUTTON_1_MASK != 0) 1 else 0) or
                (if (buttonState and BUTTON_2_MASK != 0) 2 else 0)

        private fun resolveKeyCode(name: String): Int {
            val c = KeyEvent.keyCodeFromString(name)
            return if (c != KeyEvent.KEYCODE_UNKNOWN && c > 0) c else KeyEvent.KEYCODE_UNKNOWN
        }
    }
}

val LocalStylusBridge = staticCompositionLocalOf<StylusHardwareBridge?> { null }
