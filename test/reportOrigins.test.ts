import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { compareReports } from '../tools/report-origins';
import { corpus } from './operationCorpus';
import { corpus as second } from './operationLinksV2';

const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const producer = 'handwritten';
const file = 'src/lib.rt';
const probe = corpus.find(f => f.program === 'probe')!;
// Manually labelled byte ranges in the local probe, following Korean text
// and a non-BMP character. No compiler produced any of these reports.
const first = { function: 'repeat', goal: 'child-requires', precision: 'operation', answered: true,
  span: { file, start: 134, end: 142 }, focus: { start: 134, end: 139 } };
const next = { ...first, goal: 'child-2-requires', answered: false,
  span: { file, start: 149, end: 157 }, focus: { start: 149, end: 154 } };
const draft = { format: 1, crate: 'probe', files: [{ file, sha256: probe.hash }], obligations: [first, next] };

function scratch(t: test.TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-origin-comparison-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function bundle(dir: string, reports: Record<string, unknown>) {
  const entries = Object.entries(reports).map(([program, data]) => {
    const file = path.join(dir, program + '.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const text = JSON.stringify(data);
    fs.writeFileSync(file, text);
    return { program, sha256: sha(text) };
  });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ version: 1, producer, reports: entries }));
}

test('handwritten probe compares both repeated calls and withholds every edited link', t => {
  const dir = scratch(t);
  bundle(dir, { probe: draft });
  const result = compareReports(dir, producer);
  assert.equal(result.total, 30);
  assert.equal(result.compared, 6);
  assert.equal(result.matched, 2);
  assert.equal(result.results.filter(r => r.status === 'unreported').length, 6);
  const rows = result.results.flatMap(r => r.rows ?? []);
  assert.deepEqual(rows.map(r => r.score), ['matched', 'matched', 'unknown', 'unknown', 'unknown', 'unknown']);
  assert.deepEqual(rows.slice(0, 2).map(r => r.reported?.answered), [true, false]);
  assert(rows.every(r => r.changedBuffer === 'stale'));
  assert(!JSON.stringify(result).includes('verified'));
  const run = spawnSync(process.execPath, [path.resolve(__dirname, '../tools/report-origins.js'), dir, producer],
    { encoding: 'utf8', timeout: 5000 });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), JSON.parse(JSON.stringify(result)));
});

test('partial and ambiguous handwritten origins do not count as exact matches', t => {
  const dir = scratch(t);
  const cases: [unknown[], string][] = [
    [[first, first], 'ambiguous'], [[{ ...first, precision: 'statement' }], 'coarse'],
    [[{ ...first, span: undefined, focus: undefined }], 'unknown'],
    [[{ ...first, focus: undefined }], 'span-only'],
    [[{ ...first, focus: { start: 134, end: 138 } }], 'different-focus'],
    [[{ ...first, span: { file, start: 134, end: 141 } }], 'different-span'],
    [[first, { ...first, goal: 'unrelated' }], 'different-selection'],
  ];
  for (const [obligations, score] of cases) {
    bundle(dir, { probe: { ...draft, obligations } });
    const result = compareReports(dir, producer);
    assert.equal(result.matched, 0);
    assert.equal(result.results.flatMap(r => r.rows ?? [])[0].score, score);
  }
});

test('rejects mismatched producer, report, source, crate or unlisted fixture', t => {
  const dir = scratch(t);
  bundle(dir, { probe: draft });
  const read = () => compareReports(dir, producer);
  assert.throws(() => compareReports(dir, 'a'.repeat(40)), /Unpinned report producer/);
  assert.throws(() => compareReports(dir, 'latest'), /producer commit/);
  fs.appendFileSync(path.join(dir, 'probe.json'), ' ');
  assert.throws(read, /pinned digest/);
  bundle(dir, { probe: { ...draft, files: [{ file, sha256: sha('stale') }] } });
  assert.throws(read, /Stale producer source/);
  bundle(dir, { probe: { ...draft, crate: 'other' } });
  assert.throws(read, /different crate/);
  bundle(dir, { probe: { ...draft, files: [] } });
  assert.throws(read, /named source/);
  bundle(dir, { unknown: draft });
  assert.throws(read, /Unknown or repeated/);
});

const upstream = process.env.RATTLE_ROOT;
test('handwritten cases exercise all seven pinned source fixtures', { skip: !upstream }, t => {
  const dir = scratch(t);
  const reports: Record<string, unknown> = { probe: draft };
  for (const fixture of [...corpus, ...second]) {
    const { program } = fixture;
    if (program === 'probe') continue;
    const root = path.join('rattle/tests/programs', program);
    fs.cpSync(path.resolve(upstream!, root), path.join(dir, root), { recursive: true });
    const file = 'file' in fixture ? fixture.file : 'src/main.rt';
    const sha256 = sha(fs.readFileSync(path.join(dir, root, file)));
    const obligations = program === 'vec/app' ? ['sum-requires', 'sum-smaller'].map(goal => ({
      function: 'impl-Node-sum', goal, precision: 'operation', answered: true,
      span: { file, start: 1092, end: 1121 }, focus: { start: 1116, end: 1119 },
    })) : program === 'local' ? [
      { function: 'main', goal: 'overflow_mul-result', precision: 'operation', answered: true,
        span: { file, start: 911, end: 920 }, focus: { start: 913, end: 914 } },
    ] : program === 'blocks' ? [
      { function: 'main-closure-1-async-block', goal: 'overflow_add-result', precision: 'operation', answered: false,
        span: { file, start: 841, end: 852 }, focus: { start: 846, end: 847 } },
    ] : [];
    reports[program] = { format: 1, crate: path.basename(program), files: [{ file, sha256 }], obligations };
  }
  bundle(dir, reports);
  const result = compareReports(dir, producer, dir);
  assert.equal(result.compared, 30);
  assert.equal(result.matched, 6);
  assert.deepEqual(result.corpora.v1, { total: 19, compared: 19, matched: 4 });
  assert.deepEqual(result.corpora.v2, { total: 11, compared: 11, matched: 2 });
  const rows = result.results.flatMap(r => r.rows ?? []);
  assert(rows.every(r => r.changedBuffer === 'stale'));
  assert.equal(rows.find(r => r.reference === 'declined')?.score, 'matched');
  fs.appendFileSync(path.join(dir, 'rattle/tests/programs/local/proofs/Lib.antt'), ' ');
  assert.throws(() => compareReports(dir, producer, dir), /source or proofs changed/);
});
