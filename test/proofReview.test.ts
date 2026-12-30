import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { ProofGoals } from '../goals';
import { crateDigest, toolchainDigest } from '../proofIdentity';
import { repairContract } from '../contractRepair';
import { readReceipt } from '../receipt';
import { proposals, compareCandidates } from '../proofCandidates';
import { SavedQueries, result } from '../savedQueries';
import { reviewProofs } from '../proofReview';
import { projectReview } from '../tools/pr-review';
import { crateIndex } from '../analysis';
import { compareReview, reviewTarget, verifyReview } from '../reviewState';

const code = [
  '#[total]',
  'pub fn lookup(x: u8) -> u8',
  '  requires limit { x < 8 }',
  '  ensures { result ≡ x }',
  '{ x }',
].join('\n');
const proof = 'pub lookup : lookup-needs\nlookup = record { returns = λ known. ?answer; }';

function write(root: string, name: string, value: string) {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value);
}

function fixture(t: TestContext) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-review-')));
  const base = path.join(dir, 'base/app'), head = path.join(dir, 'head/app');
  const toolchain = path.join(dir, 'compiler');
  for (const root of [base, head]) {
    write(root, 'BUILD', 'rattle_library(name = "app", deps = ["//dep"])');
    write(root, 'src/lib.rt', code);
    write(root, 'proofs/Lib.antt', proof);
    write(root, '../dep/BUILD', 'rattle_library(name = "dep", deps = ["//common"])');
    write(root, '../dep/src/lib.rt', 'fn get() {}');
    write(root, '../common/BUILD.bazel', 'rattle_library(name = "common")');
    write(root, '../common/src/lib.rt', 'fn value() {}');
  }
  write(toolchain, 'toolchain/steps/theorem.args', [
    'theorem', '--logic', 'std=logic/src', '--checked-logic', 'checked', '--logic-hashes', 'logic.hashes',
    '--interface', 'std.rti', '--contracts', 'std.contracts',
  ].join('\n'));
  const inputs = ['bin/rattle', 'SHA256SUMS', 'UPSTREAM_COMMIT', ...[
    'logic/src/Lib.antt', 'checked/Lib.oantt', 'logic.hashes', 'std.rti', 'std.contracts', 'std.contracts.below',
  ].map(name => 'toolchain/root/' + name)];
  for (const file of inputs) write(toolchain, file, 'original');
  const env = { PROOFLINE_TOOLCHAIN: toolchain, SIDEFANG_BASE_WORKSPACE: path.dirname(base),
    PROOFLINE_WORKSPACE: path.dirname(head) };
  for (const [name, value] of Object.entries(env)) {
    const old = process.env[name];
    process.env[name] = value;
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, base, head, toolchain, inputs };
}

async function report(base: string, head: string, verify = false) {
  const view = await reviewProofs(base, head, verify);
  assert('base' in view && view.base && view.head);
  assert(!('verified' in view));
  return view;
}

test('content identities survive relocation and detect raw bytes, transitive BUILD files and actual logic', t => {
  const { base, head, dir, toolchain, inputs } = fixture(t);
  const saved = crateDigest(head);
  assert.equal(saved, crateDigest(base, path.dirname(base)));
  for (const file of ['src/lib.rt', 'proofs/Lib.antt', 'BUILD', '../common/BUILD.bazel', '../common/src/lib.rt']) {
    const raw = fs.readFileSync(path.join(head, file), 'utf8');
    write(head, file, raw + '\r\n');
    const crlf = crateDigest(head);
    assert.notEqual(saved, crlf);
    write(head, file, raw + '\n');
    assert.notEqual(crlf, crateDigest(head));
    write(head, file, raw);
  }
  const expected = toolchainDigest(toolchain);
  fs.cpSync(toolchain, path.join(dir, 'copy'), { recursive: true });
  assert.equal(expected, toolchainDigest(path.join(dir, 'copy')));
  for (const file of inputs) {
    write(toolchain, file, 'modified');
    assert.notEqual(expected, toolchainDigest(toolchain), file);
    write(toolchain, file, 'original');
  }
  fs.unlinkSync(path.join(toolchain, 'toolchain/root/std.rti'));
  assert.throws(() => toolchainDigest(toolchain));
});

