import test from 'node:test';
import assert from 'node:assert/strict';
import { application, describeApplication, proofModule, readApplication, sourceDigest } from '../application';

const own = 'Rattle-app-crate-proofs.Lib';
const original = 'pub f : T\nf = λ é. rw ?x a\n';
const hole = { start: { line: 1, character: 12 }, end: { line: 1, character: 14 } };
const asked = application('proofs/Lib.antt', original, hole, 'g ?rest')!;
const at = (part: string): [number, number] => {
  const start = Buffer.byteLength(asked.text.slice(0, asked.text.indexOf(part)));
  return [start, start + Buffer.byteLength(part)];
};
const goal = (change = {}) => ({
  id: 'f/?1', name: null, span: [asked.from, asked.to], goal: { glued: 'A ≡ B' }, unreachable: null,
  context: [{ name: 'é', type: { glued: 'A' }, in_scope: true }, { name: 'old', type: null, in_scope: false }],
  probe: { fits: true, error: null }, counted: false, cut: false, ...change,
});
const later = (change = {}) =>
  goal({ id: 'f/?2', name: 'rest', span: at('?rest'), goal: { glued: 'A' }, probe: null, ...change });
const decl = (change = {}) => ({
  name: 'f', status: 'has-holes', span: [10, 11], goals: [goal()], otherGoals: 0, obligations: 0, errors: [],
  unjudged: [], ...change,
});
const report = (change = {}) => ({
  schema: 'sidefang.application.v1', module: own, source: sourceDigest(Buffer.from(asked.text)),
  asked: [asked.from, asked.to], placed: [asked.from, asked.to], stopped: false, faults: 0, unusable: 0,
  strays: 0, decls: [decl()], names: [{ span: at('g'), kind: 'item', items: ['lib.M.g'] }], ...change,
});
const read = (change = {}) => readApplication(JSON.stringify(report(change)), asked, own);
const goals = (...rows: object[]) => read({ decls: [decl({ goals: rows })] });

test('a term replaces only its hole and keeps UTF-8 offsets', () => {
  assert.equal(asked.text, 'pub f : T\nf = λ é. rw {! g ?rest !} a\n');
  assert.equal(Buffer.from(asked.text).subarray(asked.from, asked.to).toString(), '{! g ?rest !}');
  for (const term of ['', ' ', 'a !} b', '{! a', 'a -- b', '{- a', 'a\nb'])
    assert.equal(application('proofs/Lib.antt', original, hole, term), undefined, term);
  assert.throws(() => application('proofs/Lib.antt', original, { ...hole, start: { line: 1, character: 10 } }, 'g'));
});

test('the source digest follows the AnTT envelope', () => {
  // Computed outside this program: SHA-256 of the 64-bit little-endian length, then the bytes.
  assert.equal(sourceDigest(Buffer.from('a = λ x. {! b !}\n')), 'sha256:82877b186c1385b65d2f8c49892e7ec6bed3883e2be49bff94fbb94a08fe562c');
});

test('only a finished term on every branch fits', () => {
  const closed = application('proofs/Lib.antt', original, hole, 'g value')!;
  assert.equal(closed.to, asked.to);
  const checked = (...rows: object[]) => readApplication(JSON.stringify(report({
    source: sourceDigest(Buffer.from(closed.text)), decls: [decl({ goals: rows })],
  })), closed, own);
  const found = checked(goal());
  assert.equal(found.kind, 'fits');
  assert.deepEqual(found.before, [{ id: 'f/?1', claim: 'A ≡ B', context: ['é : A'] }]);
  assert.deepEqual(found.names, [{ text: 'g', kind: 'item', items: ['lib.M.g'] }]);
  assert.equal(checked(goal(), goal({ id: 'f/?1.1' })).kind, 'fits');
  assert.equal(checked(goal(), goal({ id: 'f/?1.1', probe: null })).kind, 'undecided');
  assert.equal(checked(goal({ probe: { fits: true, error: 'conflicting error' } })).kind, 'undecided');
  assert.equal(checked(goal({ probe: { fits: true, error: null, refusal: {} } })).kind, 'undecided');
});

