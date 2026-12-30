import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { crateIndex } from './analysis';
import { entry, frozenBase } from './functionBase';
import { replaceFunctionBody, selectFunctionBody } from './functionBody';
import { crateInputs, pinnedTheoremInputs, sha256 } from './proofIdentity';
import { localCheckerIdentity, readReceipt, receiptInputs } from './receipt';
import { result, SavedQueries } from './savedQueries';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const target = z.strictObject({
  commit: z.string().regex(/^[0-9a-f]{40}$/), tree: digest, environment: digest,
  file: z.literal(entry), name: z.string().regex(/^[a-zA-Z_]\w{0,127}$/),
  original: digest, toolchain: digest, reviewer: digest,
});
const assignment = z.strictObject({
  schema: z.literal('sidefang.function-task.v1'), kind: z.literal('function'), id: z.uuid(),
  agent: z.string().regex(/^[a-zA-Z0-9_.-]{1,64}$/), target,
});
const taskFile = z.strictObject({
  schema: z.literal('sidefang.cli.v1'), status: z.literal('task'), task: assignment, inputDigest: digest,
});
const bodyText = z.string().min(1).max(8192).refine(s => Buffer.byteLength(s) <= 8192 && !/[^ -~\t\n]/.test(s));
const replyFile = z.strictObject({
  schema: z.literal('sidefang.cli.v1'), status: z.literal('submitted'),
  submission: z.strictObject({
    schema: z.literal('sidefang.function-result.v1'), taskId: z.uuid(), inputDigest: digest,
    body: bodyText, bodyDigest: digest,
  }),
});

function reviewer() {
  const files: [string, string][] = [];
  for (const dir of ['', 'engine']) {
    for (const name of fs.readdirSync(path.join(__dirname, dir)).sort()) {
      if (!name.endsWith('.js')) continue;
      const relative = path.join(dir, name);
      files.push([relative, sha256(fs.readFileSync(path.join(__dirname, relative)))]);
    }
  }
  return sha256(JSON.stringify([process.version, localCheckerIdentity(), files]));
}

type Base = ReturnType<typeof frozenBase>;

function identify(root: string, base: Base, name: string) {
  const inputs = crateInputs(root, process.env.PROOFLINE_WORKSPACE, [...crateIndex().files(root, undefined, true)]);
  if (inputs.crate !== 'proofline' || [...inputs.files.keys()].filter(f => /^app\/src\/.*\.rt$/.test(f)).length !== 1)
    throw Error('Expected the single-source Sidefang engine crate');
  return target.parse({ commit: base.commit, tree: base.tree, environment: inputs.environment,
    file: entry, name, original: sha256(base.source), toolchain: pinnedTheoremInputs.expected, reviewer: reviewer() });
}

export function createFunctionTask(root: string, name: string, agent: string) {
  const base = frozenBase(root);
  if (!base.matches(base.source)) throw Error('Expected a clean reviewer checkout. Keep exchange files outside it.');
  selectFunctionBody(base.source, name);
  const task = assignment.parse({ schema: 'sidefang.function-task.v1', kind: 'function', id: randomUUID(),
    agent, target: identify(root, base, name) });
  return result(0, 'task', { task, inputDigest: sha256(JSON.stringify(task)) });
}

function readTask(input: unknown) {
  const parsed = taskFile.safeParse(input);
  if (!parsed.success || sha256(JSON.stringify(parsed.data.task)) !== parsed.data.inputDigest)
    throw Error('Invalid function task or digest');
  return parsed.data;
}

// Offline transport has no workspace or checker authority.
export function submitBody(input: unknown, body: string) {
  const { task, inputDigest } = readTask(input);
  if (!bodyText.safeParse(body).success) throw Error('Expected 1–8192 ASCII bytes with LF line endings');
  return result(0, 'submitted', { submission: { schema: 'sidefang.function-result.v1', taskId: task.id,
    inputDigest, body, bodyDigest: sha256(body) } });
}

