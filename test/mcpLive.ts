import assert from 'node:assert/strict';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

async function main() {
  const client = new Client({ name: 'sidefang-integration', version: '1' });
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value && /^(HOME|PATH|TMPDIR|DOCKER_HOST|DOCKER_CONFIG|DOCKER_CONTEXT|(SIDEFANG|PROOFLINE)_(DRIVER|TOOLCHAIN|STDLIB|WORKSPACE|LINUX_BINARY))$/.test(key))
      env[key] = value;
  }
  const start = performance.now();
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [path.resolve(__dirname, '../../bin/sidefang-mcp'), '--crate', process.env.PROOFLINE_VEC!],
    env,
  }));
  console.log('connect', Math.round(performance.now() - start), 'ms');
  try {
    let revision: string | undefined;
    const sequence = [
      ['context', 19, ['overflow_add-total']],
      ['locate', 36, ['at-requires']],
      ['context', 46, ['sum-requires', 'sum-smaller']],
    ] as const;
    for (const [command, column, focus] of sequence) {
      const started = performance.now();
      const response = await client.callTool({
        name: 'sidefang_query', arguments: { command, file: 'src/main.rt:47:' + column, revision },
      }, { timeout: 180000 });
      console.log(command, column, (performance.now() - started).toFixed(2), 'ms');
      assert.equal(response.content[0].type, 'text');
      const data = JSON.parse(response.content[0].text);
      assert.deepEqual(response.structuredContent, data);
      assert.equal(data.result.status, 'reported', data.result.message);
      assert.ok(!response.isError);
      assert.equal(typeof data.revision, 'string');
      if (revision) {
        assert.equal(data.revision, revision);
        assert.equal(data.result.driver, 'reused');
      }
      revision = data.revision;
      assert.equal(data.result.proofState, 'generated');
      assert.equal(data.result.verified, undefined);
      assert.deepEqual(data.result.focus, focus);
      assert.equal(data.result.goals.length, focus.length);
      for (const goal of data.result.goals) {
        assert.ok(goal.source.anchor && goal.proof && goal.step);
        if (command === 'context') assert.ok(goal.facts.length > 0 && goal.given);
      }
      if (column === 19) assert.equal(data.result.goals[0].proof.range.start.line, 69);
    }
  } finally {
    await client.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
