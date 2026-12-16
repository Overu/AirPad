import type { InputEvent, InputFrame } from '../input/providers.js'
import {
  broadcast,
  collect,
  recipients,
  type BroadcastTargets,
  type BroadcastOptions
} from '../commands/broadcast.js'
import {
  CommandError,
  Handlers,
  type RequestOptions,
  type CommandEvent,
  type CommandHandler
} from '../commands/commands.js'
import { Relay, checkRelay, validId, type RelayOptions } from '../commands/relay.js'
import { ServerlessRooms } from '../signaling/groups.js'
import { SignalingError } from '../signaling/serverless.js'
import type {
  GroupOptions,
  InputState,
  InputStateEvent,
  Member,
  PointerState,
  RoomSignaling,
  GroupSignalingProvider
} from '../contracts.js'
import { pairing } from './pairing.js'
import { Events, Link } from './link.js'

export type Movement = PointerState & { controllerId: string; roomId: string }
export type ControllerStatus = 'connecting' | 'connected' | 'ready' | 'reconnecting' | 'left'
type JoinRequest = { roomId: string; code: string; controllerId: string; method: Member['method'] }
export interface HostOptions extends GroupOptions {
  inputTimeoutMs?: number
  controllerUrl?: string
  confirmJoin?: (request: JoinRequest) => boolean | Promise<boolean>
}
export interface RoomOptions {
  inputTimeoutMs?: number
  relay?: RelayOptions
  maxControllers?: number
  aspect?: () => number
  confirmJoin?: HostOptions['confirmJoin']
}
type ControlEvents = { input: InputEvent; command: CommandEvent; inputState: InputStateEvent }
interface RoomEvents extends ControlEvents {
  controllerJoined: RemoteController
  controllerChanged: RemoteController
  controllerLeft: RemoteController
  move: Movement
  message: { controllerId: string; roomId: string; data: unknown }
  locked: boolean
  error: Error
  closed: void
}
type Entry = {
  member: Member
  controller: RemoteController
  link?: Link
  status: ControllerStatus
  sample: PointerState | null
  controls: InputFrame
  expiry?: ReturnType<typeof setTimeout>
  input: InputState
  timer?: ReturnType<typeof setTimeout>
  accepted: boolean
  discoverable?: boolean
}
const terminal = (e: unknown) => e instanceof SignalingError && [401, 403, 404].includes(e.status)

export class RemoteController extends Events<
  ControlEvents & {
    move: Movement
    message: unknown
    status: ControllerStatus
  }
> {
  /** @internal */
  constructor(
    readonly id: string,
    private entry: () => Entry,
    private isMember: () => boolean
  ) {
    super()
  }
  get status() {
    return this.entry().status
  }
  get reliable() {
    return this.entry().link?.commands?.available ?? false
  }
  get canReceiveCommands() {
    return this.connected && this.isMember() && !!this.entry().link?.commands?.duplex
  }
  command(name: string, payload?: unknown) {
    if (!this.canReceiveCommands) return false
    return this.entry().link!.commands!.command(name, payload)
  }
  async request<T = unknown>(name: string, payload?: unknown, options?: RequestOptions): Promise<T> {
    if (!this.canReceiveCommands) throw new CommandError('UNAVAILABLE')
    return this.entry().link!.commands!.request(name, payload, options) as Promise<T>
  }
  get inputs() {
    return this.entry().controls
  }
  get inputState() {
    return this.entry().input
  }
  get state() {
    return this.entry().sample
  }
  get connected() {
    return this.status === 'connected' || this.status === 'ready'
  }
  get route() {
    return this.entry().link?.route ?? ''
  }
  get rtt() {
    return this.entry().link?.session?.rtt ?? null
  }
  get p95() {
    return this.entry().link?.session?.p95 ?? null
  }
  get history() {
    return this.entry().link?.session?.history.slice() ?? []
  }
  send(data: unknown) {
    return this.entry().link?.session?.sendMessage(data) ?? false
  }
  /** @internal */
  notify<K extends 'status' | 'move' | 'message' | keyof ControlEvents>(
    type: K,
    data: (ControlEvents & { status: ControllerStatus; move: Movement; message: unknown })[K]
  ) {
    this.emit(type, data)
  }
}