test('a term with open goals lists them and never says it fits', () => {
  assert.equal(read().kind, 'undecided', 'the checker omitted the written ?rest');
  assert.equal(goals(goal(), later({ span: at('g') })).kind, 'undecided');
  const found = goals(goal(), later());
  assert.equal(found.kind, 'goals');
  assert.deepEqual(found.after.map((it) => [it.name, it.claim]), [['rest', 'A']]);
  const lines = describeApplication(found).join('\n');
  assert.doesNotMatch(lines, /\bfits\b/);
  assert.match(lines, /Before · A ≡ B\nAfter \?rest · A/);
  // The report does not pair a later goal with one of several branches.
  const split = goals(goal(), goal({ id: 'f/?1.1' }), later());
  assert.deepEqual([split.kind, split.after], ['undecided', []]);
});

test('a refusal on one branch decides, and its inner goals are dropped', () => {
  const refusal = { kind: 'TypeMismatch', span: at('g'), expected: 'A', actual: 'B' };
  const probe = { fits: false, error: 'no', refusal };
  const found = goals(goal(), goal({ id: 'f/?1.1', probe }), later());
  assert.deepEqual([found.kind, found.reason, found.expected, found.actual, found.after],
    ['refused', 'TypeMismatch', 'A', 'B', []]);
});

test('anything the checker leaves open stays undecided', () => {
  const open: [string, object][] = [
    ['unchecked', { decls: [decl({ goals: [goal({ probe: { fits: true, unchecked: 'a blank' } })] })] }],
    ['owed', { decls: [decl({ goals: [goal({ probe: { fits: true, owed: [{}] } })] })] }],
    ['abridged', { decls: [decl({ goals: [goal({ probe: { fits: true, abridged: true } })] })] }],
    ['unreachable', { decls: [decl({ goals: [goal({ unreachable: 'i = 0' })] })] }],
    ['counted', { decls: [decl({ goals: [goal({ counted: true, goal: null })] })] }],
    ['counted inside', { decls: [decl({ goals: [goal(), later({ counted: true, goal: null })] })] }],
    ['limit', { decls: [decl({ goals: [goal({ cut: true })] })] }],
    ['no goal', { decls: [decl({ goals: [] })] }],
    ['no place', { decls: [decl({ goals: [goal(), goal({ id: 'f/?3', span: null })] })] }],
    ['note', { decls: [decl({ unjudged: [[asked.from, asked.to]] })] }],
    ['other error', { decls: [decl({ errors: [{}] })] }],
    ['status', { decls: [decl({ status: 'rejected' })] }],
    ['blank', { decls: [decl({ obligations: 1 })] }],
    ['no owner', { decls: [] }],
    ['two owners', { decls: [decl(), decl()] }],
    ['stray', { strays: 1 }],
    ['stopped', { stopped: true }],
    ['fault', { faults: 1 }],
    ['unusable', { unusable: 1 }],
  ];
  for (const [name, change] of open) {
    const found = read(change);
    assert.equal(found.kind, 'undecided', name);
    assert.deepEqual(found.after, [], name);
    assert.ok(found.reason, name);
  }
});

test('a report about another text, module or place is an error', () => {
  const plain = 'sha256:' + '0'.repeat(64);
  for (const change of [
    { schema: 'sidefang.application.v2' }, { module: 'Rattle-app-crate-proofs' }, { source: plain },
    { asked: [asked.from, asked.to + 1] }, { placed: null }, { placed: [0, 3] }, { strays: undefined },
    { decls: [decl({ goals: [goal(), goal()] })] }, { decls: [decl({ goals: [goal({ counted: undefined })] })] },
    { decls: [decl({ goals: [goal({ probe: { fits: 'yes' } })] })] }, { names: [{ span: [5, 2], kind: 'item', items: [] }] },
  ]) assert.throws(() => read(change), /Unusable application report/, JSON.stringify(change).slice(0, 80));
  assert.throws(() => readApplication('{', asked, own));
});

test('only authored proof modules have a name', () => {
  assert.equal(proofModule('app', 'proofs/Nodes.antt'), 'Rattle-app-crate-proofs.Nodes');
  assert.equal(proofModule('app', 'proofs/Lib.antt'), 'Rattle-app-crate-proofs');
  assert.equal(proofModule('app', 'proofs/a/Lib.antt'), 'Rattle-app-crate-proofs.a');
  for (const file of ['proofs/Impls.antt', 'proofs/Invariants/A.antt', 'specs/Lib.antt', 'proofs/../a.antt'])
    assert.equal(proofModule('app', file), undefined, file);
});
