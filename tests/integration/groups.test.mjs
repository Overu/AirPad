import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Host, Controller, ServerlessRooms } from '@airpad/sdk'
import worker, { createMemoryNamespace } from '../../services/signaling/src/worker.mjs'

const endpoint = 'https://groups.test'
const invite = (room) => new URLSearchParams(new URL(room.url).hash.slice(1)).get('invite')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(fn, ms = 4500) {
  const end = Date.now() + ms
  while (!fn()) {
    if (Date.now() > end) assert.fail('Timed out: ' + fn)
    await sleep(15)
  }
}
function network(t, filter = (_, response) => response) {
  const env = { ROOMS: createMemoryNamespace() }
  t.mock.method(globalThis, 'fetch', async (url, init) =>
    filter(url, await worker.fetch(new Request(url, init), env))
  )
}
// The test wire replaces just the transport. Actual room polling and member authentication stay enabled.
function wires(reliable = false) {
  const pending = new Map(),
    all = []
  const factory = ({ role, controllerId, generation, roomId }) => {
    const key = roomId + '/' + controllerId + '/' + generation
    const wire = {
      role,
      controllerId,
      name: 'in-memory',
      ...(reliable
        ? {
            reliable: true,
            onReliableMessage(fn) {
              this.accept = fn
              return () => (this.accept = null)
            },
            sendReliable(data) {
              if (this.busy) return false
              this.last = data
              if (!this.drop) queueMicrotask(() => this.peer?.accept?.(data))
              return true
            }
          }
        : {}),
      onMessage(fn) {
        this.receive = fn
        return () => (this.receive = null)
      },
      onClose(fn) {
        this.closed = fn
        return () => (this.closed = null)
      },
      connect(signaling, { signal }) {
        return new Promise((resolve, reject) => {
          const other = pending.get(key)
          if (other) {
            pending.delete(key)
            other.peer = this
            this.peer = other
            other.ready()
            resolve()
          } else {
            this.ready = resolve
            pending.set(key, this)
            signal.addEventListener(
              'abort',
              () => {
                pending.delete(key)
                reject(signal.reason)
              },
              { once: true }
            )
          }
        })
      },
      send(data) {
        queueMicrotask(() => this.peer?.receive?.(data))
        return true
      },
      disconnect() {
        const p = this.peer
        this.peer = null
        queueMicrotask(() => p?.closed?.(new Error('channel lost')))
      }
    }
    all.push(wire)
    return wire
  }
  return { factory, all }
}
test('one host, two independent rooms, three controllers, broadcast, lock, remove and close', async (t) => {
  network(t)
  const { factory, all } = wires()
  const options = { endpoint, transportFactory: factory }
  const host = new Host(options),
    a = new Controller(options),
    b = new Controller(options),
    c = new Controller(options)
  t.after(async () => {
    await Promise.all([a.leave(), b.leave(), c.leave()])
    await host.close()
  })
  const [first, second] = await Promise.all([host.createRoom({ maxControllers: 2 }), host.createRoom()])
  const joins = []
  first.on('controllerJoined', (p) => joins.push(p.id))
  await Promise.all([
    a.joinRoom(first.code, invite(first)),
    b.joinRoom(first.code, invite(first)),
    c.joinRoom(second.code, invite(second))
  ])
  await until(() => joins.length === 2)
  assert.equal(host.getRooms().length, 2)
  assert.equal(a.reliable, false)
  assert.equal(a.command('no-fallback'), false)
  await assert.rejects(a.request('no-fallback'), { code: 'UNAVAILABLE' })
  assert.equal(first.getControllers().length, 2)
  assert.equal(second.getControllers().length, 1)
  assert.equal(first.getController(c.id), undefined)
  await assert.rejects(a.joinRoom(second.code), /Leave/)
  const extra = new Controller(options)
  await assert.rejects(extra.joinRoom(first.code, invite(first)), { status: 409 })
  const messages = []
  for (const phone of [a, b, c]) phone.on('message', (data) => messages.push([phone.id, data]))
  assert.equal(first.broadcast('start'), 2)
  await until(() => messages.length === 2)
  assert.ok(messages.every(([id, data]) => id !== c.id && data === 'start'))
  const move = []
  first.on('move', (p) => move.push(p))
  const wire = all.find((x) => x.role === 'screen' && x.controllerId === b.id)
  wire.receive(
    new TextEncoder().encode(
      JSON.stringify({
        seq: 20,
        state: {
          controllerId: c.id,
          roomId: second.id,
          active: true,
          n: 1,
          reset: 1,
          mode: 'A',
          profile: 'fast',
          x: 0.3,
          y: 0.7
        }
      })
    )
  )
  assert.equal(move[0].controllerId, b.id)
  assert.equal(move[0].roomId, first.id)
  const id = a.id
  await first.setLocked(true)
  await first.removeController(id)
  assert.equal(first.getController(id), undefined)
  await assert.rejects(extra.joinRoom(first.code, invite(first)), { status: 409 })
  await first.setLocked(false)
  await until(() => !a.id)
  await a.joinRoom(first.code, invite(first))
  assert.notEqual(a.id, id)
  await first.close()
  assert.deepEqual(host.getRooms(), [second])
  assert.equal(c.connected, true)
  await c.leave()
  await until(() => second.getControllers().length === 0)
  assert.equal(second.closed, false)
})
test('temporary readiness failure and lost resume response retain member ID and negotiated room', async (t) => {
  let attempts = 0,
    resumes = 0
  network(t, (url, response) => {
    if (url.endsWith('/ready') && ++attempts === 1) throw new TypeError('ready unavailable')
    if (url.endsWith('/resume') && ++resumes === 1) throw new TypeError('lost resume acknowledgement')
    return response
  })
  const { factory, all } = wires()
  const options = { endpoint, transportFactory: factory }
  const host = new Host(options),
    phone = new Controller(options)
  t.after(async () => {
    await phone.leave()
    await host.close()
  })
  const room = await host.createRoom()
  let count = 0
  room.on('controllerJoined', () => count++)
  await phone.joinRoom(room.code, invite(room))
  const id = phone.id,
    remote = room.getController(id)
  await until(() => attempts === 2)
  await room.setLocked(true)
  all.find((w) => w.role === 'phone').closed(new Error('lost'))
  await until(() => resumes >= 2 && phone.connected && remote.connected, 7000)
  assert.equal(phone.id, id)
  assert.equal(room.getController(id), remote)
  assert.equal(count, 1)
  assert.equal(all.length, 4)
})
test('manual approval rejects only that request and close cancels pending admission', async (t) => {
  network(t)
  const service = new ServerlessRooms({ endpoint })
  let approvals = 0
  const host = new Host({
    signaling: service,
    confirmJoin: () => {
      approvals++
      return false
    }
  })
  t.after(() => host.close())
  const room = await host.createRoom()
  const rejected = await service.joinRoom(room.code)
  await until(() => approvals === 1)
  await assert.rejects(rejected.resume(), { status: 404 })
  assert.equal(room.getControllers().length, 0)
  let allow
  const other = await host.createRoom({ confirmJoin: () => new Promise((resolve) => (allow = resolve)) })
  await service.joinRoom(other.code)
  await until(() => allow)
  await other.close()
  allow(true)
  await sleep(20)
  assert.equal(other.getControllers().length, 0)
})
test('pluggable signaling: simultaneous close cannot orphan an in-flight creation or join', async () => {
  let resolveCreate,
    resolveJoin,
    closed = 0,
    left = 0
  const signaling = {
    createRoom: () => new Promise((r) => (resolveCreate = r)),
    joinRoom: () => new Promise((r) => (resolveJoin = r))
  }
  const host = new Host({ signaling }),
    phone = new Controller({ signaling })
  const creating = host.createRoom()
  const joining = phone.joinRoom('123456')
  await phone.leave()
  await host.close()
  resolveCreate({ close: async () => closed++ })
  resolveJoin({ leave: async () => left++ })
  await assert.rejects(creating, /closed/)
  await assert.rejects(joining, /cancelled/)
  assert.equal(closed, 1)
  assert.equal(left, 1)
})

