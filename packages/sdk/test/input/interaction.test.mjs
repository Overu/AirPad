import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SensorTracker } from '@airpad/sdk'

test('sensor modes and profiles remain independent and dispose removes listeners', async () => {
  const oldWindow = globalThis.window,
    oldDocument = globalThis.document
  const callbacks = new Map()
  globalThis.document = {
    hidden: false,
    addEventListener: (key, fn) => callbacks.set(key, fn),
    removeEventListener: (key) => callbacks.delete(key)
  }
  globalThis.window = {
    addEventListener: (key, fn) => callbacks.set(key, fn),
    removeEventListener: (key) => callbacks.delete(key)
  }
  let sends = 0
  const tracker = new SensorTracker({ send: () => sends++, sent: () => sends, status: () => {} })
  try {
    for (const mode of ['A', 'B'])
      for (const profile of ['fast', 'balanced', 'predict']) {
        tracker.setMode(mode)
        tracker.setProfile(profile)
        assert.equal(tracker.state.mode, mode)
        assert.equal(tracker.state.profile, profile)
      }
    tracker.setAspect(1.5)
    tracker.pause()
    assert.equal(tracker.state.active, false)
    assert(sends > 0)
  } finally {
    tracker.dispose()
    globalThis.window = oldWindow
    globalThis.document = oldDocument
  }
  assert.equal(callbacks.size, 0)
})

test('six sensor combinations calibrate, update, stop, and reset independently', async (t) => {
  const original = {
    window: globalThis.window,
    document: globalThis.document,
    secure: globalThis.isSecureContext,
    performance: globalThis.performance,
    timeout: globalThis.setTimeout,
    navigator: globalThis.navigator
  }
  let now = 100,
    angle = 0,
    accel = 0,
    sends = 0
  const handlers = new Map()
  globalThis.document = {
    hidden: false,
    addEventListener: (k, v) => handlers.set(k, v),
    removeEventListener: (k) => handlers.delete(k)
  }
  globalThis.window = {
    DeviceOrientationEvent: { requestPermission: async () => 'granted' },
    DeviceMotionEvent: { requestPermission: async () => 'granted' },
    addEventListener: (k, v) => handlers.set(k, v),
    removeEventListener: (k) => handlers.delete(k)
  }
  Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true })
  globalThis.isSecureContext = true
  globalThis.performance = { now: () => now }
  globalThis.setTimeout = (fn, delay) => {
    now += delay
    handlers.get('deviceorientation')?.({ alpha: angle, beta: 0, gamma: 0 })
    handlers.get('devicemotion')?.({
      acceleration: { x: accel, y: 0, z: 0 },
      rotationRate: { alpha: 0, beta: 0, gamma: 0 }
    })
    queueMicrotask(fn)
    return 1
  }
  const tracker = new SensorTracker({ send: () => sends++, sent: () => sends, status: () => {} })
  t.after(() => {
    tracker.dispose()
    globalThis.window = original.window
    globalThis.document = original.document
    globalThis.isSecureContext = original.secure
    globalThis.performance = original.performance
    globalThis.setTimeout = original.timeout
    Object.defineProperty(globalThis, 'navigator', { value: original.navigator, configurable: true })
  })
  for (const mode of ['A', 'B']) {
    tracker.setMode(mode)
    angle = 0
    assert.equal(await tracker.calibrate(), true)
    assert.equal(tracker.state.x, 0.5)
    for (const profile of ['fast', 'balanced', 'predict']) {
      tracker.setProfile(profile)
      angle -= 2
      now += 20
      handlers.get('deviceorientation')({ alpha: angle, beta: 0, gamma: 0 })
      assert.equal(tracker.state.mode, mode)
      assert.equal(tracker.state.profile, profile)
      assert(tracker.state.x > 0.5)
    }
    assert.equal(await tracker.calibrate(), true)
    assert.equal(tracker.state.x, 0.5)
  }
  tracker.pause()
  assert.equal(tracker.state.active, false)
})

test('late wake lock is released when disposed during request', async (t) => {
  const original = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator
  }
  let resolve,
    releases = 0
  globalThis.window = { removeEventListener() {} }
  globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {} }
  Object.defineProperty(globalThis, 'navigator', {
    value: { wakeLock: { request: () => new Promise((r) => (resolve = r)) } },
    configurable: true
  })
  const tracker = new SensorTracker({ send() {}, sent: () => 0, status() {} })
  t.after(() => {
    tracker.dispose()
    globalThis.window = original.window
    globalThis.document = original.document
    Object.defineProperty(globalThis, 'navigator', { value: original.navigator, configurable: true })
  })
  const pending = tracker.wake()
  tracker.dispose()
  resolve({
    release: async () => {
      releases++
    }
  })
  await pending
  assert.equal(releases, 1)
})
