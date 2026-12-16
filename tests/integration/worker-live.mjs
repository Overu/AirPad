// Run only against a local Wrangler instance with the test namespace.
import assert from 'node:assert/strict'
const origin = process.argv[2]
const call = (path, body, token, method = body ? 'POST' : 'GET') =>
  fetch(origin + '/rooms' + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: 'Bearer ' + token } : {})
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  })
const room = await (await call('', {})).json()
assert.match(room.code, /^\d{6}$/)
try {
  const join = await Promise.all(
    Array.from({ length: 6 }, () => call('/join', { code: room.code, invite: room.invite }))
  )
  assert.deepEqual(join.map((r) => r.status).sort(), [200, 409, 409, 409, 409, 409])
  const { token } = await join.find((r) => r.ok).json()
  const path = '/' + room.code + '/signals'
  const responses = await Promise.all(
    Array.from({ length: 12 }, (_, i) => call(path, { signal: { i } }, token))
  )
  assert.ok(responses.every((r) => r.ok))
  const { signals } = await (await call(path, undefined, room.token)).json()
  assert.equal(signals.length, 12)
  assert.equal(new Set(signals.map((s) => s.signal.i)).size, 12)
  assert.equal(new Set(signals.map((s) => s.id)).size, 12)
  assert.deepEqual((await (await call(path, undefined, token)).json()).signals, [])
  console.log('PASS · one of six concurrent joins and twelve unique concurrent signals')
} finally {
  assert.equal((await call('/' + room.code, undefined, room.token, 'DELETE')).status, 200)
}
