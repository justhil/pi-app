package dev.pi.remote.canvas

import dev.pi.remote.protocol.CanvasStroke
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.sqrt
import kotlin.math.acos
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.round
import kotlin.math.roundToInt
import kotlin.math.sign
import kotlin.math.sin
import kotlin.uuid.Uuid

/**
 * KMP shared handwriting dynamics, 1-Euro stabilization, curvature-gated kinematic tip prediction,
 * multi-brush variable-width ribbon builder, 4D width-aware RDP simplifier, Schneider least-squares
 * cubic Bézier fitter, and scribble-to-erase detector.
 *
 * Kept 1:1 isomorphic with `packages/shared/canvas-stroke-engine.ts` (adapted from MIT `xnotes-android`
 * and Casiez et al., CHI 2012).
 */
object CanvasStrokeEngine {

    enum class StabilizePreset(
        val level: Int,
        val label: String,
        val trailDp: Double,
        val crossoverDpPerS: Double,
    ) {
        OFF(0, "关", 0.0, 0.0),
        LIGHT(1, "轻", 1.4, 2.0 * PI * 14.0),
        BALANCED(2, "稳", 3.2, 2.0 * PI * 11.0),
        STRONG(3, "强", 6.5, 2.0 * PI * 8.5),
        ;

        companion object {
            fun fromLevel(level: Int): StabilizePreset =
                entries.firstOrNull { it.level == level.coerceIn(0, 3) } ?: OFF
        }
    }

    enum class BrushKind(
        val id: String,
        val label: String,
        val pressureEnabled: Boolean,
        val pressureMinFactor: Double,
        val directionStrength: Double,
        val nibAngleRad: Double,
        val speedStrength: Double,
        val taperEnabled: Boolean,
        val taperMinFactor: Double,
        val holdEnds: Boolean,
        val dashed: Boolean,
    ) {
        GEL("gel", "压感钢笔", true, 0.35, 0.0, 0.0, 0.0, false, 0.0, true, false),
        FOUNTAIN("fountain", "斜尖书法", true, 0.40, 0.62, 35.0 * PI / 180.0, 0.0, false, 0.0, false, false),
        SPEED("speed", "速写走珠", true, 0.35, 0.0, 0.0, 0.78, false, 0.0, true, false),
        TAPER("taper", "秀丽毛笔", true, 0.38, 0.0, 0.0, 0.0, true, 0.16, false, false),
        FINELINER("fineliner", "针管制图", false, 1.0, 0.0, 0.0, 0.0, false, 1.0, true, false),
        DASHED("dashed", "虚线辅助", false, 1.0, 0.0, 0.0, 0.0, false, 1.0, true, true),
        LASER("laser", "激光教鞭", false, 1.0, 0.0, 0.0, 0.0, true, 0.15, false, false),
        ;

        companion object {
            fun fromId(id: String?): BrushKind =
                entries.firstOrNull { it.id == id } ?: GEL
        }
    }

    data class TimedSample(
        val x: Double,
        val y: Double,
        val pressure: Double,
        val tMs: Double,
    )

    // ── 1-Euro Velocity-Adaptive Stabilizer (`xnotes` `Stabilizer.kt`) ──

    class OneEuroStabilizer(
        val trailDp: Double,
        val crossoverDpPerS: Double,
        speedScale: Double,
    ) {
        private val beta: Double
        private val minCutoff: Double
        var x: Double = 0.0
            private set
        var y: Double = 0.0
            private set
        private var vx = 0.0
        private var vy = 0.0
        private var nibX = 0.0
        private var nibY = 0.0
        private var timeMs = 0.0
        private var cutoff: Double
        var moved = false
            private set

        init {
            val safeTrail = max(0.5, trailDp)
            val safeScale = max(0.05, speedScale)
            beta = safeScale / (2.0 * PI * safeTrail)
            minCutoff = max(0.1, crossoverDpPerS) / (2.0 * PI * safeTrail)
            cutoff = minCutoff
        }

        val lagMs: Double
            get() = 1000.0 / (2.0 * PI * max(0.05, cutoff))

        val tipTimeMs: Double
            get() = timeMs + lagMs

        fun start(px: Double, py: Double, tMs: Double) {
            x = px
            y = py
            vx = 0.0
            vy = 0.0
            nibX = px
            nibY = py
            timeMs = tMs
            cutoff = minCutoff
            moved = false
        }

        fun step(px: Double, py: Double, tMs: Double): TimedSample {
            var dt = (tMs - timeMs) / 1000.0
            if (!(dt > 1e-4)) dt = 1e-3
            timeMs = tMs
            val ad = onePoleAlpha(dt, 8.0)
            vx += ad * ((px - nibX) / dt - vx)
            vy += ad * ((py - nibY) / dt - vy)
            nibX = px
            nibY = py
            cutoff = minCutoff + beta * hypot(vx, vy)
            val a = onePoleAlpha(dt, cutoff)
            x += a * (px - x)
            y += a * (py - y)
            moved = true
            return TimedSample(x, y, 0.5, tMs)
        }

        companion object {
            private fun onePoleAlpha(dtSec: Double, fcHz: Double): Double {
                val r = 2.0 * PI * fcHz * dtSec
                return r / (r + 1.0)
            }

            fun forPreset(preset: StabilizePreset, speedScale: Double): OneEuroStabilizer? =
                if (preset != StabilizePreset.OFF && preset.trailDp > 0.0 && speedScale > 0.0) {
                    OneEuroStabilizer(preset.trailDp, preset.crossoverDpPerS, speedScale)
                } else null
        }
    }

    // ── Curvature-Gated Kinematic Tip Predictor + Catch-Up Bridge ──

    class KinematicPredictor {
        private var lastX = 0.0
        private var lastY = 0.0
        private var lastT = 0.0
        private var vx = 0.0
        private var vy = 0.0
        private var ax = 0.0
        private var ay = 0.0
        private var count = 0

        fun reset(x: Double, y: Double, tMs: Double) {
            lastX = x
            lastY = y
            lastT = tMs
            vx = 0.0
            vy = 0.0
            ax = 0.0
            ay = 0.0
            count = 1
        }

