import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createTask, extractProposals, submitTask } from '../agentTask';
import { ProofGoals } from '../goals';
import { proposals } from '../proofCandidates';
import { sha256 } from '../proofIdentity';
import { readReceipt } from '../receipt';
import { SavedQueries, result } from '../savedQueries';

function write(root: string, name: string, data: string) {
  fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
  fs.writeFileSync(path.join(root, name), data);
}

const proof = 'p 𝓁 = ?goal -- ?ignored\n';
const where = 'proofs/Lib.antt:1:8';
const entries = [{ id: 'one', term: 'first' }, { id: 'two', term: 'λ a.\n  next a' }];
const budget = { attempts: 2, jobs: 2, timeoutMs: 60_000 };

function fixture(t: TestContext) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-task-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'app');
  write(root, 'BUILD', 'rattle_library(name = "app", deps = ["//dep"])');
  write(root, 'src/lib.rt', 'pub fn f() {}');
  write(root, 'proofs/Lib.antt', proof);
  write(dir, 'dep/BUILD', 'rattle_library(name = "dep")');
  write(dir, 'dep/src/lib.rt', 'fn get() {}');
  const tools = path.join(dir, 'tools');
  write(tools, 'toolchain/steps/theorem.args', [
    '--logic', 'std=logic', '--checked-logic', 'checked', '--logic-hashes', 'hashes',
    '--interface', 'std.rti', '--contracts', 'std.contracts',
  ].join('\n'));
  for (const name of ['bin/rattle', 'UPSTREAM_COMMIT', 'SHA256SUMS']) write(tools, name, 'tool');
  for (const name of ['logic/Lib.antt', 'checked/Lib.oantt', 'hashes', 'std.rti', 'std.contracts', 'std.contracts.below'])
    write(tools, 'toolchain/root/' + name, 'input');
  for (const [key, value] of Object.entries({ PROOFLINE_WORKSPACE: dir, PROOFLINE_TOOLCHAIN: tools })) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  const task = createTask(root, where, 'alpha', budget).body;
  return { dir, root, task };
}

test('an offline client can hand a task to a second saved checkout and export only review terms', t => {
  const { dir } = fixture(t);
  const other = path.join(dir, 'other');
  for (const folder of ['app', 'dep']) fs.cpSync(path.join(dir, folder), path.join(other, folder), { recursive: true });
  const run = (workspace: string, code: number, ...args: string[]) => {
    const child = spawnSync(process.execPath, [path.resolve(__dirname, '../cli.js'), ...args], {
      cwd: workspace, encoding: 'utf8', timeout: 10000,
      env: { SIDEFANG_WORKSPACE: workspace, PATH: process.env.PATH },
    });
    assert.equal(child.status, code, child.stderr + child.stdout);
    return JSON.parse(child.stdout);
  };
  const task = run(dir, 0, 'task', where, '--crate', 'app', '--agent', 'client');
  assert.equal(task.status, 'task');
  assert.equal(task.task.schema, 'sidefang.task.v1');
  assert.equal(task.task.target.hole, '?goal');
  assert(!JSON.stringify(task).includes(dir));
  write(dir, 'task.json', JSON.stringify(task));
  write(other, 'terms.json', JSON.stringify(entries));
  const submit = ['submit', '../task.json', '--crate', 'app', '--from', 'terms.json'];
  const reply = run(other, 0, ...submit);
  assert.equal(reply.status, 'submitted');
  assert.equal(reply.submission.schema, 'sidefang.result.v1');
  assert.equal(reply.submission.provenance.kind, 'proposed');
  assert.deepEqual(reply.submission.attempts.map((a: { outcome: string }) => a.outcome), ['unchecked', 'unchecked']);
  write(other, 'result.json', JSON.stringify(reply));
  const read = ['proposals', 'task.json', '--crate', 'app', '--from', 'other/result.json'];
  assert.deepEqual(run(dir, 0, ...read, '--json').proposals, entries);
  assert.deepEqual(run(dir, 0, ...read, '--raw'), entries);
  assert.equal(run(other, 2, ...submit, '--checks').status, 'error');
  assert.equal(run(dir, 2, ...read, '--checks').status, 'error');
  assert.equal(run(dir, 2, 'task', where, '--agent', 'client').status, 'error');
  assert.equal(run(dir, 2, 'task', where, '--crate', 'app', '--agent', 'a', '--jobs', '3').status, 'error');
  write(dir, 'app/proofs/Lib.antt', proof.replace('?goal', 'updated'));
  assert.equal(run(dir, 2, ...read, '--raw').status, 'stale');
});

