import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const root = fileURLToPath(new URL('../packages/sdk/', import.meta.url))
const out = new URL('../packages/sdk/dist/', import.meta.url)
const endpoint = process.env.AIRPAD_ENDPOINT ?? ''
const stun = process.env.AIRPAD_STUN ?? ''
if (endpoint && new URL(endpoint).protocol !== 'https:') throw new Error('Use an HTTPS endpoint')
if (stun && !/^stun:[a-z0-9.-]+(:[0-9]{1,5})?$/i.test(stun)) throw new Error('Invalid STUN URL')

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
const require = createRequire(import.meta.url)
execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '-p', 'tsconfig.json'], {
  cwd: root,
  stdio: 'inherit'
})
const sdk = {
  absWorkingDir: root,
  entryPoints: ['src/index.ts'],
  platform: 'browser',
  target: 'es2022',
  bundle: true,
  define: { __AIRPAD_ENDPOINT__: JSON.stringify(endpoint), __AIRPAD_STUN__: JSON.stringify(stun) }
}
await Promise.all([
  build({ ...sdk, format: 'esm', outfile: 'dist/airpad.js' }),
  build({
    ...sdk,
    format: 'iife',
    globalName: 'AirPadSDK',
    minify: true,
    outfile: 'dist/airpad.global.js'
  })
])
