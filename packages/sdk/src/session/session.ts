import { snapshot, type InputFrame } from '../input/providers.js'
import type { InputState, State, Role, TransportProvider } from '../contracts.js'

const encoder = new TextEncoder(),
  decoder = new TextDecoder()
function isPeerState(role: Role, value: any): value is State {
  if (!value || typeof value !== 'object') return false
  if (role === 'phone') return Number.isFinite(value.aspect) && value.aspect > 0
  return (
    typeof value.active === 'boolean' &&
    ['A', 'B'].includes(value.mode) &&
    ['fast', 'balanced', 'predict'].includes(value.profile) &&
    [value.x, value.y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1) &&
    Number.isSafeInteger(value.n) &&
    Number.isSafeInteger(value.reset)
  )
}

function validInput(value: unknown): value is InputState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const keys = Object.keys(value)
  return (
    keys.length <= 16 &&
    keys.every((key) => {
      const v = (value as InputState)[key]
      return /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/.test(key) && (typeof v === 'boolean' || Number.isFinite(v))
    })
  )
}

// A single latest-state stream, independent of the signaling and transport protocols.
export class Session {
  private serial = 0
  // Translate request deadlines into the recipient's monotonic clock. The shortest
  // observed return path is conservative, without comparing device wall clocks.
  private peerOffset = -Infinity
  peerTime() {
    if (Number.isFinite(this.peerOffset)) return performance.now() + this.peerOffset
  }
  private input?: InputState
  private lastInput: InputState = {}
  setInputState(value: InputState) {
    const snapshot = { ...value }
    if (!validInput(value) || !validInput(snapshot)) throw new TypeError('Invalid input state')
    this.input = snapshot
    return this.send()
  }
  private received = 0
  private lastN = -1
  private lastSeen = performance.now()
  private pending = new Map<number, number>()
  private echo?: number
  private timer?: ReturnType<typeof setInterval>
  private unsubscribe?: () => void
  readonly history: number[] = []
  sent = 0
  rtt: number | null = null
  constructor(
    private transport: TransportProvider,
    private role: Role,
    private state: () => State,
    private receive: (state: State) => void,
    private failed: (error: Error) => void,
    private message?: (data: unknown) => void,
    private inputChanged?: (value: InputState) => void,
    private sample?: (value: InputFrame, age: number) => void
  ) {}

  start() {
    this.unsubscribe = this.transport.onMessage((bytes) => this.ingest(bytes))
    this.timer = setInterval(() => {
      const now = performance.now()
      if (now - this.lastSeen > 7000) return this.failed(new Error('Peer timed out'))
      for (const [id, at] of this.pending) if (now - at > 3500) this.pending.delete(id)
      const ping = this.serial + 1
      this.pending.set(ping, now)
      this.send(ping)
    }, 450)
    this.send()
  }
  stop() {
    clearInterval(this.timer)
    this.unsubscribe?.()
    this.pending.clear()
  }
  send(ping?: number, controls?: InputFrame) {
    const state = this.state()
    const data = encoder.encode(
      JSON.stringify({
        seq: ++this.serial,
        state,
        ping,
        echo: this.echo,
        input: this.input,
        controls,
        [this.role === 'screen' ? 'screenTime' : 'phoneTime']: performance.now()
      })
    )
    if (!this.transport.send(data)) return false
    if ('active' in state && state.active && state.n !== this.lastN) {
      this.sent++
      this.lastN = state.n
    }
    return true
  }
  // Messages use the same low-latency, best-effort transport as pointer frames.
  sendMessage(message: unknown) {
    const data = encoder.encode(JSON.stringify({ message }))
    if (data.byteLength > 4096) throw new RangeError('Message exceeds 4096 bytes')
    return this.transport.send(data)
  }
  get p95() {
    if (this.history.length < 5) return null
    return [...this.history].sort((a, b) => a - b)[Math.ceil(this.history.length * 0.95) - 1]
  }
  private ingest(bytes: Uint8Array) {
    if (bytes.byteLength > 4096) return
    let packet
    try {
      packet = JSON.parse(decoder.decode(bytes))
    } catch {
      return
    }
    if (packet && Object.hasOwn(packet, 'message')) {
      this.message?.(packet.message)
      return
    }
    if (
      !Number.isSafeInteger(packet?.seq) ||
      packet.seq <= this.received ||
      !isPeerState(this.role, packet.state)
    )
      return
    this.received = packet.seq
    this.lastSeen = performance.now()
    const peerTime = this.role === 'phone' ? packet.screenTime : packet.phoneTime
    if (Number.isFinite(peerTime) && peerTime >= 0)
      this.peerOffset = Math.max(this.peerOffset, peerTime - this.lastSeen)
    const at = this.pending.get(packet.echo)
    if (at != null) {
      this.pending.delete(packet.echo)
      this.rtt = this.lastSeen - at
      this.history.push(this.rtt)
      if (this.history.length > 40) this.history.shift()
    }
    if (Number.isSafeInteger(packet.ping) && packet.ping !== this.echo) {
      this.echo = packet.ping
      this.send()
    }
    this.receive(packet.state)
    // Heartbeats never replay sampled controls or extend their expiry.
    if (
      this.role === 'screen' &&
      this.sample &&
      packet.controls !== undefined &&
      Number.isFinite(peerTime) &&
      peerTime >= 0
    ) {
      const frame = snapshot(packet.controls)
      if (frame) this.sample(frame, this.lastSeen + this.peerOffset - peerTime)
    }
    if (this.role === 'screen' && this.inputChanged && validInput(packet.input)) {
      const next: InputState = packet.input
      const prev = this.lastInput
      const keys = Object.keys(next)
      if (keys.length !== Object.keys(prev).length || keys.some((k) => next[k] !== prev[k])) {
        this.lastInput = Object.freeze(next)
        this.inputChanged(this.lastInput)
      }
    }
  }
}
