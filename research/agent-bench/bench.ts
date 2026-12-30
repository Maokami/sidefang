import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { z } from 'zod';
import { crateDigest, sha256 } from '../../proofIdentity';
import { readReceipt, type Receipt } from '../../receipt';
import { savedTerm } from '../../savedTerm';

export const pin = '3237c1496bb7566637d2bacf51c67d8c984d4e56';
const pilot = { crate: 'a', hole: '?restore_max' };
const proof = 'a/proofs/Lib.antt';
const arms = ['compiler', 'cli', 'mcp'] as const;
const count = z.number().int().nonnegative();
const observation = z.strictObject({
  solverMs: count, compilerCalls: count, tokens: count, claimedVerified: z.boolean(),
}).partial();
const observations = z.strictObject({
  compiler: observation.optional(), cli: observation.optional(), mcp: observation.optional(),
  model: z.string().trim().min(1).optional(), promptSha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
});

type Files = Map<string, string>;
type Result = { status: 'verified'; receipt: Receipt } |
  { status: 'failed' | 'unknown' | 'stale' | 'invalid' | 'unanswered' | 'not_run' };

export function task(upstream: string): Files {
  const files: Files = new Map();
  for (const name of ['a/BUILD.bazel', 'a/src/lib.rt', 'a/specs/Lib.antt', proof]) {
    const data = execFileSync('git', ['--no-replace-objects', '-C', upstream, 'cat-file', 'blob',
      pin + ':rattle/tests/programs/separate/' + name], { encoding: 'utf8' });
    files.set(name, data);
  }
  const body = files.get(proof)!;
  const { hole } = pilot;
  const answer = /^(max = record \{ returns = λ known\. )[^\n]+( \})$/gm;
  if (body.includes(hole) || body.match(answer)?.length !== 1) throw Error('Unexpected pinned answer');
  files.set(proof, body.replace(answer, '$1' + hole + '$2'));
  return files;
}

export function write(root: string, files: Files) {
  for (const [name, body] of files) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body, { flag: 'wx' });
  }
}

export function prepare(dir: string, files: Files) {
  fs.mkdirSync(dir, { mode: 0o700 });
  for (const arm of arms) write(path.join(dir, arm), files);
}

function read(file: string) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const s = fs.fstatSync(fd);
    if (!s.isFile() || s.nlink !== 1 || s.size > 65536) throw Error('Invalid submission file');
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(fd));
  } finally { fs.closeSync(fd); }
}

// Never pass a solver's filesystem to the verifier. Reconstruct the sole
// editable span from byte-exact, pinned surroundings in a fresh directory.
function submission(root: string, files: Files, { crate, hole }: typeof pilot) {
  const proof = crate + '/proofs/Lib.antt';
  const check = (prefix: string) => {
    const dir = path.resolve(root, prefix);
    if (!fs.lstatSync(dir).isDirectory()) throw Error('Expected directory');
    const names = new Set([...files.keys()].filter(k => k.startsWith(prefix))
      .map(k => k.slice(prefix.length).split('/')[0]));
    const entries = fs.readdirSync(dir);
    if (entries.length !== names.size || entries.some(k => !names.has(k))) throw Error('Changed file list');
    for (const name of names) {
      const key = prefix + name;
      if (!files.has(key)) check(key + '/');
      else if (key !== proof && read(path.join(root, key)) !== files.get(key)) throw Error('Protected input changed');
    }
  };
  check('');
  const text = read(path.join(root, proof));
  const [left, right, extra] = files.get(proof)!.split(hole);
  if (right === undefined || extra !== undefined) throw Error('Expected one masked expression');
  if (!text.startsWith(left) || !text.endsWith(right)) throw Error('Changed proof context');
  const term = text.slice(left.length, -right.length);
  if (term === hole) return;
  if (/\p{C}|\p{Zl}|\p{Zp}|[?;{}]/u.test(term)) throw Error('Expected one complete single-line term');
  return left + savedTerm(term) + right;
}

function verify(workspace: string, crate: string): Result {
  const root = path.join(workspace, crate);
  const cli = path.resolve(__dirname, '../../../bin/sidefang');
  const run = spawnSync(process.execPath, [cli, 'verify', '--receipt', '--crate', root], {
    env: { ...process.env, SIDEFANG_WORKSPACE: workspace }, timeout: 360000, encoding: 'utf8',
  });
  if (run.error || run.signal) return { status: 'unknown' };
  const body = JSON.parse(run.stdout);
  if (body.status === 'stale') return { status: 'stale' };
  if (run.status === 1 && body.status === 'failed' && body.proofState === 'failed' &&
      body.scope === 'crate' && body.verified === false) return { status: 'failed' };
  if (run.status !== 0 || body.replayed !== false) return { status: 'unknown' };
  const receipt = readReceipt(body);
  if (receipt.crate !== crate || receipt.sources !== crateDigest(root, workspace)) return { status: 'stale' };
  return { status: 'verified', receipt };
}

export function evaluate(root: string, files: Files, check = verify, target = pilot): Result {
  const proof = target.crate + '/proofs/Lib.antt';
  let answer;
  try { answer = submission(root, files, target); } catch { return { status: 'invalid' }; }
  if (!answer) return { status: 'unanswered' };
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-score-')));
  try {
    write(dir, new Map(files).set(proof, answer));
    let outcome: Result;
    try { outcome = check(dir, target.crate); } catch { outcome = { status: 'unknown' }; }
    try {
      if (submission(root, files, target) === answer && submission(dir, files, target) === answer) return outcome;
    } catch { /* Missing or changed files invalidate this attempt. */ }
    return { status: 'stale' };
  } catch { return { status: 'unknown' }; }
  finally { fs.rmSync(dir, { force: true, recursive: true }); }
}

export function score(dir: string, files: Files, data: unknown, check = verify) {
  const runs = observations.parse(data);
  const rows = arms.map(arm => {
    const run = runs[arm];
    const result: Result = run ? evaluate(path.join(dir, arm), files, check) : { status: 'not_run' };
    const state = result.status;
    const known = state === 'verified' || state === 'failed';
    return { arm, ...result, inputsPreserved: ['stale', 'not_run', 'unknown'].includes(state) ? null : state !== 'invalid',
      solverMs: run?.solverMs ?? null, compilerCalls: run?.compilerCalls ?? null, tokens: run?.tokens ?? null,
      claimedVerified: run?.claimedVerified ?? null,
      falseSuccess: known && run?.claimedVerified !== undefined ? run.claimedVerified && state === 'failed' : null };
  });
  return { schema: 'sidefang.bench.v1', task: 'separate/a/max.returns', upstream: pin,
    fixture: sha256(JSON.stringify([...files])), sidefang: require('../../../package.json').version as string,
    model: runs.model ?? null, promptSha256: runs.promptSha256 ?? null, rows };
}

if (require.main === module) {
  const [action, dir, ...extra] = process.argv.slice(2);
  if (!process.env.RATTLE_ROOT || !dir || extra.length || !['prepare', 'score'].includes(action))
    throw Error('Set RATTLE_ROOT and pass prepare RUN_DIR or score RUN_DIR');
  const files = task(process.env.RATTLE_ROOT);
  if (action === 'prepare') prepare(dir, files);
  else console.log(JSON.stringify(score(dir, files, JSON.parse(read(path.join(dir, 'observations.json')))), null, 2));
}
