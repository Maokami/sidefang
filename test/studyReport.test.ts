import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseGrades, report } from '../research/agent-bench/report';
import { schedule } from '../research/agent-bench/study';

const digest = 'a'.repeat(64);
const tasks = ['proved', 'lengths', 'deferred'];

function fixture() {
  return schedule().map(row => ({
    ...row, task: tasks[row.index], prompt: String(row.index + (row.arm === 'compiler' ? 1 : 4)).repeat(64),
    ms: (row.index + 1) * 100 + row.round * 10 + ({ compiler: 0, cli: 20, mcp: -30 })[row.arm],
    tokens: row.id % 4 === 0 ? null : row.id * 10, model: '/Users/private/model-secret',
    status: 'verified', claimedVerified: null as boolean | null, inputsPreserved: true as boolean | null,
    falseSuccess: null as boolean | null,
    receipt: { schema: 'sidefang.receipt.v1', scope: 'crate', dependencies: 'contracts', crate: tasks[row.index],
      sources: digest, toolchain: digest, checker: digest, engine: digest, sidefang: 'private-receipt-value' } as object | undefined,
  }));
}

function mixed() {
  const rows = fixture();
  for (const [index, round, arm, status, claim] of [
    [0, 0, 'cli', 'timeout', false], [0, 1, 'compiler', 'failed', true],
    [1, 0, 'mcp', 'abstained', true], [2, 1, 'cli', 'unknown', true],
    [2, 2, 'mcp', 'over_budget', null], [1, 2, 'compiler', 'unavailable', null],
  ] as const) {
    const row = rows.find(row => row.index === index && row.round === round && row.arm === arm)!;
    row.status = status;
    row.claimedVerified = claim;
    row.inputsPreserved = status === 'failed' ? true : null;
    row.falseSuccess = status === 'failed' ? true : null;
    delete row.receipt;
    if (status === 'timeout' || status === 'over_budget' || status === 'unavailable') row.ms = 999999;
  }
  return rows;
}

test('all attempts remain in denominators; failed returns and censored timings stay distinct', () => {
  const result = report(mixed());
  assert.equal(result.attempts, 27);
  assert.equal(result.verified, 21);
  assert.equal(result.censored, 2);
  assert.equal(result.falseSuccesses, 1);
  assert.equal(result.unsupportedClaims, 2);
  assert.deepEqual(result.tokens, { n: 21, median: 140, missing: 6 });
  assert.equal(result.returnedSolverMs.n, 24);
  assert.equal(result.returnedSolverMs.excluded, 3);
  assert.equal(result.returnedSolverMs.p95, 330);
  assert.equal(result.successfulSolverMs.n, 21);
  assert.equal(result.successfulSolverMs.excluded, 6);
  assert.deepEqual(result.arms.map(arm => [arm.attempts, arm.verified]), [[9, 7], [9, 7], [9, 7]]);
  assert.deepEqual(result.cases.map(item => [item.attempts, item.verified]), [[9, 7], [9, 7], [9, 7]]);
  for (const arm of result.arms) assert.equal(Object.values(arm.statuses).reduce((a, b) => a + b), arm.attempts);
});

test('pair by case and round, with all-pair success deltas and separate timing samples', () => {
  const result = report(mixed().reverse());
  assert.deepEqual(result, report(mixed()));
  for (const comparison of result.comparisons) {
    assert.equal(comparison.pairs, 9);
    assert.equal(comparison.verifiedDelta, 0);
    assert.equal(comparison.successRateDelta, 0);
    assert.equal(comparison.wins, 2);
    assert.equal(comparison.losses, 2);
    assert.equal(comparison.ties, 5);
    const delta = comparison.arm === 'cli' ? 20 : -30;
    assert.deepEqual(comparison.jointlyVerifiedSolverMsDelta, { n: 5, median: delta, p95: delta, excluded: 4 });
    assert.deepEqual(comparison.returnedSolverMsDelta, { n: 7, median: delta, p95: delta, excluded: 2 });
    assert.equal(comparison.cases.length, 3);
    assert.ok(comparison.cases.every(item => item.pairs === 3));
  }
  const rows = fixture();
  const row = rows.find(row => row.arm === 'compiler')!;
  row.status = 'failed'; row.falseSuccess = null; delete row.receipt;
  const comparison = report(rows).comparisons[0];
  assert.equal(comparison.verifiedDelta, 1);
  assert.equal(comparison.successRateDelta, 1 / 9);
});

test('empty timing and token samples use null, with explicit n and missing', () => {
  const rows = fixture().map(row => {
    delete row.receipt;
    return { ...row, status: 'timeout', inputsPreserved: null, tokens: null };
  });
  const result = report(rows);
  assert.equal(result.attempts, 27);
  assert.equal(result.verified, 0);
  assert.equal(result.censored, 27);
  assert.deepEqual(result.returnedSolverMs, { n: 0, median: null, p95: null, excluded: 27 });
  assert.deepEqual(result.successfulSolverMs, result.returnedSolverMs);
  assert.deepEqual(result.tokens, { n: 0, median: null, missing: 27 });
  assert.deepEqual(result.comparisons[0].jointlyVerifiedSolverMsDelta, { n: 0, median: null, p95: null, excluded: 9 });
});

