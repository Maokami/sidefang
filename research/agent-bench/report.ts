import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { cases, schedule } from './study';

const arms = ['compiler', 'cli', 'mcp'] as const;
const tasks = cases.map(item => path.basename(item.source));
const statuses = ['verified', 'failed', 'unknown', 'stale', 'invalid', 'unanswered',
  'abstained', 'timeout', 'unavailable', 'over_budget'] as const;
type Arm = typeof arms[number];
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const grade = z.strictObject({
  id: z.number().int().positive(), index: z.number().int().nonnegative(), round: z.number().int().nonnegative(),
  arm: z.enum(arms), task: z.string(), prompt: digest, model: z.string().refine(value => value.trim().length > 0),
  ms: z.number().nonnegative(), tokens: z.number().int().nonnegative().nullable(),
  claimedVerified: z.boolean().nullable(), status: z.enum(statuses),
  inputsPreserved: z.boolean().nullable(), falseSuccess: z.boolean().nullable(),
  receipt: z.strictObject({
    schema: z.literal('sidefang.receipt.v1'), scope: z.literal('crate'), dependencies: z.literal('contracts'),
    crate: z.string(), sources: digest, toolchain: digest, checker: digest, engine: digest, sidefang: z.string().min(1),
  }).optional(),
});
type Row = z.infer<typeof grade>;

function requireValid(condition: unknown): asserts condition {
  if (!condition) throw Error('Invalid or inconsistent study grades');
}

function validate(data: unknown[]): Row[] {
  const plan = schedule();
  const parsed = z.array(grade).length(plan.length).safeParse(data);
  requireValid(parsed.success);
  const rows = parsed.data.sort((a, b) => a.id - b.id);
  for (const [position, row] of rows.entries()) {
    const trial = plan[position];
    requireValid(row.id === trial.id && row.round === trial.round && row.index === trial.index &&
      row.task === tasks[trial.index] && row.arm === trial.arm);
    const known = row.status === 'verified' || row.status === 'failed';
    requireValid(row.inputsPreserved === (known ? true : row.status === 'invalid' ? false : null));
    requireValid(row.falseSuccess === (known && row.claimedVerified !== null
      ? row.claimedVerified && row.status === 'failed' : null));
    requireValid((row.receipt !== undefined) === (row.status === 'verified'));
    if (row.receipt) requireValid(row.receipt.crate === row.task);
  }
  requireValid(rows.every(row => row.model === rows[0].model));
  for (const index of tasks.keys()) {
    const group = rows.filter(row => row.index === index);
    for (const arm of arms) {
      const attempts = group.filter(row => row.arm === arm);
      requireValid(attempts.every(row => row.prompt === attempts[0].prompt));
    }
    requireValid(group.find(row => row.arm === 'cli')!.prompt === group.find(row => row.arm === 'mcp')!.prompt);
  }
  const receipts = rows.flatMap(row => row.receipt ? [row.receipt] : []);
  requireValid(receipts.every(receipt => (['toolchain', 'checker', 'engine', 'sidefang'] as const)
    .every(key => receipt[key] === receipts[0][key])));
  return rows;
}

function median(values: number[]) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : sorted[mid - 1] / 2 + sorted[mid] / 2;
}

function timing(values: number[]) {
  return { n: values.length, median: median(values),
    p95: values.length ? [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1] : null };
}

function returned(row: Row) {
  return row.status !== 'timeout' && row.status !== 'over_budget' && row.status !== 'unavailable';
}

