import type { CanvasInkBrush, CanvasInkPoint, CanvasInkStroke } from './canvas-types'

/**
 * Shared handwriting dynamics, 1-Euro stabilization, kinematic lookahead prediction,
 * multi-brush variable-width ribbon builder, width-aware RDP simplifier, least-squares
 * cubic Bézier fitter, and scribble-to-erase detector.
 *
 * Core algorithms adapted from shardulvs/xnotes-android (MIT License) and Casiez et al. (CHI 2012),
 * kept 1:1 isomorphic with Kotlin `CanvasStrokeEngine.kt` across Desktop and Android.
 */

export type StabilizeLevel = 0 | 1 | 2 | 3

export interface StabilizePresetSpec {
  level: StabilizeLevel
  label: string
  /** Maximum trail distance in dp at high speed (0 = off). */
  trailDp: number
  /** Crossover speed in dp/s below which tremor is damped hardest. */
  crossoverDpPerS: number
}

export const STABILIZE_PRESETS: readonly StabilizePresetSpec[] = [
  { level: 0, label: '关', trailDp: 0, crossoverDpPerS: 0 },
  { level: 1, label: '轻', trailDp: 1.4, crossoverDpPerS: 2 * Math.PI * 14.0 },
  { level: 2, label: '稳', trailDp: 3.2, crossoverDpPerS: 2 * Math.PI * 11.0 },
  { level: 3, label: '强', trailDp: 6.5, crossoverDpPerS: 2 * Math.PI * 8.5 },
] as const

/**
 * Pulled-string ("Lazy Brush") filter adapted from dulnan/lazy-brush (MIT).
 * Only engaged at Level 3 (`强`) so Levels 1 & 2 NEVER introduce a deadzone that eats small handwritten strokes.
 */
export class LazyStringFilter {
  x = 0
  y = 0
  private initialized = false

  constructor(readonly radiusWorld: number) {}

  static forLevel(level: StabilizeLevel, dpPerWorldUnit: number, isCoarseMouse = false): LazyStringFilter | null {
    if (level < 3) return null
    const baseDp = isCoarseMouse ? 2.4 : 1.5
    const r = baseDp / Math.max(0.05, dpPerWorldUnit)
    return r > 0.15 ? new LazyStringFilter(r) : null
  }

  start(x: number, y: number): void {
    this.x = x
    this.y = y
    this.initialized = true
  }

  step(px: number, py: number): { x: number; y: number; moved: boolean } {
    if (!this.initialized) {
      this.start(px, py)
      return { x: px, y: py, moved: true }
    }
    const dist = Math.hypot(px - this.x, py - this.y)
    if (dist <= this.radiusWorld || dist < 1e-6) {
      return { x: this.x, y: this.y, moved: false }
    }
    const pull = (dist - this.radiusWorld) / dist
    this.x += (px - this.x) * pull
    this.y += (py - this.y) * pull
    return { x: this.x, y: this.y, moved: true }
  }
}

/**
 * 1D 3-state `[position, velocity, acceleration]` Joseph-form Kalman Filter ported directly from
 * Chromium `ui/base/prediction/kalman_filter.cc` (BSD-3-Clause).
 * Models pointer input as a Newtonian particle driven by noisy force (`Q = w * w^T * sigmaProcess`).
 */
class AxisKalmanFilter {
  private x0 = 0 // position
  private x1 = 0 // velocity (world px / ms)
  private x2 = 0 // acceleration (world px / ms^2)
  // 3x3 symmetric error covariance matrix P
  private p00 = 1
  private p01 = 0
  private p02 = 0
  private p10 = 0
  private p11 = 1
  private p12 = 0
  private p20 = 0
  private p21 = 0
  private p22 = 1
  private iter = 0

  private static readonly STABLE_ITERS = 4
  private static readonly SIGMA_PROCESS = 0.01
  private static readonly SIGMA_MEASUREMENT = 1.0

  reset(): void {
    this.x0 = this.x1 = this.x2 = 0
    this.p00 = this.p11 = this.p22 = 1
    this.p01 = this.p02 = this.p10 = this.p12 = this.p20 = this.p21 = 0
    this.iter = 0
  }

  get stable(): boolean {
    return this.iter >= AxisKalmanFilter.STABLE_ITERS
  }

  get position(): number {
    return this.x0
  }
  get velocity(): number {
    return this.x1
  }
  get acceleration(): number {
    return this.x2
  }

  update(obs: number, dtMs: number): void {
    if (this.iter++ === 0) {
      this.x0 = obs
      this.x1 = 0
      this.x2 = 0
      return
    }
    const dt = Math.max(0.5, Math.min(80.0, dtMs))
    const dt2 = 0.5 * dt * dt

    // 1. Predict: X = F * X
    const nx0 = this.x0 + dt * this.x1 + dt2 * this.x2
    const nx1 = this.x1 + dt * this.x2
    const nx2 = this.x2
    this.x0 = nx0
    this.x1 = nx1
    this.x2 = nx2

    // Predict covariance: P = F * P * F^T + Q (where w = [0.5*dt^2, dt, 1])
    const f00 = this.p00 + dt * this.p10 + dt2 * this.p20
    const f01 = this.p01 + dt * this.p11 + dt2 * this.p21
    const f02 = this.p02 + dt * this.p12 + dt2 * this.p22
    const f10 = this.p10 + dt * this.p20
    const f11 = this.p11 + dt * this.p21
    const f12 = this.p12 + dt * this.p22
    const f20 = this.p20
    const f21 = this.p21
    const f22 = this.p22

    const q = AxisKalmanFilter.SIGMA_PROCESS
    const fp00 = f00 + dt * f01 + dt2 * f02 + dt2 * dt2 * q
    const fp01 = f01 + dt * f02 + dt2 * dt * q
    const fp02 = f02 + dt2 * q
    const fp10 = f10 + dt * f11 + dt2 * f12 + dt * dt2 * q
    const fp11 = f11 + dt * f12 + dt * dt * q
    const fp12 = f12 + dt * q
    const fp20 = f20 + dt * f21 + dt2 * f22 + dt2 * q
    const fp21 = f21 + dt * f22 + dt * q
    const fp22 = f22 + q

    // 2. Measurement update with H = [1, 0, 0] (Joseph stabilized form: P = (I - K*H)*P*(I - K*H)^T + K*R*K^T)
    const r = AxisKalmanFilter.SIGMA_MEASUREMENT
    const y = obs - this.x0
    const s = fp00 + r
    const invS = 1.0 / Math.max(1e-9, s)
    const k0 = fp00 * invS
    const k1 = fp10 * invS
    const k2 = fp20 * invS

    this.x0 += k0 * y
    this.x1 += k1 * y
    this.x2 += k2 * y

    const i00 = 1.0 - k0
    // A = (I - K*H) * FP
    const a00 = i00 * fp00
    const a01 = i00 * fp01
    const a02 = i00 * fp02
    const a10 = fp10 - k1 * fp00
    const a11 = fp11 - k1 * fp01
    const a12 = fp12 - k1 * fp02
    const a20 = fp20 - k2 * fp00
    const a21 = fp21 - k2 * fp01
    const a22 = fp22 - k2 * fp02

    // P = A * (I - K*H)^T + K * R * K^T
    this.p00 = a00 * i00 + k0 * r * k0
    this.p01 = a01 - a00 * k1 + k0 * r * k1
    this.p02 = a02 - a00 * k2 + k0 * r * k2
    this.p10 = a10 * i00 + k1 * r * k0
    this.p11 = a11 - a10 * k1 + k1 * r * k1
    this.p12 = a12 - a10 * k2 + k1 * r * k2
    this.p20 = a20 * i00 + k2 * r * k0
    this.p21 = a21 - a20 * k1 + k2 * r * k1
    this.p22 = a22 - a20 * k2 + k2 * r * k2
  }
}

/**
 * 2D Chromium Kalman Pointer Predictor (`ui/base/prediction/kalman_predictor.cc`) with smoothed
 * frame-interval estimation and centripetal angular-acceleration damping to prevent sharp-corner hooks.
 */
export class KalmanPointerPredictor {
  private readonly xFilter = new AxisKalmanFilter()
  private readonly yFilter = new AxisKalmanFilter()
  private lastT = 0
  private smoothedDtMs = 8.0
  private hasPoints = false