test('answer-only repair keeps a reproducible source report separate from fresh head verification', async t => {
  const { base, head } = fixture(t);
  write(head, 'proofs/Lib.antt', proof.replace('?answer', 'refl'));
  const verify = t.mock.method(ProofGoals.prototype, 'verify', async () =>
    ({ passed: true, detached: false, status: 'fixture' }));
  const view = await report(base, head);
  assert.equal(view.comparison, 'observed');
  assert.equal(view.base.inventory.counts.source, 1);
  assert.equal(view.head.inventory.counts.source, 0);
  assert.notEqual(view.base.revision, view.head.revision);
  assert.deepEqual(view, await report(base, head));
  assert.equal(view.answers[0].change, 'text-changed');
  assert.equal(view.files[0].outsideRecordBodies, 'same');
  assert.equal(view.coverage.generatedObligations, 'unknown');
  assert.equal(verify.mock.callCount(), 0);
  for (let n = 1; n <= 2; n++) {
    const checked = await report(base, head, true);
    assert.equal(checked.verification?.status, 'verified');
    assert.equal(checked.verification?.scope, 'crate');
    const inputs = { base: 'a'.repeat(40), head: 'b'.repeat(40), crate: 'app' };
    const pr = projectReview(inputs, checked, true);
    assert.deepEqual(pr.verification, { status: 'verified', commit: inputs.head,
      revision: checked.head.revision, scope: 'crate', dependencies: 'contracts' });
    assert.equal(projectReview(inputs, checked, false).verification.status, 'not-run');
    assert(!('verified' in pr));
    assert.equal(verify.mock.callCount(), n);
  }
});

test('contract edits, proof context and dependency edits remain visible with identical answer text', async t => {
  const { base, head } = fixture(t);
  write(head, 'src/lib.rt', code.replace('x < 8', 'x < 4').replace('result ≡ x', 'result < 256'));
  write(head, 'proofs/Invariants.antt', 'abbrev pub lookup : lookup-given');
  write(head, 'proofs/Impls/Types.antt', '-- changes');
  write(head, 'specs/Lib.antt', '-- changes');
  write(head, 'lemmas/Lib.antt', '-- changes');
  write(head, 'proofs/Lib.antt', '-- helper\n' + proof);
  write(head, '../common/src/lib.rt', 'fn changed() {}');
  const view = await report(base, head);
  assert.equal(view.answers[0].change, 'text-identical');
  assert.deepEqual(view.contracts[0].head.map(c => c.text),
    ['#[total]', 'requires limit { x < 4 }', 'ensures { result < 256 }']);
  assert.deepEqual(view.files.map(f => f.kind).sort(),
    ['dependency', 'impl', 'implementation', 'invariant', 'lemma', 'proof', 'specification']);
  assert(view.files.every(f => f.outsideRecordBodies === 'changed-or-unknown'));
  assert(view.unknowns.includes('different-build-or-dependencies'));
});

test('repeated calls and interacting answers cannot silently disappear or be identified by occurrence', async t => {
  const { base, head } = fixture(t);
  const calls = 'fn count(x: u8) -> u8 { count(x); count(x) }';
  const record = 'pub count : count-needs\ncount = record { first = λ known. ?one; second = λ known. ?two; }';
  for (const root of [base, head]) {
    write(root, 'src/lib.rt', calls);
    write(root, 'proofs/Lib.antt', record);
  }
  write(head, 'src/lib.rt', calls.replace('count(x); ', ''));
  write(head, 'proofs/Lib.antt', record.replace('?one', 'omega').replace(' second = λ known. ?two;', ''));
  const reduced = await report(base, head);
  assert.equal(reduced.comparison, 'unknown');
  assert.deepEqual(reduced.answers.map(a => a.change), ['text-changed', 'base-only']);
  assert(reduced.files.some(f => f.kind === 'implementation'));
  write(head, 'proofs/Lib.antt', record.replace('second', 'renamed'));
  assert.deepEqual((await report(base, head)).answers.map(a => a.change), ['text-identical', 'head-only', 'base-only']);
  write(head, 'proofs/Lib.antt', record.replace('second', 'first'));
  const duplicate = await report(base, head);
  assert.equal(duplicate.comparison, 'unknown');
  assert.equal(duplicate.answers[0].change, 'duplicate');
  assert.equal(duplicate.answers[0].head.length, 2);
});

