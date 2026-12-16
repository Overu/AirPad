const json = (value, status = 200) =>
  Response.json(value, { status, headers: { 'cache-control': 'no-store' } })
const random = (n) =>
  Array.from(crypto.getRandomValues(new Uint8Array(n)), (x) => x.toString(16).padStart(2, '0')).join('')
export async function group(storage, action, method, body, token, query) {
  const now = Date.now()
  let room = await storage.get('room')
  if (room && room.expiresAt <= now) {
    await storage.delete('room')
    room = null
  }
  if (action === 'create') {
    if (room) return json({ error: 'occupied' }, 409)
    if (!Number.isInteger(body.maxControllers) || body.maxControllers < 1 || body.maxControllers > 16)
      return json({ error: 'invalid_capacity' }, 400)
    room = {
      kind: 'group',
      code: body.code,
      roomId: random(16),
      owner: random(32),
      invite: random(32),
      maxControllers: body.maxControllers,
      expiresAt: now + 120000,
      locked: false,
      members: {}
    }
    await storage.put('room', room)
    await storage.setAlarm(room.expiresAt)
    return json({ code: room.code, roomId: room.roomId, invite: room.invite, token: room.owner })
  }
  if (action === 'join' && room && room.kind !== 'group') return json({ error: 'single_room' }, 409)
  if (!room || room.kind !== 'group') return json({ error: 'not_found' }, 404)
  let cleaned = false
  for (const [id, m] of Object.entries(room.members))
    if (!m.ready && m.expiresAt <= now) {
      delete room.members[id]
      cleaned = true
    }
  if (action === 'join') {
    if (room.locked || Object.keys(room.members).length >= room.maxControllers)
      return json({ error: 'unavailable' }, 409)
    if (body.invite !== undefined && body.invite !== room.invite)
      return json({ error: 'invalid_invite' }, 403)
    const id = random(16),
      guest = random(32)
    room.members[id] = {
      id,
      token: guest,
      generation: 1,
      method: body.invite === undefined ? 'manual' : 'qr',
      ready: false,
      expiresAt: now + 60000,
      signals: [],
      next: 1,
      bytes: 0
    }
    await storage.put('room', room)
    return json({ roomId: room.roomId, id, token: guest, generation: 1 })
  }
  const owner = token === room.owner
  if (action === 'members') {
    if (!owner) return json({ error: 'unauthorized' }, 401)
    let renewed = false
    if (room.expiresAt - now < 90000) {
      renewed = true
      room.expiresAt = now + 120000
      await storage.setAlarm(room.expiresAt)
    }
    if (renewed || cleaned) await storage.put('room', room)
    return json({
      members: Object.values(room.members).map(({ id, generation, method }) => ({
        id,
        generation,
        method
      })),
      locked: room.locked
    })
  }
  if (action === 'delete') {
    if (!owner) return json({ error: 'unauthorized' }, 401)
    await storage.delete('room')
    return json({ ok: true })
  }
  if (action === 'lock') {
    if (!owner) return json({ error: 'unauthorized' }, 401)
    if (typeof body.locked !== 'boolean') return json({ error: 'invalid_lock' }, 400)
    room.locked = body.locked
    await storage.put('room', room)
    return json({ ok: true })
  }
  const match = /^member\/([0-9a-f]{32})\/(remove|resume|ready|signals)$/.exec(action)
  if (!match) return json({ error: 'not_found' }, 404)
  const [, id, operation] = match,
    m = room.members[id]
  if (!m) return json({ error: 'not_found' }, 404)
  const guest = token === m.token
  if (!owner && !guest) return json({ error: 'unauthorized' }, 401)
  const generation = Number(
    operation === 'remove' || operation === 'signals' ? query.get('generation') : body.generation
  )
  if (
    operation === 'resume' &&
    guest &&
    body.requestId &&
    body.requestId === m.lastRequest &&
    generation + 1 === m.generation
  )
    return json({ id, roomId: room.roomId, generation: m.generation })
  if (!(operation === 'remove' && owner && !query.has('generation')) && generation !== m.generation)
    return json({ error: 'stale_generation' }, 409)
  if (operation === 'remove') {
    delete room.members[id]
    await storage.put('room', room)
    return json({ ok: true })
  }
  if (operation === 'resume') {
    if (!guest) return json({ error: 'unauthorized' }, 401)
    if (
      body.requestId !== undefined &&
      (typeof body.requestId !== 'string' || !/^[a-f0-9]{32}$/.test(body.requestId))
    )
      return json({ error: 'invalid_request' }, 400)
    m.lastRequest = body.requestId ?? null
    m.generation++
    if (m.ready) m.expiresAt = now + 60000
    m.ready = false
    m.signals = []
    m.next = 1
    m.bytes = 0
    await storage.put('room', room)
    return json({ id, roomId: room.roomId, generation: m.generation })
  }
  if (operation === 'ready') {
    if (!owner) return json({ error: 'unauthorized' }, 401)
    m.ready = true
    m.signals = []
    m.bytes = 0
    await storage.put('room', room)
    return json({ ok: true })
  }
  if (method === 'POST') {
    if (m.ready) return json({ error: 'already_ready' }, 409)
    if (!body.signal || typeof body.signal !== 'object' || Array.isArray(body.signal))
      return json({ error: 'invalid_signal' }, 400)
    const bytes = new TextEncoder().encode(JSON.stringify(body.signal)).length
    if (bytes > 16000 || m.signals.length >= 100 || m.bytes + bytes > 131072)
      return json({ error: 'signal_limit' }, 429)
    m.bytes += bytes
    m.signals.push({ id: m.next++, side: owner ? 'owner' : 'guest', signal: body.signal })
    if (new TextEncoder().encode(JSON.stringify(room)).length > 110000)
      return json({ error: 'signal_limit' }, 429)
    await storage.put('room', room)
    return json({ ok: true })
  }
  const after = Number(query.get('after') || 0)
  if (!Number.isSafeInteger(after) || after < 0) return json({ error: 'invalid_cursor' }, 400)
  return json({
    signals: m.signals
      .filter((x) => x.id > after && x.side !== (owner ? 'owner' : 'guest'))
      .map(({ id, signal }) => ({ id, signal }))
  })
}
