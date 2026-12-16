import { validId, type PeerInfo, type RelayHooks, type RelayRoute } from './relay.js'
import type { PeerContext, TransportProvider, Unsubscribe } from '../contracts.js'

export type PointerSnapshot = Readonly<{ x: number; y: number; frame: number }>
export type CommandEvent<T = unknown> = Readonly<{
  id: string
  roomId: string
  controllerId: string
  name: string
  payload?: T
  sequence: number
  timestamp: number
  request: boolean
  source: 'host' | 'controller'
  senderId: string
  targetId: string
  relayed: boolean
}>
export type RequestOptions = { timeoutMs?: number }
export type CommandHandler = (event: CommandEvent, signal: AbortSignal) => unknown
export type CommandErrorCode =
  | 'UNAVAILABLE'
  | 'BUSY'
  | 'TIMEOUT'
  | 'DISCONNECTED'
  | 'UNHANDLED'
  | 'HANDLER_FAILED'
  | 'INVALID_RESULT'
  | 'FORBIDDEN'
  | 'RATE_LIMITED'
export class CommandError extends Error {
  constructor(readonly code: CommandErrorCode) {
    super('Command: ' + code)
    this.name = 'CommandError'
  }
}
export function checkName(name: string) {
  if (typeof name !== 'string' || !name.trim() || name.length > 96)
    throw new TypeError('Expected a command name of 1–96 characters')
}

export function checkTimeout(timeoutMs: number = 3000) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000)
    throw new RangeError('timeoutMs must be 1–60000')
}

export class Handlers extends Map<string, CommandHandler> {
  register(name: string, handler: CommandHandler) {
    checkName(name)
    if (typeof handler !== 'function') throw new TypeError('Expected a command handler')
    if (this.has(name)) throw new Error('Handler already registered for ' + name)
    this.set(name, handler)
    let registered = true
    return () => {
      if (registered) this.delete(name)
      registered = false
    }
  }
}

type Pending = {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}
const encoder = new TextEncoder(),
  decoder = new TextDecoder()
const maxBytes = 4096,
  maxPending = 32
