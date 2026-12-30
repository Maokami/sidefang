import assert from 'node:assert/strict';
import test from 'node:test';
import { admitPreview, reviewMatches, lemmaRanks } from '../engine/host';

test('a saved review needs all three matches, including a known checker', () => {
  assert.equal(reviewMatches(true, true, true), true);
  assert.equal(reviewMatches(false, true, true), false);
  assert.equal(reviewMatches(true, false, true), false);
  assert.equal(reviewMatches(true, true, false), false);
  assert.equal(reviewMatches(true, true, 1 as unknown as boolean), false);
});

test('shape beats a shared head, available arguments break ties', () => {
  const features = [{ shape: false, head: false }, { shape: false, head: true }, { shape: true, head: true }];
  const ranks = lemmaRanks(features.flatMap(input => [false, true].map(argument => ({ ...input, argument }))));
  assert.deepEqual(ranks, [0, 1, 2, 3, 4, 5]);
});

test('only one complete bounded route offers an unchecked preview', () => {
  assert(admitPreview(1, 1, 1));
  assert(admitPreview(2, 2, 1));
  for (const args of [[0, 0, 1], [1, 0, 1], [2, 1, 1], [1, 2, 1], [3, 3, 1], [1, 1, 2], [1, 1, 0],
    [-1, -1, 1], [1.5, 1, 1], [NaN, 1, 1], [1, 1, Infinity]]) {
    assert.equal(admitPreview(args[0], args[1], args[2]), false);
  }
});
