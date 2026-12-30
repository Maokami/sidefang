#!/usr/bin/env node
import { agentConfig } from './agentConfig';
import { createTask, extractProposals, submitTask } from './agentTask';
import { createBodyTask, gradeBody, reviewBody, submitBody } from './engineTask';
import { repairContract } from './contractRepair';
import { reviewProofs } from './proofReview';
import { compareCandidates } from './proofCandidates';
import { readReceipt } from './receipt';
import { preflight } from './preflight';
import { localTools } from './localTools';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { configureEnvironment, validTerm } from './analysis';
import { parseFoundationObligations, parseFoundationProve, selectFoundationGoals } from './foundation';
import { SavedQueries, result } from './savedQueries';
import { checkReportCrate } from './workspace';

const usage = [
  'sidefang goals|context|locate FILE:LINE:COLUMN [--remaining] [--goal NAME]',
  'sidefang suggest FILE:LINE:COLUMN --crate DIR',
  'sidefang try FILE:LINE:COLUMN (--term EXPRESSION | --term-file FILE)',
  'sidefang candidates FILE:LINE:COLUMN --from PROPOSALS.json [--jobs 1|2]',
  'sidefang task FILE:LINE:COLUMN --crate DIR --agent ID [--attempts N] [--jobs 1|2] [--timeout-ms N]',
  'sidefang task NAME --kind function --crate engine --agent ID',
  'sidefang task MODULE.antt:NAME --kind declaration --crate engine --agent ID',
  'sidefang submit ENGINE_TASK.json --from BODY',
  'sidefang grade ENGINE_TASK.json --from RESULT.json --crate engine',
  'sidefang submit TASK.json --crate DIR --from PROPOSALS.json [--checks]',
  'sidefang proposals TASK.json --crate DIR --from RESULT.json [--raw]',
  'sidefang review --base BASE --crate HEAD [--verify]',
  'sidefang repair --base BASE --crate HEAD',
  'sidefang dashboard | doctor [--crate DIR]',
  'sidefang verify [--receipt] | replay RESULT.json',
  'sidefang mcp-config --crate DIR --client copilot|claude|vscode [--checks]',
  'sidefang prove-report RUN.jsonl',
  'sidefang origins DRAFT.json --source FILE --byte OFFSET [--sha256 PRODUCER_DIGEST]',
  'Use --crate DIR for crate-relative paths. Input lines and UTF-16 columns start at 1.',
  'Output is JSON by default. A preview or imported result never verifies the working tree.',
].join('\n');

