import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createBodyTask, gradeBody, reviewBody, submitBody } from '../engineTask';

function fixture(t: TestContext) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-body-')));
  const workspace = path.join(dir, 'reviewer');
  const root = path.join(workspace, 'engine');
  const original = process.env.PROOFLINE_WORKSPACE;
  process.env.PROOFLINE_WORKSPACE = workspace;
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    if (original === undefined) delete process.env.PROOFLINE_WORKSPACE;
    else process.env.PROOFLINE_WORKSPACE = original;
  });
  for (const f of ['engine', 'tools/parity.ts', 'tools/build-engine.sh', 'test/cli.test.ts', 'package-lock.json']) {
    fs.cpSync(f, path.join(workspace, f), { recursive: true });
  }
  const git = (...args: string[]) => execFileSync('git', ['-C', workspace, ...args]);
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.email=test@example.org', '-c', 'user.name=Test', 'commit', '-qm', 'seed');
  const source = path.join(root, 'src/main.rt');
  const task = createBodyTask(root, 'function', 'lemma_rank', 'builder').body;
  const body = '\n    if shape { 5 } else { 0 }\n';
  const reply = submitBody(task, body).body;
  return { dir, workspace, root, source, git, task, reply, body };
}

test('offline function exchange yields a reviewable patch, never a saved verdict or implicit edit', t => {
  const { root, workspace, source, task, reply, body } = fixture(t);
  const before = fs.readFileSync(source, 'utf8');
  const view = reviewBody(root, task, reply);
  assert.equal(view.body.status, 'function-review');
  assert.equal(view.body.verified, undefined);
  assert.equal(fs.readFileSync(source, 'utf8'), before);
  const patch = String(view.body.patch);
  assert.match(patch, /\+\s+if shape \{ 5 \} else \{ 0 \}/);
  execFileSync('git', ['apply', '-'], { cwd: workspace, input: patch });
  const after = fs.readFileSync(source, 'utf8');
  assert.ok(after.includes(body));
  assert.equal(reviewBody(root, task, reply).body.status, 'stale');
  assert.throws(() => submitBody(task, 'x'.repeat(8193)));
  assert.throws(() => reviewBody(root, task, { ...reply, verified: true }));
  assert.throws(() => reviewBody(root, task, { ...reply, submission: { ...reply.submission as object, body: '0' } }));
  assert.throws(() => reviewBody(root, { ...task, inputDigest: '0'.repeat(64) }, reply));
});

test('review rejects unrelated, staged, untracked and linked input changes even if Git hides them', t => {
  const { workspace, git, root, task, reply } = fixture(t);
  const stale = () => assert.equal(reviewBody(root, task, reply).body.status, 'stale');
  for (const name of ['engine/specs/Lib.antt', 'engine/proofs/Lib.antt', 'engine/src/main.rt', 'engine/BUILD.bazel',
    'test/cli.test.ts', 'tools/parity.ts', 'tools/build-engine.sh', 'package-lock.json']) {
    const file = path.join(workspace, name), before = fs.readFileSync(file);
    fs.appendFileSync(file, '\n');
    stale();
    fs.writeFileSync(file, before);
  }
  const untracked = path.join(root, 'src/extra.rt');
  fs.writeFileSync(untracked, 'fn duplicate() {}');
  stale();
  fs.unlinkSync(untracked);
  const testFile = path.join(workspace, 'test/cli.test.ts');
  const save = fs.readFileSync(testFile);
  fs.appendFileSync(testFile, '\n');
  git('add', 'test/cli.test.ts');
  fs.writeFileSync(testFile, save);
  stale();
  git('reset', '-q', 'HEAD', '--', 'test/cli.test.ts');
  git('update-index', '--assume-unchanged', 'test/cli.test.ts');
  fs.writeFileSync(testFile, 'unrelated');
  stale();
  fs.unlinkSync(testFile);
  fs.symlinkSync(path.resolve('test/cli.test.ts'), testFile);
  stale();
});

