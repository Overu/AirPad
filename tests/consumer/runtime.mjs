import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import * as sdk from '@airpad/sdk'
assert.equal(typeof sdk.AirPad, 'function')
assert.equal(new sdk.SteeringInput().read(), 0)
assert.deepEqual(new sdk.TiltInput().read(), { x: 0, y: 0 })
const browser = { TextEncoder, TextDecoder, EventTarget, Event, URL, AbortController }
const initialKeys = new Set(Object.keys(browser))
runInNewContext(readFileSync(new URL(import.meta.resolve('@airpad/sdk/global')), 'utf8'), browser)
assert.deepEqual(Object.keys(browser.AirPadSDK).sort(), Object.keys(sdk).sort())
assert.deepEqual(
  Object.keys(browser).filter((key) => !initialKeys.has(key)),
  ['AirPadSDK']
)
