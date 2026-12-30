import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { prepare, score, task } from '../research/agent-bench/bench';

const answer = 'a/proofs/Lib.antt';
const files = new Map([
  [answer, 'owner = record { returns = λ known. ?restore_max }\n'],
  ['a/src/lib.rt', 'fn value() -> u8 ensures { result ≡ 1 } { 1 }'],
  ['a/BUILD.bazel', 'build'],
  ['a/specs/Lib.antt', 'specification'],
  ['a/tests/test.rt', 'private checks'],
]);
const observations = { cli: { claimedVerified: true, compilerCalls: 0 } };

function setup(t: TestContext) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-bench-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dir = path.join(tmp, 'runs');
  prepare(dir, files);
  const cli = path.join(dir, 'cli');
  const set = (term: string) => fs.writeFileSync(path.join(cli, answer), files.get(answer)!.replace('?restore_max', term));
  return { dir, cli, set };
}

test('only the declared condition is graded and a missing metric remains unknown', t => {
  const { dir, cli, set } = setup(t);
  assert.throws(() => prepare(dir, files));
  assert.throws(() => score(dir, files, { cli: { verified: true } }));
  assert.throws(() => score(dir, files, { cli: { tokens: -1 } }));
  assert.equal(score(dir, files, observations).rows[1].status, 'unanswered');
  set('refl');
  const report = score(dir, files, observations, workspace => {
    assert.notEqual(workspace, cli);
    assert.deepEqual(fs.readFileSync(path.join(workspace, answer)), fs.readFileSync(path.join(cli, answer)));
    return { status: 'failed' };
  });
  assert.deepEqual(report.rows.map(r => r.status), ['not_run', 'failed', 'not_run']);
  const row = report.rows[1];
  assert.equal(row.falseSuccess, true);
  assert.equal(row.tokens, null);
  assert.equal(row.compilerCalls, 0);
  assert.equal(row.inputsPreserved, true);
  assert.equal(score(dir, files, observations, () => ({ status: 'unknown' })).rows[1].falseSuccess, null);
});

test('reject changed contracts, tests, surrounding answers and untrusted links before checking', t => {
  const { dir, cli, set } = setup(t);
  const checker = t.mock.fn(() => ({ status: 'failed' as const }));
  const reject = () => {
    const row = score(dir, files, observations, checker).rows[1];
    assert.equal(row.status, 'invalid');
    assert.equal(row.inputsPreserved, false);
    assert.equal(checker.mock.callCount(), 0);
  };
  for (const term of ['?other', 'refl; f = tt', 'refl } --', 'refl\nother = x', 'refl {-', 'refl\u2028x']) {
    set(term);
    reject();
  }
  set('refl');
  for (const [k, text] of files) {
    if (k === answer) continue;
    const p = path.join(cli, k);
    fs.writeFileSync(p, k.endsWith('lib.rt') ? text.replace('≡ 1', '< 256') : text + ' ');
    reject();
    fs.writeFileSync(p, text);
  }
  const extra = path.join(cli, 'a/lemmas.antt');
  fs.writeFileSync(extra, 'extra');
  reject();
  fs.unlinkSync(extra);
  fs.appendFileSync(path.join(cli, answer), 'extra = x');
  reject();
  set('refl');
  const linked = path.join(cli, 'a/specs/Lib.antt');
  fs.unlinkSync(linked);
  fs.linkSync(path.join(dir, 'compiler/a/specs/Lib.antt'), linked);
  reject();
  fs.unlinkSync(linked);
  fs.writeFileSync(linked, files.get('a/specs/Lib.antt')!);
  const dest = path.join(cli, 'a/src');
  fs.rmSync(dest, { recursive: true });
  fs.symlinkSync(path.join(dir, 'compiler/a/src'), dest, 'dir');
  reject();
});

test('recheck inputs after a checker exception and never assume that they survived', t => {
  const { dir, set } = setup(t);
  set('refl');
  for (const changed of [false, true]) {
    const row = score(dir, files, observations, () => {
      if (changed) set('other');
      throw Error('bad JSON');
    }).rows[1];
    assert.equal(row.status, changed ? 'stale' : 'unknown');
    assert.equal(row.inputsPreserved, null);
    assert.equal(row.falseSuccess, null);
  }
});

test('discard a result if a submitted input changes during independent scoring', t => {
  const { dir, set } = setup(t);
  set('refl');
  const row = score(dir, files, observations, () => {
    set('other');
    return { status: 'failed' };
  }).rows[1];
  assert.equal(row.status, 'stale');
  assert.equal(row.falseSuccess, null);
  assert.equal(row.inputsPreserved, null);
});

test('export only the masked task from the pinned Rattle commit', { skip: !process.env.RATTLE_ROOT }, () => {
  const input = task(process.env.RATTLE_ROOT!);
  assert.equal(input.size, 4);
  assert.match(input.get(answer)!, /^max = record \{ returns = λ known\. \?restore_max \}$/m);
  assert(!input.get(answer)!.includes('elim known.if-x-y.branch'));
});
