// Opt in with node dist/test/lemmaSearchLive.js. Requires the pinned checkout and theorem checker.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configureEnvironment, crateIndex, holeAt } from '../analysis';
import { answerScope, visibleLemmas } from '../answerScope';
import { suggestionsAt } from '../suggestions';
import { readReceipt } from '../receipt';
import { cursor, SavedQueries } from '../savedQueries';
import { pin } from '../research/agent-bench/bench';
import { stats } from './savedLatency';

const cases = [
  ['arithmetic', 'quadratic', 'three_is_a_byte'],
  ['recursion', 'set/tree', 'same_keys known.args.key (ap keys known.in-None.is)'],
  ['loop', 'inputs/echo', 'is_empty now.bytes.now omega'],
  ['effect', 'ended', 'any_call _ _'],
  ['projection', 'inputs/variable', 'at_zero known.in-Some.field-0.now _ known.element-value.is'],
  ['file-io', 'reopen', 'starts'],
  ['record', 'steps', 'halves _'],
  ['session', 'head', 'may_begin'],
  ['write', 'cp/named', 'at_most it.0 it.3 known.in_ok-written.is it.1.at_most'],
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

async function replayRepair(root: string, proof: string, text: string, started: number) {
  const copy = fs.mkdtempSync(path.join(path.dirname(root), 'replay-'));
  fs.cpSync(root, copy, { recursive: true });
  fs.writeFileSync(path.join(copy, proof), text);
  const saved = new SavedQueries(copy, { retainWorker: false });
  const replay = new SavedQueries(copy, { retainWorker: false });
  try {
    const { body } = await saved.check({ command: 'verify', receipt: true });
    assert.equal(body.verified, true, String(body.message));
    const verifiedMs = Math.round(performance.now() - started);
    const checked = await replay.check({ command: 'verify', replay: readReceipt(body) });
    assert.equal(checked.body.replayed, true, String(checked.body.message));
    assert.deepEqual(checked.body.receipt, body.receipt);
    return { verifiedMs, replayedMs: Math.round(performance.now() - started) };
  } finally {
    saved.dispose();
    replay.dispose();
    fs.rmSync(copy, { recursive: true, force: true });
  }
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
    const suggestions = await api.query({ command: 'suggest', file: location, revision });
    assert.equal(suggestions.body.status, 'suggestions', String(suggestions.body.message));
    assert.equal(suggestions.body.verified, undefined);
    const context = await api.query({ command: 'context', file: location, revision });
    const generated = Array.isArray(context.body.goals) && context.body.goals.length === 1
      ? context.body.goals[0] : undefined;
    function search() {
      const scope = answerScope(graph, point.file, at);
      assert(scope);
      const { eligible } = visibleLemmas(graph, point.file, at, scope, String(body.crate));
      const ranked = suggestionsAt(graph, point.file, at, String(body.crate), report.diagnostic.message, generated)!.helpers;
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
    assert.deepEqual(suggestions.body.helpers, ranked.slice(0, 16));
    const top = ranked.slice(0, 3);
    const hints = top.map(r => r.application);
    const arithmeticTrials = top.flatMap(r => r.arithmeticTrial ? [r.arithmeticTrial] : []);
    const compositionTrials = top.flatMap(r => r.compositionTrial ? [r.compositionTrial] : []);
    const proposed = new Set(top.flatMap(r => [r.application, r.arithmeticTrial, r.compositionTrial]
      .filter((t): t is string => !!t)));
    const attempts = [];
    let repair: { term: string; verifiedMs: number; replayedMs: number } | undefined;
    let token: string | undefined = revision;
    for (const term of new Set([...proposed, reference])) {
      if (!token) {
        // Checking a separate copy twice can outlast the original session's idle limit.
        assert.equal(fs.readFileSync(file, 'utf8'), masked);
        const current = await api.query({ command: 'goals', file: location, remaining: true });
        assert(current.revision && current.body.detached === false);
        assert.deepEqual(current.body.diagnostics, body.diagnostics);
        token = current.revision;
      }
      const trial = await api.check({ command: 'try', file: location, term }, token);
      const result = trial.body;
      assert.equal(result.scope, 'temporary', JSON.stringify({ task, term, status: result.status, message: result.message }));
      assert.equal(result.verified, undefined);
      assert(result.status === 'passed' || result.status === 'rejected', String(result.message));
      assert.equal(fs.readFileSync(file, 'utf8'), masked);
      if (term === reference) assert.equal(result.status, 'passed', String(result.message));
      if (!repair && process.env.SIDEFANG_LEMMA_REPLAY === '1' && proposed.has(term) && result.status === 'passed') {
        const saved = masked.slice(0, at) + term + masked.slice(at + '?probe'.length);
        repair = { term, ...await replayRepair(root, proof, saved, started) };
        token = undefined;
      }
      attempts.push({ term, status: result.status, template: hints.includes(term),
        arithmeticTrial: arithmeticTrials.includes(term), compositionTrial: compositionTrials.includes(term),
        reference: term === reference });
    }
    return { task, diagnosticMs, count: eligible.length, bySource: position(eligible), byRank: position(ranked),
      firstMs: +firstMs.toFixed(3), warm: stats(samples), hints, arithmeticTrials, compositionTrials,
      attempts, repair, elapsedMs: Math.round(performance.now() - started) };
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
    const selected = process.argv.slice(2);
    assert(selected.every(id => cases.some(([task]) => task === id)), 'Unknown case');
    for (const [task, folder, answer] of cases) {
      if (selected.length && !selected.includes(task)) continue;
      const root = path.join(process.env.SIDEFANG_WORKSPACE, 'tests/programs', folder);
      console.log(JSON.stringify(await measure(root, task, answer)));
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
