#!/usr/bin/env node
import { dashboard } from './dashboard';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { URI } from 'vscode-uri';
import { configureEnvironment, crateIndex, holeAt, substitute, validTerm, theoremVerdict } from './analysis';
import { evidence } from './engine/host';
import { parseFoundationObligations, parseFoundationProve, selectFoundationGoals } from './foundation';
import { ProofGoals } from './goals';
import { SavedQueries, cursor, result } from './savedQueries';
import { checkReportCrate } from './workspace';
import { Workbench } from './workbench';

const usage = [
  'sidefang goals|context|locate FILE:LINE:COLUMN [--remaining] [--goal NAME]',
  'sidefang try FILE:LINE:COLUMN --term EXPRESSION',
  'sidefang dashboard | verify | doctor',
  'sidefang prove-report RUN.jsonl',
  'sidefang origins DRAFT.json --source FILE --byte OFFSET [--sha256 PRODUCER_DIGEST]',
  'Use --crate DIR for crate-relative paths. Input lines and UTF-16 columns start at 1.',
  'Output is JSON by default. A preview or imported result never verifies the working tree.',
].join('\n');

function options(args: string[]) {
  const { values, positionals, tokens } = parseArgs({ args, tokens: true, allowPositionals: true, options: {
    crate: { type: 'string' }, goal: { type: 'string' }, term: { type: 'string' },
    remaining: { type: 'boolean' }, json: { type: 'boolean' }, source: { type: 'string' },
    byte: { type: 'string' }, sha256: { type: 'string' },
  } });
  const [command, file] = positionals;
  const actions = new Map([
    ['doctor', []], ['dashboard', ['crate']], ['verify', ['crate']], ['try', ['crate', 'term']],
    ['goals', ['crate', 'remaining', 'goal']], ['context', ['crate', 'remaining', 'goal']],
    ['locate', ['crate', 'remaining', 'goal']], ['prove-report', []], ['origins', ['crate', 'byte', 'source', 'sha256']],
  ]);
  if (!actions.has(command) || positionals.length !== (['doctor', 'verify', 'dashboard'].includes(command) ? 1 : 2))
    throw Error(usage);
  const allowed = new Set([...actions.get(command)!, 'json']);
  for (const token of tokens) {
    if (token.kind === 'option' && (!allowed.delete(token.name) || token.value === ''))
      throw Error('Invalid or repeated option: --' + token.name);
  }
  if (command === 'try' && !validTerm(values.term ?? '')) throw Error('Expected --term with one expression');
  return { command, file, ...values };
}

function readable(file: string | undefined, execute = true) {
  if (!file || !path.isAbsolute(file)) return false;
  try {
    fs.accessSync(file, execute ? fs.constants.X_OK : fs.constants.R_OK);
    return fs.statSync(file).isFile();
  } catch { return false; }
}

function doctor() {
  const base = process.env.PROOFLINE_TOOLCHAIN ?? '';
  const checks = {
    goalReader: readable(path.join(base, 'goal-reader')),
    compiler: readable(path.join(base, 'bin/rattle')),
    theoremInputs: readable(path.join(base, 'toolchain/steps/theorem.args'), false),
    driver: readable(process.env.PROOFLINE_DRIVER),
    linuxBinary: readable(process.env.PROOFLINE_LINUX_BINARY),
    dockerCli: (process.env.PATH ?? '').split(path.delimiter).some(dir => readable(path.join(dir, 'docker'))),
  };
  function extension(dir: string | undefined, manifest: string) {
    if (!dir) return 'disabled';
    return readable(path.join(dir, 'profile', manifest), false) ? 'manifest-present' : 'incomplete';
  }
  const optional = {
    heldTrial: extension(process.env.SIDEFANG_WORKER_BUILD, 'worker.manifest'),
    application: extension(process.env.SIDEFANG_APPLICATION_BUILD, 'application.manifest'),
  };
  const configured = checks.goalReader && checks.compiler && checks.theoremInputs && checks.dockerCli;
  return result(configured ? 0 : 2, configured ? 'configured' : 'incomplete', { checks, optional, scope: 'local-files' });
}

function read(file: string, limit: number) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) throw Error('Expected a bounded regular file');
    const bytes = Buffer.alloc(stat.size + 1);
    let used = 0;
    while (used < bytes.length) {
      const n = fs.readSync(fd, bytes, used, bytes.length - used, null);
      if (!n) break;
      used += n;
    }
    if (used !== stat.size) throw Error('File changed during read');
    return bytes.subarray(0, used);
  } finally { fs.closeSync(fd); }
}