test('existing single-use rooms accept the new Controller signaling path', async (t) => {
  network(t)
  const { ServerlessSignaling } = await import('@airpad/sdk')
  const owner = new ServerlessSignaling({ endpoint })
  const info = await owner.createRoom()
  const guest = await new ServerlessRooms({ endpoint }).joinRoom(info.code, info.invite)
  t.after(async () => {
    await guest.leave()
    await owner.close()
  })
  const received = new Promise((resolve) => owner.onSignal(resolve))
  await guest.channel().send({ type: 'offer' })
  assert.equal((await received).type, 'offer')
  assert.equal(guest.resume, undefined)
})

async function reliablePair(t) {
  network(t)
  const { factory, all } = wires(true)
  const options = { endpoint, transportFactory: factory }
  const host = new Host(options),
    phone = new Controller(options)
  t.after(async () => {
    await phone.leave()
    await host.close()
  })
  const room = await host.createRoom()
  await phone.joinRoom(room.code, invite(room))
  const remote = room.getController(phone.id)
  await until(() => remote?.reliable)
  const wire = all.find((x) => x.role === 'phone')
  return { host, room, phone, remote, wire }
}
test('ordered commands derive identity from the link, reject replays and never cross rooms', async (t) => {
  const { host, room, phone, remote, wire } = await reliablePair(t)
  const other = await host.createRoom()
  const global = [],
    local = [],
    device = [],
    elsewhere = []
  host.on('command', (e) => global.push(e))
  room.on('command', (e) => local.push(e))
  remote.on('command', (e) => device.push(e))
  other.on('command', (e) => elsewhere.push(e))
  const payload = { pointer: { x: 0.35, y: 0.65, frame: 1 }, controllerId: 'spoof' }
  assert.equal(phone.pointer, null)
  assert.ok(phone.command('click', payload))
  payload.pointer.x = 0.9
  await until(() => global.length === 1)
  const first = global[0]
  assert.equal(first.controllerId, phone.id)
  assert.equal(first.roomId, room.id)
  assert.equal(first.payload.pointer.x, 0.35)
  assert.equal(first.request, false)
  const forged = JSON.parse(new TextDecoder().decode(wire.last))
  const inject = (data) => wire.peer.accept(new TextEncoder().encode(JSON.stringify(data)))
  inject(forged)
  inject({ ...forged, sequence: 2, name: '' })
  inject({ ...forged, sequence: 2, roomId: other.id, controllerId: 'fake', id: 'fake' })
  inject(forged)
  wire.peer.receive(new TextEncoder().encode(JSON.stringify({ ...forged, sequence: 3 })))
  wire.peer.accept(new Uint8Array(4097))
  wire.peer.accept(new Uint8Array([34]))
  assert.deepEqual(
    global.map((x) => x.sequence),
    [1, 2]
  )
  assert.equal(global[1].controllerId, phone.id)
  assert.equal(global[1].roomId, room.id)
  assert.notEqual(global[1].id, 'fake')
  assert.deepEqual(global, device)
  assert.deepEqual(local, device)
  assert.deepEqual(elsewhere, [])
})
test('out of order results, duplicate delivery, failure, unregister and backpressure', async (t) => {
  const { room, phone, wire } = await reliablePair(t)
  let executions = 0,
    resolveFirst
  const fn = (e) => {
    executions++
    return e.payload === 1 ? new Promise((r) => (resolveFirst = r)) : e.payload
  }
  const off = room.handle('select', fn)
  assert.throws(() => room.handle('select', fn), /already/)
  const one = phone.request('select', 1)
  const two = phone.request('select', 2)
  assert.equal(await two, 2)
  wire.peer.accept(wire.last)
  assert.equal(executions, 2)
  resolveFirst(1)
  assert.equal(await one, 1)
  off()
  await assert.rejects(phone.request('select'), { code: 'UNHANDLED' })
  room.handle('select', () => {
    throw Error('private handler data')
  })
  off()
  await assert.rejects(phone.request('select'), { code: 'HANDLER_FAILED' })
  room.handle('large', () => 'x'.repeat(4096))
  await assert.rejects(phone.request('large'), { code: 'INVALID_RESULT' })
  assert.throws(() => phone.command('large', 'x'.repeat(4096)), RangeError)
  assert.throws(() => phone.command(' '), TypeError)
  await assert.rejects(phone.request('select', null, { timeoutMs: 0 }), RangeError)
  wire.busy = true
  assert.equal(phone.command('select'), false)
  await assert.rejects(phone.request('select'), { code: 'BUSY' })
})
test('timeouts abort handlers, disconnect rejects pending requests and reconnect does not replay', async (t) => {
  const { phone, room, remote, wire } = await reliablePair(t)
  let runs = 0,
    aborts = 0
  const events = []
  remote.on('command', (e) => events.push(e))
  room.handle(
    'wait',
    (_, signal) =>
      new Promise((resolve) => {
        runs++
        signal.onabort = () => {
          aborts++
          resolve('too late')
        }
      })
  )
  await assert.rejects(phone.request('wait', null, { timeoutMs: 30 }), { code: 'TIMEOUT' })
  await until(() => aborts === 1)
  const pending = phone.request('wait')
  await until(() => runs === 2)
  const oldReceiver = wire.peer.accept,
    last = wire.last
  wire.closed(new Error('channel closed'))
  await assert.rejects(pending, { code: 'DISCONNECTED' })
  assert.equal(phone.command('click'), false)
  await until(() => phone.reliable && remote.reliable)
  assert.equal(aborts, 2)
  oldReceiver(last)
  room.handle('check', () => true)
  assert.equal(await phone.request('check'), true)
  assert.equal(events.length, 3)
  assert.notEqual(events[0].id, events[2].id)
  assert.equal(runs, 2)
})
test('latest input state is isolated, repeated heartbeats coalesce and loss releases held buttons', async (t) => {
  const { phone, room, host, remote, wire } = await reliablePair(t)
  const a = [],
    b = [],
    c = []
  remote.on('inputState', (e) => a.push(e))
  room.on('inputState', (e) => b.push(e))
  host.on('inputState', (e) => c.push(e))
  assert.throws(() => phone.setInputState({ x: NaN }), TypeError)
  const state = { held: true, x: 0.25 }
  assert.equal(phone.setInputState(state), true)
  state.x = 1
  await until(() => a.length === 1)
  assert.deepEqual(remote.inputState, { held: true, x: 0.25 })
  phone.setInputState({ x: 0.25, held: true })
  await sleep(490)
  assert.equal(c.length, 1)
  wire.peer.closed(new Error('lost'))
  assert.equal(a.length, 2)
  assert.deepEqual(a[1].state, {})
  assert.deepEqual(a, b)
  assert.deepEqual(a, c)
  assert.equal(a[0].controllerId, phone.id)
})

