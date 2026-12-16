import { CommandError, type Commands } from './commands.js'

export type PeerInfo = Readonly<{ id: string; name: string; connected: boolean }>
export type RelayIntent = Readonly<{
  roomId: string
  senderId: string
  targetId: string
  name: string
  payload?: unknown
  request: boolean
  broadcast: boolean
}>
export type RelayOptions = {
  enabled?: boolean
  discovery?: boolean
  maxPerSecond?: number
  authorize?: (intent: RelayIntent, signal: AbortSignal) => boolean | Promise<boolean>
}
export type RelayRoute = { action: 'command' | 'request'; targetId: string } | { action: 'broadcast' }
export type RelayInput = RelayRoute & { name: string; payload?: unknown }
export type RelayHooks = {
  peers?: (peers: PeerInfo[]) => void
  relay?: (input: RelayInput, signal: AbortSignal, expires: number) => Promise<unknown>
}
export function validId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id.length <= 128 && id !== 'host'
}
export function checkRelay(options?: RelayOptions) {
  const limit = options?.maxPerSecond ?? 10
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000)
    throw new RangeError('relay.maxPerSecond must be 1–1000')
  if (options?.authorize !== undefined && typeof options.authorize !== 'function')
    throw new TypeError('Expected relay.authorize to be a function')
}

// A room owns one router. It never looks up an address outside this room.
export class Relay {
  private policy: RelayOptions
  private recent = new Map<string, number[]>()
  constructor(
    private roomId: string,
    options: RelayOptions | undefined,
    private lookup: (id: string) => Commands | undefined,
    private ids: () => string[]
  ) {
    this.policy = { ...options }
  }
  forget(id: string) {
    this.recent.delete(id)
  }
  async forward(senderId: string, input: RelayInput, signal: AbortSignal, expires: number) {
    if (this.policy.enabled !== true) throw new CommandError('FORBIDDEN')
    const from = this.lookup(senderId)
    if (!from) throw new CommandError('DISCONNECTED')
    const now = performance.now()
    const times = (this.recent.get(senderId) ?? []).filter((t) => now - t < 1000)
    if (times.length >= (this.policy.maxPerSecond ?? 10)) throw new CommandError('RATE_LIMITED')
    times.push(now)
    this.recent.set(senderId, times)

    const { name, payload, action } = input
    const send = async (targetId: string) => {
      if (senderId === targetId) throw new CommandError('FORBIDDEN')
      const to = this.lookup(targetId)
      if (!to) throw new CommandError('UNAVAILABLE')
      const intent = Object.freeze({
        roomId: this.roomId,
        senderId,
        targetId,
        name,
        payload,
        request: action === 'request',
        broadcast: action === 'broadcast'
      })
      if (this.policy.authorize) {
        let allowed = false
        try {
          allowed = await this.policy.authorize(intent, signal)
        } catch {}
        if (allowed !== true) throw new CommandError('FORBIDDEN')
      }
      // Never redirect an approved operation to a replacement connection.
      if (signal.aborted || performance.now() >= expires) throw new CommandError('TIMEOUT')
      if (this.lookup(senderId) !== from || this.lookup(targetId) !== to)
        throw new CommandError('DISCONNECTED')
      if (action === 'request') {
        const timeoutMs = Math.max(1, Math.floor(expires - performance.now()))
        return to.request(name, payload, { timeoutMs }, { type: 'peerRequest', senderId }, signal)
      }
      if (!to.command(name, payload, senderId)) throw new CommandError('BUSY')
      return true
    }
    if (input.action !== 'broadcast') return send(input.targetId)
    const targets = this.ids().filter((id) => id !== senderId && this.lookup(id))
    const results = await Promise.allSettled(targets.map(send))
    return results.filter((result) => result.status === 'fulfilled').length
  }
}