test('missing coverage, unreadable sources and empty inventories cannot report success', async t => {
  const { base, head } = fixture(t);
  await assert.rejects(reviewProofs(base, base), /separate/);
  write(head, 'proofs/Lib.antt', '');
  const empty = await report(base, head);
  assert.equal(empty.comparison, 'unknown');
  assert.equal(empty.head.fields, 0);
  write(head, 'proofs/Lib.antt', '?hole '.repeat(501));
  const partial = await report(base, head);
  assert.equal(partial.comparison, 'unknown');
  assert(partial.head.inventory.truncated);
  assert.equal(partial.head.inventory.counts.source, 501);
  fs.symlinkSync('Lib.antt', path.join(head, 'proofs/Link.antt'));
  const invalid = await reviewProofs(base, head, true);
  assert.equal(invalid.comparison, 'unknown');
  assert(!('verification' in invalid));
});

test('editing either worktree or replacing the checker while verifying revokes the whole report', async t => {
  const { base, head, toolchain } = fixture(t);
  const verify = t.mock.method(ProofGoals.prototype, 'verify');
  for (const file of [path.join(base, 'proofs/Lib.antt'), path.join(head, '../dep/src/lib.rt'),
    path.join(toolchain, 'toolchain/root/checked/Lib.oantt')]) {
    verify.mock.mockImplementationOnce(async () => {
      fs.appendFileSync(file, ' ');
      return { passed: true, detached: false, status: 'obsolete' };
    });
    const result = await reviewProofs(base, head, true);
    assert.equal(result.status, 'stale');
    assert(!('verification' in result));
  }
});

// Requires only the pinned files and toolchain. No compiler or Docker launch.
if (process.env.SIDEFANG_REVIEW_FIXTURES === '1') {
  test('replay four saved answer edits against two independent checkout snapshots', async t => {
    const { fixtures, examples } = require('../tools/bench-incremental') as typeof import('../tools/bench-incremental');
    const { RATTLE_ROOT, PROOFLINE_TOOLCHAIN } = process.env;
    assert(RATTLE_ROOT && PROOFLINE_TOOLCHAIN);
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-rattle-review-')));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    for (const key of ['SIDEFANG_BASE_WORKSPACE', 'PROOFLINE_WORKSPACE']) {
      const sub = path.join(dir, key);
      fs.mkdirSync(sub);
      const old = process.env[key];
      process.env[key] = fixtures(sub, RATTLE_ROOT);
      t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
    }
    const controls = [['separate/a', 'Lib.antt', 'returns'], ['separate/b', 'Lib.antt', 'returns']];
    for (const [project, file, name] of [...examples, ...controls]) {
      const base = path.join(process.env.SIDEFANG_BASE_WORKSPACE!, 'tests/programs', project);
      const head = path.join(process.env.PROOFLINE_WORKSPACE!, 'tests/programs', project);
      const target = path.join(base, 'proofs', file);
      const source = fs.readFileSync(target, 'utf8');
      fs.writeFileSync(target, source.replace(new RegExp('(' + name + ' = λ known\\.)[^;]+;'), '$1 ?target;'));
      const start = performance.now();
      const first = await report(base, head);
      const end = performance.now();
      assert.deepEqual(await report(base, head), first);
      fs.writeFileSync(target, source);
      t.diagnostic(JSON.stringify({ project, unknowns: first.unknowns, fields: first.answers.length,
        ms: Math.round(end - start), repeatMs: Math.round(performance.now() - end) }));
      assert.equal(first.answers.filter(entry => entry.change === 'text-changed').length, 1);
      assert.equal(first.files[0].outsideRecordBodies, 'same');
      if (controls.some(row => row[0] === project)) assert.equal(first.comparison, 'observed');
      else assert.equal(first.comparison, 'unknown');
    }
  });
}

test('isolated candidate lanes preserve author order and start no edit or theorem verdict', async t => {
  const { head } = fixture(t);
  const choices = [{ id: 'a', term: 'first' }, { id: 'b', term: 'second' }];
  for (const bad of [[], [choices[0], choices[0]], [ { ...choices[0], apply: true } ],
    Array.from({ length: 9 }, (_, i) => ({ id: String(i), term: 'too-many' }))])
    assert.throws(() => proposals(bad));
  await assert.rejects(compareCandidates(head, 'proof', choices, 3));
  const owners = new Set<SavedQueries>();
  t.mock.method(SavedQueries.prototype, 'check', async function(this: SavedQueries, input: { command: string; term: string }) {
    assert.equal(input.command, 'try');
    owners.add(this);
    if (input.term === 'first') await new Promise(resolve => setImmediate(resolve));
    return result(0, input.term === 'first' ? 'rejected' : 'passed', { scope: 'temporary' });
  });
  const comparison = await compareCandidates(head, 'proof', choices, 2);
  assert.equal(owners.size, 2);
  assert.deepEqual(comparison.body.passed, ['b']);
  assert.equal(comparison.body.verified, undefined);
  assert.deepEqual((comparison.body.results as { id: string }[]).map(x => x.id), ['a', 'b']);
});

