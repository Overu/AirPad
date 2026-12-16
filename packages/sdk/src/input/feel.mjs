// Adaptive position smoothing and bounded short-horizon prediction.
export class PointerFeel {
  constructor() {
    this.reset()
  }
  reset() {
    this.state = null
  }
  update(x, y, nowMs, profile, aspect) {
    const bound = (v) => Math.max(0, Math.min(1, v))
    if (![x, y, nowMs].every(Number.isFinite)) {
      this.reset()
      return { x: 0.5, y: 0.5, lead: 0 }
    }
    x = bound(x)
    y = bound(y)
    if (!['fast', 'balanced', 'predict'].includes(profile)) profile = 'fast'
    const ratio = Number.isFinite(aspect) && aspect > 0 ? aspect : 1
    const s = this.state
    if (!s || s.profile !== profile || nowMs < s.time || nowMs - s.time > 150) {
      this.state = { x, y, rawX: x, rawY: y, time: nowMs, vx: 0, vy: 0, profile }
      return { x, y, lead: 0 }
    }
    if (nowMs === s.time) return { x: bound(s.x), y: bound(s.y), lead: 0 }
    const dt = (nowMs - s.time) / 1000
    const rawVx = (x - s.rawX) / dt,
      rawVy = (y - s.rawY) / dt
    if (profile === 'fast') {
      Object.assign(s, { x, y, rawX: x, rawY: y, time: nowMs, vx: rawVx, vy: rawVy })
      return { x, y, lead: 0 }
    }
    const alpha = (cutoff) => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt))
    const rawSpeed = Math.hypot(rawVx * ratio, rawVy)
    const sameDirection = rawVx * s.vx * ratio * ratio + rawVy * s.vy > 0
    // Drop stale velocity immediately, including after a reversal.
    const da = sameDirection ? alpha(10) : 1
    const vx = s.vx + da * (rawVx - s.vx),
      vy = s.vy + da * (rawVy - s.vy)
    const speed = Math.hypot(vx * ratio, vy)
    // At 60 Hz a typical sweep should be within about a frame of the
    // incoming sample. Increase the cutoff quickly when a sweep starts.
    const a = alpha(3.8 + 24 * Math.max(speed, rawSpeed * 0.7))
    const filteredX = s.x + a * (x - s.x),
      filteredY = s.y + a * (y - s.y)
    // Disable extrapolation immediately on stopping or changing direction.
    const horizon = profile === 'predict' ? 18 : 6
    const lead =
      sameDirection && rawSpeed > 0.05
        ? Math.min(horizon, (horizon * rawSpeed) / speed, 25 / Math.max(Math.abs(vx), Math.abs(vy)))
        : 0
    const predict = (v) => (v * lead) / 1000
    Object.assign(s, { x: filteredX, y: filteredY, rawX: x, rawY: y, time: nowMs, vx, vy })
    return { x: bound(filteredX + predict(vx)), y: bound(filteredY + predict(vy)), lead }
  }
}
