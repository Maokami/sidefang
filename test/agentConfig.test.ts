import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { agentConfig } from '../agentConfig';

function fixture(t: TestContext) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-host-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'π with spaces');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  const file = path.join(root, 'src/main.rt');
  fs.writeFileSync(file, 'fn main() {}\n');
  const alias = path.join(dir, 'alias');
  fs.symlinkSync(root, alias, 'dir');
  return { root, alias, file };
}

test('each host gets a literal crate path, no environment or approval settings, and explicit checks', t => {
  const { root, alias } = fixture(t);
  for (const checks of [false, true]) {
    const args = [path.resolve(__dirname, '../../bin/sidefang-mcp'), '--crate', root];
    const tools = ['sidefang_inventory', 'sidefang_query'];
    if (checks) {
      args.push('--checks');
      tools.push('sidefang_try', 'sidefang_verify');
    }
    const sidefang = { type: 'stdio', command: process.execPath, args };
    assert.deepEqual(agentConfig(alias, 'copilot', checks), { mcpServers: { sidefang: { ...sidefang, tools } } });
    assert.deepEqual(agentConfig(alias, 'claude', checks), { mcpServers: { sidefang } });
    assert.deepEqual(agentConfig(alias, 'vscode', checks), { servers: { sidefang } });
  }
});

test('a client must be known and the crate must stay pinned after host interpolation', t => {
  const { root, file } = fixture(t);
  const dynamic = path.join(root, '${SIDEFANG_WORKSPACE}');
  fs.mkdirSync(dynamic);
  assert.throws(() => agentConfig(root, 'other', false), /--client/);
  assert.throws(() => agentConfig(file, 'copilot', false), /directory/);
  assert.throws(() => agentConfig(dynamic, 'claude', false), /variable/);
});

test('the exported command starts a query session from a different working directory', async t => {
  const { alias } = fixture(t);
  const { command, args } = JSON.parse(JSON.stringify(agentConfig(alias, 'copilot', false))).mcpServers.sidefang;
  const client = new Client({ name: 'sidefang-host-test', version: '1' });
  await client.connect(new StdioClientTransport({ command, args, cwd: os.tmpdir() }));
  t.after(() => client.close());
  const { tools } = await client.listTools();
  assert.ok(tools.some(tool => tool.name === 'sidefang_query'));
  assert.ok(tools.every(tool => !['sidefang_try', 'sidefang_verify'].includes(tool.name)));
  const result = await client.callTool({
    name: 'sidefang_query', arguments: { command: 'context', file: 'src/main.rt:1:5' },
  });
  const data = result.structuredContent;
  assert.ok(data && typeof data === 'object' && 'revision' in data);
  assert.equal(typeof data.revision, 'string');
});
