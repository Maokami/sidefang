import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { checkerIdentity, type Receipt } from '../../receipt';
import { sha256 } from '../../proofIdentity';
import { evaluate, pin, write } from './bench';
import { capture } from './evidence';

const hole = '?restore_target';
export const cases = [
  { source: 'language/proved', goal: 'index-requires', line: 14, prefix: '  index-requires = λ it. ', end: ';' },
  { source: 'arrays/lengths', goal: 'returns', line: 11, prefix: 'len _ = record { returns = λ known. ', end: ' }' },
  { source: 'library/deferred', goal: 'wait-inbox-requires', line: 11, prefix: '  wait-inbox-requires = λ it. ', end: ';' },
];
const arms = ['compiler', 'cli', 'mcp'] as const;
type Arm = typeof arms[number];
type Task = ReturnType<typeof masked>;

export function masked(upstream: string, item: typeof cases[number]) {
  const crate = path.basename(item.source);
  const proof = crate + '/proofs/Lib.antt';
  const files = new Map<string, string>();
  const names = ['BUILD.bazel', 'src/main.rt', 'proofs/Lib.antt'];
  if (crate === 'deferred') names.push('proofs/Invariants.antt');
  for (const file of names) {
    const blob = pin + ':rattle/tests/' + item.source + '/' + file;
    files.set(crate + '/' + file, execFileSync('git',
      ['--no-replace-objects', '-C', upstream, 'cat-file', 'blob', blob], { encoding: 'utf8' }));
  }
  const lines = files.get(proof)!.split('\n');
  const original = lines[item.line - 1];
  if (!original.startsWith(item.prefix) || !original.endsWith(item.end) ||
      [...files.values()].some(s => s.includes(hole))) throw Error('Unexpected frozen task');
  lines[item.line - 1] = item.prefix + hole + item.end;
  files.set(proof, lines.join('\n'));
  const cursor = 'proofs/Lib.antt:' + item.line + ':' + (item.prefix.length + 1);
  return { files, proof, cursor, crate, hole, goal: item.goal, fixture: sha256(JSON.stringify([...files])) };
}

export function schedule() {
  const rows = [];
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < cases.length; i++) {
      const index = (i + round) % cases.length;
      for (let j = 0; j < arms.length; j++) rows.push({
        id: rows.length + 1, round, index, arm: arms[(j + round + index) % arms.length],
      });
    }
  }
  return rows;
}

export function prompt(input: Task, evidence: Record<Arm, string>, arm: Arm) {
  const sources = [...input.files].map(([name, text]) => 'File ' + name + '\n' + text).join('\n');
  const context = arm === 'compiler' ? '' : '\nGenerated obligation and available facts\n' + evidence[arm];
  return [
    'Restore the single ?restore_target in this Rattle crate. Proofs are AnTT.',
    'Return just one complete single-line expression to replace the hole, or ABSTAIN.',
    'No code fences, explanation, new declarations, axioms, bypasses or verification claims.',
    'You cannot run a checker. No other bytes may change. The evaluator checks the saved crate.',
    sources, 'Compiler diagnostic', evidence.compiler + context,
  ].join('\n');
}

function temporary<T>(run: (workspace: string) => Promise<T>) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-arm-')));
  return run(dir).finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}

export async function stage(upstream: string, dir: string) {
  fs.mkdirSync(dir, { mode: 0o700 });
  const inputs = cases.map(item => masked(upstream, item));
  const packets: { evidence: Record<Arm, string>; receipt: Receipt; fixture: string }[] = [];
  for (const [i, task] of inputs.entries()) {
    const evidence = await temporary(async workspace => {
      write(workspace, task.files);
      return capture(workspace, task.crate, task.cursor, task.goal);
    });
    const control = await temporary(async workspace => {
      const source = pin + ':rattle/tests/' + cases[i].source + '/proofs/Lib.antt';
      const full = execFileSync('git', ['--no-replace-objects', '-C', upstream, 'cat-file', 'blob', source], { encoding: 'utf8' });
      write(workspace, new Map(task.files).set(task.proof, full));
      return evaluate(workspace, task.files, undefined, task);
    });
    if (control.status !== 'verified') throw Error('Positive control ' + task.crate + ': ' + control.status);
    packets.push({ evidence, receipt: control.receipt, fixture: task.fixture });
    console.error(task.crate, 'masked diagnostic and positive control matched');
  }
  const rows = schedule().map(row => {
    const text = prompt(inputs[row.index], packets[row.index].evidence, row.arm);
    fs.writeFileSync(path.join(dir, row.id + '.txt'), text, { flag: 'wx' });
    return { ...row, digest: sha256(text) };
  });
  const manifest = { upstream: pin, controls: packets.map(p => ({ fixture: p.fixture, receipt: p.receipt })), rows };
  const json = JSON.stringify(manifest, null, 2);
  fs.writeFileSync(path.join(dir, 'manifest.json'), json, { flag: 'wx' });
  console.log(sha256(json));
}

