export type Role = 'screen' | 'phone'
export type Unsubscribe = () => void
export type Signal = Record<string, unknown>
export type Room = { code: string; invite?: string; expiresAt?: number; ttlMs?: number }
export type Pairing = Room & { url: string; drawQR: (canvas: HTMLCanvasElement) => void }

export interface SignalingProvider extends SignalChannel {
  createRoom(): Promise<Room>
  joinRoom(code: string, invite?: string): Promise<Room>
  close(): Promise<void>
}
export interface SignalChannel {
  send(signal: Signal): Promise<void>
  onSignal(listener: (value: Signal) => void): Unsubscribe
  onError(listener: (error: Error) => void): Unsubscribe
}
export interface TransportProvider {
  readonly name: string
  /** Ordered, reliable, connection-scoped channel. These three members are optional as a group. */
  readonly reliable?: boolean
  /** Set to false for an upstream-only reliable connection. */
  readonly duplexCommands?: boolean
  /** Set to false for peers predating the relay protocol. */
  readonly relayCommands?: boolean
  sendReliable?(data: Uint8Array): boolean
  onReliableMessage?(listener: (data: Uint8Array) => void): Unsubscribe
  connect(signaling: SignalChannel, options: { role: Role; signal: AbortSignal }): Promise<void>
  send(data: Uint8Array): boolean
  onMessage(listener: (data: Uint8Array) => void): Unsubscribe
  onClose(listener: (error: Error) => void): Unsubscribe
  disconnect(): void
}

export type PointerState = {
  active: boolean
  mode: 'A' | 'B'
  profile: 'fast' | 'balanced' | 'predict'
  x: number
  y: number
  n: number
  reset: number
  hz?: number | null
  tx?: number | null
  lead?: number
}
export type Viewport = { aspect: number }
export type State = PointerState | Viewport

export type Member = { id: string; generation: number; method: 'qr' | 'manual' }
export interface PeerSignals extends SignalChannel {
  close(): void
}
export interface RoomSignaling {
  roomId: string
  code: string
  invite: string
  list(): Promise<{ members: Member[]; locked: boolean }>
  channel(member: Member): PeerSignals
  ready(member: Member): Promise<void>
  remove(id: string, generation?: number): Promise<void>
  setLocked(value: boolean): Promise<void>
  close(): Promise<void>
}
export interface Membership {
  id: string
  roomId: string
  generation: number
  channel(): PeerSignals
  resume?(): Promise<void>
  leave(): Promise<void>
}
export interface GroupSignalingProvider {
  createRoom(maxControllers: number): Promise<RoomSignaling>
  joinRoom(code: string, invite?: string): Promise<Membership>
}
export type PeerContext = {
  role: Role
  roomId: string
  controllerId: string
  generation: number
}
export interface GroupOptions {
  endpoint?: string
  iceServers?: RTCIceServer[]
  signaling?: GroupSignalingProvider
  transportFactory?: (context: PeerContext) => TransportProvider
}

export type InputState = Readonly<Record<string, boolean | number>>
export type InputStateEvent = Readonly<{ roomId: string; controllerId: string; state: InputState }>
