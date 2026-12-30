import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Location } from 'vscode-languageserver/node';
import * as checker from '../checkerProcess';
import { crateIndex } from '../analysis';
import { HeldTrial } from '../heldTrial';
import { Compiler } from '../compiler';
import { ProofGoals } from '../goals';
import { SavedQueries, type SavedQuery } from '../savedQueries';

function fixture(t: TestContext) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-queries-')));
  const root = path.join(base, 'probe');
  const dep = path.join(base, 'dep');
  const driver = path.join(base, 'driver');
  const corpus = path.join(__dirname, '../../test/corpus/operation-links-v1');
  fs.cpSync(corpus, root, { recursive: true });
  fs.cpSync(corpus, dep, { recursive: true });
  fs.writeFileSync(path.join(root, 'BUILD'), 'rattle_library(name = "probe", deps = ["//dep"])');
  fs.writeFileSync(path.join(dep, 'BUILD'), 'rattle_library(name = "dep")');
  fs.writeFileSync(driver, '');
  const source = path.join(root, 'src/lib.rt');
  const proof = path.join(root, 'proofs/Lib.antt');
  fs.mkdirSync(path.dirname(proof));
  fs.writeFileSync(proof, '');
  const bytes = fs.readFileSync(source);
  const field = 'overflow_add-n';
  const start = bytes.indexOf('n +=');
  const text = bytes.toString('utf8');
  const column = text.split('\n')[4].indexOf('+=') + 1;
  const query: SavedQuery = { command: 'context', file: 'src/lib.rt:5:' + column };
  fs.mkdirSync(path.join(base, 'stdlib'));
  const env = { PROOFLINE_WORKSPACE: base, PROOFLINE_DRIVER: driver, PROOFLINE_TOOLCHAIN: base,
    SIDEFANG_LINUX_BINARY: path.join(base, 'linux') };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  const checks = t.mock.method(Compiler.prototype, 'check', async () => [
    ['step', 'src/lib.rt', bytes.indexOf('repeat'), start, 13, 'compute', field].join('\t'), 'ok',
  ]);
  const stop = t.mock.method(ProofGoals.prototype, 'stop');
  const stopCompiler = t.mock.method(Compiler.prototype, 'stop');
  const goals = [{ name: field, line: 5, claim: 'claim', facts: ['fact'], given: [], hints: [] }];
  const trials = t.mock.method(ProofGoals.prototype, 'query', async () => ({
    goals, timeline: goals, crate: 'probe', status: 'fixture', detached: false,
  }));
  const api = new SavedQueries(root);
  t.after(() => {
    api.dispose();
    fs.rmSync(base, { recursive: true, force: true });
  });
  return { base, root, driver, dep, source, proof, query, api, checks, trials, stop, stopCompiler };
}

test('saved reads share a workbench and scope tokens to one object', async t => {
  const { api, query, root, checks, trials } = fixture(t);
  const first = await api.query(query);
  assert.equal(first.body.status, 'reported');
  assert(first.revision);
  const pinned = { ...query, revision: first.revision };
  const another = new SavedQueries(root);
  t.after(() => another.dispose());
  assert.equal((await another.query(pinned)).body.status, 'stale');
  const goals = first.body.goals as { facts: string[] }[];
  assert.deepEqual(goals[0].facts, ['fact']);
  goals[0].facts[0] = 'mutated';
  const repeatContext = await api.query({ ...pinned, remaining: true });
  assert.equal(repeatContext.body.proofState, 'remaining');
  assert.deepEqual((repeatContext.body.goals as typeof goals)[0].facts, ['fact']);
  const repeated = await api.query({ ...pinned, command: 'goals' });
  assert.equal(repeated.revision, first.revision);
  assert.equal(repeated.body.status, 'reported');
  assert.equal((await api.query({ ...pinned, command: 'locate' })).body.status, 'unresolved');
  const miss = await api.query({ ...pinned, goal: 'missing', command: 'goals' });
  assert.equal(miss.body.status, 'none');
  assert.deepEqual(miss.body.filter, { goal: 'missing', before: 1, matched: 0 });
  assert.equal(checks.mock.callCount(), 1);
  assert.equal(trials.mock.callCount(), 5);
  assert.equal(trials.mock.calls[0].this, trials.mock.calls[4].this);
  await assert.rejects(api.query({ ...pinned, file: '../probe/src/lib.rt:1:5' }), /outside/);
  for (const command of ['try', 'verify'])
    await assert.rejects(api.query({ ...pinned, command } as SavedQuery), /read-only/);
});

