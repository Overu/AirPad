import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
const dist = new URL('../../apps/playground/dist/', import.meta.url)
const read = (name) => readFileSync(new URL(name, dist), 'utf8')
test('both pairing pages use the AirPad wordmark and ship the same icon assets', () => {
  for (const page of ['index.html', 'phone/index.html']) {
    const html = read(page)
    assert.match(html, /<title>AirPad<\/title>/)
    assert.match(html, /<img class="brand" src="\/brand\/airpad\.svg" alt="AirPad"/)
    assert.match(html, /rel="icon" href="\/brand\/airpad-icon\.svg"/)
    assert.match(html, /rel="apple-touch-icon" href="\/brand\/apple-touch-icon\.png"/)
  }
  for (const file of ['airpad.svg', 'airpad-icon.svg', 'apple-touch-icon.png']) {
    assert.deepEqual(
      readFileSync(new URL('brand/' + file, dist)),
      readFileSync(new URL('../src/brand/' + file, dist))
    )
  }
})

test('production assets exclude browser fixtures and the two UIs import the packaged SDK', () => {
  for (const page of ['index.html', 'phone/index.html']) {
    const html = read(page)
    const scripts = Array.from(html.matchAll(/(?:href|src)="(\/[^"]+)"/g), (m) => m[1])
    assert.ok(scripts.some((path) => path.endsWith('.js')))
    for (const script of scripts.filter((x) => /\.(js|css)$/.test(x)))
      assert.ok(read(script.slice(1)).length)
  }
  for (const file of ['phone.js', 'screen.js']) {
    assert.match(read(file), /from ["']\/airpad\.js["']/)
  }
  assert.equal(
    read('airpad.js'),
    readFileSync(new URL('../../packages/sdk/dist/airpad.js', import.meta.url), 'utf8')
  )
  assert.deepEqual(
    readdirSync(dist).filter((x) => x.endsWith('.html')),
    ['index.html']
  )
})