export class Room extends Events<RoomEvents> {
  readonly id: string
  readonly code: string
  readonly url: string
  readonly drawQR: (canvas: HTMLCanvasElement) => void
  readonly maxControllers: number
  private handlers = new Handlers()
  private router: Relay
  private discovery: boolean
  private directoryQueued = false
  private retryDirectory = false
  private entries = new Map<string, Entry>()
  private pending = new Map<string, Member>()
  private blocked = new Set<string>()
  private timer?: ReturnType<typeof setTimeout>
  private ended = false
  private isLocked = false
  private locking = Promise.resolve()
  private lockRevision = 0
  private lastList = Date.now()
  /** @internal */
  constructor(
    private owner: RoomSignaling,
    private config: HostOptions & RoomOptions,
    private release: () => void
  ) {
    super()
    this.id = owner.roomId
    this.discovery = config.relay?.discovery === true
    this.router = new Relay(
      this.id,
      config.relay,
      (id) => this.relayLink(id),
      () => Array.from(this.entries.keys())
    )
    this.code = owner.code
    this.maxControllers = config.maxControllers ?? 8
    const info = pairing({ code: this.code, invite: owner.invite }, config.controllerUrl!, true)
    this.url = info.url
    this.drawQR = info.drawQR
    void this.poll()
  }
  private relayLink(id: string) {
    const entry = this.entries.get(id)
    const commands = entry?.link?.commands
    if (entry?.controller.canReceiveCommands && commands?.supportsRelay && validId(id)) return commands
  }
  private syncDirectory() {
    if (!this.discovery || this.ended || this.directoryQueued) return
    this.directoryQueued = true
    queueMicrotask(() => {
      this.directoryQueued = false
      if (this.ended) return
      this.retryDirectory = false
      const list = Array.from(this.entries.values())
        .filter((entry) => entry.discoverable && !this.blocked.has(entry.controller.id))
        .map(({ controller: { id } }) => ({
          id,
          name: '设备 ' + id.slice(0, 4),
          connected: !!this.relayLink(id)
        }))
      for (const peer of list) {
        const commands = this.relayLink(peer.id)
        if (!commands) continue
        try {
          if (!commands.directory(list.filter((other) => other.id !== peer.id)))
            this.retryDirectory = true
        } catch (error) {
          this.emit('error', error as Error)
        }
      }
    })
  }
  get locked() {
    return this.isLocked
  }
  get closed() {
    return this.ended
  }
  getControllers() {
    return Array.from(this.entries.values(), (e) => e.controller)
  }
  getController(id: string) {
    return this.entries.get(id)?.controller
  }
  handle(name: string, handler: CommandHandler) {
    if (this.ended) throw new Error('Room closed')
    return this.handlers.register(name, handler)
  }
  broadcastCommand(name: string, payload?: unknown, options?: BroadcastTargets) {
    return broadcast(recipients(this, options), name, payload)
  }
  async broadcastRequest<T = unknown>(
    name: string,
    payload?: unknown,
    options?: BroadcastOptions<T> & BroadcastTargets
  ) {
    return collect(recipients(this, options), name, payload, options)
  }
  private inputChanged(entry: Entry, state: InputState) {
    entry.input = state
    const event = Object.freeze({ roomId: this.id, controllerId: entry.controller.id, state })
    entry.controller.notify('inputState', event)
    this.emit('inputState', event)
  }
  private controls(entry: Entry, state: InputFrame, reason: InputEvent['reason'], ttl = 0) {
    clearTimeout(entry.expiry)
    const populated = Object.keys(state).length > 0
    if (!populated && !Object.keys(entry.controls).length) return
    entry.controls = state
    if (populated)
      entry.expiry = setTimeout(() => this.controls(entry, Object.freeze({}), 'timeout'), ttl)
    const event = Object.freeze({ roomId: this.id, controllerId: entry.controller.id, state, reason })
    entry.controller.notify('input', event)
    this.emit('input', event)
  }
  private resetInput(entry: Entry) {
    this.controls(entry, Object.freeze({}), 'disconnect')
    if (Object.keys(entry.input).length) this.inputChanged(entry, Object.freeze({}))
  }
  broadcast(data: unknown) {
    let sent = 0
    for (const { controller } of this.entries.values()) if (controller.send(data)) sent++
    return sent
  }
  setLocked(locked: boolean) {
    const update = this.locking.then(async () => {
      if (this.ended) throw new Error('Room closed')
      await this.owner.setLocked(locked)
      if (this.ended) return
      this.lockRevision++
      this.isLocked = locked
      this.emit('locked', locked)
    })
    this.locking = update.catch(() => {})
    return update
  }
  async removeController(id: string) {
    const slot = this.entries.get(id)
    if (!slot) return
    this.blocked.add(id)
    try {
      await this.owner.remove(id)
    } catch (error) {
      if (!terminal(error)) {
        this.blocked.delete(id)
        this.syncDirectory()
        throw error
      }
    }
    if (this.entries.get(id) === slot) this.drop(slot)
  }
  private async poll() {
    const revision = this.lockRevision
    try {
      const list = await this.owner.list()
      if (this.ended) return
      this.lastList = Date.now()
      if (this.retryDirectory) this.syncDirectory()
      if (revision === this.lockRevision) this.isLocked = list.locked
      const ids = new Set(list.members.map((m) => m.id))
      for (const id of this.blocked) if (!ids.has(id)) this.blocked.delete(id)
      for (const [id] of this.pending) if (!ids.has(id)) this.pending.delete(id)
      for (const entry of this.entries.values()) if (!ids.has(entry.member.id)) this.drop(entry)
      for (const member of list.members) {
        if (this.ended || this.blocked.has(member.id)) continue
        const current = this.entries.get(member.id)
        if (current) {
          if (member.generation > current.member.generation) {
            current.member = member
            void this.connect(current)
          }
        } else if (!this.pending.has(member.id)) void this.admit(member)
      }
    } catch (error) {
      if (this.ended) return
      this.emit('error', error as Error)
      if (terminal(error) || Date.now() - this.lastList >= 120000) {
        this.shutdown()
        return
      }
    }
    if (!this.ended) this.timer = setTimeout(() => this.poll(), 850)
  }
  private async admit(member: Member) {
    const { id, method } = member
    this.pending.set(id, member)
    let approved = false
    try {
      const request = { controllerId: id, roomId: this.id, code: this.code, method }
      approved = this.config.confirmJoin
        ? await this.config.confirmJoin(request)
        : method === 'qr' ||
          (globalThis.confirm?.(
            '设备 ' + id.slice(0, 4) + ' 输入了房间 ' + this.code + ' 的配对码，允许加入吗？'
          ) ??
            false)
    } catch (error) {
      this.emit('error', error as Error)
    }
    if (this.ended || this.pending.get(id) !== member) return
    this.pending.delete(id)
    if (!approved) {
      this.blocked.add(id)
      try {
        await this.owner.remove(id)
      } catch (error) {
        if (!terminal(error)) this.emit('error', error as Error)
      }
      return
    }
    const controller: RemoteController = new RemoteController(
      id,
      () => entry,
      () => !this.ended && !this.blocked.has(id) && this.entries.get(id) === entry
    )
    const entry: Entry = {
      member,
      controller,
      status: 'connecting',
      sample: null,
      controls: Object.freeze({}),
      input: Object.freeze({}),
      accepted: false
    }
    this.entries.set(id, entry)
    void this.connect(entry)
  }
  private status(entry: Entry, status: ControllerStatus) {
    if (entry.status === status) return
    entry.status = status
    entry.controller.notify('status', status)
    if (status !== 'left') this.emit('controllerChanged', entry.controller)
  }
  private async connect(entry: Entry) {
    const { member, controller } = entry
    const { id, generation } = member
    clearTimeout(entry.timer)
    entry.link?.close()
    entry.link = undefined
    entry.sample = null
    this.resetInput(entry)
    const active = () => !this.ended && this.entries.get(id) === entry && entry.member === member
    if (entry.accepted) {
      this.status(entry, 'reconnecting')
      this.syncDirectory()
    }
    if (!active()) return
    let acknowledged = false,
      sending = false,
      retryAt = 0
    const acknowledge = async () => {
      if (acknowledged || sending || performance.now() < retryAt) return
      sending = true
      try {
        await this.owner.ready(member)
        acknowledged = true
      } catch (error) {
        if (!active() || terminal(error) || (error instanceof SignalingError && error.status === 409)) {
          acknowledged = true
        } else {
          retryAt = performance.now() + 1000
          this.emit('error', error as Error)
        }
      } finally {
        sending = false
      }
    }
    const receive = (state: PointerState) => {
      if (!active()) return
      if (!acknowledged) void acknowledge()
      const prev = entry.sample
      entry.sample = state
      this.status(entry, state.active ? 'ready' : 'connected')
      if (active() && state.active && prev?.n !== state.n) {
        const event = { ...state, roomId: this.id, controllerId: id }
        controller.notify('move', event)
        this.emit('move', event)
      }
    }
    try {
      const link: Link = new Link(
        this.config,
        { role: 'screen', roomId: this.id, controllerId: id, generation },
        {
          state: () => ({
            aspect: this.config.aspect?.() ?? (globalThis.innerWidth / globalThis.innerHeight || 16 / 9)
          }),
          receive: (state) => receive(state as PointerState),
          sample: (state, age) => {
            const ttl = (this.config.inputTimeoutMs ?? 300) - Math.max(0, age)
            if (ttl > 0 && active() && entry.link === link && !this.blocked.has(id))
              this.controls(entry, state, 'sample', ttl)
          },
          inputChanged: (state) => {
            if (active() && !this.blocked.has(id)) this.inputChanged(entry, state)
          },
          relay: (input, signal, expires) => {
            if (!active() || entry.link !== link || this.blocked.has(id))
              return Promise.reject(new CommandError('DISCONNECTED'))
            return this.router.forward(id, input, signal, expires)
          },
          command: (event) => {
            if (!active() || this.blocked.has(id)) return
            controller.notify('command', event)
            this.emit('command', event)
            if (active() && !this.blocked.has(id)) return this.handlers.get(event.name)
          },
          message: (data) => {
            if (!active()) return
            controller.notify('message', data)
            this.emit('message', { controllerId: id, roomId: this.id, data })
          },
          failed: () => {
            if (active()) this.lost(entry)
          }
        }
      )
      entry.link = link
      await link.open(this.owner.channel(member))
      if (!active() || entry.link !== link) return
      const joined = !entry.accepted
      entry.accepted = true
      // Install only after open, so queued frames flush after controllerJoined subscribers attach.
      link.enableCommands()
      if (!entry.sample) this.status(entry, 'connected')
      entry.discoverable = link.commands?.supportsRelay && validId(id)
      this.syncDirectory()
      if (joined && active()) this.emit('controllerJoined', controller)
    } catch (error) {
      if (!active() || (!entry.link && entry.status === 'reconnecting')) return
      if (!terminal(error)) this.emit('error', error as Error)
      this.lost(entry)
    }
  }
  private lost(entry: Entry) {
    entry.link?.close()
    entry.link = undefined
    entry.sample = null
    this.resetInput(entry)
    this.status(entry, 'reconnecting')
    this.syncDirectory()
    clearTimeout(entry.timer)
    const member = entry.member
    const expire = async () => {
      if (entry.member !== member || this.entries.get(member.id) !== entry) return
      try {
        await this.owner.remove(member.id, member.generation)
        if (entry.member === member) this.drop(entry)
      } catch (error) {
        if (this.entries.get(member.id) !== entry || entry.member !== member) return
        if (terminal(error)) this.drop(entry)
        else if (!(error instanceof SignalingError && error.status === 409)) {
          this.emit('error', error as Error)
          entry.timer = setTimeout(expire, 3000)
        }
      }
    }
    entry.timer = setTimeout(expire, 30000)
  }
  private drop(entry: Entry) {
    if (this.entries.get(entry.member.id) !== entry) return
    this.entries.delete(entry.member.id)
    this.router.forget(entry.member.id)
    this.syncDirectory()
    clearTimeout(entry.timer)
    entry.link?.close()
    entry.link = undefined
    entry.sample = null
    this.resetInput(entry)
    this.status(entry, 'left')
    this.emit('controllerLeft', entry.controller)
  }
  private shutdown() {
    this.ended = true
    clearTimeout(this.timer)
    this.release()
    this.handlers.clear()
    this.pending.clear()
    this.blocked.clear()
    for (const entry of this.entries.values()) this.drop(entry)
    this.emit('closed', undefined)
  }
  async close() {
    if (this.ended) return
    this.shutdown()
    try {
      await this.owner.close()
    } catch (error) {
      if (!terminal(error)) throw error
    }
  }
}

