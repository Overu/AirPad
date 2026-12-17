import { buttons, neutral, type Button, type GamepadState } from '@airpad/gamepad'

export type PadReport = GamepadState & { id: string }
export type Output = (pads: PadReport[]) => Promise<void>
const xboxBits: Record<Button, number> = {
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
  south: 4096,
  east: 8192,
  west: 16384,
  north: 32768
}
const keys = Object.keys(buttons) as Button[]
export function xboxReport(id: string, state: GamepadState): PadReport {
  let bits = 0
  for (const key of keys) if (state.buttons & buttons[key]) bits |= xboxBits[key]
  return { id, ...state, buttons: bits }
}

/** Only explicitly enabled devices can reach the native adapter. One IPC write at a time. */
type Sample = { state: GamepadState; at: number }
export class VirtualGamepads {
  private devices = new Map<string, { latest: Sample; pending: Sample[] }>()
  private writing = false
  private pending = false
  constructor(
    private output: Output,
    private failed: (error: unknown) => void
  ) {}
  enabled(id: string) {
    return this.devices.has(id)
  }
  enable(id: string) {
    if (this.enabled(id)) return
    if (!id || this.devices.size >= 4) throw new RangeError('Invalid device or no free Xbox slots')
    this.devices.set(id, { latest: { state: neutral, at: performance.now() }, pending: [] })
    this.flush()
  }
  update(id: string, state: GamepadState | undefined) {
    const device = this.devices.get(id)
    if (!device) return
    const before = device.latest.state
    const next = { state: state ?? neutral, at: performance.now() }
    // Keep short presses across slow IPC, coalesce analog motion, never replay after input loss.
    if (!state) device.pending.length = 0
    else if (
      this.writing &&
      (state.buttons !== before.buttons || !!state.lt !== !!before.lt || !!state.rt !== !!before.rt)
    ) {
      if (device.pending.length >= 8) device.pending.length = 0
      device.pending.push(next)
    }
    device.latest = next
    this.flush()
  }
  disable(id: string) {
    if (this.devices.delete(id)) this.flush()
  }
  clear() {
    this.devices.clear()
    this.flush()
  }
  private flush() {
    if (this.writing) {
      this.pending = true
      return
    }
    this.writing = true
    void this.write()
  }
  private async write() {
    try {
      do {
        this.pending = false
        const now = performance.now()
        const pads = Array.from(this.devices, ([id, device]) => {
          while (device.pending.length && now - device.pending[0].at > 80) device.pending.shift()
          const next = device.pending.shift() ?? device.latest
          if (next !== device.latest) this.pending = true
          return xboxReport(id, now - next.at > 200 ? neutral : next.state)
        })
        await this.output(pads)
      } while (this.pending)
    } catch (error) {
      this.devices.clear()
      this.pending = false
      this.failed(error)
    } finally {
      this.writing = false
    }
  }
}