  reset(x: number, y: number, tMs: number): void {
    this.xFilter.reset()
    this.yFilter.reset()
    this.xFilter.update(x, 8.0)
    this.yFilter.update(y, 8.0)
    this.lastT = tMs
    this.smoothedDtMs = 8.0
    this.hasPoints = true
  }

  record(x: number, y: number, tMs: number): void {
    if (!this.hasPoints) {
      this.reset(x, y, tMs)
      return
    }
    const rawDt = tMs - this.lastT
    if (rawDt > 160) {
      // Discontinuous pause > 160ms: reset trajectory per Chromium kMaxTimeDelta
      this.reset(x, y, tMs)
      return
    }
    if (rawDt < 0.4) return
    this.smoothedDtMs = 0.7 * this.smoothedDtMs + 0.3 * rawDt
    this.xFilter.update(x, this.smoothedDtMs)
    this.yFilter.update(y, this.smoothedDtMs)
    this.lastT = tMs
  }

  predictBridge(opts: {
    steadyX: number
    steadyY: number
    nibX: number
    nibY: number
    pressure: number
    tipTimeMs: number
    horizonMs?: number
    maxLookaheadWorld?: number
  }): TimedInkSample[] {
    const out: TimedInkSample[] = []
    const gap = Math.hypot(opts.nibX - opts.steadyX, opts.nibY - opts.steadyY)
    if (gap > 0.35) {
      if (gap > 3.5) {
        out.push({
          x: (opts.steadyX + opts.nibX) * 0.5,
          y: (opts.steadyY + opts.nibY) * 0.5,
          pressure: opts.pressure,
          t: opts.tipTimeMs - 4,
        })
      }
      out.push({
        x: opts.nibX,
        y: opts.nibY,
        pressure: opts.pressure,
        t: opts.tipTimeMs,
      })
    }

    const horizonMs = opts.horizonMs ?? 14
    if (!this.xFilter.stable || !this.yFilter.stable || horizonMs <= 0) return out

    // Velocity in world px / ms, Acceleration in world px / ms^2
    const vx = this.xFilter.velocity
    const vy = this.yFilter.velocity
    const ax = this.xFilter.acceleration
    const ay = this.yFilter.acceleration
    const speedPerMs = Math.hypot(vx, vy)
    if (speedPerMs < 0.018) return out

    // Angular turn rate |v x a| / |v|^2 in rad/ms -> convert to rad/s (* 1000)
    const turnRateRadPerS = (Math.abs(vx * ay - vy * ax) / Math.max(1e-6, speedPerMs * speedPerMs)) * 1000.0
    const turnDamping = Math.exp(-turnRateRadPerS * 0.05)
    const predDtMs = Math.min(24.0, horizonMs * turnDamping)
    if (predDtMs < 1.8) return out

    const maxDist = opts.maxLookaheadWorld ?? 20
    const steps = predDtMs >= 9.0 ? [predDtMs * 0.5, predDtMs] : [predDtMs]
    for (let idx = 0; idx < steps.length; idx++) {
      const dt = steps[idx]
      // Chromium kVelocityInfluence = 1.0, kAccelerationInfluence = 0.5
      let dx = vx * dt + 0.5 * ax * dt * dt
      let dy = vy * dt + 0.5 * ay * dt * dt
      const dist = Math.hypot(dx, dy)
      if (dist > maxDist && dist > 1e-6) {
        const k = maxDist / dist
        dx *= k
        dy *= k
      }
      if (dist > 0.45) {
        out.push({
          x: opts.nibX + dx,
          y: opts.nibY + dy,
          pressure: Math.max(0.12, opts.pressure * (idx === steps.length - 1 ? 0.8 : 0.9)),
          t: opts.tipTimeMs + dt,
        })
      }
    }
    return out
  }
}

/**
 * Centripetal Catmull-Rom spline densifier (`alpha = 0.5`, Yuksel, Schaefer & Keyser, CAD 2011).
 * Interpolates sparse 60–125 Hz desktop mouse/stylus chords without cusps or self-intersections.
 */
export function densifyCentripetalCatmullRom(
  points: readonly CanvasInkPoint[],
  minChordWorld = 5.5,
  maxSubdivisions = 4,
): CanvasInkPoint[] {
  const n = points.length
  if (n < 4) return points as CanvasInkPoint[]

  const out: CanvasInkPoint[] = [points[0]]
  for (let i = 0; i < n - 1; i++) {
    const p1 = points[i]
    const p2 = points[i + 1]
    const chord = Math.hypot(p2[0] - p1[0], p2[1] - p1[1])
    if (chord <= minChordWorld) {
      out.push(p2)
      continue
    }

    const p0 = i > 0 ? points[i - 1] : [2 * p1[0] - p2[0], 2 * p1[1] - p2[1], p1[2] ?? 0.5]
    const p3 = i + 2 < n ? points[i + 2] : [2 * p2[0] - p1[0], 2 * p2[1] - p1[1], p2[2] ?? 0.5]

    const d01 = Math.max(1e-3, Math.sqrt(Math.hypot(p1[0] - p0[0], p1[1] - p0[1])))
    const d12 = Math.max(1e-3, Math.sqrt(chord))
    const d23 = Math.max(1e-3, Math.sqrt(Math.hypot(p3[0] - p2[0], p3[1] - p2[1])))

    const t0 = 0
    const t1 = t0 + d01
    const t2 = t1 + d12
    const t3 = t2 + d23

    const subdivs = Math.min(maxSubdivisions, Math.max(2, Math.ceil(chord / minChordWorld)))
    const pr1 = p1[2] ?? 0.5
    const pr2 = p2[2] ?? 0.5
    for (let s = 1; s < subdivs; s++) {
      const u = s / subdivs
      const t = t1 + (t2 - t1) * u

      const a1x = ((t1 - t) / (t1 - t0)) * p0[0] + ((t - t0) / (t1 - t0)) * p1[0]
      const a1y = ((t1 - t) / (t1 - t0)) * p0[1] + ((t - t0) / (t1 - t0)) * p1[1]
      const a2x = ((t2 - t) / (t2 - t1)) * p1[0] + ((t - t1) / (t2 - t1)) * p2[0]
      const a2y = ((t2 - t) / (t2 - t1)) * p1[1] + ((t - t1) / (t2 - t1)) * p2[1]
      const a3x = ((t3 - t) / (t3 - t2)) * p2[0] + ((t - t2) / (t3 - t2)) * p3[0]
      const a3y = ((t3 - t) / (t3 - t2)) * p2[1] + ((t - t2) / (t3 - t2)) * p3[1]

      const b1x = ((t2 - t) / (t2 - t0)) * a1x + ((t - t0) / (t2 - t0)) * a2x
      const b1y = ((t2 - t) / (t2 - t0)) * a1y + ((t - t0) / (t2 - t0)) * a2y
      const b2x = ((t3 - t) / (t3 - t1)) * a2x + ((t - t1) / (t3 - t1)) * a3x
      const b2y = ((t3 - t) / (t3 - t1)) * a2y + ((t - t1) / (t3 - t1)) * a3y

      const cx = ((t2 - t) / (t2 - t1)) * b1x + ((t - t1) / (t2 - t1)) * b2x
      const cy = ((t2 - t) / (t2 - t1)) * b1y + ((t - t1) / (t2 - t1)) * b2y
      out.push([cx, cy, pr1 + (pr2 - pr1) * u])
    }
    out.push(p2)
  }
  return out
}

export interface TimedInkSample {
  x: number
  y: number
  pressure: number
  /** Elapsed milliseconds since stroke start (monotonic >= 0). */
  t: number
  tiltX?: number
  tiltY?: number
}

const SPEED_CUTOFF_HZ = 8.0
const MIN_DT_SEC = 1e-4
const FALLBACK_DT_SEC = 1e-3

function onePoleAlpha(dtSec: number, fcHz: number): number {
  const r = 2.0 * Math.PI * fcHz * dtSec
  return r / (r + 1.0)
}

/**
 * 1-Euro velocity-adaptive low-pass stabilizer (Casiez, Roussel & Vogel, CHI 2012; xnotes `Stabilizer.kt`).
 * Holds shaky slow movement back strongly (`minCutoff`) while opening the cutoff linearly with nib speed
 * (`beta * speed`) so fast strokes stay responsive.
 */