test('explicit and automatic panel requests prioritize the first remaining diagnostic', async t => {
  const { base, root, trials } = fixture(t);
  trials.mock.restore();
  fs.writeFileSync(path.join(base, 'goal-reader'), '');
  const held = t.mock.method(HeldTrial.prototype, 'run');
  const service = new ProofGoals(async () => ({ all: [] }));
  t.after(() => service.stop());
  const { files } = crateIndex().graph(root, undefined, true);
  for (const [owner, panel, live] of [
    ['explicit', 8, false], ['automatic', 8, true], ['benchmark', undefined, false],
  ] as const) {
    const reply = await service.query(root, files, 'src/lib.rt', owner, true, 5, panel, false, live);
    assert.equal(reply.reused, false, reply.status);
  }
  assert.deepEqual(held.mock.calls.map(call => call.arguments[0].startup), ['foreground', 'foreground', 'wait']);
});

test('saved edits prefer fresh checks during startup and one-shot sessions skip the worker', async t => {
  const { base, root, api, trials, proof, query } = fixture(t);
  trials.mock.restore();
  fs.writeFileSync(path.join(base, 'goal-reader'), '');
  const ordinary = t.mock.method(checker, 'runChecker', async () => ({ error: null, stdout: '', stderr: '' }));
  const held = t.mock.method(HeldTrial.prototype, 'run');
  const request = { ...query, command: 'goals' as const, remaining: true };
  const once = new SavedQueries(root, { retainWorker: false });
  t.after(() => once.dispose());
  assert.equal((await once.query(request)).body.status, 'none');
  assert.equal(held.mock.callCount(), 0);
  assert.equal(ordinary.mock.callCount(), 1);

  const first = await api.query(request);
  assert.equal(first.body.status, 'none');
  fs.writeFileSync(proof, 'pub repeat : repeat-needs\nrepeat = record { overflow_add-n = ?goal; }');
  assert.equal((await api.query({ ...request, revision: first.revision })).body.status, 'stale');
  const second = await api.query(request);
  assert.equal(second.body.status, 'none');
  assert.notEqual(second.revision, first.revision);
  assert.equal(held.mock.callCount(), 2);
  assert.ok(held.mock.calls.every(call => call.arguments[0].startup === 'overlap'));
  assert.equal(ordinary.mock.callCount(), 3);
});

test('cancelling a saved fallback cancels its ordinary checker and invalidates the previous revision',
    { timeout: 5000 }, async t => {
  const { base, api, trials, proof, query, stop } = fixture(t);
  trials.mock.restore();
  fs.writeFileSync(path.join(base, 'goal-reader'), '');
  const ordinary = t.mock.method(checker, 'runChecker', async () => ({ error: null, stdout: '', stderr: '' }));
  const request = { ...query, remaining: true };
  const first = await api.query(request);
  assert.ok(first.revision);
  fs.appendFileSync(proof, ' ');
  let started!: (signal: AbortSignal) => void;
  const running = new Promise<AbortSignal>(resolve => { started = resolve; });
  ordinary.mock.mockImplementationOnce(async (_file, _args, _dir, signal) => {
    started(signal);
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    return { error: null, stdout: '', stderr: '' };
  });
  const controller = new AbortController();
  const pending = api.query(request, controller.signal);
  const signal = await running;
  controller.abort();
  await assert.rejects(pending, /aborted/);
  assert(signal.aborted);
  assert.equal(stop.mock.callCount(), 1);
  assert.equal((await api.query({ ...request, revision: first.revision })).body.status, 'stale');
  assert.notEqual((await api.query(request)).revision, first.revision);
});

