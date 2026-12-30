import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { setImmediate as flush } from 'node:timers/promises';
import { Client, InMemoryTransport, type Progress } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { server } from '../mcp';
import { result, SavedQueries } from '../savedQueries';

const entry = path.resolve(__dirname, '../../bin/sidefang-mcp');
const file = 'src/main.rt:1:5';

test('only opted-in, pending proof requests report elapsed time and stop on completion or cancellation',
    { timeout: 8000 }, async t => {
  const queries = new SavedQueries(process.cwd());
  const mcp = server(queries, true);
  const [local, remote] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'progress-test', version: '1' });
  await mcp.connect(remote);
  await client.connect(local);
  t.after(() => client.close());
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reply = result(2, 'inconclusive', { scope: 'temporary' });
  let release!: () => void;
  const pending = () => new Promise<typeof reply>(resolve => { release = () => resolve(reply); });
  t.mock.method(queries, 'query', pending);
  t.mock.method(queries, 'check', pending);
  const sent = t.mock.method(remote, 'send');
  const updates: Progress[] = [];
  const onprogress = (event: Progress) => updates.push(event);
  const revision = '5e6f9e5b-f9cb-45a3-a307-9d95b75f1ac1';
  const query = { name: 'sidefang_query', arguments: { command: 'goals', file } };
  const attempt = { name: 'sidefang_try', arguments: { revision, file, term: 'refl' } };
  const verify = { name: 'sidefang_verify', arguments: { revision } };
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  const tick = async (ms: number) => { elapsed += ms; t.mock.timers.tick(ms); await flush(); };
  for (const [tool, task] of [
    [query, 'proof query'], [attempt, 'temporary proof check'], [verify, 'saved crate check'],
  ] as const) {
    updates.length = 0;
    const call = client.callTool(tool, { onprogress });
    await flush();
    await tick(999);
    assert.equal(updates.length, 0);
    await tick(1);
    await tick(5000);
    assert.deepEqual(updates.map(p => p.progress), [1, 6]);
    assert.ok(updates.every(p => p.total === undefined && p.message?.includes(task) && p.message.includes('elapsed')));
    release();
    const response = await call;
    assert.deepEqual(response.structuredContent, { result: reply.body });
    assert.equal(response.isError, false);
    const count = sent.mock.callCount();
    await tick(10000);
    assert.equal(sent.mock.callCount(), count);
  }

  updates.length = 0;
  const fast = client.callTool(query, { onprogress });
  await flush();
  release();
  await fast;
  const completed = sent.mock.callCount();
  await tick(2000);
  assert.equal(sent.mock.callCount(), completed);
  assert.deepEqual(updates, []);

  const silent = client.callTool(query);
  await flush();
  const before = sent.mock.callCount();
  await tick(2000);
  assert.equal(sent.mock.callCount(), before);
  release();
  assert.deepEqual((await silent).structuredContent, { result: reply.body });

  const interrupted = client.callTool(query, { onprogress });
  await flush();
  sent.mock.mockImplementationOnce(async () => { throw Error('failed progress delivery'); });
  await tick(1000);
  release();
  assert.deepEqual((await interrupted).structuredContent, { result: reply.body });

  const cancel = new AbortController();
  const aborted = client.callTool(verify, { onprogress, signal: cancel.signal });
  await flush();
  cancel.abort();
  await assert.rejects(aborted);
  await flush();
  const after = sent.mock.callCount();
  await tick(6000);
  assert.equal(sent.mock.callCount(), after);
  release();
});

test('stdio needs an explicitly pinned absolute crate', () => {
  const run = spawnSync(process.execPath, [entry, '--crate', '.'], { encoding: 'utf8' });
  assert.equal(run.status, 2, run.stderr);
  assert.equal(run.stdout, '');
  assert.match(run.stderr, /Usage/);
});

test('stdio exposes read-only tools by default and rejects stale, cross-process and out-of-crate queries', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-mcp-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'src'));
  const source = path.join(root, 'src/main.rt');
  const text = 'fn main() {}\n';
  fs.writeFileSync(source, text);
  async function open() {
    const client = new Client({ name: 'sidefang-test', version: '1' });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [entry, '--crate', root] }));
    t.after(() => client.close());
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name), ['sidefang_inventory', 'sidefang_query']);
    assert.equal(tools[0].annotations?.readOnlyHint, true);
    return (options: Record<string, unknown>) => client.callTool({
      name: 'sidefang_query', arguments: { command: 'context', file, ...options },
    });
  }
  const query = await open();
  for (const invalid of [{ command: 'verify' }, { command: 'try' }, { crate: '..' },
    { term: 'candidate' }, { file: '../src/main.rt:1:5' }, { file: source + ':1:5' }]) {
    assert.equal((await query(invalid)).isError, true);
  }
  const first = await query({});
  assert.equal(first.isError, true); // Deliberately no checker.
  assert.equal(first.content[0].type, 'text');
  assert.deepEqual(JSON.parse(first.content[0].text), first.structuredContent);
  function token(data: unknown) {
    assert.ok(data && typeof data === 'object' && 'revision' in data);
    return data.revision;
  }
  const revision = token(first.structuredContent);
  assert.equal(typeof revision, 'string');
  assert.equal(token((await query({ revision })).structuredContent), revision);
  assert.equal(fs.readFileSync(source, 'utf8'), text);
  const another = await open();
  const stale = { result: { schema: 'sidefang.cli.v1', status: 'stale', proofState: 'invalidated' } };
  assert.deepEqual((await another({ revision })).structuredContent, stale);
  fs.writeFileSync(source, '// changed\n' + text);
  assert.deepEqual((await query({ revision })).structuredContent, stale);
  const next = token((await query({ file: 'src/main.rt:2:5' })).structuredContent);
  assert.equal(typeof next, 'string');
  assert.notEqual(next, revision);
});

