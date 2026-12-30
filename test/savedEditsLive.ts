// Opt-in: set RATTLE_ROOT, PROOFLINE_TOOLCHAIN and SIDEFANG_WORKER_BUILD.
// Run node dist/test/savedEditsLive.js [vec/app|separate/c] [warm-edits] after npm run build.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'node:test';
import { configureEnvironment, crateIndex } from '../analysis';
import { related } from '../navigation';
import { ProofGoals } from '../goals';
import { cursor, SavedQueries, type SavedQuery } from '../savedQueries';
import { examples, fixtures, pin } from '../tools/bench-incremental';
import { EditSamples, stats, warmCount } from './savedLatency';
import { observeStartup } from './savedStartup';

async function replay(workspace: string, [project, file, field]: string[], worker: string, n: number) {
  const root = path.join(workspace, 'tests/programs', project);
  const proof = path.join(root, 'proofs', file);
  const original = fs.readFileSync(proof, 'utf8');
  const answer = new RegExp('(' + field + ' = λ )known\\.[^;]+;');
  assert.match(original, answer);
  const edits = ['known', 'π', 'prior'].map(binder => {
    const source = original.replace(answer, '$1' + binder + '. ?pending;');
    const prefix = source.slice(0, source.indexOf('?pending'));
    const cursor = 'proofs/' + file + ':' + prefix.split('\n').length + ':' + (prefix.length - prefix.lastIndexOf('\n'));
    const query: SavedQuery = { command: 'goals', file: cursor, remaining: true };
    return { source, query };
  });

  const log = (phase: string, ms: number, details = {}) =>
    console.log(JSON.stringify({ project, phase, ms: +ms.toFixed(3), ...details }));
  const controls: unknown[] = [];
  delete process.env.SIDEFANG_WORKER_BUILD;
  for (const [edit, { source, query }] of edits.entries()) {
    fs.writeFileSync(proof, source);
    const fresh = new SavedQueries(root);
    try {
      const start = performance.now();
      const { body } = await fresh.query(query);
      const ms = performance.now() - start;
      assert(Array.isArray(body.diagnostics) && body.diagnostics.length === 1, JSON.stringify(body));
      assert.equal(body.diagnostics[0].diagnostic.code, 'hole');
      controls.push(body.diagnostics);
      log('control', ms, { edit });
    } finally {
      fresh.dispose();
    }
  }
  assert.notDeepEqual(controls[0], controls[1]);
  const navigation = [];
  const index = crateIndex();
  for (let i = 0; i <= n; i++) {
    const start = performance.now();
    const graph = index.graph(root, undefined, true);
    const { file, position } = cursor(root, graph, edits[2].query.file);
    const links = related(graph, file, file.doc.offsetAt(position));
    const ms = performance.now() - start;
    assert(links.some(link => link.kind === 'source'));
    log(i ? 'navigation' : 'first-link', ms);
    if (i) navigation.push(ms);
  }

  // Observe real checker responses without adding benchmark fields to public JSON.
  process.env.SIDEFANG_WORKER_BUILD = worker;
  const trials = mock.method(ProofGoals.prototype, 'query');
  const samples = new EditSamples();
  let starting = true;
  const startup = observeStartup((worker, ms) => {
    starting = false;
    log('startup', ms, { worker });
  });
  const api = new SavedQueries(root);
  const tokens = new Set<string>();
  let revision: string | undefined;
  try {
    for (let i = 0; i < n + 2; i++) {
      // Only the immediate edit can overlap startup. Keep that wait out of warm statistics.
      if (i === 2) assert.equal(await startup.settled, 'ready', 'No reusable worker');
      const control = i % edits.length;
      const { source, query } = edits[control];
      fs.writeFileSync(proof, source);
      const duringStartup = starting;
      const before = trials.mock.callCount();
      const start = performance.now();
      if (revision) assert.equal((await api.query({ ...query, revision })).body.status, 'stale');
      const reply = await api.query(query);
      const ms = performance.now() - start;
      assert(reply.revision && !tokens.has(reply.revision));
      revision = reply.revision;
      tokens.add(revision);
      assert.deepEqual(reply.body.diagnostics, controls[control]);
      assert.equal(reply.body.verified, undefined);
      assert.equal(fs.readFileSync(proof, 'utf8'), source);
      assert.equal(trials.mock.callCount(), before + 1);
      const trial = await trials.mock.calls[before].result;
      assert(trial && !trial.reused);
      log(i === 0 ? 'first-result' : i === 1 ? 'first-edit' : 'warm-edit', ms, {
        edit: i, control, check: trial.held?.check ?? (i ? 'fallback' : 'cold'),
        worker: trial.worker, rssKiB: trial.held?.rss, peakKiB: trial.held?.peak,
      });
      if (i === 0) {
        assert.equal(trial.held, undefined);
        assert.equal(startup.mock.callCount(), 1);
      } else samples.record(i, duringStartup, ms, trial.held);
      if (i < 2) continue;
      const lookup = performance.now();
      const cached = await api.query({ ...query, revision });
      const elapsed = performance.now() - lookup;
      assert.equal(cached.revision, revision);
      assert.deepEqual(cached.body, reply.body);
      assert.equal(trials.mock.callCount(), before + 2);
      assert.equal((await trials.mock.calls[before + 1].result)?.reused, true);
      samples.cached.push(elapsed);
      log('cached', elapsed, { edit: i });
    }
  } finally {
    console.log(JSON.stringify({ project, phase: 'summary', requested: n, navigation: stats(navigation), ...samples.summary() }));
    api.dispose();
    startup.mock.restore();
    trials.mock.restore();
  }
}

async function main() {
  configureEnvironment();
  const { RATTLE_ROOT, PROOFLINE_TOOLCHAIN, SIDEFANG_WORKER_BUILD } = process.env;
  assert(RATTLE_ROOT && PROOFLINE_TOOLCHAIN && SIDEFANG_WORKER_BUILD);
  assert.equal(fs.readFileSync(path.join(PROOFLINE_TOOLCHAIN, 'UPSTREAM_COMMIT'), 'utf8').trim(), pin);
  const n = warmCount(process.argv[3]);
  assert(process.argv.length <= 4, 'Unexpected argument');
  const chosen = examples.filter(([project]) => !process.argv[2] || project === process.argv[2]);
  assert(chosen.length);
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-saved-')));
  try {
    const workspace = fixtures(dir, RATTLE_ROOT);
    process.env.PROOFLINE_WORKSPACE = workspace;
    delete process.env.PROOFLINE_DRIVER;
    console.log(JSON.stringify({ phase: 'environment', pin, platform: os.platform(), host: os.arch(),
      cpu: os.cpus()[0]?.model, node: process.version, warmEdits: n }));
    for (const example of chosen) await replay(workspace, example, SIDEFANG_WORKER_BUILD, n);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