        fun record(x: Double, y: Double, tMs: Double) {
            if (count == 0) {
                reset(x, y, tMs)
                return
            }
            val dtMs = tMs - lastT
            if (dtMs < 0.5) return
            val dtSec = min(0.08, dtMs / 1000.0)
            val instVx = (x - lastX) / dtSec
            val instVy = (y - lastY) / dtSec
            if (count >= 2) {
                val instAx = (instVx - vx) / dtSec
                val instAy = (instVy - vy) / dtSec
                ax = 0.55 * ax + 0.45 * instAx
                ay = 0.55 * ay + 0.45 * instAy
            }
            vx = 0.45 * vx + 0.55 * instVx
            vy = 0.45 * vy + 0.55 * instVy
            lastX = x
            lastY = y
            lastT = tMs
            count++
        }

        /**
         * Generates provisional catch-up + lookahead tip samples bridging `(steadyX, steadyY)` to
         * `(nibX, nibY)` and 1 frame ahead, clamped by turn-rate curvature damping so corners never spike.
         */
        fun predictBridge(
            steadyX: Double,
            steadyY: Double,
            nibX: Double,
            nibY: Double,
            pressure: Double,
            baseTimeMs: Double,
            tipTimeMs: Double,
            horizonMs: Double = 11.0,
            maxLookaheadWorld: Double = 16.0,
        ): List<TimedSample> {
            val out = ArrayList<TimedSample>(3)
            var tCursor = max(baseTimeMs + 1.0, tipTimeMs)
            val gap = hypot(nibX - steadyX, nibY - steadyY)
            if (gap > 0.35) {
                if (gap > 3.5) {
                    val midT = (baseTimeMs + tCursor) * 0.5
                    out.add(TimedSample((steadyX + nibX) * 0.5, (steadyY + nibY) * 0.5, pressure, midT))
                }
                out.add(TimedSample(nibX, nibY, pressure, tCursor))
            }

            val speed = hypot(vx, vy)
            if (count < 3 || speed < 18.0 || horizonMs <= 0.0) return out

            val cross = abs(vx * ay - vy * ax)
            val turnRate = cross / max(1.0, speed * speed)
            val damping = exp(-turnRate * 0.055)
            val effSec = (horizonMs / 1000.0) * damping
            if (effSec < 0.002) return out

            var dx = vx * effSec + 0.3 * ax * effSec * effSec
            var dy = vy * effSec + 0.3 * ay * effSec * effSec
            val dist = hypot(dx, dy)
            if (dist > maxLookaheadWorld && dist > 1e-6) {
                val k = maxLookaheadWorld / dist
                dx *= k
                dy *= k
            }
            if (dist > 0.4) {
                tCursor += max(1.0, effSec * 1000.0)
                out.add(TimedSample(nibX + dx, nibY + dy, max(0.12, pressure * 0.85), tCursor))
            }
            return out
        }
    }

    // ── Arc-Length Ribbon Engine (`StrokeEngine.kt`) ──

    private const val PRESSURE_CURVE_K = 8.0
    private const val SMOOTH_LEN = 1.5
    private const val CAP_HOLD_SAMPLES = 4
    private const val TAPER_MIN_LEN = 8.0
    private const val TAPER_TAIL = 0.01
    private val TAPER_CURVE_K = 2.0 * ln((1.0 - TAPER_TAIL) / TAPER_TAIL)
    private const val HEAD_LEN = 8.0
    private const val OPEN_LEN = 8.0
    private const val CLOSE_LEN = 8.0
    private const val NIB_RATE_WIDTH = 6.0
    private const val MIN_DIRECTION = 0.12
    private const val SPEED_HI = 0.6
    private const val SPEED_WINDOW_MS = 25.0
    private const val SPEED_FLOOR = 0.1
    private const val SPEED_SMOOTHING = 0.25
    private const val SPEED_BLUR_REACH = 3.0

    class RibbonGeometry(
        val pointCount: Int,
        val centerline: FloatArray,
        val halfWidths: FloatArray,
        val leftRail: FloatArray,
        val rightRail: FloatArray,
    )

    fun logisticEase(x: Double, k: Double = PRESSURE_CURVE_K): Double {
        val c = x.coerceIn(0.0, 1.0)
        if (k <= 0.0) return c
        val lo = 1.0 / (1.0 + exp(k * 0.5))
        val hi = 1.0 / (1.0 + exp(-k * 0.5))
        val raw = 1.0 / (1.0 + exp(-k * (c - 0.5)))
        return (raw - lo) / (hi - lo)
    }

    private fun smoothstep(lo: Double, hi: Double, x: Double): Double {
        if (hi <= lo) return if (x >= hi) 1.0 else 0.0
        val t = ((x - lo) / (hi - lo)).coerceIn(0.0, 1.0)
        return t * t * (3.0 - 2.0 * t)
    }

    fun emaByArc(values: DoubleArray, steps: DoubleArray, lambda: Double): DoubleArray {
        val n = values.size
        if (n == 0 || lambda <= 0.0) return values.copyOf()
        val out = DoubleArray(n)
        out[0] = values[0]
        for (i in 1 until n) {
            val d = steps[i]
            if (d <= 1e-9) {
                out[i] = out[i - 1]
            } else {
                val decay = exp(-d / lambda)
                val slope = (values[i] - values[i - 1]) * lambda * (1.0 - decay) / d
                out[i] = decay * out[i - 1] + values[i] - decay * values[i - 1] - slope
            }
        }
        return out
    }

    private fun holdEndPressure(p: DoubleArray) {
        val n = p.size
        val w = min(CAP_HOLD_SAMPLES, (n - 1) / 2)
        if (w < 1) return
        val headFloor = p[w]
        for (i in 0 until w) if (p[i] < headFloor) p[i] = headFloor
        val tailFloor = p[n - 1 - w]
        for (i in n - w until n) if (p[i] < tailFloor) p[i] = tailFloor
    }