test('a delayed click past the deadline on the Host clock never reaches the handler or observers', async (t) => {
  const { phone, room, wire } = await reliablePair(t)
  let calls = 0
  room.on('command', () => calls++)
  room.handle('click', () => calls++)
  wire.drop = true
  await assert.rejects(phone.request('click', {}, { timeoutMs: 25 }), { code: 'TIMEOUT' })
  const frame = wire.last
  assert.ok(Number.isFinite(JSON.parse(new TextDecoder().decode(frame)).deadline))
  await sleep(15)
  wire.peer.accept(frame)
  assert.equal(calls, 0)
})

test('bidirectional requests with equal sequence numbers and distinct event identities', async (t) => {
  const { phone, room, remote } = await reliablePair(t)
  const incoming = [],
    outgoing = []
  phone.on('command', (event) => incoming.push(event))
  room.on('command', (event) => outgoing.push(event))
  phone.handle('status', () => ({ ready: true }))
  room.handle('status', () => ({ ready: false }))
  const [a, b] = await Promise.all([remote.request('status'), phone.request('status')])
  assert.deepEqual(a, { ready: true })
  assert.deepEqual(b, { ready: false })
  assert.equal(incoming[0].sequence, outgoing[0].sequence)
  assert.notEqual(incoming[0].id, outgoing[0].id)
  assert.equal(incoming[0].roomId, room.id)
  assert.equal(incoming[0].controllerId, phone.id)
  assert.equal(remote.command('flash', { color: 'red' }), true)
  await until(() => incoming.length === 2)
  assert.deepEqual(incoming[1].payload, { color: 'red' })
})

