import { createServer as http } from 'node:http'
import { createServer as https } from 'node:https'
import { networkInterfaces, tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, unlinkSync, rmdirSync } from 'node:fs'
import worker, { createMemoryNamespace } from '../services/signaling/src/worker.mjs'
import { createSocket } from 'node:dgram'
import { fileURLToPath } from 'node:url'
import { bindingResponse } from './lan-stun.mjs'
const addresses = Object.entries(networkInterfaces()).flatMap(([name, items]) =>
  items
    .filter(
      (o) =>
        o.family === 'IPv4' &&
        !o.internal &&
        /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(o.address)
    )
    .map((o) => ({ name, ip: o.address }))
)
const ip = addresses.find((o) => o.name === (process.argv[2] || 'en0'))?.ip || addresses[0]?.ip
if (!ip) throw Error('未找到局域网 IPv4 地址，请连接 Wi-Fi 后重试。')
const temp = mkdtempSync(join(tmpdir(), 'airpad-'))
const keyFile = join(temp, 'key.pem'),
  certFile = join(temp, 'cert.pem')
execFileSync(
  'openssl',
  [
    'req',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:prime256v1',
    '-nodes',
    '-x509',
    '-sha256',
    '-days',
    '2',
    '-subj',
    '/CN=' + ip,
    '-addext',
    'subjectAltName=IP:' + ip,
    '-addext',
    'extendedKeyUsage=serverAuth',
    '-addext',
    'basicConstraints=critical,CA:FALSE',
    '-keyout',
    keyFile,
    '-out',
    certFile
  ],
  { stdio: 'ignore' }
)
const tls = { key: readFileSync(keyFile), cert: readFileSync(certFile) }
unlinkSync(keyFile)
unlinkSync(certFile)
rmdirSync(temp)
const port = (value, fallback) => {
  const number = Number(value ?? fallback)
  if (!Number.isInteger(number) || number < 1 || number > 65535) throw Error('Invalid LAN port')
  return number
}
const phonePort = port(process.env.AIRPAD_PHONE_PORT, 8444)
const hostPort = port(process.env.AIRPAD_HOST_PORT, 4177)
if (phonePort === hostPort) throw Error('Use separate ports for Host and Controller')
const phone = 'https://' + ip + ':' + phonePort,
  desktop = 'http://' + ip + ':' + hostPort
const env = { ROOMS: createMemoryNamespace() }
// The bundled Windows WebView needs a trusted signaling path independent of the phone's test certificate.
const local = 'http://127.0.0.1:' + hostPort
const webview = 'http://tauri.localhost'
const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
}
const assets = new Map([
  ['/', 'index.html'],
  ['/phone', 'phone/index.html'],
  ['/phone/', 'phone/index.html'],
  ['/brand/airpad.svg', 'brand/airpad.svg'],
  ['/brand/airpad-icon.svg', 'brand/airpad-icon.svg'],
  ['/brand/apple-touch-icon.png', 'brand/apple-touch-icon.png'],
  ...['screen.js', 'phone.js', 'style.css', 'controller.css', 'airpad.js', 'airpad.global.js'].map(
    (name) => ['/' + name, name]
  )
])
for (const path of ['host', 'gamepad']) {
  for (const file of ['index.html', 'style.css', 'app.js']) {
    assets.set('/' + path + '/' + (file === 'index.html' ? '' : file), path + '/' + file)
  }
}
const files = fileURLToPath(new URL('../apps/playground/dist', import.meta.url))
const netmask = Object.values(networkInterfaces())
  .flat()
  .find((n) => n.address === ip).netmask
const stun = createSocket('udp4')
let stunURL = ''
stun.on('error', (error) => console.warn('局域网 STUN 不可用', error.message))
let budget = 120
setInterval(() => (budget = 120), 1000).unref()
stun.on('message', (packet, peer) => {
  if (budget <= 0) return
  const response = bindingResponse(packet, peer, ip, netmask)
  if (response) {
    budget--
    stun.send(response, peer.port, peer.address)
  }
})
stun.bind(0, ip, () => {
  stunURL = 'stun:' + ip + ':' + stun.address().port
})

function handler(origin) {
  return async (req, res) => {
    const fail = (status) => {
      res.writeHead(status)
      res.end()
    }
    try {
      if (
        req.headers.host !== new URL(origin).host ||
        !req.url.startsWith('/') ||
        req.url.startsWith('//')
      )
        return fail(403)
      const url = new URL(req.url, origin)
      if (url.origin !== origin) return fail(403)
      if (origin === local) {
        if (req.headers.origin !== webview) return fail(403)
        if (url.pathname === '/gamepad-config' && req.method === 'GET') {
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': webview,
            'Cache-Control': 'no-store'
          })
          res.end(JSON.stringify({ controller: phone, stun: stunURL }))
          return
        }
        if (!url.pathname.startsWith('/rooms/')) return fail(404)
      }
      if (url.pathname.startsWith('/rooms')) {
        let size = 0
        const chunks = []
        for await (const chunk of req) {
          size += chunk.length
          if (size > 20000) return fail(413)
          chunks.push(chunk)
        }
        const headers = { ...req.headers, 'cf-connecting-ip': req.socket.remoteAddress }
        const response = await worker.fetch(
          new Request(url, {
            method: req.method,
            headers,
            body: chunks.length ? Buffer.concat(chunks) : undefined
          }),
          origin === local ? { ...env, CORS_ORIGINS: webview } : env
        )
        res.writeHead(response.status, Object.fromEntries(response.headers))
        res.end(Buffer.from(await response.arrayBuffer()))
        return
      }
      const name = assets.get(url.pathname)
      if (req.method !== 'GET' || !name) return fail(404)
      let body = readFileSync(join(files, name))
      if (name.endsWith('.html'))
        body = body
          .toString('utf8')
          .replace(
            '<head>',
            '<head><meta name="controller" content="' +
              phone +
              '/phone/"><meta name="stun" content="' +
              stunURL +
              '">'
          )
      res.writeHead(200, {
        'Content-Type': contentTypes[extname(name)],
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer'
      })
      res.end(body)
    } catch (error) {
      console.error(error.message)
      fail(500)
    }
  }
}
https(tls, handler(phone)).listen(phonePort, ip, () => console.log('Controller ' + phone + '/phone/'))
http(handler(desktop)).listen(hostPort, ip, () => {
  console.log('Host ' + desktop + '/')
  console.log('Xbox 输入预览 ' + desktop + '/host/')
  console.log('Xbox Controller ' + phone + '/gamepad/')
})

http(handler(local))
  .on('error', (e) => console.warn('Xbox 桌面 Host 本机信令不可用', e.message))
  .listen(hostPort, '127.0.0.1', () => console.log('Xbox 桌面 Host 信令 ' + local))