    fun buildStrokeRibbon(
        stroke: CanvasStroke,
        finished: Boolean = true,
        smoothScale: Double = 1.0,
        speedScale: Double = 1.0,
    ): RibbonGeometry {
        val pts = stroke.points
        val n = pts.size
        if (n == 0) {
            val e = FloatArray(0)
            return RibbonGeometry(0, e, e, e, e)
        }
        val safeSmooth = max(0.15, smoothScale)
        val safeSpeed = max(0.1, speedScale)
        val isHighlighter = stroke.tool == "highlighter"
        val cfg = if (isHighlighter) BrushKind.FINELINER else BrushKind.fromId(stroke.brush)
        val baseWidth = max(0.8, stroke.size)

        if (n == 1) {
            val p0 = pts[0]
            val pEff = if (cfg.pressureEnabled) logisticEase(p0.getOrElse(2) { 0.5 }) else 1.0
            val hw = (baseWidth * (cfg.pressureMinFactor + (1.0 - cfg.pressureMinFactor) * pEff)) / 2.0
            return RibbonGeometry(
                pointCount = 1,
                centerline = floatArrayOf(p0[0].toFloat(), p0[1].toFloat()),
                halfWidths = floatArrayOf(hw.toFloat()),
                leftRail = FloatArray(0),
                rightRail = FloatArray(0),
            )
        }

        val rawX = DoubleArray(n)
        val rawY = DoubleArray(n)
        val rawP = DoubleArray(n)
        val rawSteps = DoubleArray(n)
        for (i in 0 until n) {
            rawX[i] = pts[i][0]
            rawY[i] = pts[i][1]
            rawP[i] = pts[i].getOrElse(2) { 0.5 }.coerceIn(0.02, 1.0)
            if (i > 0) rawSteps[i] = hypot(rawX[i] - rawX[i - 1], rawY[i] - rawY[i - 1])
        }

        val shouldSmooth = stroke.straight != true
        val lambda = if (shouldSmooth) SMOOTH_LEN * safeSmooth else 0.0
        val sx = if (shouldSmooth) emaByArc(rawX, rawSteps, lambda) else rawX
        val sy = if (shouldSmooth) emaByArc(rawY, rawSteps, lambda) else rawY
        if (finished && shouldSmooth && n >= 2) {
            sx[n - 1] = rawX[n - 1]
            sy[n - 1] = rawY[n - 1]
        }

        val sp = if (shouldSmooth) emaByArc(rawP, rawSteps, lambda) else rawP.copyOf()
        if (cfg.holdEnds && !isHighlighter) holdEndPressure(sp)

        val smoothSteps = DoubleArray(n)
        val cumArc = DoubleArray(n)
        for (i in 1 until n) {
            val d = hypot(sx[i] - sx[i - 1], sy[i] - sy[i - 1])
            smoothSteps[i] = d
            cumArc[i] = cumArc[i - 1] + d
        }

        val tx = DoubleArray(n)
        val ty = DoubleArray(n)
        var lastTx = 1.0
        var lastTy = 0.0
        for (i in 0 until n) {
            val a = max(0, i - 1)
            val b = min(n - 1, i + 1)
            val dx = sx[b] - sx[a]
            val dy = sy[b] - sy[a]
            val len = hypot(dx, dy)
            if (len > 1e-6) {
                lastTx = dx / len
                lastTy = dy / len
            }
            tx[i] = lastTx
            ty[i] = lastTy
        }

        val dirTerm = DoubleArray(n) { 1.0 }
        if (cfg.directionStrength > 0.0) {
            val axisX = sin(cfg.nibAngleRad)
            val axisY = cos(cfg.nibAngleRad)
            val headWindow = HEAD_LEN * safeSmooth
            var headIdx = cumArc.indexOfFirst { it >= headWindow }
            val seedDir = if (headIdx < 0) {
                headIdx = n - 1
                if (finished) 1.15 else -0.6
            } else {
                val hdx = sx[headIdx] - sx[0]
                val hdy = sy[headIdx] - sy[0]
                val hlen = hypot(hdx, hdy)
                if (hlen > 1e-6) abs((hdx / hlen) * axisX + (hdy / hlen) * axisY) * 2.0 - 1.0 else -0.6
            }

            val openRate = max(OPEN_LEN * safeSmooth, (OPEN_LEN / NIB_RATE_WIDTH) * baseWidth)
            val closeRate = max(CLOSE_LEN * safeSmooth, (CLOSE_LEN / NIB_RATE_WIDTH) * baseWidth)
            val dir = DoubleArray(n)
            var cur = seedDir
            for (i in 0 until n) {
                if (i <= headIdx) {
                    dir[i] = seedDir
                } else {
                    val target = abs(tx[i] * axisX + ty[i] * axisY) * 2.0 - 1.0
                    val diff = target - cur
                    val maxDelta = smoothSteps[i] * (2.0 / max(1.0, if (diff >= 0.0) openRate else closeRate))
                    cur = if (abs(diff) <= maxDelta) target else cur + sign(diff) * maxDelta
                    dir[i] = cur
                }
            }
            if (finished && cumArc[n - 1] > headWindow) {
                val tailStart = cumArc[n - 1] - headWindow
                var k = 1
                while (k < n - 1 && cumArc[k] < tailStart) k++
                var ceiling = dir[k - 1]
                for (j in k until n) {
                    if (dir[j] > ceiling) dir[j] = ceiling else ceiling = dir[j]
                }
            }
            for (i in 0 until n) {
                dirTerm[i] = max(MIN_DIRECTION, 1.0 + cfg.directionStrength * dir[i])
            }
        }

        val speedMult = DoubleArray(n) { 1.0 }
        if (cfg.speedStrength > 0.0 || (stroke.hasRealPressure == false && cfg.pressureEnabled && !cfg.taperEnabled)) {
            val strength = if (cfg.speedStrength > 0.0) cfg.speedStrength else 0.42
            val rawF = DoubleArray(n)
            val tau = DoubleArray(n)
            val rawCum = DoubleArray(n)
            val floorSpd = (SPEED_FLOOR * SPEED_HI) / safeSpeed
            for (i in 1 until n) {
                val dtEst = 8.0
                val mStep = if (floorSpd > 0.0) min(dtEst, rawSteps[i] / floorSpd) else dtEst
                tau[i] = tau[i - 1] + max(0.5, mStep)
                rawCum[i] = rawCum[i - 1] + rawSteps[i]
            }
            val totalTau = tau[n - 1]
            for (i in 0 until n) {
                if (totalTau <= 0.0) {
                    rawF[i] = 1.0
                    continue
                }
                val a = max(0.0, tau[i] - SPEED_WINDOW_MS)
                val b = min(totalTau, tau[i] + SPEED_WINDOW_MS)
                var ia = i
                while (ia > 0 && tau[ia] > a) ia--
                var ib = i
                while (ib < n - 1 && tau[ib] < b) ib++
                val v = if (b > a) (rawCum[ib] - rawCum[ia]) / (b - a) else 0.0
                rawF[i] = 1.0 - strength * smoothstep(0.0, SPEED_HI, v * safeSpeed)
            }
            val reach = SPEED_BLUR_REACH * SPEED_SMOOTHING * baseWidth
            if (reach > 1e-4) {
                for (i in 0 until n) {
                    var num = 0.0
                    var den = 0.0
                    var j = i
                    while (j >= 0 && cumArc[i] - cumArc[j] <= reach) {
                        val u = (cumArc[j] - cumArc[i]) / reach
                        val q = 1.0 - u * u
                        val own = (if (j > 0) cumArc[j] - cumArc[j - 1] else 0.0) + (if (j < n - 1) cumArc[j + 1] - cumArc[j] else 0.0)
                        val w = q * q * q * max(0.1, own)
                        num += w * rawF[j]
                        den += w
                        j--
                    }
                    j = i + 1
                    while (j < n && cumArc[j] - cumArc[i] <= reach) {
                        val u = (cumArc[j] - cumArc[i]) / reach
                        val q = 1.0 - u * u
                        val own = (cumArc[j] - cumArc[j - 1]) + (if (j < n - 1) cumArc[j + 1] - cumArc[j] else 0.0)
                        val w = q * q * q * max(0.1, own)
                        num += w * rawF[j]
                        den += w
                        j++
                    }
                    speedMult[i] = if (den > 0.0) num / den else rawF[i]
                }
            } else {
                rawF.copyInto(speedMult)
            }
        }

        val taperMult = DoubleArray(n) { 1.0 }
        val totalArc = cumArc[n - 1]
        if (cfg.taperEnabled && totalArc >= TAPER_MIN_LEN * safeSmooth) {
            for (i in 0 until n) {
                val edge = (totalArc - cumArc[i]) / totalArc
                taperMult[i] = cfg.taperMinFactor + (1.0 - cfg.taperMinFactor) * logisticEase(edge, TAPER_CURVE_K)
            }
        }

        val centerline = FloatArray(n * 2)
        val halfWidths = FloatArray(n)
        val leftRail = FloatArray(n * 2)
        val rightRail = FloatArray(n * 2)

        for (i in 0 until n) {
            val pEff = if (cfg.pressureEnabled && stroke.hasRealPressure != false) logisticEase(sp[i]) else 1.0
            val m = cfg.pressureMinFactor
            val wBase = baseWidth * (m + (1.0 - m) * pEff)
            val hw = max(0.35, (wBase * dirTerm[i] * speedMult[i] * taperMult[i]) / 2.0)

            val cx = sx[i]
            val cy = sy[i]
            val nx = -ty[i]
            val ny = tx[i]

            centerline[2 * i] = cx.toFloat()
            centerline[2 * i + 1] = cy.toFloat()
            halfWidths[i] = hw.toFloat()
            leftRail[2 * i] = (cx + nx * hw).toFloat()
            leftRail[2 * i + 1] = (cy + ny * hw).toFloat()
            rightRail[2 * i] = (cx - nx * hw).toFloat()
            rightRail[2 * i + 1] = (cy - ny * hw).toFloat()
        }

        return RibbonGeometry(n, centerline, halfWidths, leftRail, rightRail)
    }