test('reverse request aborts and old packets do not execute after reconnect', async (t) => {
  const { phone, remote, wire } = await reliablePair(t)
  let runs = 0,
    aborted = 0
  phone.handle(
    'wait',
    (_, signal) =>
      new Promise((resolve) => {
        runs++
        signal.addEventListener(
          'abort',
          () => {
            aborted++
            resolve(false)
          },
          { once: true }
        )
      })
  )
  const pending = remote.request('wait')
  await until(() => runs === 1)
  const oldReceive = wire.accept
  const oldFrame = wire.peer.last
  wire.closed(new Error('disconnect'))
  await assert.rejects(pending, { code: 'DISCONNECTED' })
  await until(() => phone.reliable && remote.reliable)
  assert.equal(aborted, 1)
  oldReceive(oldFrame)
  assert.equal(runs, 1)
})

test('room and host broadcasts isolate targets and aggregate individual outcomes', async (t) => {
  network(t)
  const { factory } = wires(true)
  const options = { endpoint, transportFactory: factory }
  const host = new Host(options),
    a = new Controller(options),
    b = new Controller(options),
    c = new Controller(options)
  t.after(async () => {
    await Promise.all([a.leave(), b.leave(), c.leave()])
    await host.close()
  })
  const [first, second] = await Promise.all([host.createRoom(), host.createRoom()])
  await Promise.all([
    a.joinRoom(first.code, invite(first)),
    b.joinRoom(first.code, invite(first)),
    c.joinRoom(second.code, invite(second))
  ])
  await until(
    () =>
      first.getControllers().every((p) => p.reliable) && second.getControllers().every((p) => p.reliable)
  )
  const seen = []
  for (const p of [a, b, c])
    p.on('command', (e) => {
      if (e.name === 'broadcast') seen.push(p.id)
    })
  assert.equal(first.broadcastCommand('broadcast', null, { targets: [a.id, a.id] }), 1)
  await until(() => seen.length === 1)
  assert.deepEqual(seen, [a.id])
  assert.equal(first.broadcastCommand('broadcast', null, { targets: [] }), 0)
  assert.equal(host.broadcastCommand('broadcast'), 3)
  await until(() => seen.length === 4)
  a.handle('prepare', () => ({ ready: true }))
  b.handle('prepare', () => new Promise(() => {}))
  c.handle('prepare', () => ({ ready: false }))
  const updates = []
  const result = await first.broadcastRequest(
    'prepare',
    {},
    {
      targets: [b.id, a.id, a.id, c.id, 'unknown'],
      timeoutMs: 80,
      onResult: (value) => updates.push(value)
    }
  )
  assert.equal(result.total, 4)
  assert.equal(result.succeeded, 1)
  assert.equal(result.failed, 3)
  assert.deepEqual(
    result.results.map((x) => x.controllerId),
    [b.id, a.id, c.id, 'unknown']
  )
  assert.equal(result.results[0].error, 'TIMEOUT')
  assert.equal(result.results[1].data.ready, true)
  assert.equal(result.results[2].error, 'UNAVAILABLE')
  assert.equal(result.results[3].error, 'UNAVAILABLE')
  assert.equal(updates.length, 4)
  assert.equal(updates.at(-1).controllerId, b.id)
  const all = await host.broadcastRequest('prepare', {}, { timeoutMs: 80 })
  assert.equal(all.total, 3)
  assert.equal(all.succeeded, 2)
  assert.equal(all.failed, 1)
})

