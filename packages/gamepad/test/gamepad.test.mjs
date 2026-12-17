import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buttons, GamepadInput, neutral, readGamepad } from '@airpad/gamepad'

test('sticks, simultaneous buttons and analog triggers produce independent snapshots', () => {
  const pad = new GamepadInput()
  pad.start()
  pad.setStick('left', -1, 0.2)
  pad.setStick('right', 0.5, -1)
  pad.setTrigger('left', 0.3)
  pad.setTrigger('right', 1)
  pad.setButton('south', true)
  pad.setButton('up', true)
  const before = pad.read()
  pad.setButton('south', false)
  assert.deepEqual(readGamepad({ gamepad: before }), {
    buttons: buttons.south | buttons.up,
    lx: -1,
    ly: 0.2,
    rx: 0.5,
    ry: -1,
    lt: 0.3,
    rt: 1
  })
  assert.equal(pad.read().buttons, buttons.up)
  pad.stop()
  pad.setButton('east', true)
  pad.start()
  assert.deepEqual(pad.read(), neutral)
  pad.destroy()
  assert.throws(() => pad.start())
})

test('between-sample taps last a single report and reset drops pending taps', () => {
  const pad = new GamepadInput()
  pad.start()
  const tap = () => {
    pad.setButton('north', true)
    pad.setButton('north', false)
    pad.setTrigger('right', 0.6)
    pad.setTrigger('right', 0)
  }
  tap()
  assert.deepEqual(pad.read(), { ...neutral, buttons: buttons.north, rt: 0.6 })
  assert.deepEqual(pad.read(), neutral)
  tap()
  pad.reset()
  assert.deepEqual(pad.read(), neutral)
})

test('missing fields, reserved bits, invalid analog values and large bit masks cannot reach output', () => {
  for (const value of [
    undefined,
    false,
    {},
    1,
    { buttons: 0 },
    { ...neutral, rt: -1 },
    { ...neutral, lt: Infinity },
    { ...neutral, rx: NaN },
    { ...neutral, ry: 1.1 },
    { ...neutral, lx: true },
    ...[1.5, 0x40, 0x80, -1, 2 ** 32].map((buttons) => ({ ...neutral, buttons }))
  ]) {
    assert.equal(readGamepad({ gamepad: value }), undefined)
  }
  const pad = new GamepadInput()
  pad.start()
  assert.throws(() => pad.setButton('jump', true))
  assert.throws(() => pad.setTrigger('right', 2))
  assert.throws(() => pad.setStick('left', 0, NaN))
})