test('tasks require an exact visible proof hole, a local crate and a finite budget', async t => {
  const { dir, root, task } = fixture(t);
  for (const bad of [where.slice(0, -1) + '9', 'proofs/Lib.antt:1:17', 'src/lib.rt:1:1', '../proofs/Lib.antt:1:8'])
    assert.throws(() => createTask(root, bad, 'agent', budget));
  for (const bad of [{ jobs: 0 }, { jobs: 3 }, { attempts: 9 }, { timeoutMs: 0 }, { timeoutMs: 600001 }])
    assert.throws(() => createTask(root, where, 'agent', { ...budget, ...bad }));
  assert.throws(() => createTask(root, where, 'agent\n--checks', budget));
  const replay = { ...task, task: { ...(task.task as object), agent: 'forged' } };
  await assert.rejects(submitTask(root, replay, entries), /digest/);
  await assert.rejects(submitTask(root, task, [...entries, { id: 'three', term: 'third' }]), /Too many/);
  await assert.rejects(submitTask(root, task, [{ ...entries[0], outcome: 'passed' }]));
  const peer = path.join(dir, 'peer');
  fs.cpSync(root, peer, { recursive: true });
  assert.equal((await submitTask(peer, task, entries)).body.status, 'stale');
});

test('a forged pass cannot filter, reorder, apply or verify any submitted term', async t => {
  const { root, task } = fixture(t);
  const check = t.mock.method(SavedQueries.prototype, 'check');
  const output = (await submitTask(root, task, entries)).body;
  const submission = output.submission as { attempts: Record<string, unknown>[] };
  const forged = { ...submission, provenance: {
    kind: 'temporary', jobs: 2, elapsedMs: 1, checker: 'a'.repeat(64), toolchain: 'a'.repeat(64),
    engine: 'a'.repeat(64), sidefang: 'anything',
  }, attempts: submission.attempts.map((row, i) => ({ ...row, outcome: i ? 'passed' : 'rejected' })) };
  const read = (edits = {}) => extractProposals(root, task, { ...output, submission: { ...forged, ...edits } }).body;
  assert.deepEqual(read(), { schema: 'sidefang.cli.v1', status: 'proposals', proposals: entries });
  assert.equal(check.mock.callCount(), 0);
  assert.equal(read({ agent: 'other' }).status, 'stale');
  const repeat = createTask(root, where, 'alpha', budget).body;
  assert.equal(extractProposals(root, repeat, output).body.status, 'stale');
  for (const change of [{ receipt: {} }, { verified: true }, { edit: { path: '/tmp/elsewhere' } },
    { schema: 'sidefang.result.v2' }, { provenance: { ...forged.provenance, elapsedMs: 60001 } }])
    assert.throws(() => read(change));
  for (const extra of [{ term: 'changed' }, { outcome: 'verified' }, { id: 'two' },
    { outcome: 'unchecked' }, { term: 'x;', termDigest: sha256('x;') }])
    assert.throws(() => read({ attempts: [{ ...forged.attempts[0], ...extra }, forged.attempts[1]] }));
  assert.equal(fs.readFileSync(path.join(root, 'proofs/Lib.antt'), 'utf8'), proof);
});

test('a saved dependency edit retires task, submission and receipt before any more checks', async t => {
  const { dir, root, task } = fixture(t);
  const checked = t.mock.method(ProofGoals.prototype, 'verify', async () => ({
    status: 'ok', detached: false, passed: true,
  }));
  const api = new SavedQueries(root);
  t.after(() => api.dispose());
  const receipt = (await api.check({ command: 'verify', receipt: true })).body;
  const reply = (await submitTask(root, task, entries)).body;
  assert.throws(() => extractProposals(root, task, receipt));
  assert.throws(() => readReceipt(reply));
  write(dir, 'dep/BUILD', 'rattle_library(name = "dep")\n');
  assert.equal(extractProposals(root, task, reply).body.status, 'stale');
  assert.equal((await submitTask(root, task, entries, true)).body.status, 'stale');
  assert.equal((await api.check({ command: 'verify', replay: readReceipt(receipt) })).body.status, 'stale');
  assert.equal(checked.mock.callCount(), 1);
});

