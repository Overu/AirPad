import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AirPad, ServerlessSignaling } from '@airpad/sdk'
import worker, { createMemoryNamespace } from '../../services/signaling/src/worker.mjs'
import { bindingResponse } from '../../scripts/lan-stun.mjs'
const endpoint = 'https://sdk.test'
const room = { code: '010203', ttlMs: 2000 }
class Signal {
  closes = 0
  async createRoom() {
    return room
  }
  async joinRoom(code) {
    assert.equal(code, room.code)
    return room
  }
  async close() {
    this.closes++
  }
  onSignal(fn) {
    this.receive = fn
    return () => (this.receive = null)
  }
  onError(fn) {
    this.error = fn
    return () => (this.error = null)
  }
  async send(value) {
    this.other.receive?.(value)
  }
}
class Wire {
  name = 'memory'
  onClose(fn) {
    this.closed = fn
    return () => (this.closed = null)
  }
  onMessage(fn) {
    this.receive = fn
    return () => (this.receive = null)
  }
  async connect(signal, { role }) {
    this.signaling = signal
    this.role = role
  }
  send(data) {
    this.last = data
    this.other?.receive?.(data)
    return true
  }
  disconnect() {
    this.closed?.(new Error('closed'))
  }
}
function setup(signaling = new Signal(), transport = new Wire()) {
  const pointer = new AirPad({
    signaling,
    transport,
    pairingUI: false,
    controllerUrl: endpoint + '/phone/'
  })
  return { pointer, signaling, transport }
}
const frame = { mode: 'A', active: true, profile: 'fast', x: 0.4, y: 0.7, n: 1, reset: 1 }
test('replace both providers, exchange real SDK frames and release signaling only after the remote is ready', async (t) => {
  const { pointer, signaling, transport } = setup()
  const other = new Wire(),
    remote = new Signal()
  other.other = transport
  transport.other = other
  const phone = new AirPad({
    role: 'phone',
    signaling: remote,
    transport: other,
    state: () => frame
  })
  t.after(() => {
    phone.disconnect()
    pointer.disconnect()
  })
  const movements = []
  pointer.on('move', (v) => movements.push(v))
  let info
  pointer.on('pairing', (v) => (info = v))
  await pointer.connect()
  assert.equal(signaling.closes, 0)
  assert.equal(info.url, endpoint + '/phone/#code=010203')
  assert.equal(pointer.route, 'memory')
  await phone.connect({ code: info.code })
  assert.equal(other.role, 'phone')
  assert.equal(transport.signaling, signaling)
  assert.equal(signaling.closes, 1)
  assert.equal(remote.closes, 1)
  assert.deepEqual(movements, [frame])
  phone.send()
  assert.equal(phone.sent, 1)
  assert.equal(movements.length, 1)
  let aspect
  phone.on('state', (s) => (aspect = s.aspect))
  pointer.send()
  assert.equal(aspect, 16 / 9)
  pointer.disconnect()
  assert.equal(pointer.connected, false)
  assert.equal(pointer.send(), false)
  assert.equal(transport.receive, null)
  assert.equal(signaling.closes, 1)
})
test('stale frames, malformed bytes, invalid coordinates and duplicate echoes are ignored', async (t) => {
  const { pointer, transport } = setup()
  t.after(() => pointer.disconnect())
  const samples = []
  pointer.on('move', (sample) => samples.push(sample.x))
  await pointer.connect()
  transport.receive(new Uint8Array([1]))
  const inject = (seq, n, x, echo) =>
    transport.receive(new TextEncoder().encode(JSON.stringify({ seq, echo, state: { ...frame, n, x } })))
  inject(5, 3, 0.7)
  inject(4, 2, 0.2)
  inject(7, 4, 2)
  inject(6, 4, 0.4)
  assert.deepEqual(samples, [0.7, 0.4])
  await new Promise((resolve) => setTimeout(resolve, 480))
  const ping = JSON.parse(new TextDecoder().decode(transport.last)).ping
  inject(7, 4, 0.4, ping)
  inject(8, 4, 0.4, ping)
  assert.equal(pointer.history.length, 1)
})
test('expired and cancelled handshakes clean up, reusable adapters reconnect', async () => {
  const { pointer, signaling, transport } = setup()
  signaling.createRoom = async () => ({ ...room, ttlMs: 10 })
  transport.connect = () => new Promise(() => {})
  await assert.rejects(pointer.connect(), /expired/)
  const waiting = pointer.connect()
  await assert.rejects(pointer.connect(), /Disconnect/)
  pointer.disconnect()
  await assert.rejects(waiting, /Disconnected/)
  assert.equal(signaling.closes, 2)
  transport.connect = async () => {}
  await pointer.connect()
  assert.equal(pointer.connected, true)
  pointer.disconnect()
})
function localWorker(t) {
  const env = { ROOMS: createMemoryNamespace() }
  t.mock.method(globalThis, 'fetch', async (url, init) => worker.fetch(new Request(url, init), env))
}
test('default serverless API with a different transport, concurrent joins consume a code exactly once', async (t) => {
  localWorker(t)
  const transport = new Wire()
  const screen = new AirPad({ endpoint, transport, pairingUI: false })
  t.after(() => screen.disconnect())
  let room
  screen.on('pairing', (v) => (room = v))
  await screen.connect()
  assert.ok(transport.signaling instanceof ServerlessSignaling)
  assert.ok(!('token' in room))
  const invites = [new ServerlessSignaling({ endpoint }), new ServerlessSignaling({ endpoint })]
  const results = await Promise.allSettled(invites.map((p) => p.joinRoom(room.code, room.invite)))
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(results.find((r) => r.status === 'rejected').reason.status, 409)
  const phone = invites[results.findIndex((r) => r.status === 'fulfilled')]
  await phone.send({ type: 'offer', sdp: 'test' })
  const signal = await new Promise((resolve) => transport.signaling.onSignal(resolve))
  assert.equal(signal.sdp, 'test')
  await phone.close()
})
test('manual pairing cannot deliver an offer without approval', async (t) => {
  localWorker(t)
  const owner = new ServerlessSignaling({ endpoint, confirmJoin: () => false })
  const phone = new ServerlessSignaling({ endpoint })
  t.after(async () => {
    await owner.close()
    await phone.close()
  })
  const room = await owner.createRoom()
  await phone.joinRoom(room.code)
  await phone.send({ type: 'offer' })
  const result = new Promise((resolve, reject) => {
    owner.onError(resolve)
    owner.onSignal(reject)
  })
  assert.match((await result).message, /declined/)
})
test('custom signaling works with default RTC and without HTTP', async (t) => {
  const provider = new Signal()
  const client = new AirPad({
    signaling: provider,
    controllerUrl: endpoint + '/phone/',
    pairingUI: false
  })
  t.after(() => client.disconnect())
  const original = globalThis.RTCPeerConnection
  class Peer {
    constructor() {
      Peer.last = this
    }
    close() {}
  }
  globalThis.RTCPeerConnection = Peer
  t.after(() => {
    if (original) globalThis.RTCPeerConnection = original
    else delete globalThis.RTCPeerConnection
  })
  const waiting = client.connect()
  await new Promise((resolve) => setImmediate(resolve))
  const channel = { label: 'airpad-input', readyState: 'open', bufferedAmount: 0, send() {}, close() {} }
  Peer.last.ondatachannel({ channel })
  channel.onopen()
  await waiting
  assert.equal(client.route, 'WebRTC')
  assert.equal(provider.receive, null)
})
test('local preview only answers valid binding requests from the selected subnet', () => {
  const request = Buffer.from('000100002112a442012345678901234567890123', 'hex')
  const reply = (address, packet = request) =>
    bindingResponse(packet, { address, port: 5000 }, '192.168.1.1', '255.255.255.0')
  assert.equal(reply('192.168.2.3'), undefined)
  assert.equal(reply('192.168.1.3', Buffer.alloc(20)), undefined)
  const response = reply('192.168.1.3')
  assert.equal(response.readUInt16BE(26) ^ 0x2112, 5000)
  assert.equal((response.readUInt32BE(28) ^ 0x2112a442) >>> 0, 0xc0a80103)
})
