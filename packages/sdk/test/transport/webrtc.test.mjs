import { test } from 'node:test'
import assert from 'node:assert/strict'
import { WebRTCTransport } from '../../src/transport/webrtc.mjs'

class Channel {
  constructor(label, options = {}) {
    this.label = label
    this.ordered = options.ordered ?? true
    this.maxRetransmits = options.maxRetransmits ?? null
    this.maxPacketLifeTime = null
    this.readyState = 'connecting'
    this.bufferedAmount = 0
    this.sent = []
  }
  open() {
    this.readyState = 'open'
    this.onopen?.()
  }
  send(bytes) {
    this.sent.push(bytes)
  }
  close() {
    this.readyState = 'closed'
  }
}
class Peer {
  constructor() {
    Peer.last = this
    this.channels = []
  }
  createDataChannel(label, options) {
    const channel = new Channel(label, options)
    this.channels.push(channel)
    return channel
  }
  async createOffer() {
    return { type: 'offer', sdp: 'offer' }
  }
  async createAnswer() {
    return { type: 'answer', sdp: 'answer' }
  }
  async setLocalDescription(value) {
    this.localDescription = value
  }
  async setRemoteDescription(value) {
    this.remoteDescription = value
  }
  close() {}
}
function signaling() {
  return {
    sent: [],
    handler: null,
    async send(value) {
      this.sent.push(value)
    },
    onSignal(handler) {
      this.handler = handler
      return () => {
        this.handler = null
      }
    },
    onError() {
      return () => {}
    }
  }
}
const tick = () => new Promise((resolve) => setImmediate(resolve))

test('negotiates reliable channel and waits for both channels', async (t) => {
  const original = globalThis.RTCPeerConnection
  globalThis.RTCPeerConnection = Peer
  t.after(() => {
    globalThis.RTCPeerConnection = original
  })
  const signal = signaling(),
    transport = new WebRTCTransport()
  t.after(() => transport.disconnect())
  let ready = false
  const connected = transport
    .connect(signal, { role: 'phone', signal: new AbortController().signal })
    .then(() => {
      ready = true
    })
  await tick()
  assert.equal(signal.sent[0].airpadReliable, 1)
  assert.equal(signal.sent[0].airpadDuplex, 1)
  assert.equal(Peer.last.channels.length, 1)
  assert.equal(Peer.last.channels[0].label, 'airpad-input')
  signal.handler({ type: 'answer', sdp: 'answer', airpadReliable: 1 })
  await tick()
  const [input, commands] = Peer.last.channels
  assert.equal(commands.label, 'airpad-commands')
  assert.equal(commands.ordered, true)
  input.open()
  await tick()
  assert.equal(ready, false)
  commands.open()
  await connected
  assert.equal(transport.reliable, true)
  assert.equal(transport.duplexCommands, false) // upstream commands only
  assert.equal(transport.sendReliable(new Uint8Array([1])), true)
  commands.onmessage({ data: new Uint8Array([2]) })
  const received = []
  transport.onReliableMessage((bytes) => received.push(bytes[0]))
  assert.deepEqual(received, [])
  await tick()
  assert.deepEqual(received, [2])
  const injected = new Channel('airpad-commands')
  Peer.last.ondatachannel({ channel: injected })
  assert.equal(injected.readyState, 'closed')
})

test('answer without reliable support preserves the input connection without creating commands', async (t) => {
  const original = globalThis.RTCPeerConnection
  globalThis.RTCPeerConnection = Peer
  t.after(() => {
    globalThis.RTCPeerConnection = original
  })
  const signal = signaling(),
    transport = new WebRTCTransport()
  t.after(() => transport.disconnect())
  const connected = transport.connect(signal, { role: 'phone', signal: new AbortController().signal })
  await tick()
  signal.handler({ type: 'answer', sdp: 'answer' })
  await tick()
  assert.equal(Peer.last.channels.length, 1)
  Peer.last.channels[0].open()
  await connected
  assert.equal(transport.reliable, false)
})

test('closing pending reliable channel rejects and cleans up', async (t) => {
  const original = globalThis.RTCPeerConnection
  globalThis.RTCPeerConnection = Peer
  t.after(() => {
    globalThis.RTCPeerConnection = original
  })
  const signal = signaling(),
    transport = new WebRTCTransport()
  const connected = transport.connect(signal, { role: 'phone', signal: new AbortController().signal })
  await tick()
  signal.handler({ type: 'answer', sdp: 'answer', airpadReliable: 1 })
  await tick()
  const [input, commands] = Peer.last.channels
  input.open()
  commands.onclose()
  await assert.rejects(connected, /Reliable channel closed/)
  assert.equal(input.readyState, 'closed')
  assert.equal(transport.reliable, false)
})

test('screen negotiates renamed capabilities and accepts the named channels', async (t) => {
  const original = globalThis.RTCPeerConnection
  globalThis.RTCPeerConnection = Peer
  t.after(() => {
    globalThis.RTCPeerConnection = original
  })
  const signal = signaling()
  const transport = new WebRTCTransport()
  t.after(() => transport.disconnect())
  const connected = transport.connect(signal, { role: 'screen', signal: new AbortController().signal })
  signal.handler({ type: 'offer', sdp: 'offer', airpadReliable: 1, airpadDuplex: 1, airpadRelay: 1 })
  await tick()
  assert.equal(signal.sent[0].airpadReliable, 1)
  assert.equal(signal.sent[0].airpadDuplex, 1)
  assert.equal(signal.sent[0].airpadRelay, 1)
  const input = new Channel('airpad-input', { ordered: false, maxRetransmits: 0 })
  const commands = new Channel('airpad-commands')
  Peer.last.ondatachannel({ channel: input })
  Peer.last.ondatachannel({ channel: commands })
  input.open()
  commands.open()
  await connected
  assert.equal(transport.reliable, true)
  assert.equal(transport.duplexCommands, true)
  assert.equal(transport.relayCommands, true)
})