test('concurrent crates keep separate starting workers when one saved edit is cancelled',
    { timeout: 5000 }, async t => {
  const { base, root, dep, proof, api, trials, query } = fixture(t);
  trials.mock.restore();
  fs.writeFileSync(path.join(base, 'goal-reader'), '');
  fs.writeFileSync(path.join(root, 'BUILD'), 'rattle_library(name = "probe")');
  const otherProof = path.join(dep, 'proofs/Lib.antt');
  fs.mkdirSync(path.dirname(otherProof));
  fs.writeFileSync(proof, 'f = ?one');
  fs.writeFileSync(otherProof, 'f = ?two');
  const other = new SavedQueries(dep);
  t.after(() => other.dispose());
  const previous = process.env.SIDEFANG_WORKER_BUILD;
  process.env.SIDEFANG_WORKER_BUILD = base;
  t.after(() => {
    if (previous === undefined) delete process.env.SIDEFANG_WORKER_BUILD;
    else process.env.SIDEFANG_WORKER_BUILD = previous;
  });

  // Keep real child streams open without completing either startup handshake.
  const spawn = childProcess.spawn;
  const workers = t.mock.method(childProcess, 'spawn', (command: string) => {
    assert.equal(path.basename(command), 'run-trial-worker.sh');
    return spawn(process.execPath, ['-e', 'process.stdin.resume()']);
  });
  let started!: () => void;
  const running = new Promise<void>(resolve => { started = resolve; });
  t.mock.method(checker, 'runChecker', async (...args: Parameters<typeof checker.runChecker>) => {
    const [, , dir, signal] = args;
    const line = fs.readFileSync(path.join(dir, 'app/proofs/Lib.antt'), 'utf8');
    if (line === 'f = ?old') {
      started();
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    }
    const stderr = ['error: this hole needs `' + line.slice(4) + '`',
      ' --> /input/app/proofs/Lib.antt:1:5', '  |', '1 | ' + line, '  |     ^^^^'].join('\n');
    return { error: null, stdout: '', stderr };
  });
  const request = { ...query, remaining: true };
  const first = await api.query(request);
  const second = await other.query(request);
  assert.ok(first.revision && second.revision);
  assert.equal(workers.mock.callCount(), 2);
  const [left, right] = workers.mock.calls.map(c => once(c.result!, 'close'));

  fs.writeFileSync(proof, 'f = ?old');
  const controller = new AbortController();
  const pending = api.query(request, controller.signal);
  await running;
  fs.writeFileSync(otherProof, 'f = ?new');
  const fresh = await other.query(request);
  assert.notEqual(fresh.revision, second.revision);
  assert.ok(fresh.revision);
  const diagnostics = fresh.body.diagnostics as { diagnostic: { message: string } }[];
  assert.deepEqual(diagnostics.map(d => d.diagnostic.message), ['this hole needs `?new`']);
  controller.abort();
  await assert.rejects(pending, /aborted/);
  assert.equal((await api.query({ ...request, revision: first.revision })).body.status, 'stale');
  assert.equal((await other.query({ ...request, revision: second.revision })).body.status, 'stale');
  assert.deepEqual(await other.query({ ...request, revision: fresh.revision }), fresh);
  assert.equal(workers.mock.callCount(), 2);
  await left;
  assert.equal(workers.mock.calls[1].result!.killed, false);
  other.dispose();
  await right;
});