test('changing only the goal reader invalidates all candidate results', async t => {
  const { head, toolchain } = fixture(t);
  const check = t.mock.method(SavedQueries.prototype, 'check', async () => {
    write(toolchain, 'goal-reader', 'a new reader');
    return result(0, 'passed', { scope: 'temporary' });
  });
  const r = await compareCandidates(head, 'proof', [{ id: 'a', term: 'foo' }, { id: 'b', term: 'bar' }]);
  assert.equal(r.body.status, 'stale');
  assert.equal(r.body.results, undefined);
  assert.equal(check.mock.callCount(), 1);
});

test('changing the dependency during exploration discards the entire comparison', async t => {
  const { head } = fixture(t);
  t.mock.method(SavedQueries.prototype, 'check', async () => {
    write(head, '../common/src/lib.rt', 'fn replacement() {}');
    return result(0, 'passed', { scope: 'temporary' });
  });
  const r = await compareCandidates(head, 'proof', [{ id: 'a', term: 'foo' }]);
  assert.equal(r.body.status, 'stale');
  assert.equal(r.body.results, undefined);
});

test('receipt replay actually calls the checker, input drift refuses it before dispatch', async t => {
  const { head } = fixture(t);
  const checked = t.mock.method(ProofGoals.prototype, 'verify', async () => ({
    status: 'ok', detached: false, passed: true,
  }));
  const session = new SavedQueries(head);
  t.after(() => session.dispose());
  const first = await session.check({ command: 'verify', receipt: true });
  const receipt = readReceipt(first.body);
  assert.equal((await session.check({ command: 'verify', replay: receipt })).body.replayed, true);
  write(head, '../common/src/lib.rt', 'fn replacement() {}');
  assert.equal((await session.check({ command: 'verify', replay: receipt })).body.status, 'stale');
  assert.equal(checked.mock.callCount(), 2);
});

test('repair replaces only direct uses of one renamed label and never writes or verifies head', async t => {
  const { head, base } = fixture(t);
  const answer = proof.replace('?answer', 'known.requires.limit');
  for (const dir of [head, base]) write(dir, 'proofs/Lib.antt', answer);
  write(head, 'src/lib.rt', code.replace('limit', 'below'));
  const verify = t.mock.method(ProofGoals.prototype, 'verify', async (_a: unknown, _b: unknown, _c: unknown,
    candidate: { text: string }) => {
    assert.equal(candidate.text, answer.replace('.limit', '.below'));
    return { passed: true, detached: false, status: 'temporary' };
  });
  const repair = await repairContract(base, head);
  assert.equal(verify.mock.callCount(), 1);
  assert.equal(repair.body.status, 'repair');
  assert.equal(repair.body.verified, undefined);
  assert.equal(repair.body.proofState, 'preview');
  assert.equal(fs.readFileSync(path.join(head, 'proofs/Lib.antt'), 'utf8'), answer);
  write(head, 'src/lib.rt', code.replace('limit', 'below').replace('8', '9'));
  assert.equal((await repairContract(base, head)).body.status, 'unresolved');
  write(head, 'src/lib.rt', code.replace('limit', 'below'));
  for (const dir of [head, base]) write(dir, 'proofs/Lib.antt', answer.replace('λ known.', 'λ known. λ known.'));
  assert.equal((await repairContract(base, head)).body.edits, undefined);
  assert.equal(verify.mock.callCount(), 1);
});

test('repair a direct caller field, preserving the helper and unrelated field names', async t => {
  const { head, base } = fixture(t);
  const source = code + '\nfn caller() -> u8 { lookup(1) }';
  const answer = proof.replace('?answer', 'known.requires.limit') +
    '\npub caller : caller-needs\ncaller = record { lookup-requires-clause-limit = λ _. limit; other = λ _. limit; }';
  for (const dir of [head, base]) {
    write(dir, 'src/lib.rt', source);
    write(dir, 'proofs/Lib.antt', answer);
  }
  write(head, 'src/lib.rt', source.replace('limit', 'below'));
  const verify = t.mock.method(ProofGoals.prototype, 'verify', async (_a: unknown, _b: unknown, _c: unknown,
    candidate: { text: string }) => {
    assert.equal(candidate.text, answer.replace('.limit', '.below').replace('clause-limit', 'clause-below'));
    return { passed: true, detached: false, status: 'temporary' };
  });
  assert.equal((await repairContract(base, head)).body.status, 'repair');
  assert.equal(verify.mock.callCount(), 1);
});

