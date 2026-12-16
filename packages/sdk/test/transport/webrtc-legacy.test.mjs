import { test } from 'node:test'
import assert from 'node:assert/strict'
import { WebRTCTransport } from '../../src/transport/webrtc.mjs'
class PC {
  constructor() {
    this.remoteDescription = null
    this.connectionState = 'new'
    PC.last = this
    this.candidates = []
  }
  createDataChannel(name, options) {
    this.options = options
    return (this.channel = {
      readyState: 'connecting',
      bufferedAmount: 0,
      send(data) {
        this.data = data
      },
      close() {
        this.closed = true
      }
    })
  }
  async createOffer() {
    return { type: 'offer', sdp: 'offer' }
  }
  async setLocalDescription(d) {
    this.localDescription = d
  }
  async setRemoteDescription(d) {
    this.remoteDescription = d
  }
  async addIceCandidate(c) {
    this.candidates.push(c)
  }
  close() {
    this.closed = true
  }
}
globalThis.RTCPeerConnection = PC
const tick = () => new Promise((r) => setTimeout(r, 0))
test('Controller sends offer, opens unordered channel, drops on congestion and cleans up', async () => {
  let callback
  const sent = []
  const signaling = {
    send: async (v) => sent.push(v),
    onSignal(cb) {
      callback = cb
      return () => (callback = null)
    },
    onError() {
      return () => {}
    }
  }
  const transport = new WebRTCTransport()
  const connecting = transport.connect(signaling, { role: 'phone' })
  const pc = PC.last
  await tick()
  assert.deepEqual(pc.options, { ordered: false, maxRetransmits: 0 })
  assert.equal(sent[0].type, 'offer')
  callback({ type: 'candidate', candidate: { candidate: 'first' } })
  callback({ type: 'answer', sdp: 'x' })
  await tick()
  assert.equal(pc.candidates.length, 1)
  pc.channel.readyState = 'open'
  pc.channel.onopen()
  await connecting
  assert.equal(transport.send(new Uint8Array([1])), true)
  pc.channel.bufferedAmount = 3000
  assert.equal(transport.send(new Uint8Array([2])), false)
  transport.disconnect()
  assert.equal(pc.closed, true)
  assert.equal(callback, null)
})
test('Host waits without timeout until offer and abort cleans up', async () => {
  let cb
  const signal = new AbortController()
  const t = new WebRTCTransport({ timeoutMs: 5 })
  const p = t.connect(
    {
      send: async () => {},
      onSignal(f) {
        cb = f
        return () => (cb = null)
      },
      onError() {
        return () => {}
      }
    },
    { role: 'screen', signal: signal.signal }
  )
  await new Promise((r) => setTimeout(r, 15))
  assert.ok(cb)
  signal.abort()
  await assert.rejects(p, /aborted/)
  assert.equal(cb, null)
})
test('open detaches signaling and ignores late errors from a prior generation', async () => {
  let rejectSend, callback, errCallback
  const signaling = {
    send: (value) =>
      value.type === 'offer'
        ? Promise.resolve()
        : new Promise((_, reject) => {
            rejectSend = reject
          }),
    onSignal(cb) {
      callback = cb
      return () => (callback = null)
    },
    onError(cb) {
      errCallback = cb
      return () => (errCallback = null)
    }
  }
  const transport = new WebRTCTransport({ timeoutMs: 50 })
  const first = transport.connect(signaling, { role: 'phone' })
  const pc = PC.last
  await tick()
  const oldError = errCallback
  const oldCandidate = pc.onicecandidate
  callback({ type: 'answer', sdp: 'x' })
  await tick()
  oldCandidate({ candidate: { candidate: 'pending' } })
  pc.channel.readyState = 'open'
  pc.channel.onopen()
  await first
  assert.equal(callback, null)
  assert.equal(errCallback, null)
  oldError(new Error('late signal error'))
  assert.equal(pc.closed, undefined)
  oldCandidate({ candidate: { candidate: 'late' } })
  rejectSend(new Error('late'))
  await tick()
  assert.equal(transport.send(new Uint8Array([1])), true)
  transport.disconnect()
  const second = transport.connect(signaling, { role: 'phone' })
  const next = PC.last
  oldError(new Error('old'))
  await tick()
  assert.equal(next.closed, undefined)
  callback({ type: 'answer', sdp: 'x' })
  await tick()
  next.channel.readyState = 'open'
  next.channel.onopen()
  await second
  transport.disconnect()
})
