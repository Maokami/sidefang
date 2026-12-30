import assert from 'node:assert/strict';
import test from 'node:test';
import { candidateOutcome } from '../engine/host';

test('temporary pass and rejection require distinct, attached evidence', () => {
  assert.equal(candidateOutcome(true, true, false), 'passed');
  assert.equal(candidateOutcome(true, false, true), 'rejected');
  for (const passed of [true, false]) {
    assert.equal(candidateOutcome(true, passed, passed), 'inconclusive');
    for (const diagnostic of [true, false]) {
      assert.equal(candidateOutcome(false, passed, diagnostic), 'inconclusive');
    }
  }
});

test('missing evidence cannot masquerade as an absent diagnostic', () => {
  assert.throws(() => candidateOutcome(true, true, undefined as unknown as boolean), /Invalid candidate signals/);
});
