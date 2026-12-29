import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

async function main() {
  const fixture = process.env.PROOFLINE_VEC;
  assert.ok(fixture, 'Set PROOFLINE_VEC to the pinned tests/programs/vec/app');
  const vec = path.dirname(path.resolve(fixture));
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-agent-')));
  const root = path.join(workspace, 'tests/programs/vec');
  const app = path.join(root, 'app');
  const proof = 'proofs/Nodes.antt';
  const file = path.join(app, proof);
  const client = new Client({ name: 'sidefang-agent-test', version: '1' });

  async function call(name: string, args: Record<string, string>, status: string) {
    const response = await client.callTool({ name, arguments: args }, { timeout: 480000 });
    assert.equal(response.content[0].type, 'text');
    const data = JSON.parse(response.content[0].text);
    assert.deepEqual(response.structuredContent, data);
    assert.equal(data.result.status, status, data.result.message);
    assert.equal(data.result.edit, undefined);
    console.log(name, status, data.result.scope ?? data.result.proofState);
    return data;
  }

  try {
    // The upstream vector library links outside the fixture. Materialize it in the copy.
    const linked = 'vec/src/lib.rt';
    fs.cpSync(vec, root, { recursive: true, filter: src => src !== path.join(vec, linked) });
    fs.copyFileSync(path.join(vec, linked), path.join(root, linked));
    const original = fs.readFileSync(file, 'utf8');
    const answer = original.match(/^ +overflow_add-total = λ known\. (.+);$/m);
    assert.ok(answer);
    const term = answer[1].replace(', ', ',\n      ');
    assert.ok(term.includes('\n'));
    const edited = original.replace(answer[0], answer[0].replace(answer[1], '?target'));
    fs.writeFileSync(file, edited);

    const env: Record<string, string> = { SIDEFANG_WORKSPACE: workspace };
    for (const [key, value] of Object.entries(process.env)) {
      if (value && /^(HOME|PATH|TMPDIR|DOCKER_HOST|DOCKER_CONFIG|DOCKER_CONTEXT|(SIDEFANG|PROOFLINE)_(DRIVER|TOOLCHAIN|STDLIB|LINUX_BINARY))$/.test(key))
        env[key] = value;
    }
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve(__dirname, '../../bin/sidefang-mcp'), '--crate', app, '--checks'],
      env,
    }));
    const { revision, result } = await call('sidefang_inventory', {}, 'inventory');
    assert.equal(typeof revision, 'string');
    assert.equal(result.verified, undefined);
    const row = result.rows.find((r: { name: string }) => r.name === '?target');
    assert.equal(row.file, proof);
    const { line, character } = row.range.start;
    const cursor = row.file + ':' + (line + 1) + ':' + (character + 1);
    assert.equal(row.cursor, cursor);
    for (const [candidate, status] of [['known.requires', 'rejected'], [term, 'passed']]) {
      const preview = await call('sidefang_try', { revision, file: cursor, term: candidate }, status);
      assert.equal(preview.revision, revision);
      assert.equal(preview.result.scope, 'temporary');
      assert.equal(preview.result.proofState, 'preview');
      assert.equal(preview.result.verified, undefined);
      assert.equal(fs.readFileSync(file, 'utf8'), edited);
    }

    const saved = edited.replace('?target', term);
    fs.writeFileSync(file, saved);
    const stale = await call('sidefang_verify', { revision }, 'stale');
    assert.equal(stale.result.proofState, 'invalidated');
    assert.equal(stale.result.verified, undefined);
    const current = await call('sidefang_inventory', {}, 'inventory');
    assert.equal(typeof current.revision, 'string');
    assert.notEqual(current.revision, revision);
    const checked = await call('sidefang_verify', { revision: current.revision }, 'verified');
    assert.equal(checked.revision, current.revision);
    assert.equal(checked.result.scope, 'crate');
    assert.equal(checked.result.proofState, 'crate');
    assert.equal(checked.result.verified, true);
    assert.equal(fs.readFileSync(file, 'utf8'), saved);
  } finally {
    try { await client.close(); }
    finally { fs.rmSync(workspace, { recursive: true, force: true }); }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
