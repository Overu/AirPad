import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const root = fileURLToPath(new URL('../', import.meta.url))
const dest = join(root, 'artifacts')
const require = createRequire(import.meta.url)
const npm = (args, cwd) =>
  execFileSync(process.execPath, [process.env.npm_execpath, ...args], { cwd, encoding: 'utf8' })
mkdirSync(dest, { recursive: true })
// Use the public pack lifecycle, then validate outside the monorepo so workspace hoisting
// cannot hide missing files, types or runtime dependencies.
const [pkg] = JSON.parse(npm(['pack', '--json', '--pack-destination', dest], join(root, 'packages/sdk')))
const contents = new Set(pkg.files.map((file) => file.path))
for (const path of [
  'dist/airpad.js',
  'dist/airpad.global.js',
  'dist/types/index.d.ts',
  'LICENSE',
  'NOTICE.md',
  'vendor/LICENSE',
  'README.md'
]) {
  assert.ok(contents.has(path), 'Missing ' + path)
}
for (const path of contents) {
  assert.match(
    path,
    /^(?:dist\/(?:airpad(?:\.global)?\.js|types\/.+\.d\.(?:ts|mts))|LICENSE|NOTICE\.md|README\.md|vendor\/LICENSE|package\.json)$/
  )
}
const cwd = mkdtempSync(join(tmpdir(), 'airpad-consumer-'))
try {
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ private: true, type: 'module' }))
  for (const name of ['types.mts', 'runtime.mjs'])
    copyFileSync(join(root, 'tests/consumer', name), join(cwd, name))
  npm(
    ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', join(dest, pkg.filename)],
    cwd
  )
  execFileSync(
    process.execPath,
    [
      require.resolve('typescript/bin/tsc'),
      '--strict',
      '--noEmit',
      '--target',
      'ES2022',
      '--module',
      'NodeNext',
      'types.mts'
    ],
    { cwd, stdio: 'inherit' }
  )
  execFileSync(process.execPath, ['runtime.mjs'], { cwd, stdio: 'inherit' })
  console.log('Verified artifacts/' + pkg.filename + ' (' + pkg.files.length + ' files)')
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