    // ── 4D Width-Aware Corner-Preserving RDP Simplifier (`StrokeSimplify.kt`) ──

    private const val END_KEEP = CAP_HOLD_SAMPLES + 1
    private const val CORNER_COS = 0.866
    private const val CORNER_KEEP_ARC = 2.0
    private const val MAX_GAP_ARC = 4.5
    private const val MIN_SIMPLIFY_ARC = 10.0

    private fun round1(v: Double): Double = round(v * 100.0) / 100.0
    private fun round3(v: Double): Double = round(v * 1000.0) / 1000.0

    fun simplifyStrokePoints(
        points: List<List<Double>>,
        brush: String? = "gel",
        size: Double = 3.5,
        hasRealPressure: Boolean = true,
        scale: Double = 1.0,
        eps: Double = 0.14 * max(0.15, scale),
    ): List<List<Double>> {
        val n = points.size
        val safeScale = max(0.15, scale)
        if (n < 2 * END_KEEP + 3 || eps <= 0.0) {
            return points.map { p -> listOf(round1(p[0]), round1(p[1]), round3(p.getOrElse(2) { 0.5 })) }
        }

        val cum = DoubleArray(n)
        for (i in 1 until n) {
            cum[i] = cum[i - 1] + hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1])
        }
        if (cum[n - 1] <= MIN_SIMPLIFY_ARC * safeScale) {
            return points.map { p -> listOf(round1(p[0]), round1(p[1]), round3(p.getOrElse(2) { 0.5 })) }
        }

        val tempStroke = CanvasStroke(
            id = "tmp",
            tool = "pen",
            brush = brush,
            color = "ink",
            size = size,
            hasRealPressure = hasRealPressure,
            points = points,
        )
        val hw = buildStrokeRibbon(tempStroke, finished = true, smoothScale = safeScale).halfWidths

        val keep = BooleanArray(n)
        for (i in 0 until END_KEEP) {
            keep[i] = true
            keep[n - 1 - i] = true
        }

        val stack = ArrayDeque<Int>()
        stack.addLast(END_KEEP - 1)
        stack.addLast(n - END_KEEP)
        while (stack.size >= 2) {
            val b = stack.removeLast()
            val a = stack.removeLast()
            if (b - a < 2) continue
            val ax = points[a][0]
            val ay = points[a][1]
            val dx = points[b][0] - ax
            val dy = points[b][1] - ay
            val ha = hw[a].toDouble()
            val hb = hw[b].toDouble()
            val lenSq = dx * dx + dy * dy
            var worst = -1
            var worstDev = eps
            for (i in a + 1 until b) {
                val px = points[i][0] - ax
                val py = points[i][1] - ay
                val t = if (lenSq < 1e-12) 0.0 else ((px * dx + py * dy) / lenSq).coerceIn(0.0, 1.0)
                var dev = hypot(px - t * dx, py - t * dy)
                val wDev = abs(hw[i].toDouble() - (ha + (hb - ha) * t))
                if (wDev > dev) dev = wDev
                if (dev > worstDev) {
                    worstDev = dev
                    worst = i
                }
            }
            if (worst >= 0) {
                keep[worst] = true
                stack.addLast(a)
                stack.addLast(worst)
                stack.addLast(worst)
                stack.addLast(b)
            }
        }

        val cornerArc = CORNER_KEEP_ARC * safeScale
        val keptIdx = ArrayList<Int>()
        for (i in 0 until n) if (keep[i]) keptIdx.add(i)
        for (k in 1 until keptIdx.size - 1) {
            val p = keptIdx[k - 1]
            val c = keptIdx[k]
            val q = keptIdx[k + 1]
            val ux = points[c][0] - points[p][0]
            val uy = points[c][1] - points[p][1]
            val vx = points[q][0] - points[c][0]
            val vy = points[q][1] - points[c][1]
            val ul = hypot(ux, uy)
            val vl = hypot(vx, vy)
            if (ul < 1e-9 || vl < 1e-9) continue
            if ((ux * vx + uy * vy) / (ul * vl) >= CORNER_COS) continue
            var i = c
            while (i > 0 && cum[c] - cum[i - 1] <= cornerArc) i--
            var j = c
            while (j < n - 1 && cum[j + 1] - cum[c] <= cornerArc) j++
            for (t in i..j) keep[t] = true
        }

        if (brush == BrushKind.FOUNTAIN.id) {
            val headArc = HEAD_LEN * safeScale
            var i = 0
            while (i < n && cum[i] <= headArc) {
                keep[i] = true
                i++
            }
        }

        val maxGap = MAX_GAP_ARC * safeScale
        var prev = 0
        for (i in 1 until n) {
            if (keep[i]) {
                if (cum[i] - cum[prev] > maxGap) {
                    for (m in prev + 1 until i) {
                        if (cum[m] - cum[prev] >= maxGap) {
                            keep[m] = true
                            prev = m
                        }
                    }
                }
                prev = i
            }
        }

        val out = ArrayList<List<Double>>()
        for (i in 0 until n) {
            if (keep[i]) {
                val pt = points[i]
                out.add(listOf(round1(pt[0]), round1(pt[1]), round3(pt.getOrElse(2) { 0.5 })))
            }
        }
        return out
    }

    // ── Schneider Least-Squares Single Cubic Bézier Curve Fitter (`CubicFit.kt`) ──

    private fun ptDist(a: CanvasShapeRecognizer.Pt, b: CanvasShapeRecognizer.Pt): Double =
        hypot(a.x - b.x, a.y - b.y)

    private fun ptDot(a: CanvasShapeRecognizer.Pt, b: CanvasShapeRecognizer.Pt): Double =
        a.x * b.x + a.y * b.y

    private fun evalCubic(c: Array<CanvasShapeRecognizer.Pt>, t: Double): CanvasShapeRecognizer.Pt {
        val mt = 1.0 - t
        val b0 = mt * mt * mt
        val b1 = 3.0 * mt * mt * t
        val b2 = 3.0 * mt * t * t
        val b3 = t * t * t
        return CanvasShapeRecognizer.Pt(
            x = c[0].x * b0 + c[1].x * b1 + c[2].x * b2 + c[3].x * b3,
            y = c[0].y * b0 + c[1].y * b1 + c[2].y * b2 + c[3].y * b3,
        )
    }

    fun fitSingleCubicSampled(
        rawPoints: List<CanvasShapeRecognizer.Pt>,
        maxError: Double,
        sampleCount: Int = 32,
    ): List<CanvasShapeRecognizer.Pt>? {
        val pts = ArrayList<CanvasShapeRecognizer.Pt>(rawPoints.size)
        for (p in rawPoints) {
            if (pts.isEmpty() || ptDist(pts.last(), p) > 1e-6) pts.add(p)
        }
        if (pts.size < 5) return null

        val k1 = min(3, pts.lastIndex)
        val k2 = max(0, pts.lastIndex - k1)
        val d1Len = ptDist(pts[k1], pts.first())
        val d2Len = ptDist(pts[k2], pts.last())
        if (d1Len < 1e-6 || d2Len < 1e-6) return null
        val tHat1 = CanvasShapeRecognizer.Pt((pts[k1].x - pts.first().x) / d1Len, (pts[k1].y - pts.first().y) / d1Len)
        val tHat2 = CanvasShapeRecognizer.Pt((pts[k2].x - pts.last().x) / d2Len, (pts[k2].y - pts.last().y) / d2Len)

        val u = DoubleArray(pts.size)
        for (i in 1 until pts.size) u[i] = u[i - 1] + ptDist(pts[i], pts[i - 1])
        val totalLen = u.last()
        if (totalLen <= 1e-6) return null
        for (i in 1 until u.size) u[i] /= totalLen

        fun generate(param: DoubleArray): Array<CanvasShapeRecognizer.Pt> {
            val p0 = pts.first()
            val p3 = pts.last()
            var c00 = 0.0
            var c01 = 0.0
            var c11 = 0.0
            var x0 = 0.0
            var x1 = 0.0
            for (i in pts.indices) {
                val ui = param[i]
                val mt = 1.0 - ui
                val b0 = mt * mt * mt
                val b1 = 3.0 * mt * mt * ui
                val b2 = 3.0 * mt * ui * ui
                val b3 = ui * ui * ui
                val a0 = CanvasShapeRecognizer.Pt(tHat1.x * b1, tHat1.y * b1)
                val a1 = CanvasShapeRecognizer.Pt(tHat2.x * b2, tHat2.y * b2)
                c00 += ptDot(a0, a0)
                c01 += ptDot(a0, a1)
                c11 += ptDot(a1, a1)
                val baseX = p0.x * (b0 + b1) + p3.x * (b2 + b3)
                val baseY = p0.y * (b0 + b1) + p3.y * (b2 + b3)
                val tmp = CanvasShapeRecognizer.Pt(pts[i].x - baseX, pts[i].y - baseY)
                x0 += ptDot(a0, tmp)
                x1 += ptDot(a1, tmp)
            }
            val det = c00 * c11 - c01 * c01
            var alphaL = 0.0
            var alphaR = 0.0
            if (abs(det) > 1e-12) {
                alphaL = (x0 * c11 - x1 * c01) / det
                alphaR = (c00 * x1 - c01 * x0) / det
            }
            val segLen = ptDist(p0, p3)
            if (alphaL < 1e-6 * segLen || alphaR < 1e-6 * segLen) {
                val d = segLen / 3.0
                return arrayOf(
                    p0,
                    CanvasShapeRecognizer.Pt(p0.x + tHat1.x * d, p0.y + tHat1.y * d),
                    CanvasShapeRecognizer.Pt(p3.x + tHat2.x * d, p3.y + tHat2.y * d),
                    p3,
                )
            }
            return arrayOf(
                p0,
                CanvasShapeRecognizer.Pt(p0.x + tHat1.x * alphaL, p0.y + tHat1.y * alphaL),
                CanvasShapeRecognizer.Pt(p3.x + tHat2.x * alphaR, p3.y + tHat2.y * alphaR),
                p3,
            )
        }

        fun maxDev(bez: Array<CanvasShapeRecognizer.Pt>, param: DoubleArray): Double {
            var m = 0.0
            for (i in pts.indices) {
                val d = ptDist(evalCubic(bez, param[i]), pts[i])
                if (d > m) m = d
            }
            return m
        }

        fun newtonStep(bez: Array<CanvasShapeRecognizer.Pt>, p: CanvasShapeRecognizer.Pt, ui: Double): Double {
            val qu = evalCubic(bez, ui)
            val q1 = arrayOf(
                CanvasShapeRecognizer.Pt((bez[1].x - bez[0].x) * 3.0, (bez[1].y - bez[0].y) * 3.0),
                CanvasShapeRecognizer.Pt((bez[2].x - bez[1].x) * 3.0, (bez[2].y - bez[1].y) * 3.0),
                CanvasShapeRecognizer.Pt((bez[3].x - bez[2].x) * 3.0, (bez[3].y - bez[2].y) * 3.0),
            )
            val q2 = arrayOf(
                CanvasShapeRecognizer.Pt((q1[1].x - q1[0].x) * 2.0, (q1[1].y - q1[0].y) * 2.0),
                CanvasShapeRecognizer.Pt((q1[2].x - q1[1].x) * 2.0, (q1[2].y - q1[1].y) * 2.0),
            )
            val mt = 1.0 - ui
            val d1 = CanvasShapeRecognizer.Pt(
                q1[0].x * mt * mt + q1[1].x * 2.0 * mt * ui + q1[2].x * ui * ui,
                q1[0].y * mt * mt + q1[1].y * 2.0 * mt * ui + q1[2].y * ui * ui,
            )
            val d2 = CanvasShapeRecognizer.Pt(
                q2[0].x * mt + q2[1].x * ui,
                q2[0].y * mt + q2[1].y * ui,
            )
            val diff = CanvasShapeRecognizer.Pt(qu.x - p.x, qu.y - p.y)
            val den = ptDot(d1, d1) + ptDot(diff, d2)
            if (abs(den) < 1e-12) return ui
            return (ui - ptDot(diff, d1) / den).coerceIn(0.0, 1.0)
        }

        var bez = generate(u)
        var err = maxDev(bez, u)
        var iter = 0
        while (err > maxError && iter < 4) {
            for (i in pts.indices) u[i] = newtonStep(bez, pts[i], u[i])
            bez = generate(u)
            err = maxDev(bez, u)
            iter++
        }
        if (err > maxError) return null
        return List(sampleCount + 1) { idx -> evalCubic(bez, idx.toDouble() / sampleCount.toDouble()) }
    }

    // ── Scribble-to-Erase Gesture Detector (`Scribble.kt`) ──

    private fun pointToSegDist(px: Double, py: Double, ax: Double, ay: Double, bx: Double, by: Double): Double {
        val dx = bx - ax
        val dy = by - ay
        val lenSq = dx * dx + dy * dy
        if (lenSq <= 1e-9) return hypot(px - ax, py - ay)
        val t = (((px - ax) * dx + (py - ay) * dy) / lenSq).coerceIn(0.0, 1.0)
        return hypot(px - (ax + t * dx), py - (ay + t * dy))
    }

    private fun segmentsCross(
        ax: Double,
        ay: Double,
        bx: Double,
        by: Double,
        cx: Double,
        cy: Double,
        dx: Double,
        dy: Double,
    ): Boolean {
        fun ccw(px: Double, py: Double, qx: Double, qy: Double, rx: Double, ry: Double): Double =
            (qx - px) * (ry - py) - (qy - py) * (rx - px)
        val d1 = ccw(ax, ay, bx, by, cx, cy)
        val d2 = ccw(ax, ay, bx, by, dx, dy)
        val d3 = ccw(cx, cy, dx, dy, ax, ay)
        val d4 = ccw(cx, cy, dx, dy, bx, by)
        return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
            ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
    }

    private fun segmentToSegDist(
        ax: Double,
        ay: Double,
        bx: Double,
        by: Double,
        cx: Double,
        cy: Double,
        dx: Double,
        dy: Double,
    ): Double {
        if (segmentsCross(ax, ay, bx, by, cx, cy, dx, dy)) return 0.0
        return min(
            min(pointToSegDist(ax, ay, cx, cy, dx, dy), pointToSegDist(bx, by, cx, cy, dx, dy)),
            min(pointToSegDist(cx, cy, ax, ay, bx, by), pointToSegDist(dx, dy, ax, ay, bx, by)),
        )
    }

    fun strokeTouchesPoint(stroke: CanvasStroke, x: Double, y: Double, radius: Double): Boolean {
        return strokeTouchesSegment(stroke, x, y, x, y, radius)
    }

    fun arrowWings(stroke: CanvasStroke): List<Pair<Double, Double>> {
        val a = stroke.points.first()
        val b = stroke.points.last()
        val angle = atan2(b[1] - a[1], b[0] - a[0])
        val length = max(10.0, stroke.size * 3.4)
        return listOf(angle - PI / 6.5, angle + PI / 6.5).map {
            (b[0] - length * cos(it)) to (b[1] - length * sin(it))
        }
    }

    /** Exact swept-segment hit test covering freehand polylines, single dots, rectangles, and ellipses. */
    fun strokeTouchesSegment(
        stroke: CanvasStroke,
        ax: Double,
        ay: Double,
        bx: Double,
        by: Double,
        radius: Double,
    ): Boolean {
        val effR = radius + stroke.size * 0.5
        val pts = stroke.points
        if (pts.isEmpty()) return false
        val b = stroke.bbox ?: CanvasBoardReducer.computeStrokeBounds(stroke)
        val minEx = min(ax, bx) - effR
        val maxEx = max(ax, bx) + effR
        val minEy = min(ay, by) - effR
        val maxEy = max(ay, by) + effR
        if (b.maxX < minEx || b.minX > maxEx || b.maxY < minEy || b.minY > maxEy) return false

        if ((stroke.tool == "line" || stroke.tool == "arrow") && pts.size >= 2) {
            val a = pts.first()
            val tip = pts.last()
            if (segmentToSegDist(a[0], a[1], tip[0], tip[1], ax, ay, bx, by) <= effR) return true
            return stroke.tool == "arrow" && arrowWings(stroke).any { (x, y) ->
                segmentToSegDist(x, y, tip[0], tip[1], ax, ay, bx, by) <= effR
            }
        }
        if (stroke.tool == "rect" && pts.size >= 2) {
            val p0 = pts.first()
            val p1 = pts.last()
            val x1 = min(p0[0], p1[0])
            val y1 = min(p0[1], p1[1])
            val x2 = max(p0[0], p1[0])
            val y2 = max(p0[1], p1[1])
            return segmentToSegDist(x1, y1, x2, y1, ax, ay, bx, by) <= effR ||
                segmentToSegDist(x2, y1, x2, y2, ax, ay, bx, by) <= effR ||
                segmentToSegDist(x2, y2, x1, y2, ax, ay, bx, by) <= effR ||
                segmentToSegDist(x1, y2, x1, y1, ax, ay, bx, by) <= effR
        }
        if (stroke.tool == "ellipse" && pts.size >= 2) {
            val p0 = pts.first()
            val p1 = pts.last()
            val cx = (p0[0] + p1[0]) * 0.5
            val cy = (p0[1] + p1[1]) * 0.5
            val rx = max(1.0, abs(p1[0] - p0[0]) * 0.5)
            val ry = max(1.0, abs(p1[1] - p0[1]) * 0.5)
            val steps = 32
            var px = cx + rx
            var py = cy
            for (k in 1..steps) {
                val ang = (k.toDouble() / steps.toDouble()) * 2.0 * PI
                val nx = cx + cos(ang) * rx
                val ny = cy + sin(ang) * ry
                if (segmentToSegDist(px, py, nx, ny, ax, ay, bx, by) <= effR) return true
                px = nx
                py = ny
            }
            return false
        }
        if (pts.size == 1) return pointToSegDist(pts[0][0], pts[0][1], ax, ay, bx, by) <= effR
        for (i in 1 until pts.size) {
            if (segmentToSegDist(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], ax, ay, bx, by) <= effR) return true
        }
        return false
    }

    fun detectScribbleErasedStrokeIds(
        scribblePoints: List<List<Double>>,
        scribbleSize: Double,
        candidates: List<CanvasStroke>,
        dpPerWorldUnit: Double,
        allowEraseAi: Boolean = false,
    ): Set<String> {
        if (scribblePoints.size < 12 || candidates.isEmpty()) return emptySet()
        val safeDp = max(0.05, dpPerWorldUnit)
        val stepWorld = 1.5 / safeDp

        val resampled = ArrayList<CanvasShapeRecognizer.Pt>()
        resampled.add(CanvasShapeRecognizer.Pt(scribblePoints[0][0], scribblePoints[0][1]))
        for (i in 1 until scribblePoints.size) {
            val tx = scribblePoints[i][0]
            val ty = scribblePoints[i][1]
            while (true) {
                val last = resampled.last()
                val d = hypot(tx - last.x, ty - last.y)
                if (d < stepWorld) break
                val k = stepWorld / d
                resampled.add(CanvasShapeRecognizer.Pt(last.x + (tx - last.x) * k, last.y + (ty - last.y) * k))
            }
        }
        if (resampled.size < 16) return emptySet()

        val turns = ArrayList<Int>()
        turns.add(0)
        var startIdx = 0
        var farIdx = 1
        val minRetreatWorld = 4.0 / safeDp

        for (i in 2 until resampled.size) {
            val startPt = resampled[startIdx]
            val farPt = resampled[farIdx]
            val curPt = resampled[i]
            val passVecX = farPt.x - startPt.x
            val passVecY = farPt.y - startPt.y
            val passLen = hypot(passVecX, passVecY)
            val curDist = hypot(curPt.x - startPt.x, curPt.y - startPt.y)
            if (passLen < 1e-6) {
                if (curDist > 0.0) farIdx = i
                continue
            }
            val ux = passVecX / passLen
            val uy = passVecY / passLen
            val stepVecX = curPt.x - farPt.x
            val stepVecY = curPt.y - farPt.y
            val stepLen = hypot(stepVecX, stepVecY)
            val cosAhead = if (stepLen > 1e-6) (ux * stepVecX + uy * stepVecY) / stepLen else 1.0

            if (curDist >= passLen && cosAhead >= 0.9) {
                farIdx = i
            } else {
                val proj = (curPt.x - startPt.x) * ux + (curPt.y - startPt.y) * uy
                val retreat = passLen - proj
                if (retreat >= max(minRetreatWorld, passLen * 0.3)) {
                    turns.add(farIdx)
                    startIdx = farIdx
                    farIdx = i
                }
            }
        }
        turns.add(resampled.lastIndex)

        val passCount = turns.size - 1
        if (passCount < 5) return emptySet()

        val passLengthsDp = DoubleArray(passCount) { p ->
            ptDist(resampled[turns[p]], resampled[turns[p + 1]]) * safeDp
        }.sortedArray()
        if (passLengthsDp[passLengthsDp.size / 2] < 8.0) return emptySet()

        val turnCount = turns.size - 2
        var sharpTurns = 0
        val maxSharpRad = 75.0 * PI / 180.0
        for (t in 1..turnCount) {
            val prevIdx = turns[t - 1]
            val turnIdx = turns[t]
            val nextIdx = turns[t + 1]
            val shorterSpan = min(turnIdx - prevIdx, nextIdx - turnIdx)
            val reach = max(1, (shorterSpan * 0.3).roundToInt())
            val pA = resampled[max(prevIdx, turnIdx - reach)]
            val pT = resampled[turnIdx]
            val pB = resampled[min(nextIdx, turnIdx + reach)]
            val v1x = pA.x - pT.x
            val v1y = pA.y - pT.y
            val v2x = pB.x - pT.x
            val v2y = pB.y - pT.y
            val l1 = hypot(v1x, v1y)
            val l2 = hypot(v2x, v2y)
            if (l1 > 1e-6 && l2 > 1e-6) {
                val c = ((v1x * v2x + v1y * v2y) / (l1 * l2)).coerceIn(-1.0, 1.0)
                if (acos(c) <= maxSharpRad) sharpTurns++
            }
        }
        if (sharpTurns < ceil(turnCount * 0.75).toInt()) return emptySet()

        val touchRadius = scribbleSize * 0.5 + 2.5 / safeDp
        var sMinX = Double.POSITIVE_INFINITY
        var sMinY = Double.POSITIVE_INFINITY
        var sMaxX = Double.NEGATIVE_INFINITY
        var sMaxY = Double.NEGATIVE_INFINITY
        for (pt in resampled) {
            if (pt.x < sMinX) sMinX = pt.x
            if (pt.y < sMinY) sMinY = pt.y
            if (pt.x > sMaxX) sMaxX = pt.x
            if (pt.y > sMaxY) sMaxY = pt.y
        }

        val eligible = candidates.filter { s ->
            if (!allowEraseAi && (s.author == "ai" || s.layer == "grading")) return@filter false
            val b = s.bbox ?: CanvasBoardReducer.computeStrokeBounds(s)
            !(b.maxX + touchRadius < sMinX || b.minX - touchRadius > sMaxX ||
                b.maxY + touchRadius < sMinY || b.minY - touchRadius > sMaxY)
        }
        if (eligible.isEmpty()) return emptySet()

        val hitIds = LinkedHashSet<String>()
        var crossingPasses = 0
        for (p in 0 until passCount) {
            val i0 = turns[p]
            val i1 = turns[p + 1]
            val span = i1 - i0
            val midStart = i0 + ceil(span * 0.2).toInt()
            val midEnd = i1 - floor(span * 0.2).toInt()
            var passCrossed = false
            for (k in midStart..midEnd) {
                val pt = resampled[k]
                for (cand in eligible) {
                    if (strokeTouchesPoint(cand, pt.x, pt.y, touchRadius)) {
                        hitIds.add(cand.id)
                        passCrossed = true
                    }
                }
            }
            if (passCrossed) crossingPasses++
        }

        return if (crossingPasses >= ceil(passCount * 0.5).toInt() && hitIds.isNotEmpty()) hitIds else emptySet()
    }

    // ── Vector Partial Area Eraser (`EraseMode.AREA`, matching desktop `eraseStrokesAlongPath`) ──

    data class PartialEraseDiff(
        val addedFragments: List<CanvasStroke>,
        val removedStrokes: List<CanvasStroke>,
    ) {
        val changed: Boolean get() = removedStrokes.isNotEmpty() || addedFragments.isNotEmpty()
    }

    // Project the swept capsule onto ink-local axes. See cutInterval in ink-engine.ts.
    private fun cutInterval(a: List<Double>, b: List<Double>, ax: Double, ay: Double, bx: Double, by: Double,
                            r: Double): Pair<Double, Double>? {
        val len = hypot(b[0] - a[0], b[1] - a[1])
        if (len == 0.0) return if (pointToSegDist(a[0], a[1], ax, ay, bx, by) <= r) 0.0 to 1.0 else null
        val ux = (b[0] - a[0]) / len
        val uy = (b[1] - a[1]) / len
        val x = (ax - a[0]) * ux + (ay - a[1]) * uy
        val y = (ay - a[1]) * ux - (ax - a[0]) * uy
        val dx = (bx - ax) * ux + (by - ay) * uy
        val dy = (by - ay) * ux - (bx - ax) * uy
        var lo = Double.POSITIVE_INFINITY
        var hi = Double.NEGATIVE_INFINITY
        fun disk(cx: Double, cy: Double) {
            if (abs(cy) > r) return
            val h = sqrt(max(0.0, r * r - cy * cy))
            lo = min(lo, cx - h)
            hi = max(hi, cx + h)
        }
        disk(x, y)
        disk(x + dx, y + dy)
        if (dy != 0.0) {
            val k = r / hypot(dx, dy)
            for (side in listOf(-k, k)) {
                val t = -(y + dx * side) / dy
                if (t !in 0.0..1.0) continue
                val u = x + t * dx - dy * side
                lo = min(lo, u)
                hi = max(hi, u)
            }
        }
        return if (lo < hi && hi > 0 && lo < len) max(0.0, lo / len) to min(1.0, hi / len) else null
    }

    private fun cutPoint(a: List<Double>, b: List<Double>, t: Double): List<Double> =
        List(if (a.size == 5 || b.size == 5) 5 else 3) { i ->
            val default = if (i == 2) 0.5 else 0.0
            a.getOrElse(i) { default } * (1 - t) + b.getOrElse(i) { default } * t
        }

    fun partialEraseAlongSegment(
        strokes: List<CanvasStroke>,
        ax: Double,
        ay: Double,
        bx: Double,
        by: Double,
        radius: Double,
        allowEraseAi: Boolean = false,
        idSeed: String,
    ): PartialEraseDiff {
        val removed = ArrayList<CanvasStroke>()
        val added = ArrayList<CanvasStroke>()
        val minSegX = min(ax, bx) - radius - 20.0
        val maxSegX = max(ax, bx) + radius + 20.0
        val minSegY = min(ay, by) - radius - 20.0
        val maxSegY = max(ay, by) + radius + 20.0

        for (stroke in strokes) {
            if (!allowEraseAi && (stroke.author == "ai" || stroke.layer == "grading")) continue
            val b = stroke.bbox ?: CanvasBoardReducer.computeStrokeBounds(stroke)
            if (b.maxX < minSegX || b.minX > maxSegX || b.maxY < minSegY || b.minY > maxSegY) continue

            if (stroke.tool != "pen" && stroke.tool != "highlighter") {
                if (strokeTouchesSegment(stroke, ax, ay, bx, by, radius)) removed.add(stroke)
                continue
            }
            val eraseR = radius + stroke.size * 0.3
            if (stroke.points.size == 1) {
                val p = stroke.points.first()
                if (pointToSegDist(p[0], p[1], ax, ay, bx, by) <= eraseR) removed.add(stroke)
                continue
            }
            val segments = ArrayList<List<List<Double>>>()
            var current = ArrayList<List<Double>>()
            var hit = false
            for (i in 1 until stroke.points.size) {
                val a = stroke.points[i - 1]
                val end = stroke.points[i]
                val cut = cutInterval(a, end, ax, ay, bx, by, eraseR)
                if (cut == null) {
                    if (current.isEmpty()) current.add(a)
                    current.add(end)
                    continue
                }
                hit = true
                if (cut.first > 0) {
                    if (current.isEmpty()) current.add(a)
                    current.add(cutPoint(a, end, cut.first))
                }
                if (current.size >= 2) segments.add(current)
                current = ArrayList()
                if (cut.second < 1) {
                    current.add(cutPoint(a, end, cut.second))
                    current.add(end)
                }
            }
            if (!hit) continue
            removed.add(stroke)
            if (current.size >= 2) segments.add(current)

            for (seg in segments) {
                val compacted = CanvasBoardReducer.compactPoints(seg)
                if (compacted.size < 2) continue
                // Recutting a fragment must not grow its ID past the 256-character wire limit.
                val piece = stroke.copy(
                    id = "stroke-${idSeed.take(64)}-${Uuid.random()}",
                    points = compacted,
                )
                added.add(piece.copy(bbox = CanvasBoardReducer.computeStrokeBounds(piece)))
            }
        }
        return PartialEraseDiff(addedFragments = added, removedStrokes = removed)
    }
}