function summary(rows: Row[]) {
  const success = rows.filter(row => row.status === 'verified');
  const returns = rows.filter(returned);
  const tokens = rows.flatMap(row => row.tokens === null ? [] : [row.tokens]);
  return {
    attempts: rows.length, verified: success.length,
    statuses: Object.fromEntries(statuses.map(status => [status, rows.filter(row => row.status === status).length])),
    censored: rows.filter(row => row.status === 'timeout' || row.status === 'over_budget').length,
    falseSuccesses: rows.filter(row => row.falseSuccess === true).length,
    unsupportedClaims: rows.filter(row => row.claimedVerified === true &&
      row.status !== 'verified' && row.status !== 'failed').length,
    missingClaims: rows.filter(row => row.claimedVerified === null).length,
    returnedSolverMs: { ...timing(returns.map(row => row.ms)), excluded: rows.length - returns.length },
    successfulSolverMs: { ...timing(success.map(row => row.ms)), excluded: rows.length - success.length },
    tokens: { n: tokens.length, median: median(tokens), missing: rows.length - tokens.length },
  };
}

function paired(rows: Row[], arm: Arm) {
  const pairs = rows.filter(row => row.arm === arm).map(row => ({
    row, baseline: rows.find(base => base.arm === 'compiler' && base.index === row.index && base.round === row.round)!,
  }));
  const deltas = pairs.map(({ row, baseline }) => Number(row.status === 'verified') - Number(baseline.status === 'verified'));
  const times = pairs.filter(({ row, baseline }) => row.status === 'verified' && baseline.status === 'verified')
    .map(({ row, baseline }) => row.ms - baseline.ms);
  const returnedTimes = pairs.filter(({ row, baseline }) => returned(row) && returned(baseline))
    .map(({ row, baseline }) => row.ms - baseline.ms);
  const verifiedDelta = deltas.reduce((sum, delta) => sum + delta, 0);
  return { pairs: pairs.length, verifiedDelta, successRateDelta: verifiedDelta / pairs.length,
    wins: deltas.filter(delta => delta === 1).length, losses: deltas.filter(delta => delta === -1).length,
    ties: deltas.filter(delta => delta === 0).length,
    returnedSolverMsDelta: { ...timing(returnedTimes), excluded: pairs.length - returnedTimes.length },
    jointlyVerifiedSolverMsDelta: { ...timing(times), excluded: pairs.length - times.length } };
}

export function report(data: unknown[]) {
  const rows = validate(data);
  return {
    schema: 'sidefang.study-report.v1', descriptiveOnly: true,
    definitions: {
      denominator: 'All scheduled attempts',
      censoredStatuses: ['timeout', 'over_budget'],
      returnedSolverMsExcluded: ['timeout', 'over_budget', 'unavailable'],
      successfulSolverMs: 'Verified only',
      p95: 'Nearest rank ceil(0.95 * n)',
      tokens: 'All recorded attempts',
      paired: 'Same case and round; arm minus compiler',
      unsupportedClaims: 'Claimed verification without verified or failed verdict',
      provenance: 'Consistency checked; freshness and isolation not authenticated',
    },
    ...summary(rows),
    arms: arms.map(arm => ({ arm, ...summary(rows.filter(row => row.arm === arm)) })),
    cases: tasks.map((task, index) => {
      const group = rows.filter(row => row.index === index);
      return { task, ...summary(group), arms: arms.map(arm => ({ arm, ...summary(group.filter(row => row.arm === arm)) })) };
    }),
    comparisons: (['cli', 'mcp'] as const).map(arm => ({ arm, baseline: 'compiler', ...paired(rows, arm),
      cases: tasks.map((task, index) => ({ task, ...paired(rows.filter(row => row.index === index), arm) })) })),
  };
}

export function parseGrades(source: string): unknown[] {
  const lines = source.trim().split(/\r?\n/);
  requireValid(lines.length === schedule().length && lines.every(line => line.trim().length > 0));
  try { return lines.map(line => JSON.parse(line) as unknown); }
  catch { throw Error('Invalid study grade JSONL'); }
}

if (require.main === module) {
  try {
    const [file, ...extra] = process.argv.slice(2);
    if (!file || extra.length) throw Error('Usage: node dist/research/agent-bench/report.js grades.jsonl');
    console.log(JSON.stringify(report(parseGrades(fs.readFileSync(file, 'utf8'))), null, 2));
  } catch {
    console.error('Cannot report: expected one readable JSONL file with 27 consistent study grades.');
    process.exitCode = 1;
  }
}
