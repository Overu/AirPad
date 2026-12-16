import { test } from 'node:test'
import assert from 'node:assert/strict'
import worker, { createMemoryNamespace } from '../src/worker.mjs'
const env = { ROOMS: createMemoryNamespace() }
async function call(path, method = 'GET', body, token) {
  const response = await worker.fetch(
    new Request('https://airpad.test/rooms/group' + path, {
      method,
      headers: token ? { authorization: 'Bearer ' + token } : {},
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    }),
    env
  )
  return [response.status, await response.json()]
}
test('group capacity, per-member isolation, lifecycle and authorization', async () => {
  const [, room] = await call('', 'POST', { maxControllers: 2 })
  const joins = await Promise.all(
    Array.from({ length: 3 }, () => call('/join', 'POST', { code: room.code, invite: room.invite }))
  )
  assert.deepEqual(joins.map((x) => x[0]).sort(), [200, 200, 409])
  const [a, b] = joins.filter((x) => x[0] === 200).map((x) => x[1])
  const root = '/' + room.code
  assert.equal((await call(root + '/members', 'GET', undefined, a.token))[0], 401)
  const path = root + '/members/' + a.id
  assert.equal(
    (await call(path + '/signals?generation=1', 'POST', { signal: { type: 'offer' } }, a.token))[0],
    200
  )
  assert.equal(
    (await call(root + '/members/' + b.id + '/signals?generation=1', 'GET', undefined, b.token))[1]
      .signals.length,
    0
  )
  assert.equal(
    (await call(path + '/signals?generation=1', 'GET', undefined, room.token))[1].signals[0].signal.type,
    'offer'
  )
  assert.equal((await call(path + '/resume', 'POST', { generation: 1 }, a.token))[1].generation, 2)
  assert.equal((await call(path + '?generation=1', 'DELETE', undefined, room.token))[0], 409)
  assert.equal((await call(root + '/lock', 'POST', { locked: true }, room.token))[0], 200)
  assert.equal((await call(path + '?generation=2', 'DELETE', undefined, room.token))[0], 200)
  assert.equal((await call('/join', 'POST', { code: room.code }))[0], 409)
  assert.equal((await call(root, 'DELETE', undefined, b.token))[0], 401)
  assert.equal((await call(root, 'DELETE', undefined, room.token))[0], 200)
})

test('pending joins expire despite repeated resumes, owner lease renews, ready members persist', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000000 })
  const [, room] = await call('', 'POST', { maxControllers: 3 })
  const [, pending] = await call('/join', 'POST', { code: room.code })
  const [, ready] = await call('/join', 'POST', { code: room.code, invite: room.invite })
  const root = '/' + room.code,
    pp = root + '/members/' + pending.id,
    rp = root + '/members/' + ready.id
  assert.equal((await call(rp + '/ready', 'POST', { generation: 1 }, room.token))[0], 200)
  assert.equal(
    (await call(rp + '/signals?generation=1', 'POST', { signal: { type: 'offer' } }, ready.token))[0],
    409
  )
  t.mock.timers.tick(40000)
  assert.equal((await call(pp + '/resume', 'POST', { generation: 1 }, pending.token))[1].generation, 2)
  await call(root + '/members', 'GET', undefined, room.token)
  t.mock.timers.tick(21000)
  assert.equal((await call(pp + '/resume', 'POST', { generation: 2 }, pending.token))[0], 404)
  assert.equal((await call(root + '/members', 'GET', undefined, room.token))[1].members.length, 1)
  assert.equal((await call(rp + '?generation=1', 'DELETE', undefined, ready.token))[0], 200)
  t.mock.timers.tick(120001)
  assert.equal((await call(root + '/members', 'GET', undefined, room.token))[0], 404)
})

test('owner removes a member after a racing resume without knowing its new generation', async () => {
  const [, room] = await call('', 'POST', { maxControllers: 1 })
  const [, member] = await call('/join', 'POST', { code: room.code, invite: room.invite })
  const path = '/' + room.code + '/members/' + member.id
  await call(path + '/resume', 'POST', { generation: 1 }, member.token)
  assert.equal((await call(path, 'DELETE', undefined, member.token))[0], 409)
  assert.equal((await call(path, 'DELETE', undefined, room.token))[0], 200)
})