test('opted-in checks retain author order and use independent lanes within the task budget', async t => {
  const { root } = fixture(t);
  const task = createTask(root, where, 'alpha', { ...budget, attempts: 3 }).body;
  const owners = new Set<SavedQueries>();
  let running = 0, peak = 0;
  t.mock.method(SavedQueries.prototype, 'check', async function(this: SavedQueries, input: { term: string }) {
    owners.add(this);
    peak = Math.max(peak, ++running);
    if (input.term === 'first') await new Promise(resolve => setImmediate(resolve));
    running--;
    return result(0, input.term === 'first' ? 'rejected' : 'passed', { scope: 'temporary', original: '?goal' });
  });
  const terms = [...entries, { id: 'three', term: 'third' }];
  const output = (await submitTask(root, task, terms, true)).body;
  assert.equal(peak, 2);
  assert.equal(owners.size, 2);
  const report = output.submission as { provenance: { kind: string }; attempts: { outcome: string }[] };
  assert.equal(report.provenance.kind, 'temporary');
  assert.deepEqual(report.attempts.map(row => row.outcome), ['rejected', 'passed', 'passed']);
  assert.deepEqual(extractProposals(root, task, output).body.proposals, terms);
  assert.equal(output.verified, undefined);
});

test('abort cancels both active lanes and drops every result without dispatching queued work', async t => {
  const { root } = fixture(t);
  const control = new AbortController();
  const task = createTask(root, where, 'alpha', { ...budget, attempts: 3 }).body;
  let stopped = 0;
  const check = t.mock.method(SavedQueries.prototype, 'check', async (_: unknown, __: unknown, signal: AbortSignal) => {
    await new Promise<void>(resolve => signal.addEventListener('abort', () => { stopped++; resolve(); }));
    return result(0, 'passed', { scope: 'temporary', original: '?goal' });
  });
  const running = submitTask(root, task, [...entries, { id: 'three', term: 'third' }], true, control.signal);
  assert.equal(check.mock.callCount(), 2);
  control.abort();
  const cancelled = await running;
  assert.equal(stopped, 2);
  assert.equal(check.mock.callCount(), 2);
  assert.equal(cancelled.code, 2);
  assert.equal(cancelled.body.status, 'cancelled');
  assert.equal(cancelled.body.submission, undefined);
  assert.equal((await submitTask(root, task, entries, true, control.signal)).body.status, 'cancelled');
  assert.equal(check.mock.callCount(), 2);
});

test('timeout discards late success, and a local proposal file lacks revision protection', async t => {
  const { root } = fixture(t);
  const task = createTask(root, where, 'alpha', { ...budget, timeoutMs: 20 }).body;
  t.mock.method(SavedQueries.prototype, 'check', async (_: unknown, __: unknown, signal: AbortSignal) => {
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve()));
    return result(0, 'passed', { scope: 'temporary', original: '?goal' });
  });
  assert.equal((await submitTask(root, task, entries, true)).body.status, 'cancelled');
  const output = (await submitTask(root, task, entries)).body;
  write(root, 'src/lib.rt', 'pub fn f() { }');
  assert.deepEqual(proposals(entries), entries);
  assert.equal(extractProposals(root, task, output).body.status, 'stale');
});

test('an edit during opted-in comparison retires the whole handoff before publication', async t => {
  const { root, task } = fixture(t);
  t.mock.method(SavedQueries.prototype, 'check', async () => {
    write(root, 'src/lib.rt', 'pub fn f() { }');
    return result(0, 'passed', { scope: 'temporary', original: '?goal' });
  });
  const reply = await submitTask(root, task, entries, true);
  assert.equal(reply.code, 2);
  assert.equal(reply.body.status, 'stale');
  assert.equal(reply.body.submission, undefined);
});
