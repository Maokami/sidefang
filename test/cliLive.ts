import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-cli-')));
const root = path.join(tmp, 'tests/programs/vec');
const app = path.join(root, 'app');
const proof = 'proofs/Nodes.antt';
const file = path.join(app, proof);
function check(code: number, ...args: string[]) {
  const run = spawnSync(process.execPath, [path.resolve(__dirname, '../../bin/sidefang'), ...args], {
    cwd: app, encoding: 'utf8', timeout: 360000, env: { ...process.env, SIDEFANG_WORKSPACE: tmp },
  });
  assert.equal(run.status, code, run.stdout + run.stderr);
  const report = JSON.parse(run.stdout);
  assert.equal(report.schema, 'sidefang.cli.v1');
  console.log(args[0], report.status, report.proofState);
  return report;
}

try {
  const vec = path.dirname(process.env.PROOFLINE_VEC!);
  const linked = 'vec/src/lib.rt';
  fs.cpSync(vec, root, { recursive: true, filter: src => src !== path.join(vec, linked) });
  fs.copyFileSync(path.join(vec, linked), path.join(root, linked));
  const preflight = check(0, 'doctor', '--crate', '.');
  assert.equal(preflight.scope, 'saved-inputs');
  assert.equal(preflight.status, 'configured');
  assert.deepEqual(preflight.blockers, []);
  assert.equal(preflight.verified, undefined);
  const context = check(0, 'context', 'src/main.rt:47:20');
  assert.deepEqual(context.focus, ['overflow_add-total']);
  assert.equal(context.goals[0].proof.range.start.line, 69);
  assert.equal(context.goals[0].facts.length, 13);
  assert.equal(context.proofState, 'generated');
  const original = fs.readFileSync(file, 'utf8');
  const lines = original.split('\n');
  const term = lines[69].match(/λ known\. (.+);$/)![1];
  lines[69] = lines[69].replace(term, '?goal');
  const cursor = proof + ':70:' + (lines[69].indexOf('?goal') + 1);
  const edited = lines.join('\n');
  fs.writeFileSync(file, edited);
  for (const [code, candidate, expected] of [[1, 'known.requires', 'rejected'], [0, term, 'passed']] as const) {
    const preview = check(code, 'try', cursor, '--term', candidate);
    assert.equal(preview.status, expected);
    assert.equal(preview.proofState, 'preview');
    assert.equal(preview.verified, undefined);
    assert.equal(fs.readFileSync(file, 'utf8'), edited);
  }
  const from = path.join(tmp, 'proposals.json');
  fs.writeFileSync(from, JSON.stringify([{ id: 'a', term: 'known.requires' }, { id: 'b', term }]));
  const comparison = check(0, 'candidates', cursor, '--from', from);
  assert.deepEqual(comparison.passed, ['b']);
  assert.deepEqual(comparison.results.map((r: { result: { status: string } }) => r.result.status), ['rejected', 'passed']);
  assert.equal(fs.readFileSync(file, 'utf8'), edited);
  fs.writeFileSync(file, original);
  const live = check(0, 'verify', '--receipt');
  assert.equal(live.receipt.schema, 'sidefang.receipt.v1');
  assert.equal(live.replayed, false);
  assert.equal(preflight.target.crate, live.receipt.crate);
  assert.equal(preflight.target.sources, live.receipt.sources);
  assert.equal(preflight.toolchain.observed, live.receipt.toolchain);
  for (const key of ['engine', 'checker', 'sidefang'])
    assert.equal(preflight.adapter[key], live.receipt[key]);
  const record = path.join(tmp, 'record.json');
  fs.writeFileSync(record, JSON.stringify(live));
  const replay = check(0, 'replay', record);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.receipt, live.receipt);
  fs.writeFileSync(file, original + '\n');
  assert.equal(check(2, 'replay', record).status, 'stale');
  fs.writeFileSync(file, original);
  assert.equal(live.verified, true);
  assert.equal(live.proofState, 'crate');
  const before = path.join(tmp, 'before/steps');
  const after = path.join(tmp, 'after/steps');
  for (const dir of [before, after]) fs.cpSync(path.join(vec, '../steps'), dir, { recursive: true });
  const main = path.join(after, 'src/main.rt');
  const proofFile = path.join(after, 'proofs/Lib.antt');
  const unchanged = fs.readFileSync(proofFile, 'utf8');
  fs.writeFileSync(main, fs.readFileSync(main, 'utf8').replace('requires halves {', 'requires halves_input {'));
  const review = check(0, 'review', '--base', before, '--crate', after);
  assert.equal(review.status, 'review');
  assert.equal(review.verified, undefined);
  assert.ok(review.contracts.length);
  const repair = check(0, 'repair', '--base', before, '--crate', after);
  assert.equal(repair.status, 'repair');
  assert.equal(repair.proofState, 'preview');
  assert.equal(repair.edits.length, 4);
  assert.deepEqual(repair.edits.map((e: { range: { start: { line: number } } }) => e.range.start.line),
    [62, 51, 29, 27]);
  assert.equal(repair.verified, undefined);
  assert.equal(fs.readFileSync(proofFile, 'utf8'), unchanged);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