test('an upstream-only peer remains usable for upstream requests and receives no reverse commands', async (t) => {
  const { room, remote, phone, wire } = await reliablePair(t)
  wire.duplexCommands = wire.peer.duplexCommands = false
  assert.equal(remote.canReceiveCommands, false)
  assert.equal(phone.canReceiveCommands, false)
  assert.equal(remote.reliable, true)
  assert.equal(remote.command('flash'), false)
  assert.equal(room.broadcastCommand('flash'), 0)
  await assert.rejects(remote.request('check'), { code: 'UNAVAILABLE' })
  const report = await room.broadcastRequest('check')
  assert.equal(report.results[0].error, 'UNAVAILABLE')
  room.handle('click', () => true)
  assert.equal(await phone.request('click'), true)
})

test('reverse command frames cannot forge addresses, repeat or arrive past the sampled deadline', async (t) => {
  const { room, host, remote, phone, wire } = await reliablePair(t)
  const seen = []
  phone.on('command', (e) => seen.push(e))
  remote.command('first')
  await until(() => seen.length === 1)
  const frame = JSON.parse(new TextDecoder().decode(wire.peer.last))
  const inject = (value) => wire.accept(new TextEncoder().encode(JSON.stringify(value)))
  inject(frame)
  inject({ ...frame, sequence: 2, source: 'controller', roomId: 'wrong', controllerId: 'wrong' })
  assert.equal(seen.length, 2)
  assert.equal(seen[1].roomId, room.id)
  assert.equal(seen[1].controllerId, phone.id)
  assert.equal(seen[1].source, 'host')
  inject({ ...frame, sequence: 3, type: 'request', timeoutMs: 100, deadline: 0 })
  assert.equal(seen.length, 2)
  for (const invalid of [null, [], { targets: undefined }, { targets: null }, { targets: 'all' }])
    assert.throws(() => room.broadcastCommand('no', null, invalid), TypeError)
  assert.throws(() => host.broadcastCommand('no', null, { targets: [] }), TypeError)
  await assert.rejects(host.broadcastRequest('no', null, { targets: [phone.id] }), TypeError)
  assert.deepEqual(await room.broadcastRequest('no', null, { targets: [] }), {
    total: 0,
    succeeded: 0,
    failed: 0,
    results: []
  })
  await room.removeController(phone.id)
  assert.equal(remote.command('no'), false)
  await assert.rejects(remote.request('no'), { code: 'UNAVAILABLE' })
  assert.equal(seen.length, 2)
})

test('relay is disabled by default and cannot target self or another room', async (t) => {
  network(t)
  const { factory } = wires(true)
  const options = { endpoint, transportFactory: factory }
  const host = new Host(options),
    a = new Controller(options),
    b = new Controller(options)
  t.after(async () => {
    await Promise.all([a.leave(), b.leave()])
    await host.close()
  })
  const [first, second] = await Promise.all([host.createRoom(), host.createRoom()])
  await Promise.all([a.joinRoom(first.code, invite(first)), b.joinRoom(second.code, invite(second))])
  assert.deepEqual(a.getPeers(), [])
  await assert.rejects(a.commandTo(b.id, 'wave'))
  await assert.rejects(a.commandTo(a.id, 'wave'))
  await assert.rejects(a.requestTo(b.id, 'invite'))
  await assert.rejects(a.broadcastCommand('wave'))
})

test('relay discovers same-room peers, authenticates origin and returns target replies', async (t) => {
  network(t)
  const { factory } = wires(true)
  const options = { endpoint, transportFactory: factory }
  const host = new Host(options),
    a = new Controller(options),
    b = new Controller(options),
    c = new Controller(options)
  t.after(async () => {
    await Promise.all([a.leave(), b.leave(), c.leave()])
    await host.close()
  })
  const room = await host.createRoom({
    relay: {
      enabled: true,
      discovery: true,
      maxPerSecond: 20,
      authorize: ({ name, targetId }) => name !== 'denied' && targetId !== c.id
    }
  })
  const other = await host.createRoom()
  const joined = []
  a.on('peerJoined', (peer) => joined.push(peer.id))
  await Promise.all([
    a.joinRoom(room.code, invite(room)),
    b.joinRoom(room.code, invite(room)),
    c.joinRoom(room.code, invite(room))
  ])
  await until(() => a.getPeers().length === 2 && b.getPeers().length === 2)
  assert.ok(a.getPeers().every((p) => p.id !== a.id && p.connected))
  assert.ok(joined.includes(b.id))
  const incoming = [],
    hostEvents = []
  b.on('command', (event) => incoming.push(event))
  host.on('command', (event) => hostEvents.push(event))
  assert.equal(await a.commandTo(b.id, 'wave', { message: 'hello', senderId: 'forged' }), true)
  await until(() => incoming.length === 1)
  assert.equal(incoming[0].source, 'controller')
  assert.equal(incoming[0].relayed, true)
  assert.equal(incoming[0].senderId, a.id)
  assert.equal(incoming[0].targetId, b.id)
  assert.equal(incoming[0].controllerId, b.id)
  assert.equal(incoming[0].roomId, room.id)
  assert.equal(hostEvents.length, 0)
  b.handle('invite', (event) => ({ accepted: event.senderId === a.id }))
  assert.deepEqual(await a.requestTo(b.id, 'invite', {}, { timeoutMs: 2000 }), { accepted: true })
  await assert.rejects(a.commandTo(c.id, 'wave'))
  await assert.rejects(a.commandTo(b.id, 'denied'))
  await assert.rejects(a.commandTo(a.id, 'wave'))
  assert.equal(await a.broadcastCommand('wave'), 1)
  await until(() => incoming.length === 3)
  assert.equal(other.getControllers().length, 0)
  const left = []
  a.on('peerLeft', (peer) => left.push(peer.id))
  const old = b.id
  await b.leave()
  await until(() => left.includes(old) && !a.getPeers().some((p) => p.id === old))
})

