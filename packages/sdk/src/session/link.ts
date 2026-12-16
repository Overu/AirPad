import type { InputFrame } from '../input/providers.js'
import type { RelayHooks } from '../commands/relay.js'
import type {
  GroupOptions,
  InputState,
  PeerContext,
  PeerSignals,
  State,
  TransportProvider,
  Unsubscribe
} from '../contracts.js'
import { WebRTCTransport } from '../transport/webrtc.mjs'
import { Commands, type CommandEvent, type CommandHandler } from '../commands/commands.js'
import { Session } from './session.js'

declare const __AIRPAD_STUN__: string
const defaults = __AIRPAD_STUN__ ? [{ urls: __AIRPAD_STUN__ }] : []

export class Events<T> {
  private target = new EventTarget()
  on<K extends keyof T & string>(name: K, handler: (data: T[K]) => void): Unsubscribe {
    const listener = (e: Event) => handler((e as CustomEvent).detail)
    this.target.addEventListener(name, listener)
    return () => this.target.removeEventListener(name, listener)
  }
  protected emit<K extends keyof T & string>(name: K, detail: T[K]) {
    this.target.dispatchEvent(new CustomEvent(name, { detail }))
  }
}

type Handlers = RelayHooks & {
  state: () => State
  receive: (data: State) => void
  message: (data: unknown) => void
  sample?: (state: InputFrame, age: number) => void
  inputChanged?: (state: InputState) => void
  command?: (event: CommandEvent) => CommandHandler | undefined
  failed: (error: Error) => void
}

// One instance per connection attempt. It owns transport, negotiation and heartbeat resources.
export class Link {
  private abort = new AbortController()
  private off?: Unsubscribe
  private transport: TransportProvider
  private signals?: PeerSignals
  session?: Session
  commands?: Commands
  constructor(
    options: GroupOptions,
    private context: PeerContext,
    private handlers: Handlers
  ) {
    this.transport =
      options.transportFactory?.(context) ??
      new WebRTCTransport({ iceServers: options.iceServers ?? defaults, timeoutMs: 45000 })
  }
  get route() {
    return this.transport.name
  }
  async open(signals: PeerSignals) {
    const { signal } = this.abort
    this.signals = signals
    const stop = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
    const fail = (error: Error) => {
      if (signal.aborted) return
      if (this.session) this.handlers.failed(error)
      else this.abort.abort(error)
    }
    this.off = this.transport.onClose(fail)
    const timeout = setTimeout(() => fail(new Error('Peer connection timed out')), 50000)
    try {
      await Promise.race([stop, this.transport.connect(signals, { role: this.context.role, signal })])
      signal.throwIfAborted()
      this.session = new Session(
        this.transport,
        this.context.role,
        this.handlers.state,
        (state) => {
          if (!signal.aborted) this.handlers.receive(state)
        },
        fail,
        (data) => {
          if (!signal.aborted) this.handlers.message(data)
        },
        (value) => {
          if (!signal.aborted) this.handlers.inputChanged?.(value)
        },
        (state, age) => {
          if (!signal.aborted) this.handlers.sample?.(state, age)
        }
      )
      this.session.start()
      signal.throwIfAborted()
    } finally {
      clearTimeout(timeout)
      this.clearSignals()
    }
  }
  enableCommands() {
    if (this.session && !this.commands)
      this.commands = new Commands(
        this.transport,
        this.context,
        this.handlers.command,
        () => this.session?.peerTime(),
        this.handlers
      )
  }
  private clearSignals() {
    this.signals?.close()
    this.signals = undefined
  }
  close() {
    this.off?.()
    this.off = undefined
    this.commands?.close()
    this.commands = undefined
    this.session?.stop()
    this.session = undefined
    this.abort.abort()
    this.clearSignals()
    this.transport.disconnect()
  }
}
