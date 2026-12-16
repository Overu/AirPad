import type {
  GroupSignalingProvider,
  Member,
  Membership,
  PeerSignals,
  RoomSignaling,
  Signal
} from '../contracts.js'
import { requestJSON, SignalingError, ServerlessSignaling } from './serverless.js'

declare const __AIRPAD_ENDPOINT__: string

// A channel is bound to one authenticated member and one WebRTC negotiation.
// Tokens stay in closures, never in the QR code or public controller descriptors.
function channel(url: string, token: string, generation: number): PeerSignals {
  const session = { token, abort: new AbortController() }
  const path = '/signals?generation=' + generation
  const messages = new Set<(value: Signal) => void>(),
    errors = new Set<(error: Error) => void>()
  let timer: ReturnType<typeof setTimeout>,
    cursor = 0,
    polling = false
  async function poll() {
    if (session.abort.signal.aborted || polling || !messages.size) return
    polling = true
    try {
      const result = await requestJSON(url, path + '&after=' + cursor, 'GET', session)
      if (session.abort.signal.aborted || !messages.size) return
      for (const item of result.signals) {
        if (item.id <= cursor) continue
        cursor = item.id
        for (const listener of messages) listener(item.signal)
      }
      if (messages.size) timer = setTimeout(poll, 120)
    } catch (error) {
      if (!session.abort.signal.aborted) for (const listener of errors) listener(error as Error)
    } finally {
      polling = false
    }
  }
  return {
    async send(signal) {
      await requestJSON(url, path, 'POST', session, { signal })
    },
    onSignal(cb) {
      messages.add(cb)
      if (messages.size === 1) void poll()
      return () => {
        messages.delete(cb)
        if (!messages.size) clearTimeout(timer)
      }
    },
    onError(cb) {
      errors.add(cb)
      return () => errors.delete(cb)
    },
    close() {
      clearTimeout(timer)
      messages.clear()
      errors.clear()
      session.abort.abort()
    }
  }
}

export class ServerlessRooms implements GroupSignalingProvider {
  readonly endpoint: string
  constructor({ endpoint = __AIRPAD_ENDPOINT__ }: { endpoint?: string } = {}) {
    this.endpoint = endpoint.replace(/\/+$/, '')
  }
  async createRoom(maxControllers: number): Promise<RoomSignaling> {
    const session: { token?: string; abort: AbortController } = { abort: new AbortController() }
    const root = this.endpoint + '/rooms/group'
    const { roomId, code, invite, token } = await requestJSON(root, '', 'POST', session, {
      maxControllers
    })
    session.token = token
    const base = root + '/' + code
    const path = (id: string) => '/members/' + encodeURIComponent(id)
    return {
      roomId,
      code,
      invite,
      list: () => requestJSON(base, '/members', 'GET', session),
      channel: (member: Member) => channel(base + path(member.id), token, member.generation),
      async ready({ id, generation }) {
        await requestJSON(base, path(id) + '/ready', 'POST', session, { generation })
      },
      async setLocked(locked) {
        await requestJSON(base, '/lock', 'POST', session, { locked })
      },
      async remove(id, generation) {
        await requestJSON(
          base,
          path(id) + (generation == null ? '' : '?generation=' + generation),
          'DELETE',
          session
        )
      },
      async close() {
        session.abort.abort()
        await requestJSON(base, '', 'DELETE', { token, abort: new AbortController() })
      }
    }
  }
  async joinRoom(code: string, invite?: string): Promise<Membership> {
    if (!/^\d{6}$/.test(code)) throw new SignalingError(400, 'invalid_code')
    const session: { token?: string; abort: AbortController } = { abort: new AbortController() }
    const root = this.endpoint + '/rooms/group'
    let result
    try {
      result = await requestJSON(root, '/join', 'POST', session, { code, invite })
    } catch (error) {
      if (!(error instanceof SignalingError && error.message === 'single_room')) throw error
      // Single-device screens use a single-use room handshake.
      const single = new ServerlessSignaling({ endpoint: this.endpoint })
      await single.joinRoom(code, invite)
      return {
        id: 'solo',
        roomId: code,
        generation: 1,
        channel: () => single,
        leave: () => single.close()
      }
    }
    const { roomId, id, token } = result
    let generation: number = result.generation
    let requestId: string | undefined
    session.token = token
    const base = root + '/' + code + '/members/' + id
    return {
      id,
      roomId,
      get generation() {
        return generation
      },
      channel: () => channel(base, token, generation),
      async resume() {
        // The server may have committed even when its response was lost.
        requestId ??= Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
          b.toString(16).padStart(2, '0')
        ).join('')
        const next = await requestJSON(base, '/resume', 'POST', session, { generation, requestId })
        requestId = undefined
        generation = next.generation
      },
      async leave() {
        session.abort.abort()
        await requestJSON(base, '?generation=' + generation, 'DELETE', {
          token,
          abort: new AbortController()
        })
      }
    }
  }
}