test('relay checks membership again after asynchronous authorization', async (t) => {
  network(t)
  const { factory } = wires(true)
  const options = { endpoint, transportFactory: factory }
  const host = new Host(options),
    a = new Controller(options),
    b = new Controller(options)
  t.after(async () => {
    await Promise.all([a.leave(), b.leave()])
    await host.close()
  })
  let approve
  const room = await host.createRoom({
    relay: {
      enabled: true,
      discovery: true,
      authorize: () =>
        new Promise((resolve) => {
          approve = resolve
        })
    }
  })
  await Promise.all([a.joinRoom(room.code, invite(room)), b.joinRoom(room.code, invite(room))])
  await until(() => a.getPeers().some((p) => p.id === b.id))
  let delivered = 0
  b.on('command', () => delivered++)
  const pending = a.commandTo(b.id, 'wave')
  await until(() => approve)
  await room.removeController(b.id)
  approve(true)
  await assert.rejects(pending)
  assert.equal(delivered, 0)
})

async function relayPair(t, relay) {
  network(t)
  const { factory, all } = wires(true)
  const config = { endpoint, transportFactory: factory }
  const host = new Host(config),
    a = new Controller(config),
    b = new Controller(config)
  t.after(async () => {
    await Promise.all([a.leave(), b.leave()])
    await host.close()
  })
  const room = await host.createRoom({ relay })
  await Promise.all([a.joinRoom(room.code, invite(room)), b.joinRoom(room.code, invite(room))])
  await until(() => room.getControllers().filter((c) => c.canReceiveCommands).length === 2)
  const wire = (p) => all.find((w) => w.role === 'phone' && w.controllerId === p.id)
  return { host, room, a, b, wire, config }
}

test('relay limits are per sender, discovery is opt-in and v0.6 peers keep direct commands', async (t) => {
  const { host, room, a, b, wire } = await relayPair(t, { enabled: true, maxPerSecond: 1 })
  await assert.rejects(host.createRoom({ relay: { enabled: true, maxPerSecond: 0 } }), RangeError)
  assert.deepEqual(a.getPeers(), [])
  assert.equal(await a.commandTo(b.id, 'wave'), true)
  await assert.rejects(a.requestTo(b.id, 'x'), { code: 'RATE_LIMITED' })
  assert.equal(await b.commandTo(a.id, 'wave'), true)
  wire(a).relayCommands = wire(a).peer.relayCommands = false
  await assert.rejects(a.commandTo(b.id, 'wave'), { code: 'UNAVAILABLE' })
  a.handle('legacy', (e) => e.source)
  assert.equal(await room.getController(a.id).request('legacy'), 'host')
})

test('relay sender comes from its connection, rejects self, mixed rooms and injected host-only packets', async (t) => {
  const { host, room, a, b, wire, config } = await relayPair(t, { enabled: true, discovery: true })
  const other = await host.createRoom({ relay: { enabled: true, discovery: true } })
  const c = new Controller(config)
  t.after(() => c.leave())
  await c.joinRoom(other.code, invite(other))
  await assert.rejects(a.commandTo(c.id, 'wave'), { code: 'UNAVAILABLE' })
  await until(() => a.getPeers().length === 1)
  assert.deepEqual(
    a.getPeers().map((p) => p.id),
    [b.id]
  )
  const outgoing = wire(a),
    seen = []
  b.on('command', (event) => seen.push(event))
  const inject = (data) => outgoing.peer.accept(new TextEncoder().encode(JSON.stringify(data)))
  const forged = {
    sequence: 22,
    type: 'relay',
    name: 'wave',
    action: 'command',
    senderId: c.id,
    roomId: other.id,
    targetId: b.id,
    timestamp: Date.now(),
    timeoutMs: 1000
  }
  inject(forged)
  inject(forged)
  inject({ ...forged, sequence: 23, targetId: a.id })
  inject({ ...forged, sequence: 24, type: 'peerCommand' })
  inject({
    ...forged,
    sequence: 25,
    type: 'directory',
    peers: [{ id: 'fake', connected: true, name: 'fake' }]
  })
  await sleep(20)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].senderId, a.id)
  assert.equal(seen[0].roomId, room.id)
  assert.equal(seen[0].targetId, b.id)
  assert.equal(await b.broadcastCommand('wave'), 1)
})

