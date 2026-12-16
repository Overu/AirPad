import type { Room, Signal, SignalingProvider } from '../contracts.js'

declare const __AIRPAD_ENDPOINT__: string
interface Options {
  endpoint?: string
  confirmJoin?: (code: string) => boolean | Promise<boolean>
}
type Session = {
  abort: AbortController
  token?: string
  code?: string
  owner: boolean
  timer?: ReturnType<typeof setTimeout>
  cursor: number
  approved: boolean
}
export class SignalingError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message)
  }
}

// The caller only receives a public room descriptor. Never put bearer tokens in URLs.
export class ServerlessSignaling implements SignalingProvider {
  readonly endpoint: string
  private current?: Session
  private messages = new Set<(signal: Signal) => void>()
  private errors = new Set<(error: Error) => void>()
  private confirmJoin: NonNullable<Options['confirmJoin']>
  constructor(options: Options = {}) {
    this.endpoint = (options.endpoint ?? __AIRPAD_ENDPOINT__).replace(/\/+$/, '')
    this.confirmJoin =
      options.confirmJoin ??
      ((code) =>
        globalThis.confirm?.('有设备输入了配对码 ' + code + '。允许该设备连接到此 Host 吗？') ?? false)
  }
  private request(path: string, method: string, session: Session, data?: unknown) {
    return requestJSON(this.endpoint + '/rooms', path, method, session, data)
  }
  createRoom() {
    return this.open(true, {})
  }
  joinRoom(code: string, invite?: string) {
    return this.open(false, { code, invite })
  }
  private async open(owner: boolean, input: object): Promise<Room> {
    if (this.current) throw new Error('Signaling already in use')
    const session: Session = { owner, abort: new AbortController(), cursor: 0, approved: false }
    this.current = session
    try {
      const { code, token, invite, expiresAt, ttlMs } = await this.request(
        owner ? '' : '/join',
        'POST',
        session,
        input
      )
      if (session !== this.current) throw new Error('Pairing cancelled')
      if (!/^\d{6}$/.test(code) || !token || !Number.isFinite(ttlMs)) throw new Error('Invalid room')
      session.code = code
      session.token = token
      return { code, invite, expiresAt, ttlMs }
    } catch (error) {
      if (session === this.current) this.current = undefined
      throw error
    }
  }
  async send(signal: Signal) {
    const s = this.current
    if (!s?.token) throw new Error('No active room')
    await this.request('/' + s.code + '/signals', 'POST', s, { signal })
  }
  onSignal(listener: (value: Signal) => void) {
    this.messages.add(listener)
    if (this.messages.size === 1 && this.current?.token) void this.poll(this.current)
    return () => {
      this.messages.delete(listener)
      if (!this.messages.size) clearTimeout(this.current?.timer)
    }
  }
  onError(listener: (error: Error) => void) {
    this.errors.add(listener)
    return () => {
      this.errors.delete(listener)
    }
  }
  private async poll(s: Session) {
    if (this.current !== s || !this.messages.size) return
    try {
      const batch = await this.request('/' + s.code + '/signals?after=' + s.cursor, 'GET', s)
      if (this.current !== s || !this.messages.size) return
      if (s.owner && batch.joined && !s.approved) {
        if (batch.joined !== 'qr' && !(await this.confirmJoin(s.code!)))
          throw new Error('Pairing declined')
        s.approved = true
      }
      if (this.current !== s || !this.messages.size) return
      if (s.owner && !s.approved && batch.signals.length) throw new Error('Unverified peer')
      for (const { id, signal } of batch.signals) {
        if (id <= s.cursor) continue
        s.cursor = id
        for (const listener of this.messages) listener(signal)
      }
      if (this.current === s)
        s.timer = setTimeout(() => this.poll(s), s.owner && !s.approved ? 750 : 120)
    } catch (error) {
      if (this.current === s) for (const listener of this.errors) listener(error as Error)
    }
  }
  async close() {
    const s = this.current
    if (!s) return
    this.current = undefined
    clearTimeout(s.timer)
    s.abort.abort()
    this.messages.clear()
    this.errors.clear()
    if (s.token && s.owner) {
      // Discard credentials even if offline. The server also expires abandoned rooms.
      try {
        await this.request('/' + s.code, 'DELETE', { ...s, abort: new AbortController() })
      } catch {}
    }
  }
}

export async function requestJSON(
  endpoint: string,
  path: string,
  method: string,
  session: Pick<Session, 'abort' | 'token'>,
  data?: unknown
) {
  const headers: Record<string, string> = {}
  if (session.token) headers.Authorization = 'Bearer ' + session.token
  if (data) headers['Content-Type'] = 'application/json'
  const abort = new AbortController()
  const cancel = () => abort.abort()
  if (session.abort.signal.aborted) cancel()
  session.abort.signal.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(cancel, 8000)
  try {
    const response = await fetch(endpoint + path, {
      method,
      headers,
      signal: abort.signal,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      body: data ? JSON.stringify(data) : undefined
    })
    const result = await response.json()
    if (!response.ok) throw new SignalingError(response.status, result?.error ?? 'signaling_error')
    return result
  } finally {
    clearTimeout(timer)
    session.abort.signal.removeEventListener('abort', cancel)
  }
}
