import type { RemoteController, Room } from '../session/host.js'
import {
  checkName,
  checkTimeout,
  CommandError,
  type CommandErrorCode,
  type RequestOptions
} from './commands.js'

export type BroadcastTargets = { targets?: readonly string[] }
type Address = { roomId: string; controllerId: string }
export type BroadcastResult<T = unknown> = Readonly<
  Address &
    (
      | { ok: true; data: T }
      | { ok: false; error: CommandErrorCode | 'INVALID_PAYLOAD' | 'TRANSPORT_ERROR' }
    )
>
export type BroadcastSummary<T = unknown> = {
  total: number
  succeeded: number
  failed: number
  results: BroadcastResult<T>[]
}
export type BroadcastOptions<T = unknown> = RequestOptions & {
  onResult?: (result: BroadcastResult<T>) => void
}
type Recipient = Address & { remote?: RemoteController }

// Snapshot identities before dispatch. Explicit unknown IDs are failures, never a fallback to the room.
export function recipients(room: Room, options: BroadcastTargets = {}): Recipient[] {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw new TypeError('Use { targets: [controllerId] } for selective broadcasts')
  const roomId = room.id
  if (!('targets' in options)) {
    return room
      .getControllers()
      .filter((c) => c.connected)
      .map((remote) => ({ roomId, controllerId: remote.id, remote }))
  }
  const { targets } = options
  if (!Array.isArray(targets) || Array.from(targets).some((id) => typeof id !== 'string' || !id))
    throw new TypeError('targets must be an array of controller IDs')
  return Array.from(new Set(targets), (controllerId) => ({
    roomId,
    controllerId,
    remote: room.getController(controllerId)
  }))
}

export function broadcast(list: Recipient[], name: string, payload: unknown) {
  checkName(name)
  let submitted = 0
  for (const { remote } of list) if (remote?.command(name, payload)) submitted++
  return submitted
}

export async function collect<T>(
  list: Recipient[],
  name: string,
  payload: unknown,
  { timeoutMs, onResult }: BroadcastOptions<T> = {}
): Promise<BroadcastSummary<T>> {
  checkName(name)
  checkTimeout(timeoutMs)
  if (onResult !== undefined && typeof onResult !== 'function')
    throw new TypeError('onResult must be a function')
  const tasks = list.map(async ({ roomId, controllerId, remote }): Promise<BroadcastResult<T>> => {
    try {
      if (!remote) throw new CommandError('UNAVAILABLE')
      const data = await remote.request<T>(name, payload, { timeoutMs })
      return Object.freeze({ roomId, controllerId, ok: true, data })
    } catch (cause) {
      const error =
        cause instanceof CommandError
          ? cause.code
          : cause instanceof TypeError || cause instanceof RangeError
            ? 'INVALID_PAYLOAD'
            : 'TRANSPORT_ERROR'
      return Object.freeze({ roomId, controllerId, ok: false, error })
    }
  })
  const results = await Promise.all(
    tasks.map(async (task) => {
      const result = await task
      if (onResult) {
        // Progress observers cannot turn a successful reply into a broadcast failure.
        try {
          onResult(result)
        } catch (error) {
          globalThis.reportError?.(error)
        }
      }
      return result
    })
  )
  const succeeded = results.filter((r) => r.ok).length
  return { total: results.length, succeeded, failed: results.length - succeeded, results }
}
