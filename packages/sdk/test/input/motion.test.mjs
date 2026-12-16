import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PointerMotion } from '../../src/input/motion.mjs'
const pose = (alpha = 0, beta = 0, gamma = 0) => ({ alpha, beta, gamma })
test('calibration requires a recent nonvertical pose', () => {
  const p = new PointerMotion()
  assert.equal(p.calibrate('A', 0), false)
  assert.equal(p.orientation(pose(), 0), true)
  assert.equal(p.calibrate('A', 0), true)
  assert.deepEqual(p.read(0), { x: 0.5, y: 0.5, dx: 0, dy: 0 })
  assert.equal(p.read(2000), null)
})
test('physical heading and elevation move the point correctly', () => {
  const p = new PointerMotion()
  p.orientation(pose(), 0)
  p.calibrate('A', 0)
  p.orientation(pose(-5), 10)
  assert(p.read(10).x > 0.5)
  p.orientation(pose(0, 5), 20)
  assert(p.read(20).y < 0.5)
})
test('sideways roll does not change aiming axis and screen aspect updates', () => {
  const p = new PointerMotion()
  p.orientation(pose(0, 0, 90), 0)
  assert(p.calibrate('A', 0))
  p.orientation(pose(0, 5, 90), 10)
  const y = p.read(10).y
  p.aspect = 1
  assert(Math.abs(p.read(10).y - 0.5) < Math.abs(y - 0.5))
})
test('B displacement is bounded and calibration clears it', () => {
  const p = new PointerMotion()
  p.orientation(pose(), 0)
  p.calibrate('B', 0)
  for (let i = 0; i < 100; i++) {
    p.orientation(pose(), i * 20)
    p.motion(
      { acceleration: { x: 2, y: 0, z: 0 }, rotationRate: { alpha: 10, beta: 0, gamma: 0 } },
      i * 20
    )
  }
  assert(p.read(1980).dx > 0)
  assert(p.read(1980).dx <= 0.5)
  p.calibrate('B', 1980)
  assert.equal(p.read(1980).dx, 0)
})
test('missing linear acceleration does not invent displacement', () => {
  const p = new PointerMotion()
  p.orientation(pose(), 0)
  p.calibrate('B', 0)
  p.motion({ accelerationIncludingGravity: { x: 0, y: 0, z: 9.8 } }, 0)
  p.motion({ acceleration: null }, 20)
  assert.equal(p.read(20).dx, 0)
})
test('crossing compass zero, turning right with the phone on edge', () => {
  const p = new PointerMotion()
  p.orientation(pose(2, 0, 89), 10)
  p.calibrate('A', 10)
  p.orientation(pose(358, 0, 89), 20)
  const { x, y } = p.read(20)
  assert(Math.abs(x - 0.61654) < 0.001)
  assert.equal(y, 0.5)
})
test('same translation moves B only, then stops at rest', () => {
  for (const mode of ['A', 'B']) {
    const p = new PointerMotion()
    p.orientation(pose(), 0)
    p.calibrate(mode, 0)
    for (let i = 0; i <= 60; i++) {
      p.orientation(pose(), i * 20)
      p.motion(
        {
          acceleration: { x: i < 11 ? 2 : i < 21 ? -2 : 0, y: 0, z: 0 },
          rotationRate: { alpha: 0, beta: 0, gamma: 0 }
        },
        i * 20
      )
      if (i === 40) p.stopped = p.read(800).x
    }
    const result = p.read(1200)
    assert.equal(result.x, p.stopped)
    if (mode === 'A') assert.equal(result.x, 0.5)
    else assert(result.x > 0.51)
  }
})