test('do not rewrite a projection after an undelimited answer equation', async t => {
  const { head, base } = fixture(t);
  const equations = 'pub lookup-returns : Type\nlookup-returns known = known.requires.limit\nunrelated known = known.requires.limit';
  for (const dir of [head, base]) write(dir, 'proofs/Lib.antt', equations);
  write(head, 'src/lib.rt', code.replace('limit', 'below'));
  const verify = t.mock.method(ProofGoals.prototype, 'verify');
  const response = await repairContract(base, head);
  assert.equal(response.body.status, 'unresolved');
  assert.equal(response.body.edits, undefined);
  assert.equal(verify.mock.callCount(), 0);
});

test('refuse an unchecked rename and discard a proposal after any input change', async t => {
  const { head, base } = fixture(t);
  for (const dir of [head, base]) write(dir, 'proofs/Lib.antt', proof.replace('?answer', 'known.requires.limit'));
  write(head, 'src/lib.rt', code.replace('limit', 'below'));
  let count = 0;
  t.mock.method(ProofGoals.prototype, 'verify', async () => {
    count++;
    if (count === 2) write(base, '../dep/src/lib.rt', 'fn changed() {}');
    return { passed: count === 2, detached: false, status: 'test' };
  });
  assert.equal((await repairContract(base, head)).body.edits, undefined);
  assert.equal((await repairContract(base, head)).body.status, 'stale');
});

test('review binds an edited proof to the saved crate and independently replays only its receipt', async t => {
  const { base, head, toolchain } = fixture(t);
  const file = 'proofs/Lib.antt';
  const before = crateIndex().graph(head, undefined, true);
  const answer = before.files.find(f => f.doc.uri.endsWith(file))!;
  const text = proof.replace('?answer', 'refl');
  const range = answer.range(proof.indexOf('?answer'), 7);
  const view = reviewTarget(head, before, answer, range, 1, 'claim\nknown : Facts', 'local', 'refl', text);
  assert.equal(view.scope.owner, 'lookup');
  assert.equal(view.scope.field, 'returns');
  assert.deepEqual(view.binding, ['known : Facts']);
  assert(view.expected);
  assert.notEqual(view.expected.sources, crateDigest(head));
  const verify = t.mock.method(ProofGoals.prototype, 'verify', async () =>
    ({ passed: true, detached: false, status: 'fixture' }));
  const cancel = new AbortController();
  const run = (expected: unknown, previous?: unknown) => verifyReview(head,
    crateIndex().graph(head, undefined, true).files, previous ? 'replay' : 'verify',
    expected, previous, () => true, cancel.signal);
  assert.equal((await run(view.expected)).status, 'stale');
  write(head, file, text);
  assert.equal(crateDigest(head), view.expected.sources);
  for (const mismatch of [{ scope: 'file' }, { crate: 'other' }, { sidefang: 'older' }, { engine: '0'.repeat(64) }])
    assert.equal((await run({ ...view.expected, ...mismatch })).status, 'stale');
  assert.equal(verify.mock.callCount(), 0);
  const saved = await run(view.expected);
  assert('result' in saved && saved.result);
  assert.equal(saved.result.replayed, false);
  assert.equal((await run(view.expected, { ...saved.result, verified: false })).status, 'stale');
  assert.equal((await run(view.expected, { ...saved.result, receipt: { ...view.expected, crate: 'another' } })).status, 'stale');
  assert.equal(verify.mock.callCount(), 1);
  const replay = await run(view.expected, saved.result);
  assert('result' in replay && replay.result?.replayed);
  assert.equal(verify.mock.callCount(), 2);
  write(head, '../dep/src/lib.rt', 'fn g() {}');
  assert.equal((await run(view.expected, saved.result)).status, 'stale');
  write(head, '../dep/src/lib.rt', 'fn get() {}');
  write(toolchain, 'bin/rattle', 'different');
  assert.equal((await run(view.expected, saved.result)).status, 'stale');
  write(toolchain, 'bin/rattle', 'original');
  assert.equal(verify.mock.callCount(), 2);
  const diff = await compareReview(base, head);
  assert('rows' in diff && diff.rows?.length === 0);
  write(base, 'src/lib.rt', code.replace('x < 8', 'x < 7'));
  const contracts = await compareReview(base, head);
  assert(contracts.rows?.some(row => row.sign === '-' && row.text.includes('x < 7')));
  assert(contracts.rows?.some(row => row.sign === '+' && row.text.includes('x < 8')));
  assert.equal(contracts.coverage?.generatedObligations, 'unknown');
  verify.mock.mockImplementation(async () => {
    write(head, file, text + '\n');
    return { passed: true, detached: false, status: 'old' };
  });
  assert.equal((await run(view.expected)).status, 'stale');
  write(head, file, text);
  cancel.abort();
  assert.equal((await run(view.expected)).status, 'stale');
  assert.equal(verify.mock.callCount(), 3);
});

