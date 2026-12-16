import {
  CommandError,
  Handlers,
  type CommandEvent,
  type CommandHandler,
  type PointerSnapshot,
  type RequestOptions
} from '../commands/commands.js'
import type { GroupOptions, InputState, Membership, PointerState, Viewport } from '../contracts.js'
import { ServerlessRooms } from '../signaling/groups.js'
import { SignalingError } from '../signaling/serverless.js'
import { Events, Link } from './link.js'
import { InputHub, PointerInput, type InputProvider } from '../input/providers.js'
import { validId, type PeerInfo, type RelayRoute } from '../commands/relay.js'

export interface ControllerOptions extends GroupOptions {
  inputHz?: number
}
type ControllerEvents = {
  inputError: Error
  peerJoined: PeerInfo
  peerLeft: PeerInfo
  peerChanged: PeerInfo
  joining: { id: string; roomId: string }
  connected: { id: string; roomId: string }
  reconnecting: Error
  disconnected: Error
  status: { title: string; hint: string }
  command: CommandEvent
  message: unknown
}
type Visit = {
  member?: Membership
  link?: Link
  tracker: PointerInput
  recovery?: ReturnType<typeof setTimeout>
  deadline?: ReturnType<typeof setTimeout>
  retryUntil?: number
}

export class Controller extends Events<ControllerEvents> {
  private handlers = new Handlers()
  private peers = new Map<string, PeerInfo>()
  private visit?: Visit
  private mode: PointerState['mode'] = 'A'
  private profile: PointerState['profile'] = 'fast'
  private inputs: InputHub
  constructor(private options: ControllerOptions = {}) {
    super()
    this.inputs = new InputHub(
      options.inputHz ?? 60,
      (state) => this.visit?.link?.session?.send(undefined, state),
      (cause) => this.emit('inputError', cause instanceof Error ? cause : new Error(String(cause)))
    )
  }
  addInput(name: string, provider: InputProvider) {
    return this.inputs.add(name, provider)
  }
  removeInput(name: string) {
    return this.inputs.remove(name)
  }
  setInputRate(hz: number) {
    this.inputs.frequency(hz)
  }
  get id() {
    return this.visit?.member?.id ?? ''
  }
  get roomId() {
    return this.visit?.member?.roomId ?? ''
  }
  get connected() {
    return !!this.visit?.link?.session
  }
  get route() {
    return this.visit?.link?.route ?? ''
  }
  get rtt() {
    return this.visit?.link?.session?.rtt ?? null
  }
  get state(): PointerState {
    return (
      this.visit?.tracker.state ?? {
        active: false,
        mode: this.mode,
        profile: this.profile,
        x: 0.5,
        y: 0.5,
        n: 0,
        reset: 0
      }
    )
  }
  setMode(mode: PointerState['mode']) {
    this.mode = mode
    this.visit?.tracker.setMode(mode)
  }
  setProfile(profile: PointerState['profile']) {
    this.profile = profile
    this.visit?.tracker.setProfile(profile)
  }
  calibrate() {
    return this.connected ? this.visit!.tracker.calibrate() : Promise.resolve(false)
  }
  pause() {
    this.visit?.tracker.reset()
  }
  get pointer(): PointerSnapshot | null {
    const { active, x, y, n } = this.state
    return active && this.connected ? Object.freeze({ x, y, frame: n }) : null
  }
  get reliable() {
    return this.visit?.link?.commands?.available ?? false
  }
  get canReceiveCommands() {
    return this.visit?.link?.commands?.duplex ?? false
  }
  getPeers(): PeerInfo[] {
    return [...this.peers.values()]
  }
  private updatePeers(list: PeerInfo[]) {
    const previous = this.peers
    const next = (this.peers = new Map(list.map((peer) => [peer.id, peer])))
    for (const peer of previous.values()) {
      if (this.peers !== next) return
      if (!next.has(peer.id)) this.emit('peerLeft', peer)
    }
    for (const peer of list) {
      if (this.peers !== next) return
      const prev = previous.get(peer.id)
      if (!prev) this.emit('peerJoined', peer)
      else if (prev.connected !== peer.connected || prev.name !== peer.name)
        this.emit('peerChanged', peer)
    }
  }
  private async routeToPeer<T>(
    route: RelayRoute,
    name: string,
    payload?: unknown,
    options?: RequestOptions
  ): Promise<T> {
    if (route.action !== 'broadcast' && (!validId(route.targetId) || route.targetId === this.id))
      throw new CommandError('FORBIDDEN')
    const commands = this.visit?.link?.commands
    if (!commands?.supportsRelay) throw new CommandError('UNAVAILABLE')
    return commands.request(name, payload, options, { type: 'relay', ...route }) as Promise<T>
  }
  commandTo(targetId: string, name: string, payload?: unknown, options?: RequestOptions) {
    return this.routeToPeer<boolean>({ action: 'command', targetId }, name, payload, options)
  }
  requestTo<T = unknown>(targetId: string, name: string, payload?: unknown, options?: RequestOptions) {
    return this.routeToPeer<T>({ action: 'request', targetId }, name, payload, options)
  }
  broadcastCommand(name: string, payload?: unknown, options?: RequestOptions) {
    return this.routeToPeer<number>({ action: 'broadcast' }, name, payload, options)
  }
  handle(name: string, handler: CommandHandler) {
    return this.handlers.register(name, handler)
  }
  command(name: string, payload?: unknown) {
    return this.visit?.link?.commands?.command(name, payload) ?? false
  }
  async request<T = unknown>(name: string, payload?: unknown, options?: RequestOptions): Promise<T> {
    const commands = this.visit?.link?.commands
    if (!commands) throw new CommandError('UNAVAILABLE')
    return commands.request(name, payload, options) as Promise<T>
  }
  setInputState(state: InputState) {
    return this.visit?.link?.session?.setInputState(state) ?? false
  }
  send(data: unknown) {
    return this.visit?.link?.session?.sendMessage(data) ?? false
  }