test('relay aborts invitation after source loss and updates discovery through reconnect', async (t) => {
  const { a, b, wire } = await relayPair(t, { enabled: true, discovery: true })
  await until(() => b.getPeers().length === 1)
  const id = a.id,
    changes = []
  b.on('peerChanged', (p) => changes.push([p.id, p.connected]))
  let started = false,
    aborted = false
  b.handle(
    'wait',
    (_, signal) =>
      new Promise((resolve) => {
        started = true
        signal.onabort = () => {
          aborted = true
          resolve(false)
        }
      })
  )
  const pending = a.requestTo(b.id, 'wait', {}, { timeoutMs: 8000 })
  await until(() => started)
  wire(a).closed(new Error('lost'))
  await assert.rejects(pending, { code: 'DISCONNECTED' })
  assert.deepEqual(a.getPeers(), [])
  await until(() => aborted && changes.length >= 2)
  assert.deepEqual(changes, [
    [id, false],
    [id, true]
  ])
  await until(() => a.getPeers().length === 1)
  b.handle('echo', (e) => e.payload)
  assert.deepEqual(await a.requestTo(b.id, 'echo', { value: 5 }), { value: 5 })
})

test('late authorization cannot execute an expired relay, failures return to the original sender', async (t) => {
  let allow
  const { a, b } = await relayPair(t, {
    enabled: true,
    authorize: ({ name }) => (name === 'late' ? new Promise((r) => (allow = r)) : true)
  })
  const seen = []
  b.on('command', (e) => seen.push(e.name))
  const pending = a.requestTo(b.id, 'late', {}, { timeoutMs: 75 })
  await assert.rejects(pending, { code: 'TIMEOUT' })
  allow(true)
  await assert.rejects(a.requestTo(b.id, 'missing'), { code: 'UNHANDLED' })
  assert.deepEqual(seen, ['missing'])
})

function inputProvider(read, overrides = {}) {
  return { start() {}, stop() {}, reset() {}, destroy() {}, read, ...overrides }
}
test('input plugins combine immutable per-device frames independently of legacy state and expire without fresh samples', async (t) => {
  const { host, room, phone, remote, wire } = await reliablePair(t)
  const events = [],
    other = [],
    local = []
  host.on('input', (ev) => events.push(ev))
  room.on('input', (ev) => other.push(ev))
  remote.on('input', (ev) => local.push(ev))
  const vector = { x: 0.42, y: -0.35 }
  phone.setInputRate(30)
  const remove = phone.addInput(
    'tilt',
    inputProvider(() => vector)
  )
  phone.addInput(
    'throttle',
    inputProvider(() => 1)
  )
  phone.setInputState({ held: true })
  await until(() => events.length >= 3)
  const first = events[0]
  assert.deepEqual(first, {
    controllerId: phone.id,
    roomId: room.id,
    state: { throttle: 1, tilt: { x: 0.42, y: -0.35 } },
    reason: 'sample'
  })
  assert.ok(Object.isFrozen(first.state.tilt))
  assert.equal(remote.inputState.held, true)
  vector.x = 0
  await until(() => remote.inputs.tilt.x === 0)
  assert.equal(first.state.tilt.x, 0.42)
  remove()
  await until(() => !remote.inputs.tilt)
  const send = wire.send
  let late
  wire.send = function (data) {
    if (JSON.parse(new TextDecoder().decode(data)).controls) {
      late ??= data
      return true
    }
    return send.call(this, data)
  }
  await until(() => events.at(-1).reason === 'timeout')
  await sleep(500)
  assert.deepEqual(remote.inputs, {})
  assert.equal(remote.inputState.held, true)
  assert.equal(events.filter((e) => e.reason === 'timeout').length, 1)
  assert.deepEqual(events, other)
  assert.deepEqual(events, local)
  wire.peer.receive(late)
  assert.deepEqual(remote.inputs, {})
  wire.send = send
  await until(() => remote.inputs.throttle === 1)
  phone.removeInput('throttle')
  await until(() => !Object.keys(remote.inputs).length)
  assert.equal(events.at(-1).reason, 'sample')
})
test('input plugin startup failures and late completions release resources without affecting replacement', async (t) => {
  const { phone, remote } = await reliablePair(t)
  const errors = []
  phone.on('inputError', (e) => errors.push(e.message))
  let listening = 0,
    release,
    disposed = 0
  for (const async of [false, true]) {
    const key = async ? 'late' : 'early'
    phone.addInput(
      key,
      inputProvider(() => 7, {
        start() {
          listening++
          if (async) return Promise.reject(new Error(key))
          throw new Error(key)
        },
        stop() {
          listening--
        }
      })
    )
  }
  await until(() => errors.length === 2)
  assert.deepEqual(errors, ['early', 'late'])
  assert.equal(listening, 0)
  const slow = inputProvider(() => -1, {
    start() {
      return new Promise((resolve) => (release = resolve))
    },
    destroy() {
      disposed++
    }
  })
  const old = phone.addInput('steering', slow)
  old()
  assert.throws(() => phone.addInput('wheel', slow), TypeError)
  phone.addInput(
    'steering',
    inputProvider(() => 0.75)
  )
  old()
  release()
  await until(() => remote.inputs.steering === 0.75 && disposed === 1)
  assert.deepEqual(remote.inputs, { steering: 0.75 })
  let bad = true
  const off = phone.addInput(
    'sensor',
    inputProvider(() => (bad ? NaN : 1))
  )
  await until(() => errors.length > 2)
  assert.deepEqual(remote.inputs, {})
  bad = false
  await until(() => remote.inputs.sensor === 1)
  off()
})
test('input plugins register before joining, release on disconnect, and restart on a fresh connection', async (t) => {
  network(t)
  const { factory, all } = wires()
  const options = { endpoint, transportFactory: factory }
  const h = new Host(options),
    phone = new Controller({ ...options, inputHz: 20 })
  t.after(async () => {
    await phone.leave()
    await h.close()
  })
  await assert.rejects(h.createRoom({ inputTimeoutMs: 0 }), RangeError)
  const room = await h.createRoom({ inputTimeoutMs: 550 })
  let starts = 0,
    stops = 0,
    value = 1
  const events = []
  room.on('input', (e) => events.push(e))
  phone.addInput(
    'throttle',
    inputProvider(() => value, {
      start() {
        starts++
      },
      reset() {
        value = 0
      },
      stop() {
        stops++
      }
    })
  )
  assert.equal(starts, 0)
  await phone.joinRoom(room.code, invite(room))
  await until(() => events.at(-1)?.state.throttle === 1)
  const id = phone.id
  all.find((x) => x.role === 'phone').closed(new Error('lost'))
  await until(() => events.some((e) => e.reason === 'disconnect'))
  assert.equal(stops, 1)
  await until(() => events.at(-1)?.state.throttle === 0, 6000)
  assert.equal(starts, 2)
  assert.equal(phone.id, id)
  await phone.leave()
  assert.equal(stops, 2)
})

