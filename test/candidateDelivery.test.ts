import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { CancellationTokenSource, createMessageConnection, StreamMessageReader, StreamMessageWriter } from 'vscode-languageserver/node';
import { URI } from 'vscode-uri';
import { ProofGoals } from '../goals';

const proof = 'proofs/Lib.antt';
const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } };
type Reply = { stale?: boolean; passed?: boolean; edit?: unknown };

if (process.argv[2] === '--server') {
  // Only the checker is simulated. Stdio carries actual LSP traffic, IPC gates the successful result.
  ProofGoals.prototype.query = async () => ({
    goals: [], timeline: [], detached: false, status: 'fixture',
    issues: [{ file: proof, diagnostic: { range, code: 'hole', message: 'this hole needs `X`' } }],
  });
  ProofGoals.prototype.verify = async (_root, _files, _file, candidate) => {
    if (candidate?.text === 'paused') {
      const resume = once(process, 'message');
      process.send!('checking');
      await resume;
    }
    return { status: 'fixture', passed: true, detached: false };
  };
  require('../server');
} else test('a successful check cannot grant an edit after LSP cancellation or supersession', { timeout: 15000 }, async t => {
  const root = path.resolve(__dirname, '../../test/corpus/operation-links-v1');
  const child = fork(__filename, ['--server'], {
    silent: true, env: { ...process.env, SIDEFANG_WORKSPACE: root, SIDEFANG_DRIVER: '', SIDEFANG_TOOLCHAIN: '' },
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
  const textDocument = await open(proof, 'antt', '?goal');
  const cursor = { textDocument: source, position: { line: 4, character: 20 } };
  await rpc.sendRequest('proofline/goals', { ...cursor, remaining: true });
  const params = { textDocument, position: range.start, apply: true };
  for (const reason of ['cancel', 'supersede']) {
    const token = new CancellationTokenSource();
    const checking = once(child, 'message');
    const pending = rpc.sendRequest<Reply>('proofline/try', { ...params, term: 'paused' }, token.token);
    assert.equal((await checking)[0], 'checking');
    if (reason === 'cancel') {
      token.cancel();
      // Fence the cancellation notification on stdio before releasing the checker via IPC.
      await rpc.sendRequest('proofline/scope', cursor);
    } else {
      const current = await rpc.sendRequest<Reply>('proofline/try', { ...params, term: 'current' });
      assert.equal(current.passed, true);
      assert.deepEqual(current.edit, { range, newText: 'current' });
    }
    child.send('resume');
    const old = await pending;
    token.dispose();
    assert.equal(old.stale, true, reason);
    assert.equal(old.edit, undefined, reason);
  }
});
