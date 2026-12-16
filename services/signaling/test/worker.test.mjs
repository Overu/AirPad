import { test } from 'node:test'
import assert from 'node:assert/strict'
import worker, { createMemoryNamespace } from '../src/worker.mjs'
const env = { ROOMS: createMemoryNamespace() }
const call = async (path, method = 'GET', body, token) =>
  worker.fetch(
    new Request('https://example.test' + path, {
      method,
      headers: {
        ...(token ? { authorization: 'Bearer ' + token } : {}),
        ...(body ? { 'content-type': 'application/json' } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {})
    }),
    env
  )
test('room is single-use, authenticated, isolated and deletes', async () => {
  const created = await (await call('/rooms', 'POST', {})).json()
  assert.match(created.code, /^\d{6}$/)
  const guest = await (await call('/rooms/join', 'POST', { code: created.code })).json()
  assert.notEqual(guest.token, created.token)
  assert.equal((await call('/rooms/join', 'POST', { code: created.code })).status, 409)
  assert.equal((await call(`/rooms/${created.code}/signals`)).status, 401)
  assert.equal(
    (await call(`/rooms/${created.code}/signals`, 'POST', { signal: { sdp: 'offer' } }, created.token))
      .status,
    200
  )
  assert.deepEqual(
    (await (await call(`/rooms/${created.code}/signals`, 'GET', undefined, guest.token)).json()).signals,
    [{ id: 1, signal: { sdp: 'offer' } }]
  )
  assert.deepEqual(
    (await (await call(`/rooms/${created.code}/signals`, 'GET', undefined, created.token)).json())
      .signals,
    []
  )
  assert.equal((await call(`/rooms/${created.code}`, 'DELETE', undefined, guest.token)).status, 200)
  assert.equal(
    (await call(`/rooms/${created.code}/signals`, 'GET', undefined, created.token)).status,
    404
  )
})
test('cross-origin requests require allowlist', async () => {
  const res = await worker.fetch(
    new Request('https://example.test/rooms', {
      method: 'POST',
      headers: { origin: 'https://evil.test' },
      body: '{}'
    }),
    env
  )
  assert.equal(res.status, 403)
})
test('QR invite is verified and join type is visible to the owner', async () => {
  const created = await (await call('/rooms', 'POST', {})).json()
  assert.match(created.invite, /^[0-9a-f]{64}$/)
  assert.equal((await call('/rooms/join', 'POST', { code: created.code, invite: 'bad' })).status, 403)
  const joined = await call('/rooms/join', 'POST', { code: created.code, invite: created.invite })
  assert.equal(joined.status, 200)
  const state = await (
    await call(`/rooms/${created.code}/signals`, 'GET', undefined, created.token)
  ).json()
  assert.equal(state.joined, 'qr')
})
test('manual join attempts are separately limited', async () => {
  const newEnv = { ROOMS: createMemoryNamespace() }
  for (let i = 0; i < 6; i++) {
    const res = await worker.fetch(
      new Request('https://example.test/rooms/join', {
        method: 'POST',
        body: JSON.stringify({ code: '012345' })
      }),
      newEnv
    )
    assert.equal(res.status, i === 5 ? 429 : 404)
  }
})
test('null body returns a client error', async () => {
  const res = await worker.fetch(
    new Request('https://example.test/rooms/join', { method: 'POST', body: 'null' }),
    { ROOMS: createMemoryNamespace() }
  )
  assert.equal(res.status, 400)
})

test('allowed ESM imports receive CORS headers without losing asset metadata', async () => {
  const origin = 'https://app.example.com'
  const res = await worker.fetch(
    new Request('https://airpad.example.com/airpad.js', { headers: { origin } }),
    {
      CORS_ORIGINS: origin,
      ASSETS: {
        fetch: async () =>
          new Response('export {}', {
            headers: { 'Content-Type': 'text/javascript', Vary: 'Accept-Encoding' }
          })
      }
    }
  )
  assert.equal(res.headers.get('access-control-allow-origin'), origin)
  assert.equal(res.headers.get('content-type'), 'text/javascript')
  assert.match(res.headers.get('vary'), /Accept-Encoding, Origin/i)
  assert.equal(await res.text(), 'export {}')
})