  async joinRoom(code: string, invite?: string) {
    if (this.visit) throw new Error('Leave the current room first')
    const tracker = new PointerInput({
      mode: this.mode,
      profile: this.profile,
      status: (message) => {
        if (this.visit === visit) this.emit('status', message)
      }
    })
    const visit: Visit = { tracker }
    this.visit = visit
    tracker.startWith(
      () => {
        if (this.visit === visit) visit.link?.session?.send()
      },
      () => visit.link?.session?.sent ?? 0
    )
    try {
      const provider = this.options.signaling ?? new ServerlessRooms(this.options)
      const member = await provider.joinRoom(code, invite)
      if (this.visit !== visit) {
        await member.leave().catch(() => {})
        throw new Error('Join cancelled')
      }
      visit.member = member
      this.emit('joining', { id: member.id, roomId: member.roomId })
      if (this.visit !== visit) throw new Error('Join cancelled')
      await this.connect(visit)
    } catch (error) {
      if (this.visit === visit) await this.finish(visit)
      throw error
    }
  }
  private async connect(visit: Visit) {
    const member = visit.member!
    const link: Link = new Link(
      this.options,
      {
        role: 'phone',
        roomId: member.roomId,
        controllerId: member.id,
        generation: member.generation
      },
      {
        state: () => visit.tracker.state,
        receive: (data) => {
          const aspect = (data as Viewport).aspect
          visit.tracker.setAspect(aspect)
          this.inputs.setAspect(aspect)
        },
        message: (data) => this.emit('message', data),
        peers: (list) => {
          if (this.visit === visit && visit.link === link) this.updatePeers(list)
        },
        command: (event) => {
          if (this.visit !== visit || visit.link !== link) return
          this.emit('command', event)
          if (this.visit === visit && visit.link === link) return this.handlers.get(event.name)
        },
        failed: (error) => {
          if (this.visit === visit && visit.link === link) this.recover(visit, error)
        }
      }
    )
    visit.link = link
    await link.open(member.channel())
    if (this.visit !== visit || visit.link !== link) throw new Error('Connection cancelled')
    link.enableCommands()
    clearTimeout(visit.deadline)
    visit.retryUntil = undefined
    this.inputs.start()
    if (this.visit !== visit || visit.link !== link) return
    this.emit('connected', { id: member.id, roomId: member.roomId })
  }
  private recover(visit: Visit, error: Error) {
    const link = visit.link
    visit.link = undefined
    this.inputs.stop()
    link?.close()
    this.updatePeers([])
    if (this.visit !== visit) return
    const member = visit.member!
    const permanent = error instanceof SignalingError && [401, 403, 404, 409].includes(error.status)
    if (!member.resume || permanent || Date.now() >= (visit.retryUntil ?? Infinity)) {
      void this.finish(visit, error)
      return
    }
    if (!visit.retryUntil) {
      visit.retryUntil = Date.now() + 25000
      visit.deadline = setTimeout(() => {
        if (this.visit === visit) void this.finish(visit, new Error('Reconnect timed out'))
      }, 25000)
      visit.tracker.reset()
      this.emit('reconnecting', error)
    }
    if (this.visit !== visit) return
    visit.recovery = setTimeout(async () => {
      if (this.visit !== visit) return
      try {
        await member.resume!()
        if (this.visit === visit) await this.connect(visit)
      } catch (cause) {
        if (this.visit === visit) this.recover(visit, cause as Error)
      }
    }, 800)
  }
  private async finish(visit: Visit, reason?: Error) {
    this.visit = undefined
    this.inputs.stop()
    clearTimeout(visit.recovery)
    clearTimeout(visit.deadline)
    visit.tracker.destroy()
    visit.link?.close()
    this.updatePeers([])
    if (reason) this.emit('disconnected', reason)
    await visit.member?.leave().catch(() => {})
  }
  async leave() {
    if (this.visit) await this.finish(this.visit, new Error('Left room'))
  }
}