export class OneEuroStabilizer {
  private readonly beta: number
  private readonly minCutoff: number
  x = 0
  y = 0
  private vx = 0
  private vy = 0
  private nibX = 0
  private nibY = 0
  private timeMs = 0
  private cutoff: number
  moved = false

  /**
   * @param trailDp Maximum lag in dp (`5.5` light, `12` balanced, `20` strong)
   * @param crossoverDpPerS Speed threshold in dp/s (`~2π * 9`)
   * @param speedScale `zoom / devicePixelRatio` converting content px/s into dp/s
   */
  constructor(
    readonly trailDp: number,
    readonly crossoverDpPerS: number,
    speedScale: number,
  ) {
    const safeTrail = Math.max(0.5, trailDp)
    const safeScale = Math.max(0.05, speedScale)
    this.beta = safeScale / (2.0 * Math.PI * safeTrail)
    this.minCutoff = Math.max(0.1, crossoverDpPerS) / (2.0 * Math.PI * safeTrail)
    this.cutoff = this.minCutoff
  }

  static forLevel(level: StabilizeLevel, speedScale: number): OneEuroStabilizer | null {
    const spec = STABILIZE_PRESETS[level]
    if (!spec || spec.level === 0 || spec.trailDp <= 0 || speedScale <= 0) return null
    return new OneEuroStabilizer(spec.trailDp, spec.crossoverDpPerS, speedScale)
  }

  start(x: number, y: number, tMs: number): void {
    this.x = x
    this.y = y
    this.vx = 0
    this.vy = 0
    this.nibX = x
    this.nibY = y
    this.timeMs = tMs
    this.cutoff = this.minCutoff
    this.moved = false
  }

  step(px: number, py: number, tMs: number): { x: number; y: number; lagMs: number; tipTimeMs: number } {
    let dt = (tMs - this.timeMs) / 1000.0
    if (!(dt > MIN_DT_SEC)) dt = FALLBACK_DT_SEC
    this.timeMs = tMs
    const ad = onePoleAlpha(dt, SPEED_CUTOFF_HZ)
    this.vx += ad * ((px - this.nibX) / dt - this.vx)
    this.vy += ad * ((py - this.nibY) / dt - this.vy)
    this.nibX = px
    this.nibY = py
    this.cutoff = this.minCutoff + this.beta * Math.hypot(this.vx, this.vy)
    const a = onePoleAlpha(dt, this.cutoff)
    this.x += a * (px - this.x)
    this.y += a * (py - this.y)
    this.moved = true
    return { x: this.x, y: this.y, lagMs: this.lagMs, tipTimeMs: this.tipTimeMs }
  }

  get lagMs(): number {
    return 1000.0 / (2.0 * Math.PI * Math.max(0.05, this.cutoff))
  }

  get tipTimeMs(): number {
    return this.timeMs + this.lagMs
  }
}

/**
 * Curvature-gated kinematic tip predictor & stabilizer catch-up bridge.
 * Bridges the visual gap from the stabilized point `(steadyX, steadyY)` through the physical nib
 * `(nibX, nibY)` and extrapolates 1 frame (`horizonMs`) ahead with angular-acceleration damping
 * so sharp corners never overshoot into flying hooks.
 */
export class KinematicPredictor {
  private lastX = 0
  private lastY = 0
  private lastT = 0
  private vx = 0
  private vy = 0
  private ax = 0
  private ay = 0
  private count = 0

  reset(x: number, y: number, tMs: number): void {
    this.lastX = x
    this.lastY = y
    this.lastT = tMs
    this.vx = 0
    this.vy = 0
    this.ax = 0
    this.ay = 0
    this.count = 1
  }

  record(x: number, y: number, tMs: number): void {
    if (this.count === 0) {
      this.reset(x, y, tMs)
      return
    }
    const dtMs = tMs - this.lastT
    if (dtMs < 0.5) return
    const dtSec = Math.min(0.08, dtMs / 1000.0)
    const instVx = (x - this.lastX) / dtSec
    const instVy = (y - this.lastY) / dtSec
    if (this.count >= 2) {
      const instAx = (instVx - this.vx) / dtSec
      const instAy = (instVy - this.vy) / dtSec
      this.ax = 0.55 * this.ax + 0.45 * instAx
      this.ay = 0.55 * this.ay + 0.45 * instAy
    }
    this.vx = 0.45 * this.vx + 0.55 * instVx
    this.vy = 0.45 * this.vy + 0.55 * instVy
    this.lastX = x
    this.lastY = y
    this.lastT = tMs
    this.count++
  }

  /**
   * Builds provisional catch-up + predicted tip points (never committed to persistent stroke data;
   * rendered only in the live wet frame and replaced on the next pointer sample).
   */
  predictBridge(opts: {
    steadyX: number
    steadyY: number
    nibX: number
    nibY: number
    pressure: number
    tipTimeMs: number
    horizonMs?: number
    maxLookaheadWorld?: number
  }): TimedInkSample[] {
    const out: TimedInkSample[] = []
    const gap = Math.hypot(opts.nibX - opts.steadyX, opts.nibY - opts.steadyY)
    if (gap > 0.35) {
      if (gap > 3.5) {
        out.push({
          x: (opts.steadyX + opts.nibX) * 0.5,
          y: (opts.steadyY + opts.nibY) * 0.5,
          pressure: opts.pressure,
          t: opts.tipTimeMs - 4,
        })
      }
      out.push({
        x: opts.nibX,
        y: opts.nibY,
        pressure: opts.pressure,
        t: opts.tipTimeMs,
      })
    }

    const speed = Math.hypot(this.vx, this.vy)
    const horizonMs = opts.horizonMs ?? 12
    if (this.count < 3 || speed < 18 || horizonMs <= 0) return out

    // Curvature / turn-rate gate: |v x a| / |v|^2 in rad/s. High angular velocity damps prediction to 0.
    const cross = Math.abs(this.vx * this.ay - this.vy * this.ax)
    const turnRateRadPerS = cross / Math.max(1.0, speed * speed)
    const turnDamping = Math.exp(-turnRateRadPerS * 0.055)
    const effSec = (horizonMs / 1000.0) * turnDamping
    if (effSec < 0.002) return out

    let dx = this.vx * effSec + 0.3 * this.ax * effSec * effSec
    let dy = this.vy * effSec + 0.3 * this.ay * effSec * effSec
    const maxDist = opts.maxLookaheadWorld ?? 18
    const dist = Math.hypot(dx, dy)
    if (dist > maxDist && dist > 1e-6) {
      const k = maxDist / dist
      dx *= k
      dy *= k
    }
    if (dist > 0.4) {
      out.push({
        x: opts.nibX + dx,
        y: opts.nibY + dy,
        pressure: Math.max(0.12, opts.pressure * 0.85),
        t: opts.tipTimeMs + effSec * 1000.0,
      })
    }
    return out
  }
}

// ── Brush Physics & Arc-Length Ribbon Engine (xnotes `StrokeEngine.kt`) ──

export interface BrushPhysicsConfig {
  id: CanvasInkBrush
  label: string
  pressureEnabled: boolean
  pressureMinFactor: number
  /** Calligraphic flat-nib direction modulation (0 = round nib, >0 = broad along nib axis). */
  directionStrength: number
  /** Nib broad-stroke axis angle in radians (`35°` classic fountain calligraphy). */
  nibAngleRad: number
  /** Velocity-thinning strength (0 = none, 0.75 = rollerball speed pen). */
  speedStrength: number
  /** Full-stroke logistic taper ease (brush pen). */
  taperEnabled: boolean
  taperMinFactor: number
  /** Hold end-cap pressures over first/last 4 samples so light pen-down/up stays full & round. */
  holdEnds: boolean
  dashed: boolean
}

const DEG35_RAD = (35 * Math.PI) / 180