function imported(input: ReturnType<typeof options>) {
  const json = new TextDecoder('utf-8', { fatal: true }).decode(read(input.file, 16 * 1024 * 1024));
  if (input.command === 'prove-report') return result(0, 'imported', parseFoundationProve(json));
  const root = fs.realpathSync(input.crate ?? '.');
  const { source, byte, sha256 } = input;
  if (!source || !byte || !/^(0|[1-9]\d*)$/.test(byte)) throw Error('Expected --source and --byte');
  const file = path.resolve(root, source);
  if (!/^src\/.+\.rt$/.test(source) || path.relative(root, file) !== source || fs.realpathSync(file) !== file)
    throw Error('Expected a crate-relative source under src/');
  const report = parseFoundationObligations(json);
  checkReportCrate(root, report.crate);
  const pick = selectFoundationGoals(report, source, read(file, 512 * 1024), Number(byte), sha256);
  return result(pick.goals.length ? 0 : pick.status === 'none' ? 1 : 2, pick.status,
    { source: report.source, format: report.format, crate: report.crate, goals: pick.goals });
}

async function run(input: ReturnType<typeof options>) {
  const { command, term } = input;
  if (command === 'doctor') return doctor();
  if (command === 'origins' || command === 'prove-report') return imported(input);
  const root = fs.realpathSync(input.crate ?? '.');
  if (command === 'goals' || command === 'context' || command === 'locate') {
    const queries = new SavedQueries(root);
    try {
      return await queries.query({ command, file: input.file, remaining: input.remaining, goal: input.goal });
    } finally {
      queries.dispose();
    }
  }
  const index = crateIndex();
  const before = index.graph(root, undefined, true);
  if (command === 'dashboard') {
    const view = dashboard(root, before);
    if (index.graph(root, undefined, true) !== before) return result(2, 'stale', { proofState: 'invalidated' });
    return result(0, 'inventory', { scope: 'proof-source', ...view });
  }
  const revision = index.revision();
  const live = () => index.graph(root, undefined, true) === before && index.revision() === revision;
  const scope = { revision, owner: 0 };
  const stale = () => result(2, 'stale', { proofState: 'invalidated' });
  const trials = new ProofGoals();
  try {
    if (command === 'verify') {
      const entries = ['src/main.rt', 'src/lib.rt'].filter(name =>
        before.files.some(f => f.doc.uri === URI.file(path.join(root, name)).toString()));
      if (entries.length !== 1) throw Error('Expected a unique src/main.rt or src/lib.rt');
      const checked = await trials.verify(root, before.files, entries[0]);
      if (!live()) return stale();
      const { proofState, verified } = theoremVerdict(index.revision(), revision, true, checked);
      if (proofState === 'invalidated') return stale();
      return result(verified ? 0 : proofState === 'failed' ? 1 : 2, verified ? 'verified' : proofState,
        { verified, proofState, message: checked.status, scope: 'crate', dependencies: 'contracts' });
    }

    const { name, file, position } = cursor(root, before, input.file);
    if (file.rt) throw Error('Expected an AnTT proof hole');
    const bench = new Workbench(trials);
    const reply = await bench.query(root, before, file, position, true, undefined, live, revision);
    if (!live()) return stale();
    if (!('focus' in reply) || !reply.timeline)
      return result(2, 'unavailable', { message: reply.status });
    const diagnostics = reply.issues?.map(({ file, diagnostic }) => ({ file, diagnostic })) ?? [];
    const range = holeAt(file, position, diagnostics.filter(d => d.file === name).map(d => d.diagnostic));
    if (!range || reply.detached !== false)
      return result(2, 'unavailable', { message: 'Expected one reported hole in an attached crate', diagnostics });
    const text = substitute(file.doc, range, term!);
    const checked = await trials.verify(root, before.files, name, { file: name, text, range });
    if (!live()) return stale();
    const passed = checked.detached === false && checked.passed;
    const rejected = checked.detached === false && checked.evidence?.kind === 'atCandidate';
    const proofState = evidence({ revision: index.revision(), owner: 0 }, scope, 'preview',
      checked.detached === false, Number(passed));
    return result(passed ? 0 : rejected ? 1 : 2, passed ? 'passed' : rejected ? 'rejected' : 'inconclusive',
      { proofState, scope: 'temporary', range, message: checked.status, evidence: checked.evidence });
  } finally {
    trials.stop();
  }
}

export async function main(args = process.argv.slice(2)) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(usage);
    return;
  }
  try {
    configureEnvironment();
    const { body, code } = await run(options(args));
    process.exitCode = code;
    console.log(JSON.stringify(body));
  } catch (error) {
    process.exitCode = 2;
    console.log(JSON.stringify(result(2, 'error', { message: String(error).slice(0, 800) }).body));
  }
}

if (require.main === module) void main();