test('function CLI requires an explicit task kind, offline body file and local reviewer root', t => {
  const { dir, workspace, root, task, reply, body } = fixture(t);
  const run = (args: string[], code: number) => {
    const r = spawnSync(process.execPath, [path.resolve('dist/cli.js'), ...args],
      { cwd: dir, env: { ...process.env, SIDEFANG_WORKSPACE: workspace }, encoding: 'utf8' });
    assert.equal(r.status, code, r.stdout + r.stderr);
    return r.stdout;
  };
  fs.writeFileSync(path.join(dir, 'task'), JSON.stringify(task));
  fs.writeFileSync(path.join(dir, 'reply'), JSON.stringify(reply));
  fs.writeFileSync(path.join(dir, 'body'), body);
  const args = ['task', 'lemma_rank', '--kind', 'function', '--crate', root, '--agent', 'alpha'];
  assert.equal(JSON.parse(run(args, 0)).task.kind, 'function');
  run([...args, '--jobs', '2'], 2);
  run(['submit', 'task', '--from', 'body', '--checks'], 2);
  assert.deepEqual(JSON.parse(run(['submit', 'task', '--from', 'body'], 0)), reply);
  fs.writeFileSync(path.join(dir, 'body'), Buffer.from([0xc0, 0x80]));
  run(['submit', 'task', '--from', 'body'], 2);
  const review = ['proposals', 'task', '--from', 'reply'];
  run(review, 2);
  assert.match(run([...review, '--crate', root, '--raw'], 0), /^--- a\/engine\/src\/main\.rt\n/);
  const grade = ['grade', 'task', '--from', 'reply', '--crate', root];
  run([...grade, '--checks'], 2);
  assert.equal(JSON.parse(run(grade, 2)).status, 'stale');
  const decl = 'specs/Lib.antt:trial-no-replay';
  const issued = run(['task', decl, '--kind', 'declaration', '--crate', root, '--agent', 'alpha'], 0);
  fs.writeFileSync(path.join(dir, 'declaration'), issued);
  for (const size of [8192, 8193]) {
    fs.writeFileSync(path.join(dir, 'body'), 'x'.repeat(size) + '\n');
    run(['submit', 'declaration', '--from', 'body'], size === 8192 ? 0 : 2);
  }
  fs.appendFileSync(path.join(root, 'proofs/Lib.antt'), '\n');
  assert.equal(JSON.parse(run([...review, '--crate', root, '--raw'], 2)).status, 'stale');
});

test('only the RHS of the named AnTT declaration can change, binding its statement to review', async t => {
  const { root, workspace, source, reply: foreign } = fixture(t);
  const target = 'specs/Lib.antt:trial-no-replay';
  const name = path.join(root, 'specs/Lib.antt');
  const before = fs.readFileSync(name, 'utf8');
  const request = createBodyTask(root, 'declaration', target, 'alpha').body;
  const task = request.task as { target: { statement: string; file: string } };
  assert.equal(task.target.file, 'engine/specs/Lib.antt');
  assert.match(task.target.statement, /^pub trial-no-replay : [\s\S]*old < next[\s\S]*newer accepted =$/);
  assert.ok(before.includes(task.target.statement));
  const proposal = 'omega only (newer, accepted.2)';
  const reply = submitBody(request, proposal + '\n').body;
  assert.deepEqual(reply, submitBody(request, proposal).body);
  assert.throws(() => submitBody(request, 'refl\naxiom pub fake : ⊥\n'));
  assert.throws(() => reviewBody(root, request, { ...reply, verified: true }));
  assert.throws(() => reviewBody(root, request, submitBody(request, 'axiom').body));
  assert.throws(() => reviewBody(root, request, foreign));
  const review = () => reviewBody(root, request, reply);
  const preview = review();
  assert.equal(preview.body.status, 'declaration-review');
  assert.deepEqual(preview.body.target, task.target);
  assert.equal(preview.body.verified, undefined);
  assert.equal(fs.readFileSync(name, 'utf8'), before);
  assert.equal((await gradeBody(root, request, reply)).body.status, 'stale');
  for (const edit of [before.replace('old < next', 'old ≤ next'), 'axiom pub fake : ⊥\n' + before,
    before.replace('pub trial-no-replay', 'abbrev trial-no-replay')]) {
    assert.notEqual(edit, before);
    fs.writeFileSync(name, edit);
    assert.equal(review().body.status, 'stale');
    fs.writeFileSync(name, before);
  }
  execFileSync('git', ['apply', '-'], { cwd: workspace, input: String(preview.body.patch) });
  assert.equal(fs.readFileSync(name, 'utf8'), before.replace('omega accepted.2', proposal));
  fs.appendFileSync(source, '\n');
  assert.equal((await gradeBody(root, request, reply)).body.status, 'stale');
});

test('engine proof tasks require a unique root module, a stable statement and a matching result kind', t => {
  const { root } = fixture(t);
  const issue = (id: string) => createBodyTask(root, 'declaration', id, 'alpha').body;
  for (const id of ['trial-no-replay', '../specs/Lib.antt:trial-no-replay', 'specs/Lib.antt:TrialFrame',
    'proofs/Lib.antt:trial-no-replay', 'specs/Lib.antt:trial-no-replay:1', 'specs/Unimported.antt:lemma']) {
    assert.throws(() => issue(id));
  }
  const req = issue('proofs/Lib.antt:checked_context');
  const alt = issue('specs/Lib.antt:trial-no-replay');
  const reply = submitBody(req, 'refl').body;
  const sub = reply.submission as object;
  assert.equal(reviewBody(root, alt, reply).body.status, 'stale');
  const view = reviewBody(root, req, reply).body;
  assert.match(String(view.patch), /^--- a\/engine\/proofs\/Lib.antt\n/);
  assert.throws(() => reviewBody(root, req, { ...reply, submission: { ...sub, schema: 'sidefang.function-result.v1' } }));
});