test('only an unpinned query can resume after a saved answer edit', async t => {
  const { api, query, proof, checks, trials, stop } = fixture(t);
  fs.writeFileSync(proof, 'pub repeat : repeat-needs\nrepeat = record { overflow_add-n = ?goal; }');
  const first = await api.query(query);
  assert(first.revision);
  const before = trials.mock.calls[0].this;
  const preview = fs.readFileSync(proof, 'utf8');
  fs.writeFileSync(proof, '\n' + preview.replace('?goal', '?next'));
  assert.equal((await api.query({ ...query, revision: first.revision })).body.status, 'stale');
  assert.equal(trials.mock.callCount(), 1);
  const second = await api.query(query);
  assert.notEqual(second.revision, first.revision);
  assert.equal((second.body.goals as { proof: Location }[])[0].proof.range.start.line, 2);
  assert.equal((await api.query({ ...query, revision: first.revision })).body.status, 'stale');
  fs.writeFileSync(proof, preview);
  const restored = await api.query(query);
  assert.notEqual(restored.revision, first.revision);
  assert.notEqual(restored.revision, second.revision);
  assert.equal(trials.mock.calls[1].this, before);
  assert.equal(trials.mock.calls[2].this, before);
  assert.equal(checks.mock.callCount(), 1);
  assert.equal(stop.mock.callCount(), 0);
});

test('a concurrent dependency, driver, build or toolchain change retires the saved proof worker', async t => {
  const { api, query, proof, dep, driver, root, base, checks, stop } = fixture(t);
  let prior = await api.query(query);
  for (const file of [path.join(dep, 'src/lib.rt'), driver, path.join(root, 'BUILD'), path.join(base, 'goal-reader')]) {
    const closed = stop.mock.callCount();
    fs.appendFileSync(proof, ' ');
    fs.appendFileSync(file, ' ');
    assert.equal((await api.query({ ...query, revision: prior.revision })).body.status, 'stale');
    assert.equal(stop.mock.callCount(), closed + 1);
    const next = await api.query(query);
    assert.notEqual(next.revision, prior.revision);
    assert.equal(checks.mock.callCount(), closed + 2);
    prior = next;
  }
});

test('an edit during an active query and an exception both close the saved worker', async t => {
  const { api, query, proof, stop, trials } = fixture(t);
  const pending = api.query(query);
  fs.appendFileSync(proof, ' ');
  assert.equal((await pending).body.status, 'stale');
  assert.equal(stop.mock.callCount(), 1);
  trials.mock.mockImplementationOnce(async () => { throw Error('test failure'); });
  await assert.rejects(api.query(query), /test failure/);
  assert.equal(stop.mock.callCount(), 2);
});

test('a revision cannot survive a saved source, dependency, build, toolchain or driver change', async t => {
  const { api, query, root, base, driver, source, dep, checks } = fixture(t);
  let last = await api.query(query);
  for (const file of [source, path.join(dep, 'src/lib.rt'), path.join(dep, 'BUILD'),
    path.join(root, 'BUILD'), path.join(base, 'goal-reader'), driver, path.join(base, 'linux'),
    path.join(base, 'stdlib/core.rti')]) {
    const calls = checks.mock.callCount();
    fs.appendFileSync(file, ' ');
    const stale = await api.query({ ...query, revision: last.revision });
    assert.deepEqual(stale, { code: 2, body: { schema: 'sidefang.cli.v1', status: 'stale', proofState: 'invalidated' } });
    assert.equal(checks.mock.callCount(), calls);
    const fresh = await api.query(query);
    assert.equal(fresh.body.status, 'reported');
    assert.notEqual(fresh.revision, last.revision);
    assert.equal(checks.mock.callCount(), calls + 1);
    last = fresh;
  }
});

test('a redirected root cannot retarget a saved session', async t => {
  const { root, dep, query, api } = fixture(t);
  const { revision } = await api.query(query);
  fs.renameSync(root, root + '.old');
  fs.symlinkSync(dep, root, 'dir');
  assert.equal((await api.query({ ...query, revision })).body.status, 'stale');
  await assert.rejects(api.query(query), /root changed/);
});

test('a saved edit while the driver is pending withholds the old response', async t => {
  const { api, query, source, trials } = fixture(t);
  const response = api.query(query);
  fs.appendFileSync(source, ' ');
  assert.equal((await response).body.status, 'stale');
  assert.equal(trials.mock.callCount(), 0);
  assert.equal((await api.query(query)).body.status, 'reported');
});