export const BRUSH_PHYSICS: Record<CanvasInkBrush, BrushPhysicsConfig> = {
  gel: {
    id: 'gel',
    label: '压感钢笔',
    pressureEnabled: true,
    pressureMinFactor: 0.35,
    directionStrength: 0,
    nibAngleRad: 0,
    speedStrength: 0,
    taperEnabled: false,
    taperMinFactor: 0,
    holdEnds: true,
    dashed: false,
  },
  fountain: {
    id: 'fountain',
    label: '斜尖书法',
    pressureEnabled: true,
    pressureMinFactor: 0.4,
    directionStrength: 0.62,
    nibAngleRad: DEG35_RAD,
    speedStrength: 0,
    taperEnabled: false,
    taperMinFactor: 0,
    holdEnds: false,
    dashed: false,
  },
  speed: {
    id: 'speed',
    label: '速写走珠',
    pressureEnabled: true,
    pressureMinFactor: 0.35,
    directionStrength: 0,
    nibAngleRad: 0,
    speedStrength: 0.78,
    taperEnabled: false,
    taperMinFactor: 0,
    holdEnds: true,
    dashed: false,
  },
  taper: {
    id: 'taper',
    label: '秀丽毛笔',
    pressureEnabled: true,
    pressureMinFactor: 0.38,
    directionStrength: 0,
    nibAngleRad: 0,
    speedStrength: 0,
    taperEnabled: true,
    taperMinFactor: 0.16,
    holdEnds: false,
    dashed: false,
  },
  fineliner: {
    id: 'fineliner',
    label: '针管制图',
    pressureEnabled: false,
    pressureMinFactor: 1.0,
    directionStrength: 0,
    nibAngleRad: 0,
    speedStrength: 0,
    taperEnabled: false,
    taperMinFactor: 1.0,
    holdEnds: true,
    dashed: false,
  },
  dashed: {
    id: 'dashed',
    label: '虚线辅助',
    pressureEnabled: false,
    pressureMinFactor: 1.0,
    directionStrength: 0,
    nibAngleRad: 0,
    speedStrength: 0,
    taperEnabled: false,
    taperMinFactor: 1.0,
    holdEnds: true,
    dashed: true,
  },
  laser: {
    id: 'laser',
    label: '激光教鞭',
    pressureEnabled: false,
    pressureMinFactor: 1.0,
    directionStrength: 0,
    nibAngleRad: 0,
    speedStrength: 0,
    taperEnabled: true,
    taperMinFactor: 0.15,
    holdEnds: false,
    dashed: false,
  },
}

const PRESSURE_CURVE_K = 8.0
const SMOOTH_LEN = 1.5
const CAP_HOLD_SAMPLES = 4
const TAPER_MIN_LEN = 8.0
const TAPER_TAIL = 0.01
const TAPER_CURVE_K = 2.0 * Math.log((1.0 - TAPER_TAIL) / TAPER_TAIL)
const HEAD_LEN = 8.0
const OPEN_LEN = 8.0
const CLOSE_LEN = 8.0
const NIB_RATE_WIDTH = 6.0
const MIN_DIRECTION = 0.12
const SPEED_HI = 0.6
const SPEED_WINDOW_MS = 25.0
const SPEED_FLOOR = 0.1
const SPEED_SMOOTHING = 0.25
const SPEED_BLUR_REACH = 3.0

/** Normalized logistic S-curve on [0, 1] (`0 -> 0`, `1 -> 1`, steep mid-range pressure response). */
export function logisticEase(x: number, k = PRESSURE_CURVE_K): number {
  const c = Math.max(0, Math.min(1, x))
  if (k <= 0) return c
  const lo = 1.0 / (1.0 + Math.exp(k * 0.5))
  const hi = 1.0 / (1.0 + Math.exp(-k * 0.5))
  const raw = 1.0 / (1.0 + Math.exp(-k * (c - 0.5)))
  return (raw - lo) / (hi - lo)
}

function smoothstep(lo: number, hi: number, x: number): number {
  if (hi <= lo) return x >= hi ? 1 : 0
  const t = Math.max(0, Math.min(1, (x - lo) / (hi - lo)))
  return t * t * (3 - 2 * t)
}

/**
 * Exact continuous arc-length low-pass filter (`dy/ds = (x(s) - y) / lambda`) integrated over
 * piecewise linear chord steps (`xnotes` `StrokeEngine.emaByArc`). Invariant to digitizer Hz and RDP reduction.
 */
export function emaByArc(values: Float64Array, steps: Float64Array, lambda: number): Float64Array {
  const n = values.length
  if (n === 0 || lambda <= 0) return new Float64Array(values)
  const out = new Float64Array(n)
  out[0] = values[0]
  for (let i = 1; i < n; i++) {
    const d = steps[i]
    if (d <= 1e-9) {
      out[i] = out[i - 1]
    } else {
      const decay = Math.exp(-d / lambda)
      const slope = ((values[i] - values[i - 1]) * lambda * (1.0 - decay)) / d
      out[i] = decay * out[i - 1] + values[i] - decay * values[i - 1] - slope
    }
  }
  return out
}

function holdEndPressure(p: Float64Array): void {
  const n = p.length
  const w = Math.min(CAP_HOLD_SAMPLES, Math.floor((n - 1) / 2))
  if (w < 1) return
  const headFloor = p[w]
  for (let i = 0; i < w; i++) if (p[i] < headFloor) p[i] = headFloor
  const tailFloor = p[n - 1 - w]
  for (let i = n - w; i < n; i++) if (p[i] < tailFloor) p[i] = tailFloor
}

export interface RibbonGeometry {
  pointCount: number
  /** Interleaved `[x0, y0, x1, y1, ...]` smoothed centerline */
  centerline: Float32Array
  /** Per-point swept disc radius `halfWidths[i]` */
  halfWidths: Float32Array
  /** Interleaved `[lx0, ly0, ...]` left rail */
  leftRail: Float32Array
  /** Interleaved `[rx0, ry0, ...]` right rail */
  rightRail: Float32Array
}

/**
 * Computes smoothed variable-width ribbon geometry (centerline, per-sample half-widths, and left/right rails)
 * for any freehand stroke across all 6 brush profiles + highlighter.
 */
