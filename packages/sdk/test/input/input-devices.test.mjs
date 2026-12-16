import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SteeringInput, TiltInput, ButtonInput } from '@airpad/sdk'

test('motion options reject invalid ranges and inactive inputs are neutral', () => {
  assert.throws(() => new SteeringInput({ maxAngle: 0 }), RangeError)
  const wheel = new SteeringInput()
  const tilt = new TiltInput()
  assert.equal(wheel.read(), 0)
  assert.deepEqual(tilt.read(), { x: 0, y: 0 })
  assert.equal(wheel.calibrated, false)
  wheel.destroy()
  tilt.destroy()
})
test('button clears pressed state on pointer cancellation and stop', () => {
  class Element extends EventTarget {
    setPointerCapture() {}
  }
  const element = new Element()
  const button = new ButtonInput({ element })
  button.start()
  const send = (type, id) => {
    const e = new Event(type)
    Object.defineProperty(e, 'pointerId', { value: id })
    element.dispatchEvent(e)
  }
  send('pointerdown', 1)
  send('pointerdown', 2)
  assert.equal(button.read(), 1)
  send('pointercancel', 1)
  assert.equal(button.read(), 1)
  send('pointerup', 2)
  assert.equal(button.read(), 0)
  send('pointerdown', 3)
  button.stop()
  assert.equal(button.read(), 0)
})

test('injected gravity source calibrates and steering returns to neutral on stop', async () => {
  let push
  const source = {
    start(fn) {
      push = fn
    },
    stop() {},
    async requestPermission() {
      return true
    }
  }
  const wheel = new SteeringInput({ source, smoothing: 0, deadZone: 0 })
  wheel.start()
  const calibrated = wheel.calibrate()
  setTimeout(() => push({ x: 0, y: 9.8, z: 0 }), 10)
  assert.equal(await calibrated, true)
  push({ x: -4.9, y: 8.49, z: 0 })
  assert.ok(wheel.read() > 0.8)
  assert.ok(wheel.angle > 29 && wheel.angle < 31)
  wheel.stop()
  assert.equal(wheel.read(), 0)
})

test('reset during pending permission prevents stale calibration', async () => {
  let allow
  const source = {
    start() {},
    stop() {},
    requestPermission() {
      return new Promise((resolve) => {
        allow = resolve
      })
    }
  }
  const wheel = new SteeringInput({ source })
  wheel.start()
  const pending = wheel.calibrate()
  wheel.reset()
  allow(true)
  assert.equal(await pending, false)
  assert.equal(wheel.calibrated, false)
  wheel.destroy()
})

test('landscape steering is positive clockwise on both sides and rejects invalid options', async () => {
  for (const bad of [{ maxAngle: Infinity }, { deadZone: NaN }, { smoothing: 1 }, { smoothing: NaN }])
    assert.throws(() => new SteeringInput(bad), RangeError)
  for (const sign of [-1, 1]) {
    let push
    const wheel = new SteeringInput({
      source: {
        start(fn) {
          push = fn
        },
        stop() {}
      },
      smoothing: 0
    })
    wheel.start()
    const pending = wheel.calibrate()
    setTimeout(() => push({ x: sign * 9.8, y: 0, z: 0 }), 5)
    assert.ok(await pending)
    push({ x: sign * 8.49, y: sign * 4.9, z: 0 })
    assert.ok(wheel.read() > 0.8)
    push({ x: sign * 8.49, y: -sign * 4.9, z: 0 })
    assert.ok(wheel.read() < -0.8)
    wheel.destroy()
  }
})
test('tilt corrects gravity convention and screen angle', async (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'screen')
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'screen', previous)
    else delete globalThis.screen
  })
  for (const angle of [0, 90, 270]) {
    Object.defineProperty(globalThis, 'screen', {
      value: { orientation: { angle } },
      configurable: true
    })
    for (const sign of [-1, 1]) {
      let push
      const tilt = new TiltInput({
        source: {
          start(fn) {
            push = fn
          },
          stop() {}
        },
        smoothing: 0
      })
      tilt.start()
      const pending = tilt.calibrate()
      setTimeout(() => push({ x: 0, y: 0, z: sign * 9.81 }), 5)
      assert.ok(await pending)
      const theta = (angle * Math.PI) / 180
      push({
        x: -sign * 3 * (Math.cos(theta) - Math.sin(theta)),
        y: sign * 3 * (Math.sin(theta) + Math.cos(theta)),
        z: sign * 8.9
      })
      const { x, y } = tilt.read()
      assert.ok(x > 0.4 && y > 0.4, JSON.stringify({ angle, sign, x, y }))
      tilt.destroy()
    }
  }
})
test('controller validates provider names, ownership and frequency, PointerInput exposes neutral defaults', async () => {
  const { Controller, PointerInput } = await import('@airpad/sdk')
  const c = new Controller({ endpoint: 'https://test.example' })
  assert.throws(() => c.setInputRate(61), RangeError)
  const pointer = new PointerInput({ mode: 'B', profile: 'balanced' })
  assert.deepEqual(pointer.read(), { x: 0.5, y: 0.5, frame: 0, active: false })
  assert.throws(() => c.addInput('__proto__', pointer), RangeError)
  assert.throws(() => c.addInput('constructor', pointer), RangeError)
  const off = c.addInput('cursor', pointer)
  assert.throws(() => c.addInput('second', pointer), TypeError)
  off()
  assert.equal(c.removeInput('cursor'), false)
})

test('steering only attaches the browser motion listener after tapped permission and stops it on removal', async (t) => {
  const prior = globalThis.window,
    secure = globalThis.isSecureContext
  const win = new EventTarget()
  let asked = 0,
    attached = 0
  win.DeviceMotionEvent = {
    requestPermission() {
      asked++
      return Promise.resolve(asked === 1 ? 'denied' : 'granted')
    }
  }
  const add = win.addEventListener.bind(win),
    off = win.removeEventListener.bind(win)
  win.addEventListener = (...args) => {
    if (args[0] === 'devicemotion') attached++
    add(...args)
  }
  win.removeEventListener = (...args) => {
    if (args[0] === 'devicemotion') attached--
    off(...args)
  }
  globalThis.window = win
  globalThis.isSecureContext = true
  t.after(() => {
    globalThis.window = prior
    globalThis.isSecureContext = secure
  })
  const wheel = new SteeringInput()
  wheel.start()
  assert.equal(asked, 0)
  assert.equal(await wheel.calibrate(), false)
  assert.equal(attached, 0)
  const ready = wheel.calibrate()
  assert.equal(asked, 2)
  setTimeout(
    () =>
      win.dispatchEvent(
        Object.assign(new Event('devicemotion'), {
          accelerationIncludingGravity: { x: 9.8, y: 0, z: 0 }
        })
      ),
    8
  )
  assert.equal(await ready, true)
  assert.equal(attached, 1)
  wheel.destroy()
  assert.equal(attached, 0)
})
