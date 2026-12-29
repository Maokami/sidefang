#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { URI } from 'vscode-uri';
import { configureEnvironment, crateIndex, holeAt, substitute, validTerm, theoremVerdict } from './analysis';
import { Compiler } from './compiler';
import { evidence } from './engine/host';
import { parseFoundationObligations, parseFoundationProve, selectFoundationGoals } from './foundation';
import { ProofGoals } from './goals';
import type { Graph } from './navigation';
import { Workbench } from './workbench';

const usage = [
  'sidefang goals|context|locate FILE:LINE:COLUMN [--remaining] [--goal NAME]',
  'sidefang try FILE:LINE:COLUMN --term EXPRESSION',
  'sidefang verify | doctor',
  'sidefang prove-report RUN.jsonl',
  'sidefang origins DRAFT.json --source FILE --byte OFFSET --sha256 PRODUCER_DIGEST',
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
    ['doctor', []], ['verify', ['crate']], ['try', ['crate', 'term']],
    ['goals', ['crate', 'remaining', 'goal']], ['context', ['crate', 'remaining', 'goal']],
    ['locate', ['crate', 'remaining', 'goal']], ['prove-report', []], ['origins', ['crate', 'byte', 'source', 'sha256']],
  ]);
  if (!actions.has(command) || positionals.length !== (['doctor', 'verify'].includes(command) ? 1 : 2))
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

function result(code: number, status: string, data: object = {}) {
  return { code, body: { schema: 'sidefang.cli.v1', status, ...data } };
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
  const configured = checks.goalReader && checks.compiler && checks.theoremInputs && checks.dockerCli;
  return result(configured ? 0 : 2, configured ? 'configured' : 'incomplete', { checks, scope: 'local-files' });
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
  const pick = selectFoundationGoals(report, source, read(file, 512 * 1024), Number(byte), sha256);
  return result(pick.goals.length ? 0 : pick.status === 'none' ? 1 : 2, pick.status,
    { source: report.source, format: report.format, goals: pick.goals });
}

function cursor(root: string, graph: Graph, value: string) {
  const parts = /^(.+):([1-9]\d*):([1-9]\d*)$/.exec(value);
  if (!parts) throw Error('Expected FILE:LINE:COLUMN');
  const [, name, line, column] = parts;
  const absolute = path.resolve(root, name);
  const file = graph.files.find(f => f.doc.uri === URI.file(absolute).toString());
  if (!file || path.relative(root, absolute) !== name) throw Error('File outside the active crate snapshot');
  const position = { line: Number(line) - 1, character: Number(column) - 1 };
  const offset = file.doc.offsetAt(position);
  const actual = file.doc.positionAt(offset);
  const text = file.doc.getText();
  if (actual.line !== position.line || actual.character !== position.character ||
      /[\uDC00-\uDFFF]/.test(text[offset] ?? '') || text.slice(offset - 1, offset + 1) === '\r\n')
    throw Error('Invalid UTF-16 cursor');
  return { file, position, name };
}

async function run(input: ReturnType<typeof options>) {
  const { command, term, goal } = input;
  if (command === 'doctor') return doctor();
  if (command === 'origins' || command === 'prove-report') return imported(input);
  const root = fs.realpathSync(input.crate ?? '.');
  const index = crateIndex();
  const before = index.graph(root, undefined, true);
  const revision = index.revision();
  const live = () => index.graph(root, undefined, true) === before && index.revision() === revision;
  const scope = { revision, owner: 0 };
  const stale = () => result(2, 'stale', { proofState: 'invalidated' });
  const trials = new ProofGoals();
  const driver = command === 'try' || command === 'verify' ? undefined : process.env.PROOFLINE_DRIVER;
  const compiler = driver && path.isAbsolute(driver) ? new Compiler(driver) : undefined;
  try {
    if (command === 'verify') {
      const entries = ['src/main.rt', 'src/lib.rt'].filter(name =>
        before.files.some(f => f.doc.uri === URI.file(path.join(root, name)).toString()));
      if (entries.length !== 1) throw Error('Expected a unique src/main.rt or src/lib.rt');
      const checked = await trials.verify(root, before.files, entries[0]);
      if (!live()) return stale();
      const { proofState, verified } = theoremVerdict(index.revision(), revision, true,
        checked.detached === false, checked.passed);
      const failed = checked.rejected && checked.detached === false;
      return result(verified ? 0 : failed ? 1 : 2,
        verified ? 'verified' : failed ? 'failed' : checked.detached ? 'detached' : 'unavailable',
        { verified, proofState, message: checked.status, scope: 'crate', dependencies: 'contracts' });
    }

    const { name, file, position } = cursor(root, before, input.file);
    const remaining = command === 'try' || !!input.remaining;
    if (command === 'try' && file.rt) throw Error('Expected an AnTT proof hole');
    const bench = new Workbench(trials, compiler);
    const reply = await bench.query(root, before, file, position, remaining, undefined, live, revision);
    if (!live()) return stale();
    if (!('focus' in reply) || !reply.timeline)
      return result(2, 'unavailable', { message: reply.status });
    const diagnostics = reply.issues?.map(({ file, diagnostic }) => ({ file, diagnostic })) ?? [];
    if (command === 'try') {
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
    }

    const owner = { revision, owner: reply.ownerOrdinal };
    const proofState = evidence({ revision: index.revision(), owner: reply.ownerOrdinal }, owner,
      remaining ? 'remaining' : 'generated', reply.detached === false, reply.goals.length);
    const focus = reply.focus;
    const atCursor = reply.goals.filter(g => focus.includes(g.name) && g.observation);
    const selected = command === 'goals' ? reply.goals : atCursor;
    const goals = selected.filter(g => goal === undefined || g.name === goal);
    if (goal !== undefined && goals.length > 1) return result(2, 'ambiguous');
    const view = goals.map(({ name, line, claim, facts, given, hints, source, proof, step }) => ({
      name, line, claim, source, proof, step,
      ...(command === 'context' ? { facts, given, hints } : {}),
    }));
    const data = { owner: reply.owner, crate: reply.crate, detached: reply.detached, driver: reply.driver,
      proofState, focus, goals: view, diagnostics, message: reply.status };
    if (command === 'locate' && (!view.length || view.some(g => !g.proof || !g.source?.anchor)))
      return result(2, 'unresolved', data);
    if (!view.length && (diagnostics.length || (command === 'context' && reply.goals.length)))
      return result(2, 'unresolved', data);
    return result(view.length ? 0 : 1, view.length ? 'reported' : 'none', data);
  } finally {
    trials.stop();
    compiler?.stop();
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