test('three sampled controllers keep independent origins, deadlines and room isolation', async (t) => {
  network(t)
  const { factory, all } = wires(true)
  const options = { endpoint, transportFactory: factory }
  const host = new Host(options)
  const phones = [new Controller(options), new Controller(options), new Controller(options)]
  t.after(async () => {
    await Promise.all(phones.map((p) => p.leave()))
    await host.close()
  })
  const race = await host.createRoom({ inputTimeoutMs: 150 }),
    ball = await host.createRoom()
  const racing = [],
    rolling = []
  race.on('input', (e) => racing.push(e))
  ball.on('input', (e) => rolling.push(e))
  for (const [idx, p] of phones.entries())
    p.addInput(
      idx === 2 ? 'tilt' : 'steering',
      inputProvider(() => (idx === 2 ? { x: 0.5, y: -1 } : idx === 0 ? -1 : 1))
    )
  await Promise.all(
    phones.map((p, i) => {
      const r = i === 2 ? ball : race
      return p.joinRoom(r.code, invite(r))
    })
  )
  await until(() => racing.length >= 5 && rolling.length >= 3)
  const [a, b, c] = phones
  assert.equal(race.getController(a.id).inputs.steering, -1)
  assert.equal(race.getController(b.id).inputs.steering, 1)
  assert.equal(ball.getController(c.id).inputs.tilt.x, 0.5)
  const wire = all.find((w) => w.role === 'phone' && w.controllerId === a.id)
  wire.send = () => true
  await until(() => racing.some((e) => e.controllerId === a.id && e.reason === 'timeout'))
  assert.deepEqual(race.getController(a.id).inputs, {})
  assert.equal(race.getController(b.id).inputs.steering, 1)
  assert.ok(racing.every((e) => e.roomId === race.id && e.controllerId !== c.id))
  assert.ok(rolling.every((e) => e.roomId === ball.id && e.controllerId === c.id))
})

test('Xbox plugin streams through the SDK and stale inputs return to neutral', async (t) => {
  const { GamepadInput, neutral, readGamepad } = await import('@airpad/gamepad')
  const { VirtualGamepads } = await import('@airpad/virtual-gamepad')
  network(t)
  const { factory, all } = wires()
  const options = { endpoint, transportFactory: factory }
  const host = new Host(options)
  const phone = new Controller({ ...options, inputHz: 60 })
  const input = new GamepadInput()
  phone.addInput('gamepad', input)
  t.after(async () => {
    await phone.leave()
    await host.close()
  })
  const room = await host.createRoom({ inputTimeoutMs: 200, maxControllers: 4 })
  const reports = []
  const output = new VirtualGamepads(async (pads) => reports.push(pads), assert.fail)
  room.on('input', ({ controllerId, state }) => output.update(controllerId, readGamepad(state)))
  await phone.joinRoom(room.code, invite(room))
  const id = phone.id
  await until(() => readGamepad(room.getController(id)?.inputs ?? {}))
  assert.equal(reports.length, 0)
  output.enable(id)
  input.setButton('south', true)
  input.setStick('right', 0.6, -0.3)
  input.setTrigger('left', 0.75)
  await until(() => reports.at(-1)?.[0].buttons === 4096)
  assert.deepEqual(reports.at(-1), [{ ...neutral, id, buttons: 4096, rx: 0.6, ry: -0.3, lt: 0.75 }])
  const wire = all.find((w) => w.role === 'phone')
  wire.send = () => false
  await until(() => reports.at(-1)[0].buttons === 0)
  assert.deepEqual(reports.at(-1), [{ ...neutral, id }])
})