export function buildStrokeRibbon(
  stroke: Pick<CanvasInkStroke, 'tool' | 'brush' | 'size' | 'points' | 'hasRealPressure' | 'straight'>,
  opts?: { finished?: boolean; smoothScale?: number; speedScale?: number; raw?: boolean },
): RibbonGeometry {
  const rawMode = opts?.raw === true
  const smoothScale = Math.max(0.15, opts?.smoothScale ?? 1.0)
  const pts =
    !rawMode && !stroke.straight && stroke.points.length >= 4
      ? densifyCentripetalCatmullRom(stroke.points, 2.2 * smoothScale, 5)
      : stroke.points
  const n = pts.length
  if (n === 0) {
    const empty = new Float32Array(0)
    return { pointCount: 0, centerline: empty, halfWidths: empty, leftRail: empty, rightRail: empty }
  }

  const finished = opts?.finished ?? true
  const speedScale = Math.max(0.1, opts?.speedScale ?? 1.0)
  const isHighlighter = stroke.tool === 'highlighter'
  const brushId: CanvasInkBrush = isHighlighter ? 'fineliner' : (stroke.brush ?? 'gel')
  const cfg = BRUSH_PHYSICS[brushId] ?? BRUSH_PHYSICS.gel
  const baseWidth = Math.max(0.8, stroke.size)

  if (n === 1) {
    const p0 = pts[0]
    const pEff = cfg.pressureEnabled ? (rawMode ? (p0[2] ?? 0.5) : logisticEase(p0[2] ?? 0.5)) : 1.0
    const hw = (baseWidth * (cfg.pressureMinFactor + (1 - cfg.pressureMinFactor) * pEff)) / 2.0
    return {
      pointCount: 1,
      centerline: Float32Array.of(p0[0], p0[1]),
      halfWidths: Float32Array.of(hw),
      leftRail: new Float32Array(0),
      rightRail: new Float32Array(0),
    }
  }

  const rawX = new Float64Array(n)
  const rawY = new Float64Array(n)
  const rawP = new Float64Array(n)
  const rawSteps = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    rawX[i] = pts[i][0]
    rawY[i] = pts[i][1]
    rawP[i] = Math.max(0.02, Math.min(1.0, pts[i][2] ?? 0.5))
    if (i > 0) rawSteps[i] = Math.hypot(rawX[i] - rawX[i - 1], rawY[i] - rawY[i - 1])
  }

  const shouldSmooth = !stroke.straight && !rawMode
  const lambda = shouldSmooth ? 1.8 * smoothScale : 0
  let sx: Float64Array
  let sy: Float64Array
  if (shouldSmooth && n >= 3) {
    // Curvature-preserving arc-length smoothing: smooths curves cleanly while preserving crisp corners (`> 38°`)
    const baseSx = emaByArc(rawX, rawSteps, lambda)
    const baseSy = emaByArc(rawY, rawSteps, lambda)
    sx = new Float64Array(n)
    sy = new Float64Array(n)
    sx[0] = rawX[0]
    sy[0] = rawY[0]
    sx[n - 1] = finished ? rawX[n - 1] : baseSx[n - 1]
    sy[n - 1] = finished ? rawY[n - 1] : baseSy[n - 1]
    for (let i = 1; i < n - 1; i++) {
      const ax = rawX[i] - rawX[i - 1]
      const ay = rawY[i] - rawY[i - 1]
      const bx = rawX[i + 1] - rawX[i]
      const by = rawY[i + 1] - rawY[i]
      const la = Math.hypot(ax, ay)
      const lb = Math.hypot(bx, by)
      let cornerBlend = 0
      if (la > 1e-4 && lb > 1e-4) {
        const cosA = Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb)))
        if (cosA < 0.788) {
          cornerBlend = Math.min(1, (0.788 - cosA) / 0.55)
        }
      }
      sx[i] = baseSx[i] + (rawX[i] - baseSx[i]) * cornerBlend
      sy[i] = baseSy[i] + (rawY[i] - baseSy[i]) * cornerBlend
    }
  } else {
    sx = rawX
    sy = rawY
  }

  const sp = shouldSmooth ? emaByArc(rawP, rawSteps, Math.max(2.5, lambda * 1.5)) : new Float64Array(rawP)
  if (cfg.holdEnds && !isHighlighter && !rawMode) holdEndPressure(sp)

  // Cumulative smoothed arc length & unit-sum bisector tangents (prevents normal twists on uneven steps)
  const smoothSteps = new Float64Array(n)
  const cumArc = new Float64Array(n)
  for (let i = 1; i < n; i++) {
    const d = Math.hypot(sx[i] - sx[i - 1], sy[i] - sy[i - 1])
    smoothSteps[i] = d
    cumArc[i] = cumArc[i - 1] + d
  }

  const tx = new Float64Array(n)
  const ty = new Float64Array(n)
  let lastTx = 1.0
  let lastTy = 0.0
  for (let i = 0; i < n; i++) {
    let dx = 0
    let dy = 0
    if (i === 0) {
      dx = sx[1] - sx[0]
      dy = sy[1] - sy[0]
    } else if (i === n - 1) {
      dx = sx[n - 1] - sx[n - 2]
      dy = sy[n - 1] - sy[n - 2]
    } else {
      const ax = sx[i] - sx[i - 1]
      const ay = sy[i] - sy[i - 1]
      const bx = sx[i + 1] - sx[i]
      const by = sy[i + 1] - sy[i]
      const la = Math.hypot(ax, ay)
      const lb = Math.hypot(bx, by)
      if (la > 1e-5 && lb > 1e-5) {
        dx = ax / la + bx / lb
        dy = ay / la + by / lb
      } else {
        dx = sx[i + 1] - sx[i - 1]
        dy = sy[i + 1] - sy[i - 1]
      }
    }
    const len = Math.hypot(dx, dy)
    if (len > 1e-6) {
      lastTx = dx / len
      lastTy = dy / len
    }
    tx[i] = lastTx
    ty[i] = lastTy
  }

  // Optional calligraphic direction channel (slew-limited nib heading along `nibAngleRad`)
  const dirTerm = new Float64Array(n)
  dirTerm.fill(1.0)
  if (cfg.directionStrength > 0) {
    const axisX = Math.sin(cfg.nibAngleRad)
    const axisY = Math.cos(cfg.nibAngleRad)
    const headWindow = HEAD_LEN * smoothScale
    let headIdx = -1
    for (let i = 0; i < n; i++) {
      if (cumArc[i] >= headWindow) {
        headIdx = i
        break
      }
    }
    let seedDir = -1.0
    if (headIdx < 0) {
      seedDir = finished ? 1.15 : -0.6
      headIdx = n - 1
    } else {
      const hdx = sx[headIdx] - sx[0]
      const hdy = sy[headIdx] - sy[0]
      const hlen = Math.hypot(hdx, hdy)
      seedDir = hlen > 1e-6 ? Math.abs((hdx / hlen) * axisX + (hdy / hlen) * axisY) * 2 - 1 : -0.6
    }

    const openRate = Math.max(OPEN_LEN * smoothScale, (OPEN_LEN / NIB_RATE_WIDTH) * baseWidth)
    const closeRate = Math.max(CLOSE_LEN * smoothScale, (CLOSE_LEN / NIB_RATE_WIDTH) * baseWidth)
    const dir = new Float64Array(n)
    let cur = seedDir
    for (let i = 0; i < n; i++) {
      if (i <= headIdx) {
        dir[i] = seedDir
      } else {
        const target = Math.abs(tx[i] * axisX + ty[i] * axisY) * 2 - 1
        const diff = target - cur
        const maxDelta = smoothSteps[i] * (2.0 / Math.max(1.0, diff >= 0 ? openRate : closeRate))
        if (Math.abs(diff) <= maxDelta) cur = target
        else cur += Math.sign(diff) * maxDelta
        dir[i] = cur
      }
    }
    if (finished && cumArc[n - 1] > headWindow) {
      const tailStart = cumArc[n - 1] - headWindow
      let k = 1
      while (k < n - 1 && cumArc[k] < tailStart) k++
      let ceiling = dir[k - 1]
      for (let j = k; j < n; j++) {
        if (dir[j] > ceiling) dir[j] = ceiling
        else ceiling = dir[j]
      }
    }
    for (let i = 0; i < n; i++) {
      dirTerm[i] = Math.max(MIN_DIRECTION, 1.0 + cfg.directionStrength * dir[i])
    }
  }

  // Only apply synthetic speed thinning on explicit `speed` brush (avoids lumpy Catmull-Rom width blobs on `gel` mouse handwriting)
  const speedMult = new Float64Array(n)
  speedMult.fill(1.0)
  if (!rawMode && cfg.speedStrength > 0) {
    const strength = cfg.speedStrength
    // Assume ~8ms per sample when timestamps aren't stored so step length directly reflects velocity
    const rawF = new Float64Array(n)
    const tau = new Float64Array(n)
    const rawCum = new Float64Array(n)
    const floorSpd = (SPEED_FLOOR * SPEED_HI) / speedScale
    for (let i = 1; i < n; i++) {
      const dtEst = 8.0
      const mStep = floorSpd > 0 ? Math.min(dtEst, rawSteps[i] / floorSpd) : dtEst
      tau[i] = tau[i - 1] + Math.max(0.5, mStep)
      rawCum[i] = rawCum[i - 1] + rawSteps[i]
    }
    const totalTau = tau[n - 1]
    for (let i = 0; i < n; i++) {
      if (totalTau <= 0) {
        rawF[i] = 1.0
        continue
      }
      const a = Math.max(0, tau[i] - SPEED_WINDOW_MS)
      const b = Math.min(totalTau, tau[i] + SPEED_WINDOW_MS)
      // Find arc span across [a, b]
      let ia = i
      while (ia > 0 && tau[ia] > a) ia--
      let ib = i
      while (ib < n - 1 && tau[ib] < b) ib++
      const v = b > a ? (rawCum[ib] - rawCum[ia]) / (b - a) : 0
      rawF[i] = 1.0 - strength * smoothstep(0, SPEED_HI, v * speedScale)
    }
    const sigma = SPEED_SMOOTHING * baseWidth
    const reach = SPEED_BLUR_REACH * sigma
    if (reach > 1e-4) {
      for (let i = 0; i < n; i++) {
        let num = 0
        let den = 0
        for (let j = i; j >= 0 && cumArc[i] - cumArc[j] <= reach; j--) {
          const u = (cumArc[j] - cumArc[i]) / reach
          const q = 1 - u * u
          const own = (j > 0 ? cumArc[j] - cumArc[j - 1] : 0) + (j < n - 1 ? cumArc[j + 1] - cumArc[j] : 0)
          const w = q * q * q * Math.max(0.1, own)
          num += w * rawF[j]
          den += w
        }
        for (let j = i + 1; j < n && cumArc[j] - cumArc[i] <= reach; j++) {
          const u = (cumArc[j] - cumArc[i]) / reach
          const q = 1 - u * u
          const own = cumArc[j] - cumArc[j - 1] + (j < n - 1 ? cumArc[j + 1] - cumArc[j] : 0)
          const w = q * q * q * Math.max(0.1, own)
          num += w * rawF[j]
          den += w
        }
        speedMult[i] = den > 0 ? num / den : rawF[i]
      }
    } else {
      speedMult.set(rawF)
    }
  }

  // Optional full-stroke logistic taper channel (`taper` brush & `laser` tail)
  const taperMult = new Float64Array(n)
  taperMult.fill(1.0)
  const totalArc = cumArc[n - 1]
  if (cfg.taperEnabled && totalArc >= TAPER_MIN_LEN * smoothScale) {
    for (let i = 0; i < n; i++) {
      const edge = (totalArc - cumArc[i]) / totalArc
      taperMult[i] = cfg.taperMinFactor + (1.0 - cfg.taperMinFactor) * logisticEase(edge, TAPER_CURVE_K)
    }
  }

  const centerline = new Float32Array(n * 2)
  const rawHalfWidths = new Float64Array(n)
  const leftRail = new Float32Array(n * 2)
  const rightRail = new Float32Array(n * 2)

  for (let i = 0; i < n; i++) {
    const pEff =
      cfg.pressureEnabled && stroke.hasRealPressure === true
        ? rawMode
          ? sp[i]
          : logisticEase(sp[i])
        : 0.72
    const m = cfg.pressureMinFactor
    let wBase = baseWidth * (m + (1.0 - m) * pEff) * dirTerm[i] * speedMult[i] * taperMult[i]
    if (!rawMode && !isHighlighter && stroke.hasRealPressure !== true && brushId === 'gel' && totalArc > baseWidth * 2) {
      const startFrac = Math.min(1, cumArc[i] / Math.max(baseWidth * 1.6, 5.5))
      const endFrac = Math.min(1, (totalArc - cumArc[i]) / Math.max(baseWidth * 1.8, 6.5))
      wBase *= 0.74 + 0.26 * Math.min(startFrac, endFrac)
    }
    rawHalfWidths[i] = Math.max(0.35, wBase * 0.5)
  }

  const smoothHw = shouldSmooth && n >= 3 ? emaByArc(rawHalfWidths, smoothSteps, 5.5 * smoothScale) : rawHalfWidths
  const halfWidths = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const hw = smoothHw[i]
    const cx = sx[i]
    const cy = sy[i]
    const nx = -ty[i]
    const ny = tx[i]

    centerline[2 * i] = cx
    centerline[2 * i + 1] = cy
    halfWidths[i] = hw
    leftRail[2 * i] = cx + nx * hw
    leftRail[2 * i + 1] = cy + ny * hw
    rightRail[2 * i] = cx - nx * hw
    rightRail[2 * i + 1] = cy - ny * hw
  }

  return { pointCount: n, centerline, halfWidths, leftRail, rightRail }
}