test('cancel and dispose reject in-flight work even if the checker has not returned', { timeout: 3000 }, async t => {
  const { api, query, checks, stop } = fixture(t);
  const cancel = new AbortController();
  cancel.abort();
  await assert.rejects(api.query(query, cancel.signal), /abort/i);
  assert.equal(checks.mock.callCount(), 0);
  let finish!: (rows: string[]) => void;
  checks.mock.mockImplementationOnce(() => new Promise<string[]>(resolve => { finish = resolve; }));
  const active = new AbortController();
  const pending = api.query(query, active.signal);
  await assert.rejects(api.query(query), /already active/);
  active.abort();
  await assert.rejects(pending, /abort/i);
  assert.equal(stop.mock.callCount(), 1);
  const fresh = await api.query(query);
  finish(['ok']);
  assert.equal((await api.query({ ...query, revision: fresh.revision })).body.status, 'reported');
  const last = api.query(query);
  api.dispose();
  await assert.rejects(last, /disposed/);
  await assert.rejects(api.query(query), /disposed/);
});

test('idle time and work limits evict the graph, compiler and trial together', async t => {
  const { api, query, proof, stop, stopCompiler, checks } = fixture(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { revision } = await api.query(query);
  t.mock.timers.tick(60000);
  assert.equal(stop.mock.callCount(), 1);
  assert.equal((await api.query({ ...query, revision })).body.status, 'stale');
  let fresh = await api.query(query);
  for (let i = 1; i < 63; i++) {
    if (i === 32) {
      fs.appendFileSync(proof, ' ');
      const rotated = await api.query(query);
      assert.notEqual(rotated.revision, fresh.revision);
      fresh = rotated;
    } else assert.equal((await api.query({ ...query, revision: fresh.revision })).revision, fresh.revision);
  }
  const lastReply = await api.query({ ...query, revision: fresh.revision });
  assert.equal(lastReply.body.status, 'reported');
  assert.equal(lastReply.revision, undefined);
  assert.equal(stop.mock.callCount(), 2);
  assert.equal(stopCompiler.mock.callCount(), 2);
  assert.equal((await api.query({ ...query, revision: fresh.revision })).body.status, 'stale');
  assert.equal(checks.mock.callCount(), 2);
});

test('repeated reads keep strict entry and exit checks without re-indexing at dispatch', async t => {
  const { api, query, dep } = fixture(t);
  const first = await api.query(query);
  const reads = t.mock.method(fs, 'readFileSync');
  const repeated = await api.query({ ...query, revision: first.revision });
  assert.equal(repeated.body.status, 'reported');
  const count = reads.mock.calls.filter(({ arguments: args }) => args[0] === path.join(dep, 'src/lib.rt')).length;
  // Two strict snapshots plus driver launch and publication. The trial is mocked.
  assert.ok(count >= 2 && count <= 4, 'dependency reads per warm query: ' + count);
});

test('an explicit check always runs fresh and cannot outlive its saved inputs', async t => {
  const { api, dep, source } = fixture(t);
  const { revision } = await api.inventory();
  assert(revision);
  const verify = t.mock.method(ProofGoals.prototype, 'verify', async () =>
    ({ passed: true, detached: false, status: 'fixture' }));
  const run = () => api.check({ command: 'verify' }, revision);
  for (let i = 0; i < 2; i++) {
    const reply = await run();
    assert.equal(reply.body.status, 'verified');
    assert.equal(reply.body.scope, 'crate');
  }
  assert.equal(verify.mock.callCount(), 2);
  verify.mock.mockImplementationOnce(async () => {
    fs.appendFileSync(path.join(dep, 'src/lib.rt'), ' ');
    return { passed: true, detached: false, status: 'old success' };
  });
  assert.deepEqual((await run()).body, { schema: 'sidefang.cli.v1', status: 'stale', proofState: 'invalidated' });
  assert.equal((await run()).body.status, 'stale');
  assert.equal(verify.mock.callCount(), 3);
  const fresh = await api.inventory();
  fs.appendFileSync(source, ' ');
  assert.equal((await api.check({ command: 'verify' }, fresh.revision)).body.status, 'stale');
  assert.equal(verify.mock.callCount(), 3);
});

test('cancelled explicit checks revoke the revision and cannot return a late success', async t => {
  const { api, stop } = fixture(t);
  const { revision } = await api.inventory();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  t.mock.method(ProofGoals.prototype, 'verify', async () => {
    await pending;
    return { passed: true, detached: false, status: 'late' };
  });
  const abort = new AbortController();
  const checking = api.check({ command: 'verify' }, revision, abort.signal);
  await assert.rejects(api.inventory(), /already active/);
  abort.abort();
  release();
  await assert.rejects(checking, /aborted/);
  assert.equal(stop.mock.callCount(), 1);
  assert.equal((await api.inventory(revision)).body.status, 'stale');
});

test('suggest reads one attached hole and a matching answer without checking any candidate', async t => {
  const { api, trials, proof } = fixture(t);
  const line = 'repeat = record { overflow_add-n = λ known. ?answer; }';
  const original = ['useful : ℕ → Goal', 'useful x = done', 'pub repeat : repeat-needs', line].join('\n');
  fs.writeFileSync(proof, original);
  const start = { line: 3, character: line.indexOf('?answer') };
  const range = { start, end: { ...start, character: start.character + 7 } };
  const input = { command: 'suggest' as const, file: 'proofs/Lib.antt:4:' + (start.character + 1) };
  const issue = { file: 'proofs/Lib.antt',
    diagnostic: { code: 'hole', range, message: 'this hole needs `Goal`\nknown : ℕ' } };
  const goals = [{ name: 'overflow_add-n', line: 5, claim: 'Outer', facts: [], given: [], hints: [] }];
  trials.mock.restore();
  let attached = true, duplicates = false, edit = false;
  const query = t.mock.method(ProofGoals.prototype, 'query', async (...[, , , , remaining]: Parameters<ProofGoals['query']>) => {
    if (edit && !remaining) fs.appendFileSync(proof, '\n');
    return { status: 'ok', crate: 'probe', detached: !attached, timeline: remaining ? [] : goals,
      goals: remaining ? [] : goals, issues: remaining ? duplicates ? [issue, issue] : [issue] : [] };
  });
  const verify = t.mock.method(ProofGoals.prototype, 'verify', async () => { throw Error('unexpected check'); });
  const { body, revision } = await api.query(input);
  assert.equal(body.status, 'suggestions', JSON.stringify(body));
  assert.equal(body.evidence, 'source');
  assert.equal(body.context, 'generated');
  assert.equal(body.diagnostic, issue.diagnostic.message);
  assert.equal(body.verified, undefined);
  assert(Array.isArray(body.helpers));
  assert.equal(body.helpers[0].application, 'useful known');
  assert.equal(body.helpers[0].arguments[0].value, 'known');
  assert.deepEqual(query.mock.calls.map(row => row.arguments[4]), [true, false]);
  assert.equal(fs.readFileSync(proof, 'utf8'), original);
  await assert.rejects(api.query({ ...input, goal: 'returns' }));
  await assert.rejects(api.query({ ...input, remaining: true }));
  attached = false;
  assert.equal((await api.query(input)).body.status, 'unavailable');
  attached = true;
  duplicates = true;
  assert.equal((await api.query(input)).body.status, 'unavailable');
  duplicates = false;
  const refreshed = await api.query(input);
  assert(refreshed.revision && refreshed.revision !== revision);
  const beforeEdit = query.mock.callCount();
  edit = true;
  assert.equal((await api.query({ ...input, revision: refreshed.revision })).body.status, 'stale');
  assert.equal(query.mock.callCount(), beforeEdit + 2);
  assert.equal(fs.readFileSync(proof, 'utf8'), original + '\n');
  assert.equal(verify.mock.callCount(), 0);
});
