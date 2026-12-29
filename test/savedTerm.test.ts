import assert from 'node:assert/strict';
import test from 'node:test';
import { validTerm } from '../analysis';
import { savedTerm } from '../savedTerm';

test('saved expressions preserve whitespace and normalize Windows newlines only', () => {
  const input = '  (𝓁\r\n   π)\r\n';
  assert.equal(savedTerm(input), '  (𝓁\n   π)\n');
  assert.equal(savedTerm('𝓁'.repeat(4096)).length, 8192);
  assert.equal(validTerm(input), false);
  assert.equal(validTerm(savedTerm(input)), false);
});

test('reject malformed, blank and oversized saved expressions before substitution', () => {
  for (const term of ['', ' \n\t', '\r\n', 'x\ry', 'x\r\r\ny', '\0x', 'a\ud800', '\udc00z',
    '𝓁'.repeat(4096) + 'x', 'a'.repeat(8191) + '\r\n'])
    assert.throws(() => savedTerm(term));
});

test('saved previews refuse obvious escapes from the enclosing answer', () => {
  for (const term of ['x; y', 'x, y', 'x )', 'x {', 'x (⦄', 'x --', 'x\n{-', 'x «', 'x "'])
    assert.throws(() => savedTerm(term));
  const nested = 'f (x,\n  y) ⦃z⦄ { a; b }';
  assert.equal(savedTerm(nested), nested);
});
