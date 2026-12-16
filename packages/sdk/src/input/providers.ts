import type { InputState, PointerState } from '../contracts.js'
import { SensorTracker } from './sensors.js'

export type InputValue = number | boolean | InputState
export type InputFrame = Readonly<Record<string, InputValue>>
export type InputEvent = Readonly<{
  roomId: string
  controllerId: string
  state: InputFrame
  reason: 'sample' | 'timeout' | 'disconnect'
}>
export interface InputProvider<T = InputValue> {
  start(): void | Promise<void>
  stop(): void
  reset(): void
  destroy(): void
  read(): T
  calibrate?(): Promise<boolean | void>
}
export type PointerOptions = {
  mode?: PointerState['mode']
  profile?: PointerState['profile']
  aspect?: number
  status?: (message: { title: string; hint: string }) => void
}

// The legacy pointer API and explicit input plugins share one tracking implementation.
export class PointerInput implements InputProvider<InputState> {
  private tracker?: SensorTracker
  private destroyed = false
  private options: PointerOptions
  constructor(options: PointerOptions = {}) {
    this.options = { ...options }
  }
  /** @internal */
  startWith(send: () => void, sent: () => number) {
    if (this.destroyed || this.tracker) return
    const tracker = (this.tracker = new SensorTracker({
      send,
      sent,
      status: (msg) => this.options.status?.(msg)
    }))
    if (this.options.aspect) tracker.setAspect(this.options.aspect)
    tracker.setMode(this.options.mode ?? 'A')
    tracker.setProfile(this.options.profile ?? 'fast')
  }
  start() {
    this.startWith(
      () => {},
      () => 0
    )
  }
  get state(): PointerState {
    return (
      this.tracker?.state ?? {
        active: false,
        x: 0.5,
        y: 0.5,
        n: 0,
        reset: 0,
        mode: this.options.mode ?? 'A',
        profile: this.options.profile ?? 'fast'
      }
    )
  }
  setMode(mode: PointerState['mode']) {
    this.options.mode = mode
    this.tracker?.setMode(mode)
  }
  setProfile(profile: PointerState['profile']) {
    this.options.profile = profile
    this.tracker?.setProfile(profile)
  }
  setAspect(aspect: number) {
    this.options.aspect = aspect
    this.tracker?.setAspect(aspect)
  }
  calibrate() {
    return this.tracker?.calibrate() ?? Promise.resolve(false)
  }
  read() {
    const { active, x, y, n } = this.state
    return { active, x: active ? x : 0.5, y: active ? y : 0.5, frame: n }
  }
  reset() {
    this.tracker?.pause()
  }
  stop() {
    this.tracker?.dispose()
    this.tracker = undefined
  }
  destroy() {
    this.stop()
    this.destroyed = true
  }
}

const keyOK = (k: string) =>
  /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/.test(k) && !Object.hasOwn(Object.prototype, k)
const scalar = (v: unknown) => typeof v === 'boolean' || Number.isFinite(v)
function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && [null, Object.prototype].includes(Object.getPrototypeOf(v))
}
// Rebuild plain JSON to avoid retaining plugin-owned objects or invoking toJSON on the wire.
export function snapshot(v: unknown): InputFrame | undefined {
  if (!record(v)) return
  const frame: Record<string, InputValue> = {}
  let fields = 0
  const channels = Object.keys(v)
  if (channels.length > 16) return
  for (const k of channels) {
    if (!keyOK(k)) return
    const value = v[k]
    if (scalar(value)) {
      frame[k] = value as number | boolean
      fields++
    } else {
      if (!record(value)) return
      const obj: Record<string, number | boolean> = {}
      const keys = Object.keys(value)
      if (!keys.length || keys.length > 16) return
      for (const field of keys) {
        const item = value[field]
        if (!keyOK(field) || !scalar(item)) return
        obj[field] = item as number | boolean
        fields++
      }
      frame[k] = Object.freeze(obj)
    }
    if (fields > 32) return
  }
  return Object.freeze(frame)
}

type Slot = {
  provider: InputProvider
  active: boolean
  pending?: Promise<void>
  ready: boolean
  removed?: boolean
  version: number
}

