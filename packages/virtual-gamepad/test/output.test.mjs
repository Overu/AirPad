import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { buttons, neutral } from '@airpad/gamepad'
import { xboxReport, VirtualGamepads } from '@airpad/virtual-gamepad'

test('physical button positions map to the complete XInput digital mask', () => {
  const mapping = {
    up: 1,
    down: 2,
    left: 4,
    right: 8,
    start: 16,
    select: 32,
    leftStick: 64,
    rightStick: 128,
    leftShoulder: 256,
    rightShoulder: 512,
    south: 0x1000,
    east: 0x2000,
    west: 0x4000,
    north: 0x8000
  }
  for (const [key, bit] of Object.entries(mapping)) {
    const frame = { ...neutral, buttons: buttons[key], lx: -1, ry: 0.25, lt: 0.5 }
    assert.deepEqual(xboxReport('p', frame), { ...frame, id: 'p', buttons: bit })
  }
})
test('explicit per-device enable, four slots, neutral on timeout, detach and emergency stop', async () => {
  const reports = []
  const pads = new VirtualGamepads(async (snapshot) => reports.push(snapshot), assert.fail)
  pads.update('a', { ...neutral, lt: 1 })
  assert.equal(reports.length, 0)
  for (const id of ['a', 'b', 'c', 'd']) pads.enable(id)
  assert.throws(() => pads.enable('e'))
  pads.update('b', { ...neutral, lt: 1 })
  await setImmediate()
  assert.deepEqual(
    reports.at(-1).map((p) => p.lt),
    [0, 1, 0, 0]
  )
  pads.update('b', undefined)
  assert.equal(reports.at(-1)[1].lt, 0)
  pads.disable('b')
  await setImmediate()
  assert.deepEqual(
    reports.at(-1).map((p) => p.id),
    ['a', 'c', 'd']
  )
  pads.clear()
  pads.update('b', { ...neutral, rt: 1 })
  assert.deepEqual(reports.at(-1), [])
})
test('a slow native write preserves a short press and release in order', async () => {
  const wait = Promise.withResolvers()
  const reports = []
  const pads = new VirtualGamepads(async (snapshot) => {
    reports.push(snapshot)
    await wait.promise
  }, assert.fail)
  pads.enable('p')
  pads.update('p', { ...neutral, buttons: buttons.east, lt: 1 })
  pads.update('p', neutral)
  assert.equal(reports.length, 1)
  wait.resolve()
  await setImmediate()
  assert.deepEqual(
    reports.map(([p]) => [p.buttons, p.lt]),
    [
      [0, 0],
      [0x2000, 1],
      [0, 0]
    ]
  )
})
test('stale or disabled samples are never replayed after a slow write', async (t) => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const wait = Promise.withResolvers()
  const reports = []
  const pads = new VirtualGamepads(async (snapshot) => {
    reports.push(snapshot)
    await wait.promise
  }, assert.fail)
  pads.enable('p')
  pads.enable('q')
  pads.update('p', { ...neutral, buttons: buttons.east, lt: 1 })
  pads.update('q', { ...neutral, buttons: buttons.up, rt: 1 })
  pads.disable('p')
  now = 400
  wait.resolve()
  await setImmediate()
  assert.deepEqual(reports.at(-1), [{ id: 'q', ...neutral }])
})
test('output failures disarm all devices and allow an explicit retry', async () => {
  const failures = []
  const pads = new VirtualGamepads(
    async () => {
      throw Error('driver missing')
    },
    (error) => failures.push(error.message)
  )
  pads.enable('a')
  pads.enable('b')
  await setImmediate()
  assert.deepEqual(failures, ['driver missing'])
  assert.equal(pads.enabled('a'), false)
  assert.equal(pads.enabled('b'), false)
  pads.update('a', neutral)
  pads.enable('a')
  await setImmediate()
  assert.equal(failures.length, 2)
})
