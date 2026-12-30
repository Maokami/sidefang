import assert from 'node:assert/strict';
import test from 'node:test';
import { diagnostic, project } from '../research/agent-bench/evidence';

const cursor = 'proofs/Lib.antt:14:26';
const raw = 'error: this hole needs `a ≤ b`\n  --> /input/app/' + cursor +
  '\n   |\n14 |   field = λ it. ?restore_target;\n\nfound 1 error\n';

test('only one compiler error at the masked cursor can enter the study', () => {
  assert.equal(diagnostic(raw, cursor), raw.replace('/input/app/', ''));
  for (const bad of [raw + raw, raw.replace('14:26', '14:27'), raw.replace('?restore_target', '?other'),
    raw.replace('a ≤ b', '/Users/private/file'), raw.replace('1 error', '2 errors')])
    assert.throws(() => diagnostic(bad, cursor));
});

test('study projection includes only the requested attached goal and plain text facts', () => {
  const goal = { name: 'field', claim: 'a ≤ b', given: [], facts: ['h : a ≤ b'] };
  const record = {
    status: 'reported', crate: 'app', proofState: 'generated', detached: false,
    goals: [{ ...goal, source: { uri: 'file:///Users/private/main.rt' }, hints: ['extra'] }],
    driver: 'responded', revision: 'secret',
  };
  const show = (changes: object) => project({ ...record, ...changes }, 'app', 'field');
  assert.equal(show({}), JSON.stringify(goal));
  assert.equal(show({ driver: 'reused', goals: [goal] }), show({}));
  for (const invalid of [{ status: 'unavailable' }, { crate: 'other' }, { proofState: 'remaining' },
    { detached: true }, { goals: [] }, { goals: [goal, goal] }, { goals: [{ ...goal, name: 'other' }] },
    { goals: [{ ...goal, facts: [{ text: 'h' }] }] }, { goals: [{ ...goal, given: ['file:///tmp/input'] }] },
    { goals: [{ ...goal, claim: 'at /Users/alice/secret' }] }])
    assert.throws(() => show(invalid));
});
