import { PointerMotion } from './motion.mjs'
import { PointerFeel } from './feel.mjs'
import type { PointerState } from '../contracts.js'

type Callbacks = {
  send: () => void
  sent: () => number
  status: (message: { title: string; hint: string }) => void
}
type Mode = 'A' | 'B'
type Profile = 'fast' | 'balanced' | 'predict'
export class SensorTracker {
  private motion = new PointerMotion()
  private feel = new PointerFeel()
  private sample: PointerState = {
    active: false,
    mode: 'A',
    profile: 'fast',
    x: 0.5,
    y: 0.5,
    n: 0,
    reset: 0
  }
  private permission = false
  private busy = false
  private disposed = false
  private generation = 0
  private accel = -Infinity
  private events = 0
  private prevSent = 0
  private measuredAt = performance.now()
  private lock?: WakeLockSentinel
  private timer: ReturnType<typeof setInterval>
  constructor(private callbacks: Callbacks) {
    globalThis.document?.addEventListener('visibilitychange', this.visibility)
    this.timer = setInterval(this.watchdog, 250)
  }
  get state(): PointerState {
    return { ...this.sample }
  }
  setAspect(aspect: number) {
    if (Number.isFinite(aspect) && aspect > 0) this.motion.aspect = aspect
  }
  setMode(mode: Mode) {
    if (this.sample.mode === mode) return
    this.pause()
    this.sample.mode = mode
    this.callbacks.send()
  }
  setProfile(profile: Profile) {
    if (this.sample.profile === profile) return
    this.sample.profile = profile
    this.feel.reset()
    if (this.sample.active) this.publish(performance.now())
    else this.callbacks.send()
  }
  private say(title: string, hint: string) {
    this.callbacks.status({ title, hint })
  }
  private orientation = (event: DeviceOrientationEvent) => {
    const now = performance.now()
    if (this.motion.orientation(event, now)) {
      this.events++
      this.publish(now)
    }
  }
  private movement = (event: DeviceMotionEvent) => {
    const a = event.acceleration
    if (a && [a.x, a.y, a.z].every(Number.isFinite)) this.accel = performance.now()
    this.motion.motion(event, performance.now())
  }
  private publish(now: number) {
    if (!this.sample.active) return
    const position = this.motion.read(now)
    if (!position || (this.sample.mode === 'B' && now - this.accel > 1500)) {
      this.pause()
      this.say('追踪已暂停', '请对准屏幕中心重新校准')
      return
    }
    const value = this.feel.update(position.x, position.y, now, this.sample.profile, this.motion.aspect)
    Object.assign(this.sample, {
      x: +value.x.toFixed(5),
      y: +value.y.toFixed(5),
      lead: value.lead,
      n: this.sample.n + 1
    })
    this.callbacks.send()
  }
  private visibility = () => {
    if (document.hidden) {
      this.pause()
      this.say('已暂停', '回到屏幕中心，轻点红色按钮重新校准')
    } else if (this.permission) void this.wake()
  }
  private async wake() {
    try {
      if (
        !globalThis.navigator?.wakeLock ||
        globalThis.document?.hidden ||
        this.disposed ||
        (this.lock && !this.lock.released)
      )
        return
      const lock = await globalThis.navigator.wakeLock.request('screen')
      if (this.disposed || globalThis.document?.hidden) await lock.release()
      else if (this.lock && !this.lock.released) await lock.release()
      else this.lock = lock
    } catch {}
  }
  private watchdog = () => {
    const now = performance.now(),
      dt = now - this.measuredAt
    if (this.sample.active && now - this.motion.orientationTime > 1500) {
      this.pause()
      this.say('追踪已暂停', '没有收到方向数据，请重新校准')
    }
    if (dt < 1000) return
    this.sample.hz = this.permission ? Math.round((this.events * 1000) / dt) : null
    this.sample.tx = this.sample.active
      ? Math.round(((this.callbacks.sent() - this.prevSent) * 1000) / dt)
      : null
    this.events = 0
    this.prevSent = this.callbacks.sent()
    this.measuredAt = now
  }
  pause() {
    this.generation++
    this.sample.active = false
    this.feel.reset()
    this.callbacks.send()
  }
  async calibrate(): Promise<boolean> {
    if (this.busy || this.disposed) return false
    this.pause()
    const generation = this.generation
    this.busy = true
    try {
      if (!globalThis.isSecureContext || !window.DeviceOrientationEvent) {
        this.say('无法使用方向传感器', '请在 Safari 中打开安全连接')
        return false
      }
      if (!this.permission) {
        this.say('请允许访问运动与方向', '授权后保持手机顶部对准屏幕中心')
        const enable = (type: any) =>
          !type
            ? Promise.resolve('absent')
            : typeof type.requestPermission === 'function'
              ? type.requestPermission()
              : Promise.resolve('granted')
        const [orientation] = await Promise.all([
          enable(window.DeviceOrientationEvent),
          enable(window.DeviceMotionEvent).catch(() => 'denied')
        ])
        if (generation !== this.generation || this.disposed) return false
        if (orientation !== 'granted') {
          this.say('未获得方向权限', '请在 Safari 的网站设置中允许访问运动与方向')
          return false
        }
        window.addEventListener('deviceorientation', this.orientation)
        window.addEventListener('devicemotion', this.movement)
        this.permission = true
      }
      void this.wake()
      this.say('保持稳定…', '手机顶部朝向屏幕中心，充电口朝向自己')
      const start = performance.now(),
        wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
      await wait(480)
      while (
        generation === this.generation &&
        performance.now() - start < 3200 &&
        (!(this.motion.orientationTime >= start) ||
          (this.sample.mode === 'B' && performance.now() - this.accel > 550))
      )
        await wait(50)
      if (generation !== this.generation || this.disposed || document.hidden) return false
      if (
        !(this.motion.orientationTime >= start) ||
        (this.sample.mode === 'B' && performance.now() - this.accel > 600) ||
        !this.motion.calibrate(this.sample.mode, performance.now())
      ) {
        this.say('无法校准', '请保持手机稳定并检查运动权限')
        return false
      }
      this.feel.reset()
      Object.assign(this.sample, {
        x: 0.5,
        y: 0.5,
        lead: 0,
        reset: this.sample.reset + 1,
        n: this.sample.n + 1,
        active: true,
        hz: null,
        tx: null
      })
      this.measuredAt = performance.now()
      this.events = 0
      this.prevSent = this.callbacks.sent()
      this.callbacks.send()
      this.say(
        '轻点重新居中',
        this.sample.mode === 'A'
          ? '左右转动手机，或抬高、压低手机顶部'
          : '保持朝向，尝试向左或向右短距离平移'
      )
      return true
    } catch {
      this.say('传感器启动失败', '请用 iPhone 的 Safari 打开并允许访问运动与方向')
      return false
    } finally {
      this.busy = false
    }
  }
  dispose() {
    if (this.disposed) return
    this.pause()
    this.disposed = true
    clearInterval(this.timer)
    globalThis.document?.removeEventListener('visibilitychange', this.visibility)
    globalThis.window?.removeEventListener('deviceorientation', this.orientation)
    globalThis.window?.removeEventListener('devicemotion', this.movement)
    void this.lock?.release()
  }
}
