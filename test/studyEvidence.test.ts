import assert from 'node:assert/strict';
import test from 'node:test';
import { diagnostic, project } from '../research/agent-bench/evidence';

import { cases, masked, pinnedCheck, prompt, schedule } from '../research/agent-bench/study';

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

test('each fixture sees every channel at each position with independent repetitions', () => {
  const order = schedule();
  assert.equal(order.length, 27);
  for (const index of cases.keys()) {
    const trials = order.filter(t => t.index === index);
    for (const arm of ['compiler', 'cli', 'mcp']) {
      const group = trials.filter(t => t.arm === arm);
      assert.deepEqual(group.map(t => t.round), [0, 1, 2]);
      assert.deepEqual(group.map(t => (t.id - 1) % 3).sort(), [0, 1, 2]);
    }
  }
});

test('only the proof hole and channel-specific context appear in a masked prompt',
  { skip: !process.env.RATTLE_ROOT }, () => {
    for (const spec of cases) {
      const task = masked(process.env.RATTLE_ROOT!, spec);
      const source = task.files.get(task.proof)!;
      assert.equal(source.split(task.hole).length, 2);
      assert.equal(source.split('\n')[spec.line - 1], spec.prefix + task.hole + spec.end);
      const evidence = { compiler: 'diagnostic here', cli: 'available facts here', mcp: 'available facts here' };
      const raw = prompt(task, evidence, 'compiler');
      assert.ok(raw.includes('diagnostic here') && !raw.includes('available facts here'));
      assert.equal(prompt(task, evidence, 'cli'), prompt(task, evidence, 'mcp'));
      assert.ok(prompt(task, evidence, 'mcp').endsWith('available facts here'));
      assert.ok(!raw.includes(process.env.RATTLE_ROOT!));
    }
  });

test('a rejection cannot survive a changed checker even without a success receipt', async () => {
  const control = {
    schema: 'sidefang.receipt.v1', scope: 'crate', dependencies: 'contracts', crate: 'test',
    checker: 'a', toolchain: 'b', engine: 'c', sidefang: 'd', sources: 'e',
  } as const;
  for (const key of ['checker', 'toolchain', 'engine', 'sidefang']) {
    let current = { ...control };
    await assert.rejects(pinnedCheck(control, () => current, async () => {
      current = { ...control, [key]: 'changed' };
      return { status: 'failed' };
    }), /during scoring/);
    await assert.rejects(pinnedCheck(control, () => current, async () => assert.fail()), /since preflight/);
  }
});
