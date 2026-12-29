import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import { CancellationTokenSource, createMessageConnection, StreamMessageReader, StreamMessageWriter } from 'vscode-languageserver/node';
import { URI } from 'vscode-uri';
import { ProofGoals } from '../goals';

const proof = 'proofs/Lib.antt';
const body = 'repeat = record { returns = ?goal; }';
const answer = 'pub repeat : repeat-needs\n' + body;
const at = body.indexOf('?goal');
const range = { start: { line: 1, character: at }, end: { line: 1, character: at + 5 } };
type Reply = { stale?: boolean; passed?: boolean; edit?: unknown };

if (process.argv[2] === '--server') {
  // Only the checker is simulated. Stdio carries actual LSP traffic, IPC gates the successful result.
  ProofGoals.prototype.query = async (...args) => {
    const [,,,, remaining,,, cachedOnly, live] = args;
    if (cachedOnly) return { status: 'No current trial', cachedMiss: true, goals: [] };
    return {
      goals: [], timeline: [], detached: false, status: 'fixture', worker: remaining && live ? 'starting' : undefined,
      issues: [{ file: proof, diagnostic: { range, code: 'hole', message: 'this hole needs `X`' } }],
    };
  };
  const pause = async (signal: AbortSignal) => {
    const resume = once(process, 'message');
    signal.addEventListener('abort', () => process.send!('cancelled'), { once: true });
    process.send!('checking');
    await resume;
  };
  ProofGoals.prototype.application = async (_root, _files, _proof, _owner, _range, _term, signal) => {
    await pause(signal!);
    return undefined;
  };
  let checks = 0;
  ProofGoals.prototype.verify = async (_root, _files, _file, candidate) => {
    if (!candidate && ++checks === 2) return { status: 'tool failed', passed: false };
    if (!candidate && checks === 3) return { status: 'rejected', passed: false, rejected: true, detached: false, evidence: undefined };
    if (candidate?.text === answer.replace('?goal', 'paused')) await pause(candidate.signal!);
    if (candidate?.text === answer.replace('?goal', 'observe')) return {
      status: 'probe', passed: false, detached: false, rejected: true, evidence: { kind: 'inconclusive', issues: [] },
    };
    return { status: 'fixture', passed: true, detached: false };
  };
  require('../server');
} else test('LSP keeps identical hole snapshots and rejects stale or superseded candidates', { timeout: 15000 }, async t => {
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-delivery-')));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const root = path.join(workspace, 'probe');
  const dependency = path.join(workspace, 'dep');
  for (const dir of [root, dependency])
    fs.cpSync(path.resolve(__dirname, '../../test/corpus/operation-links-v1'), dir, { recursive: true });
  fs.writeFileSync(path.join(root, 'BUILD'), 'rattle_library(name = "probe", deps = ["//dep"])');
  fs.writeFileSync(path.join(dependency, 'BUILD'), 'rattle_library(name = "dep")');
  fs.mkdirSync(path.join(root, 'proofs'), { recursive: true });
  fs.writeFileSync(path.join(root, proof), answer);
  fs.writeFileSync(path.join(root, 'proofs/Other.antt'), '');
  fs.writeFileSync(path.join(root, 'proofs/Changed.antt'), '');
  const child = fork(__filename, ['--server'], {
    silent: true, env: { ...process.env, SIDEFANG_WORKSPACE: workspace, SIDEFANG_DRIVER: '', SIDEFANG_TOOLCHAIN: '', SIDEFANG_APPLICATION_BUILD: workspace },
  });
  child.stderr!.pipe(process.stderr);
  const rpc = createMessageConnection(new StreamMessageReader(child.stdout!), new StreamMessageWriter(child.stdin!));
  t.after(() => { rpc.dispose(); child.kill(); });
  rpc.listen();
  await rpc.sendRequest('initialize', { processId: process.pid, rootUri: URI.file(root).toString(), capabilities: {} });
  await rpc.sendNotification('initialized', {});
  async function open(file: string, languageId: string, text: string) {
    const uri = URI.file(path.join(root, file)).toString();
    await rpc.sendNotification('textDocument/didOpen', { textDocument: { uri, languageId, version: 1, text } });
    return { uri };
  }
  const source = await open('src/lib.rt', 'rattle', fs.readFileSync(path.join(root, 'src/lib.rt'), 'utf8'));
  const cursor = { textDocument: source, position: { line: 4, character: 20 } };
  const remaining = () => rpc.sendRequest<{ revision: number; dependencyRoots: string[] }>(
    'proofline/goals', { ...cursor, remaining: true });
  const flags = (options: object) => rpc.sendRequest<{ worker?: string; cachedMiss?: boolean }>(
    'proofline/goals', { ...cursor, remaining: true, ...options });
  assert.equal((await flags({ cachedOnly: true })).cachedMiss, true);
  assert.equal((await flags({ live: true })).worker, 'starting');
  const goals = await remaining();
  const textDocument = await open(proof, 'antt', answer);
  const params = { textDocument, position: range.start, apply: true };
  const attempt = () => rpc.sendRequest<Reply>('proofline/try', { ...params, term: 'current' });
  assert.ok((await attempt()).edit, 'opening the reported proof preserves the hole');
  await open('proofs/Other.antt', 'antt', '');
  assert.ok((await attempt()).edit, 'opening identical inputs preserves the hole');
  const verify = () => rpc.sendRequest<typeof goals & { proofState: string; rejected: boolean }>('proofline/verify', cursor);
  const verified = await verify();
  assert.equal(verified.proofState, 'crate');
  const unavailable = await verify();
  assert.equal(unavailable.proofState, 'unavailable');
  assert.equal(unavailable.rejected, false);
  const rejected = await verify();
  assert.equal(rejected.proofState, 'failed');
  assert.equal(rejected.rejected, true);
  assert.deepEqual(goals.dependencyRoots, [URI.file(dependency).toString()]);
  assert.deepEqual(verified.dependencyRoots, goals.dependencyRoots);
  assert.equal(verified.revision, goals.revision);
  for (const [reason, term] of [['cancel', 'paused'], ['supersede', 'paused'], ['cancel', 'observe']]) {
    const token = new CancellationTokenSource();
    const checking = once(child, 'message');
    const pending = rpc.sendRequest<Reply>('proofline/try', { ...params, term }, token.token);
    assert.equal((await checking)[0], 'checking');
    const interrupted = once(child, 'message');
    if (reason === 'cancel') {
      token.cancel();
      // Fence the cancellation notification on stdio before releasing the checker via IPC.
      await rpc.sendRequest('proofline/scope', cursor);
    } else {
      const current = await rpc.sendRequest<Reply>('proofline/try', { ...params, term: 'current' });
      assert.equal(current.passed, true);
      assert.deepEqual(current.edit, { range, newText: 'current' });
    }
    assert.equal((await interrupted)[0], 'cancelled');
    child.send('resume');
    const old = await pending;
    token.dispose();
    assert.equal(old.stale, true, reason);
    assert.equal(old.edit, undefined, reason);
  }
  await open('proofs/Changed.antt', 'antt', '-- unsaved');
  assert.equal((await attempt()).edit, undefined, 'opening changed inputs retires the hole');
  assert.notEqual((await remaining()).revision, goals.revision);
  assert.ok((await attempt()).edit);
  fs.appendFileSync(path.join(dependency, 'src/lib.rt'), '\n');
  assert.equal((await attempt()).edit, undefined, 'a dependency change retires the hole');
  const linked = path.join(dependency, 'BUILD');
  const actual = path.join(workspace, 'BUILD');
  fs.renameSync(linked, actual);
  fs.symlinkSync(actual, linked);
  assert.equal((await remaining()).dependencyRoots, undefined, 'a linked BUILD requires broader invalidation');
  fs.unlinkSync(linked);
  fs.renameSync(actual, linked);
  fs.symlinkSync(path.join(root, 'src/lib.rt'), path.join(dependency, 'src/linked.rt'));
  assert.equal((await remaining()).dependencyRoots, undefined, 'linked sources require broader invalidation');
});
