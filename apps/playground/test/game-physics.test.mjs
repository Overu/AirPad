import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createRaceState,
  stepRace,
  raceDistance,
  createTiltState,
  stepTilt
} from '../src/host/games.mjs'

test('car accelerates and turns, then stops when input is unavailable', () => {
  const car = createRaceState()
  const start = car.x
  for (let i = 0; i < 50; i++) stepRace(car, { steering: 0, throttle: 1, brake: 0 }, 0.05)
  assert.ok(car.x < start && car.speed > 0)
  const angle = car.angle
  stepRace(car, { steering: 1, throttle: 1, brake: 0 }, 0.05)
  assert.ok(car.angle > angle)
  stepRace(car, {}, 0.05)
  assert.equal(car.speed, 0)
})
test('off-road slows a car, while steering remains available', () => {
  const car = createRaceState()
  Object.assign(car, { x: 500, y: 310, speed: 180 })
  assert.equal(raceDistance(car.x, car.y), 0)
  const angle = car.angle
  stepRace(car, { steering: 1, throttle: 1, brake: 0 }, 0.05)
  assert.ok(car.speed <= 80 && car.angle > angle)
})
test('lap requires both checkpoints before crossing the line', () => {
  const car = createRaceState()
  Object.assign(car, { x: 501, y: 490, speed: 100, angle: Math.PI })
  stepRace(car, { steering: 0, throttle: 1, brake: 0 }, 0.05)
  assert.equal(car.laps, 0)
  Object.assign(car, { x: 280, y: 200 })
  stepRace(car, { steering: 0, throttle: 0, brake: 0 }, 0)
  Object.assign(car, { x: 720, y: 200 })
  stepRace(car, { steering: 0, throttle: 0, brake: 0 }, 0)
  Object.assign(car, { x: 501, y: 490, speed: 100 })
  stepRace(car, { steering: 0, throttle: 1, brake: 0 }, 0.05)
  assert.equal(car.laps, 1)
})
test('ball responds to tilt, stops on disconnect and scores at goal', () => {
  const ball = createTiltState()
  stepTilt(ball, { x: 1, y: 0 }, 0.05)
  assert.ok(ball.x > 120)
  stepTilt(ball, {}, 0.05)
  assert.equal(ball.vx, 0)
  Object.assign(ball, { x: 875, y: 500 })
  stepTilt(ball, { x: 0, y: 0 }, 0.05)
  assert.equal(ball.score, 1)
  assert.equal(ball.x, 120)
})
