// Opt in with node dist/test/lemmaSearchLive.js. Requires the pinned checkout and theorem checker.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configureEnvironment, crateIndex, holeAt } from '../analysis';
import { answerScope, visibleLemmas } from '../answerScope';
import { rankLemmas } from '../proofSearch';
import { cursor, SavedQueries } from '../savedQueries';
import { pin } from '../research/agent-bench/bench';
import { stats } from './savedLatency';

const cases = [
  ['arithmetic', 'quadratic', 'three_is_a_byte'],
  ['recursion', 'set/tree', 'same_keys known.args.key (ap keys known.in-None.is)'],
  ['loop', 'inputs/echo', 'is_empty now.bytes.now omega'],
];

function exportFixtures(dir: string) {
  const upstream = process.env.RATTLE_ROOT;
  assert(upstream);
  const git = (...args: string[]) => execFileSync('git', ['--no-replace-objects', '-C', upstream, ...args]);
  const archive = git('archive', pin, ...cases.map(([, folder]) => 'rattle/tests/programs/' + folder));
  execFileSync('tar', ['-xf', '-', '-C', dir], { input: archive });
  const tree = path.join(dir, 'rattle/tests/programs/set/tree/src/lib.rt');
  const target = 'third_party/verus/tests/programs/set/tree/src/lib.rt';
  assert.equal(fs.readlinkSync(tree), '../../../../../' + target);
  fs.unlinkSync(tree);
  fs.writeFileSync(tree, git('cat-file', 'blob', pin + ':rattle/' + target), { flag: 'wx' });
}

async function measure(root: string, task: string, reference: string) {
  const proof = 'proofs/Lib.antt';
  const file = path.join(root, proof);
  const old = fs.readFileSync(file, 'utf8');
  const at = old.lastIndexOf(reference);
  assert(at > 0 && !old.includes('?probe'));
  const masked = old.slice(0, at) + '?probe' + old.slice(at + reference.length);
  fs.writeFileSync(file, masked);
  const location = [proof, old.slice(0, at).split('\n').length, at - old.lastIndexOf('\n', at)].join(':');
  const api = new SavedQueries(root, { retainWorker: false });
  try {
    const started = performance.now();
    const { body, revision } = await api.query({ command: 'goals', file: location, remaining: true });
    const diagnosticMs = Math.round(performance.now() - started);
    assert(revision && body.detached === false && Array.isArray(body.diagnostics), String(body.message));
    const graph = crateIndex().graph(root, undefined, true);
    const point = cursor(root, graph, location);
    assert.equal(body.diagnostics.length, 1);
    const [report] = body.diagnostics;
    assert.equal(report.file, proof);
    const hole = holeAt(point.file, point.position, [report.diagnostic]);
    assert(hole && point.file.doc.getText(hole) === '?probe');
    function search() {
      const scope = answerScope(graph, point.file, at);
      assert(scope);
      const { eligible } = visibleLemmas(graph, point.file, at, scope, String(body.crate));
      const ranked = rankLemmas(eligible, scope.locals, report.diagnostic.message);
      return { eligible, ranked };
    }
    const start = performance.now();
    const { eligible, ranked } = search();
    const firstMs = performance.now() - start;
    const samples: number[] = [];
    for (let i = 0; i < 100; i++) {
      const before = performance.now();
      const { ranked: again } = search();
      samples.push(performance.now() - before);
      assert.deepEqual(again, ranked);
    }
    const position = (rows: { label: string }[]) =>
      rows.findIndex(r => r.label === reference.split(' ')[0]) + 1 || null;
    const top = ranked.slice(0, 3);
    const hints = top.map(r => r.application);
    const arithmeticTrials = top.flatMap(r => r.arithmeticTrial ? [r.arithmeticTrial] : []);
    const attempts = [];
    for (const term of new Set([...hints, ...arithmeticTrials, reference])) {
      const { body } = await api.check({ command: 'try', file: location, term }, revision);
      assert.equal(body.scope, 'temporary', String(body.message));
      assert.equal(body.verified, undefined);
      assert(body.status === 'passed' || body.status === 'rejected', String(body.message));
      assert.equal(fs.readFileSync(file, 'utf8'), masked);
      if (term === reference) assert.equal(body.status, 'passed', String(body.message));
      attempts.push({ term, status: body.status, template: hints.includes(term),
        arithmeticTrial: arithmeticTrials.includes(term), reference: term === reference });
    }
    return { task, diagnosticMs, count: eligible.length, bySource: position(eligible), byRank: position(ranked),
      firstMs: +firstMs.toFixed(3), warm: stats(samples), hints, arithmeticTrials, attempts };
  } finally {
    api.dispose();
  }
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-lemma-'));
  try {
    exportFixtures(dir);
    process.env.SIDEFANG_WORKSPACE = fs.realpathSync(path.join(dir, 'rattle'));
    configureEnvironment();
    assert(process.env.PROOFLINE_TOOLCHAIN);
    for (const [task, folder, answer] of cases) {
      const root = path.join(process.env.SIDEFANG_WORKSPACE, 'tests/programs', folder);
      console.log(JSON.stringify(await measure(root, task, answer)));
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