// ── 4D Width-Aware Corner-Preserving RDP Simplifier (xnotes `StrokeSimplify.kt`) ──

const END_KEEP = CAP_HOLD_SAMPLES + 1
const CORNER_COS = 0.866 // 30°
const CORNER_KEEP_ARC = 2.0
const MAX_GAP_ARC = 4.5
const MIN_SIMPLIFY_ARC = 10.0

function round1(v: number): number {
  return Math.round(v * 10) / 10
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000
}

/**
 * Width-aware, corner-preserving pen-up stroke simplifier (`xnotes` `StrokeSimplify.simplify`).
 * Drops 60%–80% of redundant 240Hz–500Hz samples while bounding BOTH centerline chord deviation AND
 * rendered half-width deviation within `eps`, preserving end-caps and sharp corner neighborhoods.
 */
export function simplifyInkStrokePoints(
  points: readonly CanvasInkPoint[],
  opts?: {
    brush?: CanvasInkBrush
    size?: number
    hasRealPressure?: boolean
    eps?: number
    scale?: number
  },
): CanvasInkPoint[] {
  const n = points.length
  const minSamples = 2 * END_KEEP + 3
  const scale = Math.max(0.15, opts?.scale ?? 1.0)
  const eps = opts?.eps ?? 0.14 * scale
  if (n < minSamples || eps <= 0) {
    return points.map((p) =>
      p.length >= 5
        ? [round1(p[0]), round1(p[1]), round3(p[2]), p[3] ?? 0, p[4] ?? 0]
        : [round1(p[0]), round1(p[1]), round3(p[2])],
    )
  }

  const cum = new Float64Array(n)
  for (let i = 1; i < n; i++) {
    cum[i] = cum[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1])
  }
  if (cum[n - 1] <= MIN_SIMPLIFY_ARC * scale) {
    return points.map((p) => [round1(p[0]), round1(p[1]), round3(p[2])])
  }

  const ribbon = buildStrokeRibbon(
    {
      tool: 'pen',
      brush: opts?.brush ?? 'gel',
      size: opts?.size ?? 3.5,
      points: points as CanvasInkPoint[],
      hasRealPressure: opts?.hasRealPressure ?? true,
    },
    { finished: true, smoothScale: scale },
  )
  const hw = ribbon.halfWidths

  const keep = new Uint8Array(n)
  for (let i = 0; i < END_KEEP; i++) {
    keep[i] = 1
    keep[n - 1 - i] = 1
  }

  // Iterative 4D (x, y, halfWidth) Ramer-Douglas-Peucker
  const stack: number[] = [END_KEEP - 1, n - END_KEEP]
  while (stack.length >= 2) {
    const b = stack.pop()!
    const a = stack.pop()!
    if (b - a < 2) continue
    const ax = points[a][0]
    const ay = points[a][1]
    const dx = points[b][0] - ax
    const dy = points[b][1] - ay
    const ha = hw[a]
    const hb = hw[b]
    const lenSq = dx * dx + dy * dy
    let worst = -1
    let worstDev = eps
    for (let i = a + 1; i < b; i++) {
      const px = points[i][0] - ax
      const py = points[i][1] - ay
      const t = lenSq < 1e-12 ? 0 : Math.max(0, Math.min(1, (px * dx + py * dy) / lenSq))
      let dev = Math.hypot(px - t * dx, py - t * dy)
      const wDev = Math.abs(hw[i] - (ha + (hb - ha) * t))
      if (wDev > dev) dev = wDev
      if (dev > worstDev) {
        worstDev = dev
        worst = i
      }
    }
    if (worst >= 0) {
      keep[worst] = 1
      stack.push(a, worst, worst, b)
    }
  }

  // Guard 1: restore full density around sharp >30° corners
  const cornerArc = CORNER_KEEP_ARC * scale
  const keptIdx: number[] = []
  for (let i = 0; i < n; i++) if (keep[i]) keptIdx.push(i)
  for (let k = 1; k < keptIdx.length - 1; k++) {
    const p = keptIdx[k - 1]
    const c = keptIdx[k]
    const q = keptIdx[k + 1]
    const ux = points[c][0] - points[p][0]
    const uy = points[c][1] - points[p][1]
    const vx = points[q][0] - points[c][0]
    const vy = points[q][1] - points[c][1]
    const ul = Math.hypot(ux, uy)
    const vl = Math.hypot(vx, vy)
    if (ul < 1e-9 || vl < 1e-9) continue
    if ((ux * vx + uy * vy) / (ul * vl) >= CORNER_COS) continue
    let i = c
    while (i > 0 && cum[c] - cum[i - 1] <= cornerArc) i--
    let j = c
    while (j < n - 1 && cum[j + 1] - cum[c] <= cornerArc) j++
    for (let t = i; t <= j; t++) keep[t] = 1
  }

  // Guard 2: protect calligraphic head window
  if (opts?.brush === 'fountain') {
    const headArc = HEAD_LEN * scale
    for (let i = 0; i < n && cum[i] <= headArc; i++) keep[i] = 1
  }

  // Guard 3: cap maximum chord gap
  const maxGap = MAX_GAP_ARC * scale
  let prev = 0
  for (let i = 1; i < n; i++) {
    if (keep[i]) {
      if (cum[i] - cum[prev] > maxGap) {
        for (let m = prev + 1; m < i; m++) {
          if (cum[m] - cum[prev] >= maxGap) {
            keep[m] = 1
            prev = m
          }
        }
      }
      prev = i
    }
  }

  const out: CanvasInkPoint[] = []
  for (let i = 0; i < n; i++) {
    if (!keep[i]) continue
    const pt = points[i]
    out.push(
      pt.length >= 5
        ? [round1(pt[0]), round1(pt[1]), round3(pt[2]), pt[3] ?? 0, pt[4] ?? 0]
        : [round1(pt[0]), round1(pt[1]), round3(pt[2])],
    )
  }
  return out
}

