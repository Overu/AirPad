import { build } from 'esbuild'
import { copyFileSync, mkdirSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const endpoint = process.env.AIRPAD_ENDPOINT ?? ''
for (const app of ['host', 'controller']) {
  const root = new URL('../apps/' + app + '/', import.meta.url)
  const out = new URL('dist/', root)
  rmSync(out, { recursive: true, force: true })
  mkdirSync(new URL('brand/', out), { recursive: true })
  for (const file of ['airpad.svg', 'airpad-icon.svg'])
    copyFileSync(new URL('../playground/src/brand/' + file, root), new URL('brand/' + file, out))
  for (const file of ['index.html', 'style.css'])
    copyFileSync(new URL('src/' + file, root), new URL(file, out))
  await build({
    absWorkingDir: fileURLToPath(root),
    entryPoints: ['src/app.ts'],
    outfile: 'dist/app.js',
    bundle: true,
    format: 'esm',
    target: 'es2022',
    define: { __AIRPAD_ENDPOINT__: JSON.stringify(endpoint) }
  })
}
