import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PointerFeel } from '../../src/input/feel.mjs'
test('fast passes through and clamps values', () => {
  const p = new PointerFeel()
  p.update(0.5, 0.5, 0, 'fast', 1)
  assert.deepEqual(p.update(1.2, -0.1, 16, 'fast', 1), { x: 1, y: 0, lead: 0 })
})
test('adaptive mode predicts movement and stops predicting at a stop or reversal', () => {
  for (const mode of ['balanced', 'predict']) {
    const p = new PointerFeel()
    p.update(0.3, 0.5, 0, mode, 1)
    p.update(0.315, 0.5, 16, mode, 1)
    const m = p.update(0.33, 0.5, 32, mode, 1)
    assert(Math.abs(m.lead - (mode === 'predict' ? 18 : 6)) < 1e-6)
    assert.equal(p.update(0.33, 0.5, 48, mode, 1).lead, 0)
    assert.equal(p.update(0.31, 0.5, 64, mode, 1).lead, 0)
  }
})
test('profile switch, long gap and invalid data reset filter', () => {
  const p = new PointerFeel()
  p.update(0.1, 0.2, 0, 'predict', 1)
  p.update(0.8, 0.8, 16, 'predict', 1)
  assert.deepEqual(p.update(0.3, 0.4, 32, 'fast', 1), { x: 0.3, y: 0.4, lead: 0 })
  assert.deepEqual(p.update(0.7, 0.6, 300, 'balanced', 1), { x: 0.7, y: 0.6, lead: 0 })
  p.update(NaN, 0, 316, 'fast', 1)
  assert.deepEqual(p.update(0.2, 0.3, 332, 'predict', 1), { x: 0.2, y: 0.3, lead: 0 })
})
test('same timestamp does not inject velocity', () => {
  const p = new PointerFeel()
  p.update(0.5, 0.5, 1, 'balanced', 1)
  assert.deepEqual(p.update(0.9, 0.9, 1, 'balanced', 1), { x: 0.5, y: 0.5, lead: 0 })
  assert.equal(p.update(0.5, 0.5, 17, 'balanced', 1).lead, 0)
})