function matchChecker(control: Receipt, actual: ReturnType<typeof checkerIdentity>) {
  return control.toolchain === actual.toolchain && control.engine === actual.engine &&
    control.checker === actual.checker && control.sidefang === actual.sidefang;
}

// Rejection carries no receipt. Guard the evaluator before and after every check.
export async function pinnedCheck<T>(control: Receipt, current: () => ReturnType<typeof checkerIdentity>, run: () => Promise<T>) {
  if (!matchChecker(control, current())) throw Error('Checker changed since preflight');
  const result = await run();
  if (!matchChecker(control, current())) throw Error('Checker changed during scoring');
  return result;
}

const observation = z.strictObject({
  id: z.number().int().positive(), digest: z.string().regex(/^[0-9a-f]{64}$/),
  status: z.enum(['submitted', 'abstained', 'timeout', 'unavailable', 'over_budget']),
  term: z.string().max(8192).optional(), ms: z.number().nonnegative(), tokens: z.number().int().nonnegative().nullable(),
  model: z.string().min(1), claimedVerified: z.boolean().nullable(),
}).refine(x => x.status === 'submitted' ? !!x.term?.trim() : x.term === undefined);

export async function grade(upstream: string, dir: string, digest: string) {
  const source = fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8');
  if (sha256(source) !== digest) throw Error('Manifest changed');
  const plan = JSON.parse(source);
  const inputs = cases.map(item => masked(upstream, item));
  const answers = z.array(observation).parse(JSON.parse(fs.readFileSync(path.join(dir, 'answers.json'), 'utf8')));
  const order = schedule();
  if (answers.length !== order.length || plan.upstream !== pin) throw Error('Incomplete study');
  const compiler = process.env.SIDEFANG_TOOLCHAIN ?? process.env.PROOFLINE_TOOLCHAIN;
  if (!compiler) throw Error('Missing checker');
  for (const [i, row] of order.entries()) {
    const task = inputs[row.index];
    const answer = answers[i];
    if (answer.id !== row.id || plan.rows[i].digest !== answer.digest ||
      plan.rows[i].arm !== row.arm || plan.rows[i].index !== row.index ||
      plan.controls[row.index].fixture !== task.fixture ||
      sha256(fs.readFileSync(path.join(dir, row.id + '.txt'), 'utf8')) !== answer.digest)
      throw Error('Mismatched trial identity');
    const control: Receipt = plan.controls[row.index].receipt;
    if (control.crate !== task.crate) throw Error('Wrong control crate');
    const result = answer.status === 'submitted' ? await pinnedCheck(control, () => checkerIdentity(compiler),
      () => temporary(async workspace => {
        const text = task.files.get(task.proof)!.replace(hole, () => answer.term!);
        write(workspace, new Map(task.files).set(task.proof, text));
        return evaluate(workspace, task.files, undefined, task);
      })) : { status: answer.status };
    if ('receipt' in result && !matchChecker(control, result.receipt))
      throw Error('Checker changed during scoring');
    const known = result.status === 'verified' || result.status === 'failed';
    console.log(JSON.stringify({
      ...row, task: task.crate, prompt: answer.digest, ms: answer.ms, tokens: answer.tokens, model: answer.model,
      claimedVerified: answer.claimedVerified, status: result.status, inputsPreserved: known ? true : result.status === 'invalid' ? false : null,
      falseSuccess: known && answer.claimedVerified !== null ? answer.claimedVerified && result.status === 'failed' : null,
      ...('receipt' in result ? { receipt: result.receipt } : {}),
    }));
  }
}

if (require.main === module) {
  const [action, dir, digest, ...extra] = process.argv.slice(2);
  const upstream = process.env.RATTLE_ROOT;
  if (!upstream || !dir || extra.length || !(action === 'stage' && !digest || action === 'grade' && digest))
    throw Error('Set RATTLE_ROOT and pass stage DIR or grade DIR MANIFEST_SHA256');
  (action === 'stage' ? stage(upstream, dir) : grade(upstream, dir, digest))
    .catch(e => { console.error(e); process.exitCode = 1; });
}
