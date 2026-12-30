// Opt in with the same trusted tools as study.ts. The solver never sees this control.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluate, pin, write } from '../research/agent-bench/bench';
import { cases, masked } from '../research/agent-bench/study';

const upstream = process.env.RATTLE_ROOT;
assert(upstream, 'Set RATTLE_ROOT to a checkout containing the pinned compiler');
const item = cases.find(c => c.source === 'language/proved')!;
const task = masked(upstream, item);
const reference = execFileSync('git', ['--no-replace-objects', '-C', upstream, 'cat-file', 'blob',
  pin + ':rattle/tests/' + item.source + '/proofs/Lib.antt'], { encoding: 'utf8' });
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-missing-field-')));
try {
  const file = path.join(dir, task.proof);
  write(dir, new Map(task.files).set(task.proof, reference));
  assert.equal(evaluate(dir, task.files, undefined, task).status, 'verified');
  const lines = reference.split('\n');
  // A solver selected the right two bounds but projected them directly from the binder.
  lines[item.line - 1] = lines[item.line - 1].replaceAll('it.requires.', 'it.');
  const wrong = lines.join('\n');
  assert.notEqual(wrong, reference);
  fs.writeFileSync(file, wrong);
  assert.equal(evaluate(dir, task.files, undefined, task).status, 'failed');
  assert.equal(fs.readFileSync(file, 'utf8'), wrong);
  console.log('Reference verified. Unqualified projections rejected. Saved submission unchanged.');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
