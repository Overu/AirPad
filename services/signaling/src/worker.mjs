import { group } from './group.mjs'
const json = (data, status = 200) =>
  Response.json(data, { status, headers: { 'cache-control': 'no-store' } })
const random = (n) =>
  Array.from(crypto.getRandomValues(new Uint8Array(n)), (x) => x.toString(16).padStart(2, '0')).join('')
const validCode = (s) => typeof s === 'string' && /^\d{6}$/.test(s)
const credential = (req) => /^Bearer ([0-9a-f]{64})$/.exec(req.headers.get('authorization') || '')?.[1]

export class Room {
  constructor(state) {
    this.state = state
    this.storage = state.storage
  }
  async fetch(req) {
    const url = new URL(req.url),
      action = url.pathname,
      now = Date.now()
    let body = {}
    if (req.method === 'POST') {
      try {
        body = await req.json()
      } catch {
        return json({ error: 'invalid_json' }, 400)
      }
    }
    if (action.startsWith('/group/'))
      return group(this.storage, action.slice(7), req.method, body, credential(req), url.searchParams)
    if (action === '/rate') {
      const bucket = (await this.storage.get('bucket')) || { count: 0, until: now + 60000 }
      if (now >= bucket.until) {
        bucket.count = 0
        bucket.until = now + 60000
      }
      bucket.count++
      await this.storage.put('bucket', bucket)
      await this.storage.setAlarm(bucket.until)
      return json({}, bucket.count <= (body.limit || 30) ? 200 : 429)
    }
    let room = await this.storage.get('room')
    if (room && now >= room.expiresAt) {
      await this.storage.delete('room')
      room = null
    }
    if (action === '/create') {
      if (room) return json({ error: 'occupied' }, 409)
      room = {
        code: body.code,
        expiresAt: now + 120000,
        owner: random(32),
        invite: random(32),
        guest: null,
        joined: null,
        signals: [],
        bytes: 0,
        next: 1
      }
      await this.storage.put('room', room)
      await this.storage.setAlarm(room.expiresAt)
      return json({
        code: room.code,
        token: room.owner,
        invite: room.invite,
        expiresAt: room.expiresAt,
        ttlMs: Math.max(0, room.expiresAt - now)
      })
    }
    if (!room || room.kind === 'group') return json({ error: 'not_found' }, 404)
    if (action === '/join') {
      if (room.guest) return json({ error: 'unavailable' }, 409)
      if (body.invite !== undefined && (typeof body.invite !== 'string' || body.invite !== room.invite))
        return json({ error: 'invalid_invite' }, 403)
      room.guest = random(32)
      room.joined = body.invite === undefined ? 'manual' : 'qr'
      await this.storage.put('room', room)
      return json({
        code: room.code,
        token: room.guest,
        expiresAt: room.expiresAt,
        ttlMs: Math.max(0, room.expiresAt - now)
      })
    }
    const token = credential(req),
      side = token === room.owner ? 'owner' : token === room.guest && token ? 'guest' : null
    if (!side) return json({ error: 'unauthorized' }, 401)
    if (action === '/delete') {
      await this.storage.delete('room')
      return json({ ok: true })
    }
    if (action === '/signals' && req.method === 'POST') {
      if (!body.signal || typeof body.signal !== 'object' || Array.isArray(body.signal))
        return json({ error: 'invalid_signal' }, 400)
      const bytes = new TextEncoder().encode(JSON.stringify(body.signal)).length
      if (bytes > 16000) return json({ error: 'invalid_signal' }, 400)
      if (room.signals.length >= 100 || room.bytes + bytes > 131072)
        return json({ error: 'signal_limit' }, 429)
      room.bytes += bytes
      room.signals.push({ id: room.next++, side, signal: body.signal })
      await this.storage.put('room', room)
      return json({ ok: true })
    }
    if (action === '/signals' && req.method === 'GET') {
      const after = Number(url.searchParams.get('after') || 0)
      if (!Number.isSafeInteger(after) || after < 0) return json({ error: 'invalid_cursor' }, 400)
      return json({
        joined: room.joined,
        signals: room.signals
          .filter((x) => x.side !== side && x.id > after)
          .map(({ id, signal }) => ({ id, signal }))
      })
    }
    return json({ error: 'not_found' }, 404)
  }
  async alarm() {
    const now = Date.now(),
      room = await this.storage.get('room'),
      bucket = await this.storage.get('bucket')
    if (room && room.expiresAt <= now) await this.storage.delete('room')
    if (bucket && bucket.until <= now) await this.storage.delete('bucket')
    const next = [room?.expiresAt, bucket?.until].filter((x) => x > now)
    if (next.length) await this.storage.setAlarm(Math.min(...next))
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url),
      origin = req.headers.get('origin')
    const allowed = (env.CORS_ORIGINS || '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
    const cors = origin && (origin === url.origin || allowed.includes(origin)) ? origin : null
    if (origin && !cors) return json({ error: 'origin_forbidden' }, 403)
    const respond = (res) => {
      const h = new Headers(res.headers)
      h.append('vary', 'Origin')
      if (cors) {
        h.set('access-control-allow-origin', cors)
        h.set('access-control-allow-headers', 'authorization, content-type')
        h.set('access-control-allow-methods', 'GET, POST, DELETE, OPTIONS')
      }
      return new Response(res.body, { status: res.status, headers: h })
    }
    if (req.method === 'OPTIONS') return respond(new Response(null, { status: 204 }))
    const path = url.pathname
    if (!path.startsWith('/rooms'))
      return env.ASSETS ? respond(await env.ASSETS.fetch(req)) : json({ error: 'not_found' }, 404)
    const namespace = env.ROOMS
    const invoke = (id, action, method, body, headers = {}) =>
      namespace.get(namespace.idFromName(id)).fetch(
        new Request('https://internal' + action, {
          method,
          headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {})
        })
      )
    let body = {}
    if (req.method === 'POST') {
      try {
        const length = Number(req.headers.get('content-length') || 0)
        if (length > 20000) return respond(json({ error: 'too_large' }, 413))
        const reader = req.body?.getReader(),
          chunks = []
        let size = 0
        if (reader)
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            size += value.length
            if (size > 20000) {
              await reader.cancel()
              return respond(json({ error: 'too_large' }, 413))
            }
            chunks.push(value)
          }
        const data = new Uint8Array(size)
        let offset = 0
        for (const chunk of chunks) {
          data.set(chunk, offset)
          offset += chunk.length
        }
        body = JSON.parse(new TextDecoder().decode(data) || '{}')
        if (!body || typeof body !== 'object' || Array.isArray(body))
          return respond(json({ error: 'invalid_json' }, 400))
      } catch {
        return respond(json({ error: 'invalid_json' }, 400))
      }
    }
    if (
      ['/rooms', '/rooms/join', '/rooms/group', '/rooms/group/join'].includes(path) &&
      req.method === 'POST'
    ) {
      const ip = req.headers.get('cf-connecting-ip') || 'unknown'
      const bucket =
        path === '/rooms' || path === '/rooms/group'
          ? 'create'
          : body.invite === undefined
            ? 'manual'
            : 'qr'
      const rate = await invoke('rate:' + bucket + ':' + ip, '/rate', 'POST', {
        limit: bucket === 'manual' ? 5 : 30
      })
      if (!rate.ok) return respond(json({ error: 'rate_limited' }, 429))
    }
    if (path === '/rooms/group' && req.method === 'POST') {
      for (let i = 0; i < 10; i++) {
        const n = new Uint32Array(1)
        crypto.getRandomValues(n)
        if (n[0] >= 4294000000) continue
        const code = String(n[0] % 1000000).padStart(6, '0')
        const res = await invoke('room:' + code, '/group/create', 'POST', { ...body, code })
        if (res.status !== 409) return respond(res)
      }
      return respond(json({ error: 'capacity' }, 503))
    }
    if (path === '/rooms/group/join' && req.method === 'POST') {
      if (!validCode(body.code)) return respond(json({ error: 'invalid_code' }, 400))
      return respond(await invoke('room:' + body.code, '/group/join', 'POST', body))
    }
    const groupMatch =
      /^\/rooms\/group\/(\d{6})(?:\/(members|lock)(?:\/([0-9a-f]{32})(?:\/(resume|ready|signals))?)?)?$/.exec(
        path
      )
    if (groupMatch) {
      const [, code, part, id, op] = groupMatch
      if (part === 'lock' && id) return respond(json({ error: 'not_found' }, 404))
      const action =
        !part && req.method === 'DELETE'
          ? 'delete'
          : part === 'lock' && req.method === 'POST'
            ? 'lock'
            : part === 'members' && !id && req.method === 'GET'
              ? 'members'
              : id &&
                  ((!op && req.method === 'DELETE') ||
                    (op === 'resume' && req.method === 'POST') ||
                    (op === 'ready' && req.method === 'POST') ||
                    (op === 'signals' && ['GET', 'POST'].includes(req.method)))
                ? 'member/' + id + '/' + (op || 'remove')
                : null
      if (!action) return respond(json({ error: 'not_found' }, 404))
      return respond(
        await invoke(
          'room:' + code,
          '/group/' + action + url.search,
          req.method,
          req.method === 'POST' ? body : undefined,
          { authorization: req.headers.get('authorization') || '' }
        )
      )
    }
    if (path === '/rooms' && req.method === 'POST') {
      for (let i = 0; i < 10; i++) {
        const data = new Uint32Array(1)
        crypto.getRandomValues(data)
        if (data[0] >= 4294000000) continue
        const code = String(data[0] % 1000000).padStart(6, '0')
        const res = await invoke('room:' + code, '/create', 'POST', { code })
        if (res.status !== 409) return respond(res)
      }
      return respond(json({ error: 'capacity' }, 503))
    }
    if (path === '/rooms/join' && req.method === 'POST') {
      if (!validCode(body.code)) return respond(json({ error: 'invalid_code' }, 400))
      return respond(await invoke('room:' + body.code, '/join', 'POST', body))
    }
    const match = /^\/rooms\/(\d{6})(?:\/(signals))?$/.exec(path)
    if (!match) return respond(json({ error: 'not_found' }, 404))
    const headers = { authorization: req.headers.get('authorization') || '' }
    if (match[2] && ['GET', 'POST'].includes(req.method))
      return respond(
        await invoke(
          'room:' + match[1],
          '/signals' + url.search,
          req.method,
          req.method === 'POST' ? body : undefined,
          headers
        )
      )
    if (!match[2] && req.method === 'DELETE')
      return respond(await invoke('room:' + match[1], '/delete', 'DELETE', undefined, headers))
    return respond(json({ error: 'not_found' }, 404))
  }
}

// In-memory namespace is for local development only, never for production deployment.
export function createMemoryNamespace() {
  const rooms = new Map()
  return {
    idFromName: (name) => name,
    get(id) {
      if (!rooms.has(id)) {
        const data = new Map()
        let chain = Promise.resolve(),
          timer
        const storage = {
          get: async (key) => structuredClone(data.get(key)),
          put: async (key, value) => data.set(key, structuredClone(value)),
          delete: async (key) => data.delete(key),
          deleteAll: async () => data.clear(),
          setAlarm: async (when) => {
            clearTimeout(timer)
            timer = setTimeout(
              () => {
                chain = chain.then(async () => {
                  await room.alarm()
                  if (data.size === 0 && rooms.get(id) === entry) rooms.delete(id)
                })
              },
              Math.max(1, when - Date.now())
            )
            timer.unref?.()
          }
        }
        const room = new Room({ storage })
        const entry = {
          fetch(req) {
            const next = chain.then(() => room.fetch(req))
            chain = next.catch(() => {})
            // Invalid requests do not have an expiration alarm.
            if (!timer) void storage.setAlarm(Date.now() + 120000)
            return next
          }
        }
        rooms.set(id, entry)
      }
      return rooms.get(id)
    }
  }
}