test('median averages middle values and p95 uses nearest rank', () => {
  const rows = fixture();
  for (const row of rows) row.ms = row.id;
  assert.deepEqual(report(rows).returnedSolverMs, { n: 27, median: 14, p95: 26, excluded: 0 });
  delete rows[0].receipt;
  Object.assign(rows[0], { status: 'timeout', inputsPreserved: null });
  assert.deepEqual(report(rows).returnedSolverMs, { n: 26, median: 14.5, p95: 26, excluded: 1 });
});

test('reject incomplete, duplicate, inconsistent identities, models, prompts and verdicts', () => {
  const mutations: ((rows: ReturnType<typeof fixture>) => void)[] = [
    rows => { rows.pop(); }, rows => { rows.push(rows[0]); }, rows => { rows[1] = rows[0]; },
    rows => { rows[0].id = 99; }, rows => { rows[0].index = 1; }, rows => { rows[0].round = 2; },
    rows => { rows[0].arm = 'mcp'; }, rows => { rows[0].task = 'pilot'; },
    rows => { rows[0].model = 'other'; }, rows => { rows[0].model = ''; },
    rows => { rows.find(row => row.arm === 'cli')!.prompt = digest; },
    rows => { for (const row of rows.filter(row => row.arm === 'cli')) row.prompt = digest; },
    rows => { rows[0].status = 'not_run'; }, rows => { rows[0].ms = Infinity; },
    rows => { rows[0].ms = -1; }, rows => { rows[0].tokens = 1.5; },
    rows => { rows[0].inputsPreserved = false; }, rows => { rows[0].falseSuccess = true; },
    rows => { delete rows[0].receipt; }, rows => { rows[0].receipt = {}; },
    rows => { Object.assign(rows[0].receipt!, { crate: 'other' }); },
    rows => { Object.assign(rows[0].receipt!, { checker: 'b'.repeat(64) }); },
    rows => { Object.assign(rows[0], { term: 'PRIVATE PROOF TERM' }); },
    rows => { delete (rows[0] as Partial<typeof rows[number]>).tokens; },
  ];
  for (const mutate of mutations) {
    const rows = fixture(); mutate(rows);
    assert.throws(() => report(rows), /Invalid or inconsistent study grades/);
  }
  assert.throws(() => report([null, ...fixture().slice(1)]));
});

test('CLI reruns offline, emits only aggregate JSON, and fails closed without leaking input', () => {
  const dir = process.env.REPORT_EVIDENCE_DIR ?? fs.mkdtempSync(path.join(os.tmpdir(), 'study-report-'));
  fs.mkdirSync(dir, { recursive: true });
  try {
    const file = path.join(dir, 'synthetic-grades.jsonl');
    const source = mixed().map(row => JSON.stringify(row)).join('\n') + '\n';
    fs.writeFileSync(file, source);
    assert.deepEqual(report(parseGrades(source.replaceAll('\n', '\r\n'))), report(mixed()));
    assert.throws(() => parseGrades(source + '{}\n'));
    assert.throws(() => parseGrades(source.replace(/\n/, '\n\n')));
    assert.throws(() => parseGrades('not JSON\n' + source.split('\n').slice(1).join('\n')));
    const cli = path.resolve(__dirname, '../research/agent-bench/report.js');
    const run = () => spawnSync(process.execPath, [cli, file], { encoding: 'utf8', env: {} });
    const first = run(); const second = run();
    assert.equal(first.status, 0);
    assert.equal(first.stderr, '');
    assert.equal(second.status, 0);
    assert.equal(first.stdout, second.stdout);
    assert.deepEqual(JSON.parse(first.stdout), report(mixed()));
    assert.ok(!/private|receipt|prompt|model-secret|\/Users|PRIVATE PROOF TERM/.test(first.stdout));
    fs.writeFileSync(path.join(dir, 'report.json'), first.stdout);
    const bad = path.join(dir, 'invalid-grades.jsonl');
    fs.writeFileSync(bad, source.replace('"verified"', '"PRIVATE PROOF TERM"'));
    const rejected = spawnSync(process.execPath, [cli, bad], { encoding: 'utf8', env: {} });
    assert.equal(rejected.status, 1);
    assert.equal(rejected.stdout, '');
    assert.ok(!rejected.stderr.includes('PRIVATE PROOF TERM') && !rejected.stderr.includes(dir));
    fs.writeFileSync(path.join(dir, 'rejected.stderr.txt'), rejected.stderr);
    for (const args of [[], [file, file], [path.join(dir, 'missing-private-file')]]) {
      const invalid = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: {} });
      assert.equal(invalid.status, 1);
      assert.equal(invalid.stdout, '');
      assert.ok(!invalid.stderr.includes(dir));
    }
  } finally {
    if (!process.env.REPORT_EVIDENCE_DIR) fs.rmSync(dir, { recursive: true, force: true });
  }
});
