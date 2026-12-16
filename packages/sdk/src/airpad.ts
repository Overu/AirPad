import { WebRTCTransport } from './transport/webrtc.mjs'
import { ServerlessSignaling } from './signaling/serverless.js'
import { pairing, showPairing } from './session/pairing.js'
import { Session } from './session/session.js'
import type {
  Pairing,
  PointerState,
  Role,
  SignalingProvider,
  State,
  TransportProvider
} from './contracts.js'

declare const __AIRPAD_STUN__: string
const defaults = __AIRPAD_STUN__ ? [{ urls: __AIRPAD_STUN__ }] : []

export interface AirPadOptions {
  role?: Role
  endpoint?: string
  controllerUrl?: string
  pairingUI?: boolean
  signaling?: SignalingProvider
  transport?: TransportProvider
  iceServers?: RTCIceServer[]
  state?: () => State
}
type Events = {
  pairing: Pairing
  connected: { transport: string }
  disconnected: Error
  state: State
  move: PointerState
  error: Error
}
type Attempt = {
  abort: AbortController
  timer?: ReturnType<typeof setTimeout>
  hide?: () => void
  offClose?: () => void
  session?: Session
  released?: boolean
}

export class AirPad {
  private readonly role: Role
  private readonly signaling: SignalingProvider
  private readonly transport: TransportProvider
  private readonly listeners = new EventTarget()
  private attempt?: Attempt
  private state: () => State

  constructor(private options: AirPadOptions = {}) {
    this.role = options.role ?? 'screen'
    this.signaling = options.signaling ?? new ServerlessSignaling({ endpoint: options.endpoint })
    this.transport =
      options.transport ?? new WebRTCTransport({ iceServers: options.iceServers ?? defaults })
    this.state =
      options.state ??
      (this.role === 'screen'
        ? () => ({ aspect: globalThis.innerWidth / globalThis.innerHeight || 16 / 9 })
        : () => ({ active: false, mode: 'A', profile: 'fast', x: 0.5, y: 0.5, n: 0, reset: 0 }))
  }
  on<K extends keyof Events>(name: K, listener: (value: Events[K]) => void) {
    const handler = (event: Event) => listener((event as CustomEvent).detail)
    this.listeners.addEventListener(name, handler)
    return () => this.listeners.removeEventListener(name, handler)
  }
  private emit<K extends keyof Events>(name: K, detail: Events[K]) {
    this.listeners.dispatchEvent(new CustomEvent(name, { detail }))
  }
  get connected() {
    return !!this.attempt?.session
  }
  get route() {
    return this.transport.name
  }
  get sent() {
    return this.attempt?.session?.sent ?? 0
  }
  get rtt() {
    return this.attempt?.session?.rtt ?? null
  }
  get history() {
    return this.attempt?.session?.history.slice() ?? []
  }
  send() {
    return this.attempt?.session?.send() ?? false
  }

  async connect(input?: { code: string; invite?: string }) {
    if (this.attempt) throw new Error('Disconnect before reconnecting')
    if (this.role === 'phone' && !input?.code) throw new Error('Missing pairing code')
    const attempt: Attempt = { abort: new AbortController() }
    this.attempt = attempt
    const signal = attempt.abort.signal
    const cancelled = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
    try {
      const room = await Promise.race([
        cancelled,
        this.role === 'screen'
          ? this.signaling.createRoom()
          : this.signaling.joinRoom(input!.code, input!.invite)
      ])
      signal.throwIfAborted()
      const ttl = room.ttlMs ?? (room.expiresAt ? room.expiresAt - Date.now() : 120000)
      attempt.timer = setTimeout(
        () => attempt.abort.abort(new Error('Pairing expired')),
        Math.max(0, ttl)
      )
      if (this.role === 'screen') {
        const base =
          this.options.endpoint ??
          (this.signaling instanceof ServerlessSignaling ? this.signaling.endpoint : '')
        const info = pairing(room, this.options.controllerUrl ?? base.replace(/\/+$/, '') + '/phone/')
        if (this.options.pairingUI !== false && typeof document !== 'undefined')
          attempt.hide = showPairing(info, () => this.disconnect())
        this.emit('pairing', info)
        signal.throwIfAborted()
      }
      attempt.offClose = this.transport.onClose((reason) => this.end(attempt, reason))
      await Promise.race([
        cancelled,
        this.transport.connect(this.signaling, { role: this.role, signal })
      ])
      signal.throwIfAborted()
      clearTimeout(attempt.timer)
      attempt.hide?.()
      attempt.hide = undefined
      // Only the owner deletes the room. Wait for evidence that the other end is open.
      if (this.role === 'phone') this.release(attempt)
      let lastN = -1
      attempt.session = new Session(
        this.transport,
        this.role,
        this.state,
        (value) => {
          this.release(attempt)
          this.emit('state', value)
          if ('active' in value && value.active && value.n !== lastN) {
            lastN = value.n
            this.emit('move', value)
          }
        },
        (error) => this.end(attempt, error)
      )
      attempt.session.start()
      this.emit('connected', { transport: this.route })
    } catch (error) {
      const reason = signal.aborted ? signal.reason : error
      if (this.attempt === attempt) {
        this.end(attempt, reason)
        this.emit('error', reason)
      }
      throw reason
    }
  }
  private release(a: Attempt) {
    if (a.released) return
    a.released = true
    void this.signaling.close().catch(() => {
      /* abandoned rooms have a TTL */
    })
  }
  private end(a: Attempt, reason: Error) {
    if (this.attempt !== a) return
    this.attempt = undefined
    clearTimeout(a.timer)
    a.hide?.()
    a.offClose?.()
    a.session?.stop()
    a.abort.abort(reason)
    this.transport.disconnect()
    this.release(a)
    if (a.session) this.emit('disconnected', reason)
  }
  disconnect() {
    if (this.attempt) this.end(this.attempt, new Error('Disconnected'))
  }
}
