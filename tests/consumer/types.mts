import {
  AirPad,
  Host,
  Controller,
  SteeringInput,
  TiltInput,
  PointerInput,
  ButtonInput,
  type InputProvider,
  type RelayOptions,
  type GroupOptions,
  type PeerInfo,
  type AirPadOptions
} from '@airpad/sdk'

export async function consume(options: GroupOptions, relay: RelayOptions, pedal: HTMLElement) {
  const room = await new Host(options).createRoom({ relay, inputTimeoutMs: 300 })
  const phone = new Controller({ ...options, inputHz: 60 })
  const provider: InputProvider<number> = new SteeringInput()
  phone.addInput('steering', provider)
  phone.addInput('throttle', new ButtonInput({ element: pedal }))
  phone.addInput('tilt', new TiltInput())
  phone.addInput('cursor', new PointerInput())
  const peers: PeerInfo[] = phone.getPeers()
  room.on('input', ({ controllerId, state }) =>
    console.log(room.getController(controllerId)?.inputs, state)
  )
  const count: number = await phone.broadcastCommand('wave')
  const reply = await phone.requestTo<{ ok: boolean }>(peers[0].id, 'invite')
  return { count, reply }
}
export const createAirPad = (options: AirPadOptions): AirPad => new AirPad(options)