test('exported tools pin each saved check to its process and never apply a term', async t => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-check-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const source = 'pub main : main-needs\r\nmain = record { π = ?first; other = ?next; }\r\n';
  const cli = path.resolve(__dirname, '../cli.js');
  async function clientFor(name: string, checks: boolean) {
    const root = path.join(base, name);
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.mkdirSync(path.join(root, 'proofs'));
    fs.writeFileSync(path.join(root, 'src/main.rt'), 'fn main() {}\n');
    const proof = path.join(root, 'proofs/Lib.antt');
    fs.writeFileSync(proof, source);
    const output = spawnSync(process.execPath,
      [cli, 'mcp-config', '--crate', root, '--client', 'copilot', ...(checks ? ['--checks'] : [])],
      { encoding: 'utf8', cwd: base, timeout: 10000 });
    assert.equal(output.status, 0, output.stderr);
    const spec = JSON.parse(output.stdout).mcpServers.sidefang;
    const client = new Client({ name: 'sidefang-scope-test', version: '1' });
    await client.connect(new StdioClientTransport({ command: spec.command, args: spec.args, cwd: base }));
    t.after(() => client.close());
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(x => x.name), spec.tools);
    return { proof, call: (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args }) };
  }
  const { proof, call } = await clientFor('π app', true);
  async function inventory(args: Record<string, unknown> = {}) {
    const reply = await call('sidefang_inventory', args);
    assert.equal(reply.content[0].type, 'text');
    const page = JSON.parse(reply.content[0].text);
    assert.deepEqual(reply.structuredContent, page);
    assert.equal(page.result.status, 'inventory');
    return page;
  }
  assert.equal((await call('sidefang_inventory', { offset: 1 })).isError, true);
  const first = await inventory({ limit: 1 });
  assert.equal(first.result.checksEnabled, true);
  assert.equal(first.result.inputs, 'saved');
  assert.equal(first.result.localTools.scope, 'local-files');
  assert.equal(first.result.verified, undefined);
  assert.equal(typeof first.revision, 'string');
  const { revision } = first;
  const firstPage = first.result as { rows: { name: string; cursor: string }[]; nextOffset: number };
  const cursor = 'proofs/Lib.antt:2:' + (source.split('\n')[1].indexOf('?first') + 1);
  assert.equal(firstPage.rows.length, 1);
  assert.equal(firstPage.rows[0].cursor, cursor);
  assert.equal(firstPage.nextOffset, 1);
  const next = await inventory({ revision, offset: firstPage.nextOffset });
  assert.equal(next.revision, revision);
  assert.equal(next.result.rows[0].name, '?next');
  const other = await clientFor('second', true);
  const cross = await other.call('sidefang_verify', { revision });
  assert.match(JSON.stringify(cross.structuredContent), /"status":"stale"/);
  const preview = { file: cursor, term: 'foo\n  bar' };
  assert.equal((await call('sidefang_try', preview)).isError, true);
  assert.equal((await call('sidefang_verify')).isError, true);
  assert.equal((await call('sidefang_try', { ...preview, revision, apply: true })).isError, true);
  const missing = await call('sidefang_try', { ...preview, revision });
  assert.equal(missing.isError, true);
  assert.match(JSON.stringify(missing.structuredContent), /"status":"unavailable"/);
  assert.equal(fs.readFileSync(proof, 'utf8'), source);
  fs.appendFileSync(proof, '\n');
  for (const [name, args] of [
    ['sidefang_verify', { revision }], ['sidefang_try', { ...preview, revision }],
  ] as const) {
    const stale = await call(name, args);
    assert.equal(stale.isError, true);
    assert.deepEqual(stale.structuredContent, { result: { schema: 'sidefang.cli.v1', status: 'stale', proofState: 'invalidated' } });
  }
  const current = await inventory();
  assert.notEqual(current.revision, revision);
  const disabled = await clientFor('read-only', false);
  await assert.rejects(disabled.call('sidefang_verify', { revision }), /Tool sidefang_verify not found/);
  assert.equal(fs.readFileSync(proof, 'utf8'), source + '\n');
});

test('a read-only MCP query can request unchecked suggestions at a pinned hole', async t => {
  const queries = new SavedQueries(process.cwd());
  const mcp = server(queries, false);
  const [local, remote] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'suggest-test', version: '1' });
  await mcp.connect(remote);
  await client.connect(local);
  t.after(() => client.close());
  const input = { command: 'suggest', file: 'proofs/Lib.antt:1:2', revision: '123e4567-e89b-42d3-a456-426614174000' };
  const query = t.mock.method(queries, 'query', async () =>
    result(0, 'suggestions', { helpers: [], evidence: 'source', scope: 'hole' }));
  const reply = await client.callTool({ name: 'sidefang_query', arguments: input });
  assert.deepEqual(query.mock.calls[0].arguments[0], input);
  assert.deepEqual(reply.structuredContent, { result: result(0, 'suggestions',
    { helpers: [], evidence: 'source', scope: 'hole' }).body });
});