// ── Schneider Least-Squares Single Cubic Bézier Curve Fitter (xnotes `CubicFit.kt`) ──

export interface Pt2D {
  x: number
  y: number
}

function ptDist(a: Pt2D, b: Pt2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function ptDot(a: Pt2D, b: Pt2D): number {
  return a.x * b.x + a.y * b.y
}

function evalCubic(c: readonly [Pt2D, Pt2D, Pt2D, Pt2D], t: number): Pt2D {
  const mt = 1 - t
  const b0 = mt * mt * mt
  const b1 = 3 * mt * mt * t
  const b2 = 3 * mt * t * t
  const b3 = t * t * t
  return {
    x: c[0].x * b0 + c[1].x * b1 + c[2].x * b2 + c[3].x * b3,
    y: c[0].y * b0 + c[1].y * b1 + c[2].y * b2 + c[3].y * b3,
  }
}

/**
 * Fits a single cubic Bézier curve to an open freehand arc (Schneider, Graphics Gems 1990)
 * with 4 Newton-Raphson reparameterization passes. Returns `sampleCount + 1` smooth points,
 * or `null` if a single cubic cannot represent the stroke within `maxError`.
 */
export function fitSingleCubicSampled(
  rawPoints: readonly Pt2D[],
  maxError: number,
  sampleCount = 32,
): Pt2D[] | null {
  const pts: Pt2D[] = []
  for (const p of rawPoints) {
    if (pts.length === 0 || ptDist(pts[pts.length - 1], p) > 1e-6) pts.push(p)
  }
  if (pts.length < 5) return null

  // End tangents measured across a small chord near each end to resist single-pixel jitter
  const k1 = Math.min(3, pts.length - 1)
  const k2 = Math.max(0, pts.length - 1 - k1)
  const d1Len = ptDist(pts[k1], pts[0])
  const d2Len = ptDist(pts[k2], pts[pts.length - 1])
  if (d1Len < 1e-6 || d2Len < 1e-6) return null
  const tHat1: Pt2D = { x: (pts[k1].x - pts[0].x) / d1Len, y: (pts[k1].y - pts[0].y) / d1Len }
  const tHat2: Pt2D = {
    x: (pts[k2].x - pts[pts.length - 1].x) / d2Len,
    y: (pts[k2].y - pts[pts.length - 1].y) / d2Len,
  }

  const u = new Float64Array(pts.length)
  for (let i = 1; i < pts.length; i++) u[i] = u[i - 1] + ptDist(pts[i], pts[i - 1])
  const totalLen = u[pts.length - 1]
  if (totalLen <= 1e-6) return null
  for (let i = 1; i < u.length; i++) u[i] /= totalLen

  const generate = (param: Float64Array): [Pt2D, Pt2D, Pt2D, Pt2D] => {
    const p0 = pts[0]
    const p3 = pts[pts.length - 1]
    let c00 = 0
    let c01 = 0
    let c11 = 0
    let x0 = 0
    let x1 = 0
    for (let i = 0; i < pts.length; i++) {
      const ui = param[i]
      const mt = 1 - ui
      const b0 = mt * mt * mt
      const b1 = 3 * mt * mt * ui
      const b2 = 3 * mt * ui * ui
      const b3 = ui * ui * ui
      const a0 = { x: tHat1.x * b1, y: tHat1.y * b1 }
      const a1 = { x: tHat2.x * b2, y: tHat2.y * b2 }
      c00 += ptDot(a0, a0)
      c01 += ptDot(a0, a1)
      c11 += ptDot(a1, a1)
      const baseX = p0.x * (b0 + b1) + p3.x * (b2 + b3)
      const baseY = p0.y * (b0 + b1) + p3.y * (b2 + b3)
      const tmp = { x: pts[i].x - baseX, y: pts[i].y - baseY }
      x0 += ptDot(a0, tmp)
      x1 += ptDot(a1, tmp)
    }
    const det = c00 * c11 - c01 * c01
    let alphaL = 0
    let alphaR = 0
    if (Math.abs(det) > 1e-12) {
      alphaL = (x0 * c11 - x1 * c01) / det
      alphaR = (c00 * x1 - c01 * x0) / det
    }
    const segLen = ptDist(p0, p3)
    if (alphaL < 1e-6 * segLen || alphaR < 1e-6 * segLen) {
      const d = segLen / 3
      return [p0, { x: p0.x + tHat1.x * d, y: p0.y + tHat1.y * d }, { x: p3.x + tHat2.x * d, y: p3.y + tHat2.y * d }, p3]
    }
    return [
      p0,
      { x: p0.x + tHat1.x * alphaL, y: p0.y + tHat1.y * alphaL },
      { x: p3.x + tHat2.x * alphaR, y: p3.y + tHat2.y * alphaR },
      p3,
    ]
  }

  const maxDev = (bez: readonly [Pt2D, Pt2D, Pt2D, Pt2D], param: Float64Array): number => {
    let m = 0
    for (let i = 0; i < pts.length; i++) {
      const d = ptDist(evalCubic(bez, param[i]), pts[i])
      if (d > m) m = d
    }
    return m
  }

  const newtonStep = (bez: readonly [Pt2D, Pt2D, Pt2D, Pt2D], p: Pt2D, ui: number): number => {
    const qu = evalCubic(bez, ui)
    const q1 = [
      { x: (bez[1].x - bez[0].x) * 3, y: (bez[1].y - bez[0].y) * 3 },
      { x: (bez[2].x - bez[1].x) * 3, y: (bez[2].y - bez[1].y) * 3 },
      { x: (bez[3].x - bez[2].x) * 3, y: (bez[3].y - bez[2].y) * 3 },
    ]
    const q2 = [
      { x: (q1[1].x - q1[0].x) * 2, y: (q1[1].y - q1[0].y) * 2 },
      { x: (q1[2].x - q1[1].x) * 2, y: (q1[2].y - q1[1].y) * 2 },
    ]
    const mt = 1 - ui
    const d1 = {
      x: q1[0].x * mt * mt + q1[1].x * 2 * mt * ui + q1[2].x * ui * ui,
      y: q1[0].y * mt * mt + q1[1].y * 2 * mt * ui + q1[2].y * ui * ui,
    }
    const d2 = {
      x: q2[0].x * mt + q2[1].x * ui,
      y: q2[0].y * mt + q2[1].y * ui,
    }
    const diff = { x: qu.x - p.x, y: qu.y - p.y }
    const den = ptDot(d1, d1) + ptDot(diff, d2)
    if (Math.abs(den) < 1e-12) return ui
    return Math.max(0, Math.min(1, ui - ptDot(diff, d1) / den))
  }

  let bez = generate(u)
  let err = maxDev(bez, u)
  for (let iter = 0; err > maxError && iter < 4; iter++) {
    for (let i = 0; i < pts.length; i++) u[i] = newtonStep(bez, pts[i], u[i])
    bez = generate(u)
    err = maxDev(bez, u)
  }
  if (err > maxError) return null

  const sampled: Pt2D[] = []
  for (let i = 0; i <= sampleCount; i++) {
    sampled.push(evalCubic(bez, i / sampleCount))
  }
  return sampled
}

// ── Scribble-to-Erase Gesture Detector (xnotes `Scribble.kt`) ──

const SCRIBBLE_STEP_DP = 1.5
const SCRIBBLE_RETREAT_FRAC = 0.3
const SCRIBBLE_RETREAT_MIN_DP = 4.0
const SCRIBBLE_AHEAD_COS = 0.9
const SCRIBBLE_MIN_PASSES = 5
const SCRIBBLE_MIN_PASS_DP = 8.0
const SCRIBBLE_SHARP_DEG = 75.0
const SCRIBBLE_OPENING_AT = 0.3
const SCRIBBLE_SHARP_SHARE = 0.75
const SCRIBBLE_TURN_FRAC = 0.2
const SCRIBBLE_CROSSING_SHARE = 0.5
const SCRIBBLE_TOUCH_DP = 2.5

function pointToSegDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax
  const dy = by - ay
  const lenSq = dx * dx + dy * dy
  if (lenSq <= 1e-9) return Math.hypot(px - ax, py - ay)
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq))
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

