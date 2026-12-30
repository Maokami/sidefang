import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { projectReview, summary } from '../tools/pr-review';

const script = path.resolve(__dirname, '../tools/pr-review.js');
const code = 'pub fn lookup(x: u8) -> u8\n    ensures { result ≡ x }\n{ x }';
const proof = 'pub lookup : lookup-needs\nlookup = record { returns = λ known. refl; }';

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-pr-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim();
  function write(file: string, text: string) {
    const dest = path.join(dir, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, text);
  }
  function commit() {
    git('add', '-A');
    git('-c', 'user.name=Sidefang', '-c', 'user.email=tests@example.org', 'commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  }
  git('init', '-q');
  write('app/src/lib.rt', code);
  write('app/proofs/Lib.antt', proof);
  write('app/BUILD', 'rattle_library(name = "app")');
  const base = commit();
  function run(head: string, policy: string[] = [], expected = 0) {
    const file = path.join(dir, 'summary');
    fs.rmSync(file, { force: true });
    const proc = spawnSync(process.execPath, [script, base, head, 'app', ...policy], {
      cwd: dir, env: { ...env, GITHUB_STEP_SUMMARY: file }, encoding: 'utf8', timeout: 15000,
    });
    assert.equal(proc.status, expected, proc.stderr);
    assert(!proc.stdout.includes(dir));
    return { report: JSON.parse(proc.stdout) as ReturnType<typeof projectReview>, markdown: fs.readFileSync(file, 'utf8') };
  }
  return { base, dir, write, run, commit, git };
}

test('the PR view reads exact raw commits and reports removed and added answers under a weaker contract', t => {
  const { base, dir, write, run, commit, git } = fixture(t);
  write('.gitattributes', 'app/BUILD export-ignore\napp/src/lib.rt export-ignore\n');
  write('app/BUILD', 'rattle_library(name = "app") # edited');
  write('app/src/lib.rt', code.replace('result ≡ x', 'result < 256'));
  write('app/proofs/Lib.antt', proof.replace('returns', 'renamed'));
  write('package.json', '{"scripts":{"install":"touch executed"}}');
  write('other```\u202E.md', 'untrusted');
  const head = commit();
  git('checkout', '-q', base);
  write('app/src/lib.rt', 'broken working copy');
  const { report, markdown } = run(head);
  assert.equal(report.schema, 'sidefang.pr-review.v1');
  assert.equal(report.base, base);
  assert.equal(report.head, head);
  assert.equal(report.verification.status, 'not-run');
  assert.equal(report.verification.commit, head);
  assert.equal(report.builds[0].file, 'app/BUILD');
  assert.deepEqual(report.answers.map(a => a.change), ['head-only', 'base-only']);
  assert(report.unknowns.includes('uncertain-answer-correspondence'));
  assert.match(markdown, /- app\/src\/lib\.rt:2  ensures \{ result ≡ x \}/);
  assert.match(markdown, /\+ app\/src\/lib\.rt:2  ensures \{ result < 256 \}/);
  assert.match(markdown, /added  lookup\/renamed/);
  assert.match(markdown, /removed  lookup\/returns/);
  assert.match(markdown, /app\/BUILD/);
  assert.match(markdown, /package\.json/);
  assert.equal(markdown.match(/```/g)?.length, 2);
  assert(!markdown.includes('\u202e'));
  assert(!fs.existsSync(path.join(dir, 'executed')));
  assert.equal(fs.readFileSync(path.join(dir, 'app/src/lib.rt'), 'utf8'), 'broken working copy');
});

test('an unsupported BUILD is visible even when the saved manifest cannot resolve it', t => {
  const { write, commit, run } = fixture(t);
  write('app/BUILD', 'rattle_library(name = "app", proved = False)');
  const head = commit();
  const { report, markdown } = run(head, ['--require-verified'], 1);
  assert.equal(report.comparison, 'unknown');
  assert(report.unknowns.includes('head:unresolved-inputs'));
  assert.equal(report.verification.status, 'unavailable');
  assert.match(markdown, /app\/BUILD/);
  assert.equal(run(head, ['--verify']).report.verification.status, 'unavailable');
});

test('links, missing commits and oversized blobs fail closed without reading the worktree', t => {
  const { dir, commit, run, write } = fixture(t);
  fs.symlinkSync('/does/not/exist', path.join(dir, 'app/src/linked.rt'));
  const link = commit();
  fs.unlinkSync(path.join(dir, 'app/src/linked.rt'));
  write('app/src/large.rt', 'x'.repeat(1024 * 1024 + 1));
  for (const head of [link, 'a'.repeat(40), commit()]) {
    const { report, markdown } = run(head);
    assert.equal(report.comparison, 'unknown');
    assert.equal(report.verification.status, 'not-run');
    assert.equal(report.coverage, null);
    assert.match(markdown, /No usable source comparison/);
  }
});

test('a stale comparison has no head verdict and untrusted text stays inside the summary fence', () => {
  const report = projectReview({ base: '1'.repeat(40), head: '2'.repeat(40), crate: 'app' },
    { status: 'stale', proofState: 'invalidated', comparison: 'unknown', unknowns: ['inputs-changed'] },
    true, [], ['\n```\n# fake verdict']);
  const text = summary(report);
  assert.equal(report.verification.status, 'unavailable');
  assert.match(text, /Comparison  stale/);
  assert(!text.includes('\n# fake verdict'));
  assert.equal(text.match(/```/g)?.length, 2);
});
