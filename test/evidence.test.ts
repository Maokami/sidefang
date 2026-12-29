import test from 'node:test';
import assert from 'node:assert/strict';
import { admitTrial, authorizeCandidate, evidence } from '../engine/host';

test('a trial, preview or detached check cannot certify a crate', () => {
  const entry = { revision: 9, owner: 0 };
  const fn = { revision: 9, owner: 1 };
  assert.equal(evidence(fn, fn, 'generated', true, 4), 'generated');
  assert.equal(evidence(fn, fn, 'remaining', true, 2), 'remaining');
  assert.equal(evidence(fn, fn, 'remaining', true, 0), 'empty');
  assert.equal(evidence(entry, entry, 'remaining', true, 0), 'invalidated');
  assert.equal(evidence(entry, entry, 'preview', true, 1), 'preview');
  assert.equal(evidence(fn, fn, 'theorem', true, 1), 'invalidated');
  assert.equal(evidence(entry, entry, 'theorem', false, 1), 'detached');
  assert.equal(evidence(entry, entry, 'theorem', true, 0), 'failed');
  assert.equal(evidence(entry, entry, 'theorem', true, 1), 'crate');
});

test('changing revision, owner or the active request invalidates delivery', () => {
  const entry = { revision: 9, owner: 0 };
  const fn = { revision: 9, owner: 1 };
  assert.equal(evidence({ ...entry, revision: 10 }, entry, 'theorem', true, 1), 'invalidated');
  assert.equal(evidence({ ...fn, owner: 2 }, fn, 'generated', true, 4), 'invalidated');
  assert.equal(evidence(entry, entry, 'invalidate', true, 1), 'invalidated');
  for (const n of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN])
    assert.throws(() => evidence(entry, { ...entry, revision: n }, 'theorem', true, 1));
});

test('a retained trial must answer the same check, source and ordered distinct hole lines', () => {
  const lines = [4, 0, 6, 7, 12, 22, 23, 24];
  assert.equal(admitTrial(1, 1, [0], [0], true), true);
  assert.equal(admitTrial(64, 64, lines, [...lines], true), true);
  assert.equal(admitTrial(2, 1, lines, lines, true), false);
  assert.equal(admitTrial(1, 2, lines, lines, true), false);
  assert.equal(admitTrial(1, 1, lines, lines, false), false);
  for (const actual of [[0, 4], [4], [4, 0, 1], [4, 4], [4, 1]])
    assert.equal(admitTrial(1, 1, [4, 0], actual, true), false);
  for (const invalid of [[], [...lines, 25], [0, 0], [-1], [0.5], [Infinity], new Array<number>(1)])
    assert.equal(admitTrial(1, 1, invalid, invalid, true), false);
  for (const invalid of [0, 65, NaN, -1, 0.5, 2 ** 53])
    assert.equal(admitTrial(invalid, invalid, lines, lines, true), false);
});

test('only an explicit attached success for the current proof attempt grants an edit', () => {
  const ticket = { crate: 3, revision: 9, owner: 2, attempt: 7 };
  assert.equal(authorizeCandidate(ticket, { ...ticket }, true, true, true), true);
  assert.equal(authorizeCandidate(ticket, ticket, true, true, false), false);
  assert.equal(authorizeCandidate(ticket, ticket, false, true, true), false);
  assert.equal(authorizeCandidate(ticket, ticket, true, false, true), false);
  for (const key of ['crate', 'owner', 'attempt'] as const) {
    const absent = { ...ticket, [key]: 0 };
    assert.equal(authorizeCandidate(absent, absent, true, true, true), false, key);
  }
  for (const key of ['crate', 'revision', 'owner', 'attempt'] as const) {
    const changed = { ...ticket, [key]: ticket[key] + 1 };
    assert.equal(authorizeCandidate(changed, ticket, true, true, true), false, key);
    for (const n of [NaN, -1, 0.5, 2 ** 32, Infinity]) {
      const invalid = { ...ticket, [key]: n };
      assert.equal(authorizeCandidate(invalid, invalid, true, true, true), false, key);
    }
  }
  const last = { crate: 1, revision: 0, owner: 0xffffffff, attempt: 0xffffffff };
  assert.equal(authorizeCandidate(last, last, true, true, true), true);
});