function strokeTouchesPoint(stroke: Pick<CanvasInkStroke, 'points' | 'size'>, x: number, y: number, r: number): boolean {
  const effR = r + stroke.size * 0.5
  const pts = stroke.points
  if (pts.length === 0) return false
  if (pts.length === 1) return Math.hypot(x - pts[0][0], y - pts[0][1]) <= effR
  for (let i = 1; i < pts.length; i++) {
    if (pointToSegDist(x, y, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]) <= effR) return true
  }
  return false
}

/**
 * Detects whether a finished pen stroke is an intentional back-and-forth scribble-out (`>= 5` sharp passes,
 * where letters like `M` and `W` only have 4, and `>= 50%` of passes cross existing ink in their middle 60%).
 * Returns the IDs of erased target strokes, or empty array when the stroke should remain normal ink.
 */
export function detectScribbleErasedStrokeIds(
  scribblePoints: readonly CanvasInkPoint[],
  scribbleSize: number,
  candidates: readonly CanvasInkStroke[],
  dpPerWorldUnit: number,
  allowEraseAi = false,
): string[] {
  if (scribblePoints.length < 12 || candidates.length === 0) return []
  const safeDp = Math.max(0.05, dpPerWorldUnit)
  const stepWorld = SCRIBBLE_STEP_DP / safeDp

  // 1. Uniformly resample path at `stepWorld`
  const resampled: Pt2D[] = [{ x: scribblePoints[0][0], y: scribblePoints[0][1] }]
  for (let i = 1; i < scribblePoints.length; i++) {
    const targetX = scribblePoints[i][0]
    const targetY = scribblePoints[i][1]
    while (true) {
      const last = resampled[resampled.length - 1]
      const d = Math.hypot(targetX - last.x, targetY - last.y)
      if (d < stepWorld) break
      const k = stepWorld / d
      resampled.push({ x: last.x + (targetX - last.x) * k, y: last.y + (targetY - last.y) * k })
    }
  }
  if (resampled.length < 16) return []

  // 2. Partition into back-and-forth passes by tracking reversal retreat
  const turns: number[] = [0]
  let startIdx = 0
  let farIdx = 1
  const minRetreatWorld = SCRIBBLE_RETREAT_MIN_DP / safeDp

  for (let i = 2; i < resampled.length; i++) {
    const startPt = resampled[startIdx]
    const farPt = resampled[farIdx]
    const curPt = resampled[i]
    const passVecX = farPt.x - startPt.x
    const passVecY = farPt.y - startPt.y
    const passLen = Math.hypot(passVecX, passVecY)

    const curDist = Math.hypot(curPt.x - startPt.x, curPt.y - startPt.y)
    if (passLen < 1e-6) {
      if (curDist > 0) farIdx = i
      continue
    }

    const ux = passVecX / passLen
    const uy = passVecY / passLen
    const stepVecX = curPt.x - farPt.x
    const stepVecY = curPt.y - farPt.y
    const stepLen = Math.hypot(stepVecX, stepVecY)
    const cosAhead = stepLen > 1e-6 ? (ux * stepVecX + uy * stepVecY) / stepLen : 1

    if (curDist >= passLen && cosAhead >= SCRIBBLE_AHEAD_COS) {
      farIdx = i
    } else {
      const proj = (curPt.x - startPt.x) * ux + (curPt.y - startPt.y) * uy
      const retreat = passLen - proj
      if (retreat >= Math.max(minRetreatWorld, passLen * SCRIBBLE_RETREAT_FRAC)) {
        turns.push(farIdx)
        startIdx = farIdx
        farIdx = i
      }
    }
  }
  turns.push(resampled.length - 1)

  const passCount = turns.length - 1
  if (passCount < SCRIBBLE_MIN_PASSES) return []

  // Check median pass length >= MIN_PASS_DP
  const passLengthsDp: number[] = []
  for (let p = 0; p < passCount; p++) {
    const a = resampled[turns[p]]
    const b = resampled[turns[p + 1]]
    passLengthsDp.push(ptDist(a, b) * safeDp)
  }
  const sortedLens = [...passLengthsDp].sort((a, b) => a - b)
  const medianDp = sortedLens[Math.floor(sortedLens.length / 2)]
  if (medianDp < SCRIBBLE_MIN_PASS_DP) return []

  // 3. Require >= 75% sharp turns (< 75° opening angle) so cursive handwriting `m`/`w`/`l` is never mistaken!
  const turnCount = turns.length - 2
  let sharpTurns = 0
  const maxSharpRad = (SCRIBBLE_SHARP_DEG * Math.PI) / 180
  for (let t = 1; t <= turnCount; t++) {
    const prevIdx = turns[t - 1]
    const turnIdx = turns[t]
    const nextIdx = turns[t + 1]
    const shorterSpan = Math.min(turnIdx - prevIdx, nextIdx - turnIdx)
    const reach = Math.max(1, Math.round(shorterSpan * SCRIBBLE_OPENING_AT))
    const pA = resampled[Math.max(prevIdx, turnIdx - reach)]
    const pT = resampled[turnIdx]
    const pB = resampled[Math.min(nextIdx, turnIdx + reach)]
    const v1x = pA.x - pT.x
    const v1y = pA.y - pT.y
    const v2x = pB.x - pT.x
    const v2y = pB.y - pT.y
    const l1 = Math.hypot(v1x, v1y)
    const l2 = Math.hypot(v2x, v2y)
    if (l1 > 1e-6 && l2 > 1e-6) {
      const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)))
      if (Math.acos(cos) <= maxSharpRad) sharpTurns++
    }
  }
  if (sharpTurns < Math.ceil(turnCount * SCRIBBLE_SHARP_SHARE)) return []

  // 4. Require >= 50% of passes to cross candidate strokes in their middle 60% (sparing shading inside outlines)
  const touchRadius = scribbleSize * 0.5 + SCRIBBLE_TOUCH_DP / safeDp
  let scribMinX = Infinity
  let scribMinY = Infinity
  let scribMaxX = -Infinity
  let scribMaxY = -Infinity
  for (const pt of resampled) {
    if (pt.x < scribMinX) scribMinX = pt.x
    if (pt.y < scribMinY) scribMinY = pt.y
    if (pt.x > scribMaxX) scribMaxX = pt.x
    if (pt.y > scribMaxY) scribMaxY = pt.y
  }

  const eligible = candidates.filter((s) => {
    if (!allowEraseAi && (s.author === 'ai' || s.layer === 'grading')) return false
    const b = s.bbox
    if (b) {
      if (
        b.maxX + touchRadius < scribMinX ||
        b.minX - touchRadius > scribMaxX ||
        b.maxY + touchRadius < scribMinY ||
        b.minY - touchRadius > scribMaxY
      ) {
        return false
      }
    }
    return true
  })
  if (eligible.length === 0) return []

  const hitIds = new Set<string>()
  let crossingPasses = 0
  for (let p = 0; p < passCount; p++) {
    const i0 = turns[p]
    const i1 = turns[p + 1]
    const span = i1 - i0
    const midStart = i0 + Math.ceil(span * SCRIBBLE_TURN_FRAC)
    const midEnd = i1 - Math.ceil(span * SCRIBBLE_TURN_FRAC)
    let passCrossed = false
    for (let k = midStart; k <= midEnd; k++) {
      const pt = resampled[k]
      for (const cand of eligible) {
        if (strokeTouchesPoint(cand, pt.x, pt.y, touchRadius)) {
          hitIds.add(cand.id)
          passCrossed = true
        }
      }
    }
    if (passCrossed) crossingPasses++
  }

  if (crossingPasses < Math.ceil(passCount * SCRIBBLE_CROSSING_SHARE) || hitIds.size === 0) {
    return []
  }
  return [...hitIds]
}
