import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const entry = path.resolve(__dirname, '../../bin/sidefang-mcp');
const file = 'src/main.rt:1:5';

test('stdio needs an explicitly pinned absolute crate', () => {
  const run = spawnSync(process.execPath, [entry, '--crate', '.'], { encoding: 'utf8' });
  assert.equal(run.status, 2, run.stderr);
  assert.equal(run.stdout, '');
  assert.match(run.stderr, /Usage/);
});

test('stdio exposes one read-only tool and rejects stale, cross-process and out-of-crate queries', async t => {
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
    assert.deepEqual(tools.map(tool => tool.name), ['sidefang_query']);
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
