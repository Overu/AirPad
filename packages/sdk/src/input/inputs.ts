import type { InputProvider } from './providers.js'
export type GravitySample = { x: number; y: number; z: number }
export interface GravitySource {
  start(listener: (value: GravitySample) => void): void
  stop(): void
  requestPermission?(): Promise<boolean>
}
export type MotionOptions = {
  source?: GravitySource
  maxAngle?: number
  deadZone?: number
  sensitivity?: number
  smoothing?: number
  invert?: boolean
  autoCenter?: boolean
}
type Vector = { x: number; y: number; z: number }
const clamp = (n: number) => Math.max(-1, Math.min(1, n))
const wrap = (n: number) => ((n + 540) % 360) - 180
abstract class GravityInput<T> implements InputProvider<T> {
  protected sample?: Vector
  protected baseline?: Vector
  protected time = 0
  protected running = false
  protected destroyed = false
  private serial = 0
  private busy = false
  protected options: Required<Omit<MotionOptions, 'source'>>
  private source?: GravitySource
  constructor(options: MotionOptions = {}) {
    this.source = options.source
    this.options = {
      maxAngle: options.maxAngle ?? 35,
      deadZone: options.deadZone ?? 2,
      sensitivity: options.sensitivity ?? 1,
      smoothing: options.smoothing ?? 0.15,
      invert: options.invert ?? false,
      autoCenter: options.autoCenter ?? false
    }
    if (
      ![this.options.maxAngle, this.options.deadZone, this.options.smoothing].every(Number.isFinite) ||
      !(this.options.maxAngle > 0) ||
      this.options.maxAngle > 180 ||
      this.options.deadZone < 0 ||
      this.options.deadZone >= this.options.maxAngle ||
      !Number.isFinite(this.options.sensitivity) ||
      this.options.sensitivity < 0 ||
      this.options.smoothing < 0 ||
      this.options.smoothing >= 1
    )
      throw new RangeError('Invalid motion options')
  }
  get calibrated() {
    return !!this.baseline && this.running && performance.now() - this.time < 1000
  }
  start() {
    if (this.destroyed || this.running) return
    this.running = true
    if (this.source) this.source.start(this.receive)
    globalThis.document?.addEventListener('visibilitychange', this.visibility)
  }
  protected abstract usable(value: GravitySample): boolean
  protected updated = false
  private receive = (a: GravitySample) => {
    if (!this.running || !a || ![a.x, a.y, a.z].every(Number.isFinite) || Math.hypot(a.x, a.y, a.z) < 1)
      return
    if (!this.usable(a)) return
    this.updated = true
    this.sample = { ...a }
    this.time = performance.now()
  }
  private motion = (e: DeviceMotionEvent) => {
    const a = e.accelerationIncludingGravity
    if (!a || ![a.x, a.y, a.z].every((n) => typeof n === 'number' && Number.isFinite(n))) return
    this.receive({ x: a.x!, y: a.y!, z: a.z! })
  }
  private visibility = () => {
    if (document.hidden) this.reset()
  }
  async calibrate(): Promise<boolean> {
    if (
      this.busy ||
      this.destroyed ||
      !this.running ||
      (!this.source && (!globalThis.isSecureContext || !globalThis.window?.DeviceMotionEvent))
    )
      return false
    this.busy = true
    this.baseline = undefined
    this.clear()
    const serial = ++this.serial
    try {
      const motion = globalThis.window?.DeviceMotionEvent as typeof DeviceMotionEvent & {
        requestPermission?: () => Promise<string>
      }
      const permission = this.source
        ? (this.source.requestPermission?.().then((ok) => (ok ? 'granted' : 'denied')) ??
          Promise.resolve('granted'))
        : motion.requestPermission
          ? motion.requestPermission()
          : Promise.resolve('granted')
      if ((await permission) !== 'granted' || serial !== this.serial) return false
      if (!this.source) window.addEventListener('devicemotion', this.motion)
      const start = performance.now()
      while (
        serial === this.serial &&
        this.running &&
        performance.now() - start < 1500 &&
        (!this.sample || this.time < start)
      )
        await new Promise((r) => setTimeout(r, 30))
      if (
        serial !== this.serial ||
        !this.running ||
        !this.sample ||
        this.time < start ||
        globalThis.document?.hidden
      )
        return false
      this.updated = true
      this.baseline = { ...this.sample }
      this.clear()
      return true
    } finally {
      this.busy = false
    }
  }
  protected normalized(angle: number) {
    const { deadZone, maxAngle, sensitivity, invert } = this.options
    return clamp(
      ((Math.sign(angle) * Math.max(0, Math.abs(angle) - deadZone)) / (maxAngle - deadZone)) *
        sensitivity *
        (invert ? -1 : 1)
    )
  }
  protected abstract clear(): void
  abstract read(): T
  reset() {
    this.serial++
    this.baseline = undefined
    this.sample = undefined
    this.time = 0
    this.clear()
  }
  stop() {
    if (!this.running) return
    this.running = false
    this.reset()
    this.source?.stop()
    globalThis.window?.removeEventListener('devicemotion', this.motion)
    globalThis.document?.removeEventListener('visibilitychange', this.visibility)
  }
  destroy() {
    this.stop()
    this.destroyed = true
  }
}
export class SteeringInput extends GravityInput<number> {
  protected usable(v: GravitySample) {
    return Math.hypot(v.x, v.y) > 2
  }
  private value = 0
  private degrees = 0
  private centerOffset = 0
  get angle() {
    return this.calibrated ? this.degrees : 0
  }
  protected clear() {
    this.value = 0
    this.degrees = 0
    this.centerOffset = 0
  }
  read() {
    if (!this.calibrated || !this.sample || !this.baseline) {
      this.clear()
      return 0
    }
    if (!this.updated) return this.value
    this.updated = false
    // A clockwise rotation of the handset rotates projected gravity in the opposite direction.
    const angle = (v: Vector) => (Math.atan2(v.x, v.y) * 180) / Math.PI
    const raw = wrap(angle(this.baseline) - angle(this.sample))
    this.degrees = wrap(raw - this.centerOffset)
    if (this.options.autoCenter && Math.abs(this.degrees) <= Math.max(this.options.deadZone * 2, 4))
      this.centerOffset += this.degrees * 0.002
    const target = this.normalized(this.degrees)
    this.value += (target - this.value) * (1 - this.options.smoothing)
    return this.value
  }
}
export class TiltInput extends GravityInput<{ x: number; y: number }> {
  protected usable(v: GravitySample) {
    return Math.abs(v.z) > 2
  }
  private value = { x: 0, y: 0 }
  protected clear() {
    this.value = { x: 0, y: 0 }
  }
  read() {
    if (!this.calibrated || !this.sample || !this.baseline) {
      this.clear()
      return { ...this.value }
    }
    if (!this.updated) return { ...this.value }
    this.updated = false
    const angles = (v: Vector) => ({
      x: (Math.atan2(v.x, Math.hypot(v.y, v.z)) * 180) / Math.PI,
      y: (Math.atan2(v.y, Math.hypot(v.x, v.z)) * 180) / Math.PI
    })
    const a = angles(this.sample),
      b = angles(this.baseline)
    const theta =
      ((globalThis.screen?.orientation?.angle ?? (globalThis.window as any)?.orientation ?? 0) *
        Math.PI) /
      180
    const dx = wrap(a.x - b.x),
      dy = wrap(a.y - b.y)
    // Determine the device's gravity sign at face-up calibration. Canvas +y points down.
    const sign = -Math.sign(this.baseline.z)
    const x = sign * (dx * Math.cos(theta) - dy * Math.sin(theta)),
      y = -sign * (dx * Math.sin(theta) + dy * Math.cos(theta))
    this.value.x += (this.normalized(x) - this.value.x) * (1 - this.options.smoothing)
    this.value.y += (this.normalized(y) - this.value.y) * (1 - this.options.smoothing)
    return { ...this.value }
  }
}
export class ButtonInput implements InputProvider<number> {
  private element?: HTMLElement
  private pointers = new Set<number>()
  private running = false
  constructor(private options: { element: string | HTMLElement }) {}
  private down = (e: PointerEvent) => {
    this.pointers.add(e.pointerId)
    try {
      this.element?.setPointerCapture(e.pointerId)
    } catch {}
  }
  private up = (e: PointerEvent) => {
    this.pointers.delete(e.pointerId)
  }
  private clear = () => {
    this.pointers.clear()
  }
  start() {
    if (this.running) return
    const element =
      typeof this.options.element === 'string'
        ? document.querySelector<HTMLElement>(this.options.element)
        : this.options.element
    if (!element) throw new Error('Button element not found')
    this.element = element
    this.running = true
    element.addEventListener('pointerdown', this.down)
    element.addEventListener('pointerup', this.up)
    element.addEventListener('pointercancel', this.up)
    element.addEventListener('lostpointercapture', this.up)
    globalThis.window?.addEventListener('pointerup', this.up)
    globalThis.window?.addEventListener('pointercancel', this.up)
    globalThis.window?.addEventListener('blur', this.clear)
    globalThis.document?.addEventListener('visibilitychange', this.clear)
  }
  read() {
    return this.running && this.pointers.size ? 1 : 0
  }
  reset() {
    this.clear()
  }
  stop() {
    this.running = false
    this.clear()
    const e = this.element
    e?.removeEventListener('pointerdown', this.down)
    e?.removeEventListener('pointerup', this.up)
    e?.removeEventListener('pointercancel', this.up)
    e?.removeEventListener('lostpointercapture', this.up)
    globalThis.window?.removeEventListener('pointerup', this.up)
    globalThis.window?.removeEventListener('pointercancel', this.up)
    globalThis.window?.removeEventListener('blur', this.clear)
    globalThis.document?.removeEventListener('visibilitychange', this.clear)
    this.element = undefined
  }
  destroy() {
    this.stop()
  }
}
