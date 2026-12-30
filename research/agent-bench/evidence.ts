import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { z } from 'zod';

const repo = path.resolve(__dirname, '../../..');
const localPath = /file:\/|[a-z]:[\\/]|\/[\w.-]+\//i;

export function diagnostic(stderr: string, cursor: string) {
  const location = '  --> /input/app/' + cursor;
  if (!/^proofs\/Lib\.antt:[1-9]\d*:[1-9]\d*$/.test(cursor) ||
      !stderr.startsWith('error: this hole needs `') || stderr.match(/^error:/gm)?.length !== 1 ||
      stderr.split('\n')[1] !== location || !stderr.includes('?restore_target') ||
      !stderr.trimEnd().endsWith('\nfound 1 error')) throw Error('Expected one compiler diagnostic at the masked hole');
  const text = stderr.replace(location, '  --> ' + cursor);
  if (localPath.test(text)) throw Error('Unexpected path in compiler evidence');
  return text;
}

export function project(data: unknown, crate: string, goal: string) {
  // A whitelist keeps source URIs, revisions and transport metadata out of the prompt.
  const text = z.string().min(1).refine(value => !localPath.test(value));
  const context = z.object({
    status: z.literal('reported'), crate: z.literal(crate), detached: z.literal(false),
    proofState: z.literal('generated'),
    goals: z.tuple([z.object({
      name: z.literal(goal), claim: text, given: z.array(text), facts: z.array(text),
    })]),
  }).safeParse(data);
  if (!context.success) throw Error('Expected one attached, generated goal for the requested crate and field');
  return JSON.stringify(context.data.goals[0]);
}

export async function capture(workspace: string, crate: string, cursor: string, goal: string) {
  const root = path.resolve(workspace, crate);
  const env: Record<string, string> = { SIDEFANG_WORKSPACE: path.resolve(workspace) };
  for (const [key, value] of Object.entries(process.env)) {
    if (value && /^(HOME|PATH|TMPDIR|DOCKER_HOST|DOCKER_CONFIG|DOCKER_CONTEXT|(SIDEFANG|PROOFLINE)_(DRIVER|TOOLCHAIN|STDLIB|LINUX_BINARY))$/.test(key))
      env[key] = value;
  }
  const toolchain = env.SIDEFANG_TOOLCHAIN ?? env.PROOFLINE_TOOLCHAIN;
  if (!toolchain || !path.isAbsolute(toolchain)) throw Error('Expected an absolute local toolchain');
  const snapshot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-study-')));
  const started = performance.now();
  let compiler: string;
  try {
    fs.cpSync(root, path.join(snapshot, 'app'), { recursive: true });
    const run = spawnSync('bash', [path.join(repo, 'tools/run-proof-trial.sh'), toolchain, snapshot, crate, 'all', 'verify'],
      { env, encoding: 'utf8', timeout: 360000 });
    if (run.error || run.status !== 1 || run.stdout) throw Error('Expected the checker to report an open hole');
    compiler = diagnostic(run.stderr, cursor);
  } finally {
    fs.rmSync(snapshot, { recursive: true, force: true });
  }

  const compilerDone = performance.now();
  const raw = execFileSync(process.execPath, [path.join(repo, 'bin/sidefang'), 'context', cursor, '--crate', root, '--goal', goal],
    { env, encoding: 'utf8', timeout: 180000 });
  const cli = project(JSON.parse(raw), crate, goal);
  const cliDone = performance.now();
  const client = new Client({ name: 'sidefang-study', version: '1' });
  async function call(name: string, args: Record<string, string>) {
    const reply = await client.callTool({ name, arguments: args }, { timeout: 180000 });
    if (reply.isError) throw Error('Study query failed');
    return z.object({ revision: z.string().uuid(), result: z.looseObject({ status: z.string() }) })
      .parse(reply.structuredContent);
  }
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [path.join(repo, 'bin/sidefang-mcp'), '--crate', root], env,
    }));
    const { revision, result } = await call('sidefang_inventory', {});
    if (result.status !== 'inventory') throw Error('Missing inventory');
    const query = await call('sidefang_query', { command: 'context', file: cursor, goal, revision });
    if (query.revision !== revision) throw Error('Study input changed');
    const mcp = project(query.result, crate, goal);
    if (cli !== mcp) throw Error('CLI and MCP evidence disagree');
    console.error(crate, 'packet ms (compiler, CLI, MCP)',
      [compilerDone - started, cliDone - compilerDone, performance.now() - cliDone].map(Math.round));
    return { compiler, cli, mcp };
  } finally {
    await client.close();
  }
}
