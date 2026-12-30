import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

function fixture(t: test.TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-cli-'));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const text = '// 🎯\r\nfn main() {}\n';
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src/main.rt'), text);
  const run = (code: number, ...args: string[]) => {
    const child = spawnSync(process.execPath, [path.resolve(__dirname, '../cli.js'), ...args], {
      cwd: dir, encoding: 'utf8', timeout: 10000,
      env: { PATH: process.env.PATH, SIDEFANG_DRIVER: '', SIDEFANG_TOOLCHAIN: '' },
    });
    assert.equal(child.status, code, child.stderr + child.stdout);
    const value = JSON.parse(child.stdout);
    assert.equal(value.schema, 'sidefang.cli.v1');
    return value;
  };
  return { dir, run, text };
}

test('agent commands fail closed on bad flags, out-of-crate paths and invalid UTF-16 positions', t => {
  const { run } = fixture(t);
  assert.equal(run(2, 'goals', 'src/main.rt:1:5').status, 'error');
  for (const where of ['src/main.rt:2:21', 'src/main.rt:1:7', 'src/main.rt:0:1', '../src/main.rt:1:1'])
    assert.equal(run(2, 'context', where).status, 'error');
  for (const args of [['src/main.rt:2:5'], ['../bad.antt:1:1'], ['proofs/Lib.antt:1:1', '--remaining'],
    ['proofs/Lib.antt:1:1', '--goal', 'returns']])
    assert.equal(run(2, 'suggest', ...args).status, 'error');
  assert.equal(run(2, 'verify', '--term', 'wrong').status, 'error');
  assert.equal(run(2, 'verify', '--crate', '.', '--crate', '..').status, 'error');
  assert.equal(run(2, 'try', 'src/main.rt:2:5', '--term', 'bad\nmore').status, 'error');
});

test('no installed compiler yields a diagnostic, never a proof', t => {
  const { run } = fixture(t);
  const doctor = run(2, 'doctor', '--json');
  assert.equal(doctor.checks.goalReader, false);
  assert.deepEqual(doctor.optional, { heldTrial: 'disabled', application: 'disabled' });
  const goals = run(2, 'goals', 'src/main.rt:2:5');
  assert.equal(goals.status, 'unavailable');
  assert.equal(goals.revision, undefined);
  const attempt = run(2, 'verify');
  assert.equal(attempt.status, 'unavailable');
  assert.equal(attempt.proofState, 'unavailable');
  assert.equal(attempt.verified, false);
});

test('offline imports preserve uncertainty and bind source offsets to independent bytes', t => {
  const { dir, text, run } = fixture(t);
  const source = 'src/main.rt';
  const digest = createHash('sha256').update(text).digest('hex');
  fs.writeFileSync(path.join(dir, 'example.json'), JSON.stringify({ format: 1, obligations: [
    { function: 'main', goal: 'a', answered: true, precision: 'operation',
      span: { file: source, start: 9, end: 11 }, focus: { start: 9, end: 11 } },
  ] }));
  const args = ['origins', 'example.json', '--source', source, '--byte', '9'];
  assert.equal(run(2, ...args).status, 'missing-digest');
  const answer = run(0, ...args, '--sha256', digest);
  assert.equal(answer.status, 'focus');
  assert.equal(answer.goals[0].answered, true);
  assert.equal(answer.verified, undefined);
  fs.appendFileSync(path.join(dir, source), ' ');
  assert.equal(run(2, ...args, '--sha256', digest).status, 'stale');
  fs.symlinkSync(path.resolve(dir, 'example.json'), path.join(dir, 'src/link.rt'));
  assert.equal(run(2, 'origins', 'example.json', '--source', 'src/link.rt', '--byte', '9').status, 'error');
  fs.writeFileSync(path.join(dir, 'ok.jsonl'), JSON.stringify({
    reason: 'prove-finished', version: 1, goals: 0, errors: 0, message: null, exit_status: 0, verdict: 'proved',
  }));
  const report = run(0, 'prove-report', 'ok.jsonl');
  assert.equal(report.summary.verdict, 'proved');
  assert.equal(report.freshness, 'unknown');
  assert.equal(report.verified, undefined);
  assert.equal(run(2, 'prove-report', 'example.json').status, 'error');
});

test('dashboard inventories saved proof sources without any installed checker', t => {
  const { dir, run } = fixture(t);
  fs.mkdirSync(path.join(dir, 'proofs'));
  fs.writeFileSync(path.join(dir, 'proofs/Lib.antt'), 'p = ?todo -- ?ignore');
  const view = run(0, 'dashboard', '--json');
  assert.equal(view.status, 'inventory');
  assert.equal(view.scope, 'proof-source');
  assert.deepEqual(view.rows.map((r: { name: string }) => r.name), ['?todo']);
  assert.equal(view.verified, undefined);
});

test('candidate files are bounded UTF-8 text and cannot override an inline term', t => {
  const { dir, run } = fixture(t);
  const proof = 'proofs/Lib.antt:1:1';
  const file = path.join(dir, 'term.txt');
  fs.writeFileSync(file, 'omega only (\r\n  a, b\r\n)');
  assert.equal(run(2, 'try', proof, '--term', 'a', '--term-file', file).status, 'error');
  fs.symlinkSync(file, path.join(dir, 'link'));
  assert.equal(run(2, 'try', proof, '--term-file', 'link').status, 'error');
  fs.writeFileSync(file, Buffer.from([0xff]));
  assert.match(run(2, 'try', proof, '--term-file', file).message, /utf-?8/i);
  fs.writeFileSync(file, 'x'.repeat(8193));
  assert.match(run(2, 'try', proof, '--term-file', file).message, /8192/);
  assert.equal(run(2, 'mcp-config', '--client', 'unknown', '--crate', '.').status, 'error');
});