test('a late contract change survives the review panel limit and repeated identical clauses', async t => {
  const { base, head } = fixture(t);
  const prefix = Array.from({ length: 45 }, (_, i) => 'fn sample' + i + '() ensures { true } {}\n').join('');
  write(base, 'src/lib.rt', prefix + code);
  write(head, 'src/lib.rt', prefix + code.replace('x < 8', 'x < 9'));
  const diff = await compareReview(base, head);
  assert.equal(diff.truncated, false);
  assert.deepEqual(diff.rows?.map(row => [row.sign, row.text]), [
    ['-', 'requires limit { x < 8 }'], ['+', 'requires limit { x < 9 }'],
  ]);
});

test('one changed postcondition can point to comparable return proofs without claiming an edit', async t => {
  const { head, base } = fixture(t);
  const next = code.replace('result ≡ x', '(result ≡ x) × (result < 8)');
  const related = next.replace('lookup', 'similar').replace(/\bx\b/g, 'z').replaceAll('< 8', '< 12');
  const other = related.replace('similar', 'other').replace('result < 12', 'result > 12');
  const answers = [proof.replace('?answer', 'refl'),
    proof.replaceAll('lookup', 'similar').replace('?answer', '(refl, known.requires.limit)'),
    proof.replaceAll('lookup', 'other').replace('?answer', 'refl')].join('\n\n');
  const initialize = (text: string) => {
    for (const dir of [head, base]) {
      write(dir, 'src/lib.rt', [dir === head ? next : code, related, other].join('\n\n'));
      write(dir, 'proofs/Lib.antt', text);
    }
  };
  initialize(answers);
  const verify = t.mock.method(ProofGoals.prototype, 'verify', async () => { throw Error('must not run'); });
  const inspect = async () => {
    const reply = await repairContract(base, head);
    assert.equal(reply.body.status, 'unresolved');
    assert.equal(reply.body.edits, undefined);
    assert.equal(reply.body.verified, undefined);
    return reply.body.guidance;
  };
  assert.deepEqual(await inspect(), {
    evidence: 'source', base: crateDigest(base, path.dirname(base)), head: crateDigest(head),
    owner: 'lookup', field: 'returns', source: 'src/lib.rt',
    before: 'ensures { result ≡ x }', after: 'ensures { (result ≡ x) × (result < 8) }',
    examples: [{ owner: 'similar', file: 'proofs/Lib.antt', line: 5, term: '(refl, known.requires.limit)' }],
  });
  write(head, 'proofs/Lib.antt', answers + '\n');
  assert.equal(await inspect(), undefined);
  initialize(answers.replace('λ known. (refl, known.requires.limit)', 'λ p. (refl, p.requires.limit)'));
  assert.equal(await inspect(), undefined);
  initialize(answers.replace('(refl, known.requires.limit)', '?missing'));
  assert.equal(await inspect(), undefined);
  initialize(answers);
  write(head, 'src/lib.rt', [next.replace('x < 8', 'x < 4'), related, other].join('\n\n'));
  assert.equal(await inspect(), undefined);
  for (const [left, right] of [['Vec<u8>', 'Vec<u16>'], ['foo::A', 'foo::B']]) {
    for (const dir of [head, base]) {
      const source = (dir === head ? next : code).replace('-> u8', '-> ' + left);
      write(dir, 'src/lib.rt', [source, related.replace('-> u8', '-> ' + right)].join('\n\n'));
    }
    assert.equal(await inspect(), undefined);
  }
  assert.equal(verify.mock.callCount(), 0);
});
