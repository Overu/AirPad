const clamp = (v, min, max) => Math.max(min, Math.min(max, v))
const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0)
const norm = (a) => Math.hypot(...a)
const unit = (a) => a.map((x) => x / norm(a))
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
// W3C deviceorientation uses intrinsic Z-X'-Y'' rotations.
function rotate(a, b, g, v) {
  a *= Math.PI / 180
  b *= Math.PI / 180
  g *= Math.PI / 180
  const [x, y, z] = v,
    cg = Math.cos(g),
    sg = Math.sin(g),
    cb = Math.cos(b),
    sb = Math.sin(b),
    ca = Math.cos(a),
    sa = Math.sin(a)
  const x1 = cg * x + sg * z,
    z1 = -sg * x + cg * z
  const y2 = cb * y - sb * z1,
    z2 = sb * y + cb * z1
  return [ca * x1 - sa * y2, sa * x1 + ca * y2, z2]
}
export class PointerMotion {
  constructor(aspect = 16 / 9) {
    this.aspect = aspect
    this.mode = 'A'
    this.angles = null
    this.origin = null
    this.pos = [0, 0, 0]
    this.vel = [0, 0, 0]
    this.lastMotion = null
    this.still = 0
  }
  orientation(e, nowMs) {
    if (!e || ![e.alpha, e.beta, e.gamma, nowMs].every(Number.isFinite)) return false
    this.angles = [e.alpha, e.beta, e.gamma]
    this.orientationTime = nowMs
    return true
  }
  calibrate(mode, nowMs) {
    if (
      !['A', 'B'].includes(mode) ||
      !this.angles ||
      !Number.isFinite(nowMs) ||
      nowMs - this.orientationTime > 1500
    )
      return false
    const forward = rotate(...this.angles, [0, 1, 0])
    const horizontal = [forward[0], forward[1], 0]
    if (norm(horizontal) < 0.15) return false
    const normal = unit(horizontal),
      up = [0, 0, 1],
      right = unit(cross(normal, up))
    this.origin = { forward, normal, up, right }
    this.mode = mode
    this.pos = [0, 0, 0]
    this.vel = [0, 0, 0]
    this.lastMotion = null
    this.still = 0
    return true
  }
  motion(e, nowMs) {
    if (this.mode !== 'B' || !this.origin || !this.angles || !Number.isFinite(nowMs)) return
    const prev = this.lastMotion
    this.lastMotion = nowMs
    if (prev === null || nowMs <= prev || nowMs - prev > 200) {
      this.vel = [0, 0, 0]
      this.still = 0
      return
    }
    const a = e?.acceleration
    if (!a || ![a.x, a.y, a.z].every(Number.isFinite) || nowMs - this.orientationTime > 200) {
      this.vel = [0, 0, 0]
      return
    }
    const dt = Math.min((nowMs - prev) / 1000, 0.05),
      world = rotate(...this.angles, [a.x, a.y, a.z])
    const rate = e.rotationRate,
      angular =
        rate && [rate.alpha, rate.beta, rate.gamma].every(Number.isFinite)
          ? Math.hypot(rate.alpha, rate.beta, rate.gamma)
          : Infinity
    if (norm(world) < 0.18 && angular < 5) this.still += dt
    else this.still = 0
    if (this.still > 0.15) {
      this.vel = [0, 0, 0]
      return
    }
    for (let i = 0; i < 3; i++) {
      const acc = Math.abs(world[i]) < 0.12 ? 0 : clamp(world[i], -3, 3)
      this.vel[i] = clamp((this.vel[i] + acc * dt) * Math.exp(-1.4 * dt), -0.8, 0.8)
      this.pos[i] = clamp(this.pos[i] + this.vel[i] * dt, -0.5, 0.5)
    }
  }
  read(nowMs) {
    if (!this.origin || !this.angles || !Number.isFinite(nowMs) || nowMs - this.orientationTime > 1500)
      return null
    const { forward, normal, up, right } = this.origin,
      dir = rotate(...this.angles, [0, 1, 0])
    // Initial aimed-at point is two metres along the initial ray. The screen is vertical.
    const center = forward.map((x) => x * 2),
      pos = this.mode === 'B' ? this.pos : [0, 0, 0]
    const den = dot(dir, normal)
    if (den <= 0.05) return null
    const t =
      dot(
        center.map((x, i) => x - pos[i]),
        normal
      ) / den
    if (t <= 0) return null
    const offset = dir.map((x, i) => pos[i] + t * x - center[i])
    const aspect = Number.isFinite(this.aspect) && this.aspect > 0 ? this.aspect : 16 / 9
    return {
      x: clamp(0.5 + dot(offset, right) / 1.2, 0, 1),
      y: clamp(0.5 - dot(offset, up) / (1.2 / aspect), 0, 1),
      dx: dot(pos, right),
      dy: dot(pos, up)
    }
  }
}
