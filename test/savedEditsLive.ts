// Opt-in: set RATTLE_ROOT, PROOFLINE_TOOLCHAIN and SIDEFANG_WORKER_BUILD.
// Run node dist/test/savedEditsLive.js [vec/app|separate/c] after npm run build.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'node:test';
import { configureEnvironment } from '../analysis';
import { ProofGoals } from '../goals';
import { SavedQueries, type SavedQuery } from '../savedQueries';
import { examples, fixtures, pin } from '../tools/bench-incremental';
import { observeStartup } from './savedStartup';

async function replay(workspace: string, [project, file, field]: string[], worker: string) {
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
      console.log(JSON.stringify({ project, phase: 'control', edit, ms: +ms.toFixed(1) }));
    } finally {
      fresh.dispose();
    }
  }
  assert.notDeepEqual(controls[0], controls[1]);

  // Observe real checker responses without adding benchmark fields to public JSON.
  process.env.SIDEFANG_WORKER_BUILD = worker;
  const trials = mock.method(ProofGoals.prototype, 'query');
  const startup = observeStartup((worker, ms) =>
    console.log(JSON.stringify({ project, phase: 'startup', worker, ms: +ms.toFixed(1) })));
  const api = new SavedQueries(root);
  const tokens = new Set<string>();
  let revision: string | undefined;
  try {
    for (const [i, { source, query }] of edits.entries()) {
      fs.writeFileSync(proof, source);
      const start = performance.now();
      if (revision) assert.equal((await api.query({ ...query, revision })).body.status, 'stale');
      const reply = await api.query(query);
      const ms = performance.now() - start;
      assert(reply.revision && !tokens.has(reply.revision));
      revision = reply.revision;
      tokens.add(revision);
      assert.deepEqual(reply.body.diagnostics, controls[i]);
      assert.equal(reply.body.verified, undefined);
      assert.equal(fs.readFileSync(proof, 'utf8'), source);
      assert.equal(trials.mock.callCount(), i + 1);
      const trial = await trials.mock.calls[i].result;
      assert(trial && !trial.reused);
      const check = trial.held?.check ?? (i ? 'fallback' : 'cold');
      console.log(JSON.stringify({
        project, phase: i ? 'edit' : 'first-result', edit: i, check, worker: trial.worker, ms: +ms.toFixed(1),
        rssKiB: trial.held?.rss, peakKiB: trial.held?.peak,
      }));
      assert.equal(trial.held?.check, i ? i + 1 : undefined,
        `${project} edit ${i} matched the ordinary diagnostic, worker ${trial.worker} · ${trial.status}`);
    }
  } finally {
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
  const chosen = examples.filter(([project]) => !process.argv[2] || project === process.argv[2]);
  assert(chosen.length);
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-saved-')));
  try {
    const workspace = fixtures(dir, RATTLE_ROOT);
    process.env.PROOFLINE_WORKSPACE = workspace;
    delete process.env.PROOFLINE_DRIVER;
    for (const example of chosen) await replay(workspace, example, SIDEFANG_WORKER_BUILD);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