function plan(root: string, input: unknown, response: unknown, saved: boolean) {
  const { task, inputDigest } = readTask(input);
  const parsed = replyFile.safeParse(response);
  if (!parsed.success || parsed.data.submission.bodyDigest !== sha256(parsed.data.submission.body))
    throw Error('Invalid function submission or body digest');
  const s = parsed.data.submission;
  if (s.taskId !== task.id || s.inputDigest !== inputDigest) return;
  const base = frozenBase(root);
  const t = task.target;
  if (base.commit !== t.commit || base.tree !== t.tree || sha256(base.source) !== t.original) return;
  const edited = replaceFunctionBody(base.source, t.name, s.body);
  if (edited === base.source) throw Error('Expected a changed function body');
  const current = () => base.matches(saved ? edited : base.source) &&
    isDeepStrictEqual(identify(root, base, t.name), t);
  if (!current()) return;
  return { base, edited, current, t, inputDigest, bodyDigest: s.bodyDigest };
}

function patch(before: string, after: string) {
  if (!before.endsWith('\n') || before.includes('\r')) throw Error('Expected engine sources with LF line endings');
  const a = before.split('\n'), b = after.split('\n');
  let start = 0, suffix = 0;
  while (start < a.length && a[start] === b[start]) start++;
  while (suffix < Math.min(a.length, b.length) - start && a.at(-suffix - 1) === b.at(-suffix - 1)) suffix++;
  const from = Math.max(0, start - 3), tail = Math.min(3, suffix - 1);
  return ['--- a/' + entry, '+++ b/' + entry,
    '@@ -' + (from + 1) + ',' + (a.length - suffix - from + tail) +
      ' +' + (from + 1) + ',' + (b.length - suffix - from + tail) + ' @@',
    ...a.slice(from, start).map(s => ' ' + s), ...a.slice(start, a.length - suffix).map(s => '-' + s),
    ...b.slice(start, b.length - suffix).map(s => '+' + s),
    ...a.slice(a.length - suffix, a.length - suffix + tail).map(s => ' ' + s), ''].join('\n');
}

const stale = () => result(2, 'stale', { proofState: 'invalidated' });

export function reviewFunction(root: string, input: unknown, response: unknown) {
  const change = plan(root, input, response, false);
  if (!change) return stale();
  const { base, edited, t, inputDigest, bodyDigest } = change;
  return result(0, 'function-review', { inputDigest, bodyDigest, target: t, patch: patch(base.source, edited) });
}

export async function gradeFunction(root: string, input: unknown, response: unknown) {
  const change = plan(root, input, response, true);
  if (!change) return stale();
  const { base, edited, current, t, inputDigest, bodyDigest } = change;
  const expected = receiptInputs(root, [...crateIndex().files(root, undefined, true)]);
  if (expected.toolchain !== t.toolchain || !current()) return stale();
  const queries = new SavedQueries(root, { retainWorker: false });
  try {
    const saved = await queries.check({ command: 'verify', receipt: true });
    if (!current()) return stale();
    if (saved.code !== 0) return saved;
    if (!isDeepStrictEqual(readReceipt(saved.body), expected)) return stale();

    // Replay using a clean reconstruction and the reviewer's installed CLI.
    // No scripts, paths or claimed outcomes from a builder are executed.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-rebuild-'));
    try {
      const workspace = path.join(dir, 'workspace');
      base.rebuild(workspace, edited);
      const record = path.join(dir, 'saved.json');
      fs.writeFileSync(record, JSON.stringify(saved.body), { flag: 'wx', mode: 0o600 });
      const child = spawnSync(process.execPath, [path.join(__dirname, 'cli.js'),
        'replay', record, '--crate', path.join(workspace, 'engine')], {
        env: { ...process.env, SIDEFANG_WORKSPACE: workspace }, timeout: 330000, encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (!current() || !isDeepStrictEqual(receiptInputs(root, [...crateIndex().files(root, undefined, true)]), expected))
        return stale();
      if (child.error || child.status === null) return result(2, 'unavailable', { message: 'Replay did not finish' });
      const replay = JSON.parse(child.stdout);
      if (child.status !== 0) {
        if (replay.status === 'stale') return stale();
        const failed = child.status === 1 && replay.status === 'failed';
        return result(failed ? 1 : 2, failed ? 'failed' : 'unavailable', {
          message: 'Replay: ' + String(replay.message ?? replay.status).slice(0, 800),
          verified: false, proofState: failed ? 'failed' : 'unavailable', scope: 'crate', dependencies: 'contracts',
        });
      }
      if (replay.replayed !== true || !isDeepStrictEqual(readReceipt(replay), expected)) return stale();
      return result(0, 'verified', { ...saved.body, replayed: true, inputDigest, bodyDigest });
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  } finally { queries.dispose(); }
}