function encode(value: unknown) {
  const bytes = encoder.encode(JSON.stringify(value))
  if (bytes.byteLength > maxBytes) throw new RangeError('Command frame exceeds 4096 bytes')
  return bytes
}
type Deliver = (event: CommandEvent) => CommandHandler | undefined
// A fresh instance belongs to exactly one negotiated link. Sequence numbers are local to that link.
export class Commands {
  private off?: Unsubscribe
  private serial = 0
  private received = 0
  private pending = new Map<number, Pending>()
  private running = new Map<number, { task: AbortController; timer: ReturnType<typeof setTimeout> }>()
  private closed = false
  constructor(
    private transport: TransportProvider,
    private peer: PeerContext,
    private deliver?: Deliver,
    private peerTime?: () => number | undefined,
    private hooks: RelayHooks = {}
  ) {
    if (this.available) this.off = transport.onReliableMessage!((bytes) => this.ingest(bytes))
  }
  get available() {
    return (
      !this.closed &&
      this.transport.reliable === true &&
      !!this.transport.sendReliable &&
      !!this.transport.onReliableMessage
    )
  }
  get duplex() {
    return this.available && this.transport.duplexCommands !== false
  }
  get supportsRelay() {
    return this.duplex && this.transport.relayCommands !== false
  }
  directory(peers: PeerInfo[]) {
    return this.supportsRelay && this.send(encode({ type: 'directory', sequence: ++this.serial, peers }))
  }
  private send(bytes: Uint8Array) {
    if (!this.available) return false
    try {
      return this.transport.sendReliable!(bytes)
    } catch {
      return false
    }
  }
  command(name: string, payload?: unknown, senderId?: string) {
    checkName(name)
    return this.send(
      encode({
        type: senderId === undefined ? 'command' : 'peerCommand',
        senderId,
        sequence: ++this.serial,
        name,
        payload,
        timestamp: Date.now()
      })
    )
  }
  async request(
    name: string,
    payload?: unknown,
    { timeoutMs = 3000 }: RequestOptions = {},
    route?: ({ type: 'relay' } & RelayRoute) | { type: 'peerRequest'; senderId: string },
    signal?: AbortSignal
  ) {
    checkName(name)
    checkTimeout(timeoutMs)
    if (!this.available || (route && !this.supportsRelay)) throw new CommandError('UNAVAILABLE')
    if (signal?.aborted) throw new CommandError('DISCONNECTED')
    if (this.pending.size >= maxPending) throw new CommandError('BUSY')
    const sequence = ++this.serial
    const now = this.peerTime?.()
    const bytes = encode({
      ...(route ?? { type: 'request' }),
      sequence,
      name,
      payload,
      timestamp: Date.now(),
      timeoutMs,
      deadline: now === undefined ? undefined : now + timeoutMs
    })
    const cancel = () => {
      const pending = this.pending.get(sequence)
      if (!pending) return
      this.pending.delete(sequence)
      clearTimeout(pending.timer)
      pending.reject(new CommandError('DISCONNECTED'))
      this.send(encode({ type: 'cancel', sequence }))
    }
    return new Promise<unknown>((resolve, reject) => {
      signal?.addEventListener('abort', cancel, { once: true })
      const timer = setTimeout(() => {
        this.pending.delete(sequence)
        reject(new CommandError('TIMEOUT'))
        if (route?.type === 'peerRequest') this.send(encode({ type: 'cancel', sequence }))
      }, timeoutMs)
      this.pending.set(sequence, { resolve, reject, timer })
      try {
        if (!this.send(bytes)) throw new CommandError('BUSY')
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(sequence)
        reject(error)
      }
    }).finally(() => signal?.removeEventListener('abort', cancel))
  }
  private ingest(bytes: Uint8Array) {
    if (!this.available || !(bytes instanceof Uint8Array) || bytes.byteLength > maxBytes) return
    let packet
    try {
      packet = JSON.parse(decoder.decode(bytes))
    } catch {
      return
    }
    const seq = packet?.sequence
    if (!Number.isSafeInteger(seq) || seq <= 0) return
    // Replies match only outbound requests. Inbound commands have an independent sequence space.
    if (packet.type === 'response') {
      if (typeof packet.ok !== 'boolean') return
      const pending = this.pending.get(seq)
      if (!pending) return
      if (
        !packet.ok &&
        ![
          'BUSY',
          'UNHANDLED',
          'HANDLER_FAILED',
          'INVALID_RESULT',
          'TIMEOUT',
          'DISCONNECTED',
          'UNAVAILABLE',
          'FORBIDDEN',
          'RATE_LIMITED'
        ].includes(packet.error)
      )
        return
      this.pending.delete(seq)
      clearTimeout(pending.timer)
      if (packet.ok) pending.resolve(packet.result)
      else pending.reject(new CommandError(packet.error))
      return
    }
    const phone = this.peer.role === 'phone'
    if (phone && this.supportsRelay && packet.type === 'cancel') {
      this.cancelTask(seq)
      return
    }
    if (seq <= this.received) return
    if (phone && this.supportsRelay && packet.type === 'directory') {
      if (!Array.isArray(packet.peers) || packet.peers.length > 15) return
      const list: PeerInfo[] = []
      const ids = new Set([this.peer.controllerId])
      for (const p of packet.peers) {
        if (
          !validId(p?.id) ||
          ids.has(p.id) ||
          typeof p.name !== 'string' ||
          p.name.length > 64 ||
          typeof p.connected !== 'boolean'
        )
          return
        ids.add(p.id)
        list.push(Object.freeze({ id: p.id, name: p.name, connected: p.connected }))
      }
      this.received = seq
      this.hooks.peers?.(list)
      return
    }
    const relay = !phone && this.supportsRelay && packet.type === 'relay'
    const forwarded =
      phone && this.supportsRelay && (packet.type === 'peerCommand' || packet.type === 'peerRequest')
    if (forwarded && (!validId(packet.senderId) || packet.senderId === this.peer.controllerId)) return
    const request = packet.type === 'request' || relay || packet.type === 'peerRequest'
    if (
      !this.deliver ||
      (phone && !this.duplex) ||
      (!relay && !forwarded && packet.type !== 'request' && packet.type !== 'command') ||
      !Number.isSafeInteger(packet.timestamp) ||
      packet.timestamp < 0 ||
      (request &&
        (!Number.isInteger(packet.timeoutMs) || packet.timeoutMs < 1 || packet.timeoutMs > 60000))
    )
      return
    try {
      checkName(packet.name)
    } catch {
      return
    }
    let remaining = packet.timeoutMs
    if (request && packet.deadline !== undefined) {
      if (!Number.isFinite(packet.deadline)) return
      remaining = Math.min(remaining, packet.deadline - performance.now())
    }
    this.received = seq
    if (request && remaining <= 0) return this.reply(seq, 'TIMEOUT')
    if (relay) {
      const { action, targetId, name, payload } = packet
      if (
        !this.hooks.relay ||
        !['command', 'request', 'broadcast'].includes(action) ||
        (action !== 'broadcast' && !validId(targetId))
      )
        return this.reply(seq, 'FORBIDDEN')
      const expires = performance.now() + remaining
      void this.answer(
        seq,
        (signal) => this.hooks.relay!({ action, targetId, name, payload }, signal, expires),
        remaining,
        true
      )
      return
    }
    const { roomId, controllerId, generation } = this.peer
    const event: CommandEvent = Object.freeze({
      id: [roomId, controllerId, generation, this.peer.role === 'phone' ? 'host/' + seq : seq].join('/'),
      source: phone && !forwarded ? 'host' : 'controller',
      senderId: phone ? (forwarded ? packet.senderId : 'host') : controllerId,
      targetId: phone ? controllerId : 'host',
      relayed: forwarded,
      roomId,
      controllerId,
      sequence: seq,
      request,
      timestamp: packet.timestamp,
      name: packet.name,
      payload: packet.payload
    })
    const handler = this.deliver(event)
    if (request && !this.closed) {
      if (!handler) return this.reply(seq, 'UNHANDLED')
      void this.answer(seq, (signal) => handler(event, signal), remaining)
    }
  }
  private reply(sequence: number, error?: CommandErrorCode, result?: unknown) {
    if (this.closed) return
    let bytes
    try {
      bytes = encode({ type: 'response', sequence, ok: !error, result, error })
    } catch {
      bytes = encode({ type: 'response', sequence, ok: false, error: 'INVALID_RESULT' })
    }
    // A failed return path is observed as a disconnect or timeout, never a second execution.
    try {
      this.send(bytes)
    } catch {}
  }
  private cancelTask(seq: number) {
    const running = this.running.get(seq)
    if (!running) return
    this.running.delete(seq)
    clearTimeout(running.timer)
    running.task.abort()
  }
  private async answer(
    seq: number,
    run: (signal: AbortSignal) => unknown,
    timeoutMs: number,
    relay = false
  ) {
    if (this.running.size >= maxPending) return this.reply(seq, 'BUSY')
    const task = new AbortController()
    const timer = setTimeout(() => {
      this.cancelTask(seq)
      this.reply(seq, 'TIMEOUT')
    }, timeoutMs)
    this.running.set(seq, { task, timer })
    try {
      const result = await run(task.signal)
      if (!task.signal.aborted) this.reply(seq, undefined, result)
    } catch (error) {
      if (!task.signal.aborted)
        this.reply(seq, relay && error instanceof CommandError ? error.code : 'HANDLER_FAILED')
    } finally {
      this.running.delete(seq)
      clearTimeout(timer)
    }
  }
  close() {
    this.closed = true
    this.off?.()
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer)
      reject(new CommandError('DISCONNECTED'))
    }
    this.pending.clear()
    for (const seq of this.running.keys()) this.cancelTask(seq)
  }
}
