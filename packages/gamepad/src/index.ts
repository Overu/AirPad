import type { InputFrame, InputProvider } from '@airpad/sdk'

// Physical positions follow the W3C standard layout. Bits 6/7 are reserved for the analog triggers.
export const buttons = Object.freeze({
  south: 1 << 0,
  east: 1 << 1,
  west: 1 << 2,
  north: 1 << 3,
  leftShoulder: 1 << 4,
  rightShoulder: 1 << 5,
  select: 1 << 8,
  start: 1 << 9,
  leftStick: 1 << 10,
  rightStick: 1 << 11,
  up: 1 << 12,
  down: 1 << 13,
  left: 1 << 14,
  right: 1 << 15
})
export type Button = keyof typeof buttons
export type GamepadState = Readonly<{
  buttons: number
  lx: number
  ly: number
  rx: number
  ry: number
  lt: number
  rt: number
}>
export const neutral: GamepadState = Object.freeze({
  buttons: 0,
  lx: 0,
  ly: 0,
  rx: 0,
  ry: 0,
  lt: 0,
  rt: 0
})
const mask = Object.values(buttons).reduce((a, b) => a | b, 0)
const inRange = (v: unknown, min: number): v is number => typeof v === 'number' && v >= min && v <= 1

/** Untrusted input must describe a complete pad. Never carry forward missing fields. */
export function readGamepad(frame: InputFrame): GamepadState | undefined {
  const value = frame.gamepad
  if (!value || typeof value !== 'object') return
  const { buttons: bits, lx, ly, rx, ry, lt, rt } = value
  if (
    typeof bits !== 'number' ||
    !Number.isInteger(bits) ||
    bits < 0 ||
    bits > mask ||
    bits & ~mask ||
    !inRange(lx, -1) ||
    !inRange(ly, -1) ||
    !inRange(rx, -1) ||
    !inRange(ry, -1) ||
    !inRange(lt, 0) ||
    !inRange(rt, 0)
  )
    return
  return { buttons: bits, lx, ly, rx, ry, lt, rt }
}

type Side = 'left' | 'right'
export class GamepadInput implements InputProvider<GamepadState> {
  private current = { ...neutral }
  private pressed = 0
  private taps = { lt: 0, rt: 0 }
  private active = false
  private destroyed = false
  start() {
    if (this.destroyed) throw new Error('Gamepad has been destroyed')
    this.active = true
  }
  reset() {
    this.current = { ...neutral }
    this.pressed = 0
    this.taps = { lt: 0, rt: 0 }
  }
  stop() {
    this.active = false
    this.reset()
  }
  destroy() {
    this.stop()
    this.destroyed = true
  }
  setButton(key: Button, down: boolean) {
    if (!this.active) return
    if (!Object.hasOwn(buttons, key) || typeof down !== 'boolean') throw new TypeError('Invalid button')
    const bit = buttons[key]
    if (down) {
      if (!(this.current.buttons & bit)) this.pressed |= bit
      this.current.buttons |= bit
    } else this.current.buttons &= ~bit
  }
  setStick(side: Side, x: number, y: number) {
    if (!this.active) return
    if (!inRange(x, -1) || !inRange(y, -1)) throw new RangeError('Invalid stick position')
    if (side === 'left') Object.assign(this.current, { lx: x, ly: y })
    else if (side === 'right') Object.assign(this.current, { rx: x, ry: y })
    else throw new TypeError('Invalid stick')
  }
  setTrigger(side: Side, value: number) {
    if (!this.active) return
    if (!inRange(value, 0)) throw new RangeError('Invalid trigger pressure')
    if (side !== 'left' && side !== 'right') throw new TypeError('Invalid trigger')
    const key = side === 'left' ? 'lt' : 'rt'
    if (this.current[key] === 0 && value > 0) this.taps[key] = value
    this.current[key] = value
  }
  read(): GamepadState {
    // A tap entirely between two samples still appears in the next report.
    const state = {
      ...this.current,
      buttons: this.current.buttons | this.pressed,
      lt: this.current.lt || this.taps.lt,
      rt: this.current.rt || this.taps.rt
    }
    this.taps.lt = this.taps.rt = 0
    this.pressed = 0
    return state
  }
}