function options(args: string[]) {
  const { values, positionals, tokens } = parseArgs({ args, tokens: true, allowPositionals: true, options: {
    crate: { type: 'string' }, goal: { type: 'string' }, term: { type: 'string' }, 'term-file': { type: 'string' },
    kind: { type: 'string' }, base: { type: 'string' }, verify: { type: 'boolean' },
    from: { type: 'string' }, jobs: { type: 'string' },
    raw: { type: 'boolean' }, agent: { type: 'string' }, attempts: { type: 'string' }, 'timeout-ms': { type: 'string' },
    receipt: { type: 'boolean' }, client: { type: 'string' }, checks: { type: 'boolean' },
    remaining: { type: 'boolean' }, json: { type: 'boolean' }, source: { type: 'string' },
    byte: { type: 'string' }, sha256: { type: 'string' },
  } });
  const [command, file] = positionals;
  const actions = new Map([
    ['mcp-config', ['crate', 'client', 'checks']],
    ['repair', ['base', 'crate']],
    ['review', ['base', 'crate', 'verify']],
    ['candidates', ['crate', 'from', 'jobs']],
    ['grade', ['crate', 'from']], ['task', ['crate', 'kind', 'agent', 'attempts', 'jobs', 'timeout-ms']],
    ['submit', ['crate', 'from', 'checks']], ['proposals', ['crate', 'from', 'raw']],
    ['doctor', ['crate']], ['dashboard', ['crate']], ['verify', ['crate', 'receipt']], ['replay', ['crate']], ['try', ['crate', 'term', 'term-file']],
    ['goals', ['crate', 'remaining', 'goal']], ['context', ['crate', 'remaining', 'goal']],
    ['suggest', ['crate']], ['locate', ['crate', 'remaining', 'goal']], ['prove-report', []], ['origins', ['crate', 'byte', 'source', 'sha256']],
  ]);
  if (!actions.has(command) || positionals.length !== (['doctor', 'verify', 'review', 'repair', 'dashboard', 'mcp-config'].includes(command) ? 1 : 2))
    throw Error(usage);
  const allowed = new Set([...actions.get(command)!, 'json']);
  for (const token of tokens) {
    if (token.kind === 'option' && (!allowed.delete(token.name) || token.value === ''))
      throw Error('Invalid or repeated option: --' + token.name);
  }
  if (command === 'try') {
    if ((values.term === undefined) === (values['term-file'] === undefined))
      throw Error('Expected exactly one of --term or --term-file');
    if (values.term !== undefined && !validTerm(values.term)) throw Error('Expected --term with one expression');
  }
  return { command, file, ...values };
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

function readJson(file: string, limit: number) {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(read(file, limit)));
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
  if (command === 'doctor') {
    if (input.crate) {
      const report = preflight(input.crate);
      return report.blockers.length ? result(2, 'incomplete', report) : result(0, 'configured', report);
    }
    const { configured, ...files } = localTools();
    return result(configured ? 0 : 2, configured ? 'configured' : 'incomplete', files);
  }
  if (command === 'origins' || command === 'prove-report') return imported(input);
  const root = fs.realpathSync(input.crate ?? '.');
  if (command === 'review' || command === 'repair') {
    if (!input.base || !input.crate) throw Error('Expected --base and --crate');
    if (command === 'repair') return repairContract(input.base, root);
    const review = await reviewProofs(input.base, root, input.verify);
    return result(review.status === 'stale' ? 2 : 0, review.status, review);
  }
  if (command === 'task') {
    if (!input.crate || !input.agent || [input.attempts, input.jobs, input['timeout-ms']].some(
      n => n !== undefined && !/^[1-9]\d*$/.test(n))) throw Error(usage);
    if (input.kind !== undefined) {
      if ((input.kind !== 'function' && input.kind !== 'declaration') || input.attempts || input.jobs || input['timeout-ms']) throw Error(usage);
      return createBodyTask(root, input.kind, input.file, input.agent);
    }
    return createTask(root, input.file, input.agent, {
      attempts: Number(input.attempts ?? 2), jobs: Number(input.jobs ?? 1), timeoutMs: Number(input['timeout-ms'] ?? 180_000),
    });
  }
  if (command === 'submit' || command === 'proposals' || command === 'grade') {
    if (!input.from) throw Error(usage);
    const task = readJson(input.file, 64 * 1024);
    if (task?.task?.kind === 'function' || task?.task?.kind === 'declaration') {
      if (command === 'submit') {
        if (input.crate || input.checks) throw Error(usage);
        return submitBody(task, new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(read(input.from, task.task.kind === 'declaration' ? 8193 : 8192)));
      }
      if (!input.crate) throw Error(usage);
      const reply = readJson(input.from, 64 * 1024);
      return command === 'grade' ? gradeBody(root, task, reply) : reviewBody(root, task, reply);
    }
    if (!input.crate || command === 'grade') throw Error(usage);
    if (command === 'proposals') return extractProposals(root, task, readJson(input.from, 512 * 1024));
    const stop = new AbortController();
    const abort = () => stop.abort();
    process.on('SIGINT', abort);
    process.on('SIGTERM', abort);
    try {
      return await submitTask(root, task, readJson(input.from, 256 * 1024), input.checks, stop.signal);
    } finally {
      process.off('SIGINT', abort);
      process.off('SIGTERM', abort);
    }
  }
  if (command === 'candidates') {
    if (!input.from || !['1', '2'].includes(input.jobs ?? '1')) throw Error(usage);
    return compareCandidates(root, input.file, readJson(input.from, 256 * 1024), Number(input.jobs ?? 1));
  }
  const queries = new SavedQueries(root, { retainWorker: false });
  try {
    if (command === 'dashboard') return await queries.inventory();
    if (command === 'verify') return await queries.check({ command, receipt: input.receipt });
    if (command === 'replay') {
      return await queries.check({ command: 'verify', replay: readReceipt(readJson(input.file, 65536)) });
    }
    if (command === 'try') {
      const raw = term ?? new TextDecoder('utf-8', { fatal: true }).decode(read(input['term-file']!, 3 * 8192));
      return await queries.check({ command, file: input.file, term: raw });
    }
    if (command === 'suggest') return await queries.query({ command, file: input.file });
    if (command !== 'goals' && command !== 'context' && command !== 'locate') throw Error(usage);
    return await queries.query({ command, file: input.file, remaining: input.remaining, goal: input.goal });
  } finally {
    queries.dispose();
  }
}

export async function main(args = process.argv.slice(2)) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(usage);
    return;
  }
  try {
    configureEnvironment();
    const input = options(args);
    if (input.command === 'mcp-config') {
      if (!input.crate || !input.client) throw Error('Expected --crate and --client');
      console.log(JSON.stringify(agentConfig(input.crate, input.client, !!input.checks), null, 2));
      return;
    }
    const { body, code } = await run(input);
    process.exitCode = code;
    if (input.raw && (body.status === 'function-review' || body.status === 'declaration-review')) {
      process.stdout.write(String(body.patch));
      return;
    }
    console.log(JSON.stringify(input.raw && body.status === 'proposals' ? body.proposals : body));
  } catch (error) {
    process.exitCode = 2;
    console.log(JSON.stringify(result(2, 'error', { message: String(error).slice(0, 800) }).body));
  }
}

if (require.main === module) void main();