export class Host extends Events<ControlEvents & { roomCreated: Room; roomClosed: Room }> {
  private rooms = new Map<string, Room>()
  private signaling: GroupSignalingProvider
  private ended = false
  constructor(private options: HostOptions = {}) {
    super()
    this.signaling = options.signaling ?? new ServerlessRooms(options)
  }
  getRooms() {
    return [...this.rooms.values()]
  }
  getRoom(id: string) {
    return this.rooms.get(id)
  }
  broadcastCommand(name: string, payload?: unknown) {
    if (arguments.length > 2) throw new TypeError('Use room.broadcastCommand for selective targets')
    return broadcast(
      this.getRooms().flatMap((room) => recipients(room)),
      name,
      payload
    )
  }
  async broadcastRequest<T = unknown>(name: string, payload?: unknown, options?: BroadcastOptions<T>) {
    if (options && 'targets' in options)
      throw new TypeError('Use room.broadcastRequest for selective targets')
    return collect(
      this.getRooms().flatMap((room) => recipients(room)),
      name,
      payload,
      options
    )
  }
  async createRoom(options: RoomOptions = {}) {
    if (this.ended) throw new Error('Host closed')
    checkRelay(options.relay)
    const inputTimeoutMs = options.inputTimeoutMs ?? this.options.inputTimeoutMs ?? 300
    if (!Number.isInteger(inputTimeoutMs) || inputTimeoutMs < 50 || inputTimeoutMs > 60000)
      throw new RangeError('inputTimeoutMs must be 50–60000')
    const max = options.maxControllers ?? 8
    if (!Number.isInteger(max) || max < 1 || max > 16)
      throw new RangeError('maxControllers must be 1–16')
    const owner = await this.signaling.createRoom(max)
    try {
      if (this.ended) throw new Error('Host closed')
      const base =
        this.options.endpoint ??
        (this.signaling instanceof ServerlessRooms ? this.signaling.endpoint : '')
      const controllerUrl = this.options.controllerUrl ?? base.replace(/\/+$/, '') + '/phone/'
      const room: Room = new Room(
        owner,
        { ...this.options, ...options, controllerUrl, inputTimeoutMs },
        () => {
          this.rooms.delete(room.id)
          this.emit('roomClosed', room)
        }
      )
      const offCommand = room.on('command', (event) => this.emit('command', event))
      const offSample = room.on('input', (event) => this.emit('input', event))
      const offInput = room.on('inputState', (event) => this.emit('inputState', event))
      room.on('closed', () => {
        offCommand()
        offInput()
        offSample()
      })
      this.rooms.set(room.id, room)
      this.emit('roomCreated', room)
      return room
    } catch (error) {
      await owner.close()
      throw error
    }
  }
  async close() {
    this.ended = true
    await Promise.all(this.getRooms().map((room) => room.close()))
  }
}
