import { build } from 'esbuild'
import { copyFileSync, cpSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../apps/playground/', import.meta.url))
const preview = process.argv.includes('--preview')
const out = join(root, preview ? '.preview' : 'dist')
const sdk = fileURLToPath(import.meta.resolve('@airpad/sdk'))
const globalBundle = fileURLToPath(import.meta.resolve('@airpad/sdk/global'))
rmSync(out, { recursive: true, force: true })
mkdirSync(join(out, 'phone'), { recursive: true })
// Share a single public module across both clients and browser integration pages.
await build({
  absWorkingDir: root,
  entryPoints: ['src/host/screen.mjs', 'src/controller/phone.mjs'],
  bundle: true,
  format: 'esm',
  target: 'es2022',
  outdir: out,
  entryNames: '[name]',
  plugins: [
    {
      name: 'airpad-sdk',
      setup(builder) {
        builder.onResolve({ filter: /^@airpad\/sdk$/ }, () => ({ path: '/airpad.js', external: true }))
      }
    }
  ]
})
for (const [from, to] of [
  [sdk, 'airpad.js'],
  [globalBundle, 'airpad.global.js'],
  [join(root, 'src/host/index.html'), 'index.html'],
  [join(root, 'src/controller/index.html'), 'phone/index.html'],
  [join(root, 'src/controller/controller.css'), 'controller.css'],
  [join(root, 'src/style.css'), 'style.css']
])
  copyFileSync(from, join(out, to))
cpSync(join(root, 'src/brand'), join(out, 'brand'), { recursive: true })
if (preview) {
  for (const page of ['webrtc.html', 'demo.html', 'play.html']) {
    copyFileSync(join(root, '../../tests/browser', page), join(out, page))
  }
}
// The independent apps share this origin with the existing signaling worker.
for (const [app, path] of [
  ['host', 'host'],
  ['controller', 'gamepad']
])
  cpSync(join(root, '..', app, 'dist'), join(out, path), { recursive: true })