// A provider is owned by its registration until disposal. Removed providers are terminal,
// even while an earlier async start() is still resolving.
const owned = new WeakSet<InputProvider>()
export class InputHub {
  private slots = new Map<string, Slot>()
  private running = false
  private timer?: ReturnType<typeof setTimeout>
  private due = 0
  private aspect?: number
  constructor(
    private hz: number,
    private publish: (state: InputFrame) => void,
    private error: (cause: unknown) => void
  ) {
    this.frequency(hz)
  }
  frequency(hz: number) {
    if (!Number.isInteger(hz) || hz < 1 || hz > 60) throw new RangeError('inputHz must be 1–60')
    this.hz = hz
    if (this.running) this.schedule(true)
  }
  add(key: string, provider: InputProvider) {
    if (!keyOK(key) || this.slots.has(key) || this.slots.size >= 16)
      throw new RangeError('Invalid or duplicate input name, or too many inputs')
    if (
      !provider ||
      !['start', 'stop', 'reset', 'read', 'destroy'].every(
        (k) => typeof provider[k as keyof InputProvider] === 'function'
      ) ||
      owned.has(provider)
    )
      throw new TypeError('Expected a unique input provider')
    owned.add(provider)
    const slot: Slot = { provider, ready: false, active: false, version: 0 }
    this.slots.set(key, slot)
    if (this.aspect && provider instanceof PointerInput) provider.setAspect(this.aspect)
    if (this.running) {
      this.enable(slot)
      this.schedule(true)
    }
    return () => {
      if (this.slots.get(key) === slot) this.remove(key)
    }
  }
  setAspect(aspect: number) {
    this.aspect = aspect
    for (const { provider } of this.slots.values())
      if (provider instanceof PointerInput) provider.setAspect(aspect)
  }
  private invoke(fn: () => void) {
    try {
      fn()
    } catch (e) {
      this.error(e)
    }
  }
  private enable(slot: Slot) {
    if (slot.active || slot.pending || slot.removed || !this.running) return
    const token = ++slot.version
    slot.active = true
    const failed = (error: unknown) => {
      if (token !== slot.version) return
      this.disable(slot)
      this.error(error)
    }
    try {
      const task = slot.provider.start()
      if (!task) {
        slot.ready = token === slot.version
        return
      }
      const settle = (ok: boolean, error?: unknown) => {
        slot.pending = undefined
        if (token !== slot.version) {
          // A late start may have installed resources after the first stop.
          this.invoke(() => slot.provider.stop())
          if (slot.removed) this.invoke(() => slot.provider.destroy())
          else this.enable(slot)
        } else if (ok) slot.ready = true
        else failed(error)
      }
      slot.pending = Promise.resolve(task).then(
        () => settle(true),
        (err) => settle(false, err)
      )
    } catch (e) {
      failed(e)
    }
  }
  private disable(slot: Slot) {
    if (!slot.active) return
    slot.active = slot.ready = false
    slot.version++
    this.invoke(() => slot.provider.reset())
    this.invoke(() => slot.provider.stop())
  }
  remove(key: string) {
    const slot = this.slots.get(key)
    if (!slot) return false
    this.slots.delete(key)
    slot.removed = true
    this.disable(slot)
    if (!slot.pending) this.invoke(() => slot.provider.destroy())
    if (this.running) {
      if (!this.slots.size) {
        clearTimeout(this.timer)
        this.publish({})
      } else this.schedule(true)
    }
    return true
  }
  private schedule(immediate = false) {
    clearTimeout(this.timer)
    if (!this.running || !this.slots.size || globalThis.document?.hidden) return
    const now = performance.now()
    this.due = immediate ? now : Math.max(now, this.due + 1000 / this.hz)
    this.timer = setTimeout(this.tick, Math.ceil(this.due - now))
  }
  private tick = () => {
    if (!this.running || globalThis.document?.hidden) return
    const values: Record<string, InputValue> = {}
    try {
      for (const [key, slot] of this.slots) {
        if (!slot.ready) continue
        const value = slot.provider.read()
        if (slot.ready) values[key] = value
      }
      const state = snapshot(values)
      if (!state) throw new TypeError('Invalid input sample')
      if (this.running) this.publish(state)
    } catch (error) {
      if (this.running) this.publish({})
      this.error(error)
    }
    this.schedule()
  }
  private visibility = () => {
    if (globalThis.document?.hidden) {
      clearTimeout(this.timer)
      for (const { provider } of this.slots.values()) this.invoke(() => provider.reset())
      if (this.slots.size) this.publish({})
    } else this.schedule(true)
  }
  start() {
    this.running = true
    globalThis.document?.addEventListener('visibilitychange', this.visibility)
    for (const slot of this.slots.values()) this.enable(slot)
    this.schedule(true)
  }
  stop() {
    this.running = false
    clearTimeout(this.timer)
    globalThis.document?.removeEventListener('visibilitychange', this.visibility)
    for (const slot of this.slots.values()) this.disable(slot)
  }
}
