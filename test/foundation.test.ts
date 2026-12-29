import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import { parseFoundationObligations, parseFoundationProve, selectFoundationGoals } from '../foundation';
import { corpus } from './operationCorpus';

const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const report = (...obligations: unknown[]) => parseFoundationObligations(JSON.stringify({ format: 1, obligations }));
const file = 'src/main.rt';
const base = { function: 'impl-Node-sum', answered: true, precision: 'operation' };
const site = (goal: string, start: number, end: number, a: number, b: number) => ({
  ...base, goal, span: { file, start, end }, focus: { start: a, end: b },
});

// Byte offsets from the handwritten #820 report. Preserve the file prefix length in this excerpt.
const source = Buffer.from(' '.repeat(1083) + 'total += self.children.at(index).sum();');
const addition = site('overflow_add-total', 1083, 1121, 1089, 1091);
const vec = report(site('at-requires', 1092, 1115, 1106, 1108),
  site('sum-requires', 1092, 1121, 1116, 1119), site('sum-smaller', 1092, 1121, 1116, 1119), addition);

test('Foundation keeps both goals for the same call, with exact focus before enclosing span', () => {
  const at = (n: number) => selectFoundationGoals(vec, file, source, n, digest(source));
  assert.equal(at(1116).status, 'focus');
  assert.equal(at(1119).status, 'span');
  for (const n of [1116, 1119])
    assert.deepEqual(at(n).goals.map(x => x.goal), ['sum-requires', 'sum-smaller']);
  assert.deepEqual(at(1090).goals.map(x => x.goal), ['overflow_add-total']);
  assert.deepEqual(at(1106).goals.map(x => x.goal), ['at-requires']);
  assert.equal(at(1121).status, 'none');
  assert.equal('verified' in at(1090).goals[0], false);
});

test('Foundation distinguishes repeated calls, Unicode bytes and multiline arguments', () => {
  const probe = corpus.find(c => c.program === 'probe')!;
  const bytes = fs.readFileSync('test/corpus/operation-links-v1/' + probe.file);
  assert.equal(digest(bytes), probe.hash);
  const entries = [134, 149, 168].map((start, i) => ({
    function: 'repeat', goal: ['child-requires', 'child-2-requires', 'child-3-requires'][i],
    span: { file: probe.file, start, end: i === 2 ? 185 : start + 8 },
    focus: { start, end: start + 5 }, precision: 'operation', answered: false,
  }));
  const repeated = report(...entries);
  for (const [i, position] of [134, 149, 183].entries()) {
    const match = selectFoundationGoals(repeated, probe.file, bytes, position, probe.hash);
    assert.deepEqual(match.goals, [entries[i]]);
    assert.equal(match.status, i === 2 ? 'span' : 'focus');
  }
});

test('Foundation preserves nested owners, generated precision and unlocated obligations', () => {
  const block = site('async-block-requires', 1, 80, 1, 6);
  const inner = { ...site('overflow_add-result', 40, 51, 45, 46), function: 'main-closure-1-async-block' };
  const entries = report({ ...block, function: 'main' }, inner,
    { ...base, goal: 'derive-copy', precision: 'macro', span: { file, start: 80, end: 86 } },
    { function: 'main', goal: 'implicit', answered: false });
  const at = (n: number) => selectFoundationGoals(entries, file, source, n, digest(source));
  assert.deepEqual(at(45).goals, [inner]);
  assert.equal(at(50).goals[0].function, inner.function);
  assert.equal(at(1).goals[0].function, 'main');
  assert.equal(at(80).goals[0].precision, 'macro');
  assert.equal(entries.obligations[3].span, undefined);
  assert.equal(at(86).status, 'none');
});

test('Foundation refuses stale or missing provenance, even for in-bounds offsets', () => {
  const edited = Buffer.concat([Buffer.from('// é\r\n'), source]);
  assert.equal(edited.subarray(1116, 1119).toString(), 'ind');
  assert.deepEqual(selectFoundationGoals(vec, file, edited, 1116, digest(source)), { status: 'stale', goals: [] });
  assert.deepEqual(selectFoundationGoals(vec, file, source, 1116), { status: 'missing-digest', goals: [] });
  assert.equal(selectFoundationGoals(vec, 'other.rt', source, 1116, digest(source)).status, 'none');
  assert.throws(() => selectFoundationGoals(vec, file, source, 1116, 'not-a-digest'));
});

test('Foundation rejects invalid locations and withholds crossing ambiguous spans', () => {
  assert.throws(() => parseFoundationObligations('{"format":2,"obligations":[]}'));
  assert.throws(() => report({ ...addition, span: null }));
  assert.throws(() => report({ ...addition, answered: 1 }));
  assert.throws(() => report({ ...addition, precision: 'exact' }));
  assert.throws(() => report({ ...addition, focus: { start: 1100, end: 1122 } }));
  for (const start of [-1, 0.1, 1084, 1085, Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => report(site('bad', start, 1084, start, 1084)));
  const bytes = Buffer.from('𝓁 abc');
  const choose = (r: typeof vec, at: number) => selectFoundationGoals(r, file, bytes, at, digest(bytes));
  assert.throws(() => choose(report(site('bad', 0, 9, 0, 4)), 0));
  assert.throws(() => choose(report(site('bad', 0, 8, 1, 4)), 0));
  assert.throws(() => choose(report(site('bad', 0, 8, 0, 4)), 2));
  assert.equal(choose(report(site('a', 0, 6, 0, 4), site('b', 4, 8, 6, 8)), 5).status, 'ambiguous');
});

// Reduced from the proved and refused fixtures of rattle-foundation/rattle#975.
const finish = { reason: 'prove-finished', version: 1, verdict: 'proved', exit_status: 0, goals: 0, errors: 0, message: null };
const covered = { crate: 'proved', declaration: 'midpoint', file, line: 2, column: 1, end_line: 9, end_column: 2 };
const refused = { ...finish, verdict: 'refused', goals: 1, exit_status: 101 };
const goal = {
  reason: 'goal', version: 1, id: 0, status: 'refused', crate: 'refused', declaration: 'midpoint',
  name: 'overflow_add-result', message: '(args.a + args.b) < (2 ^ 32)', file, line: 8, column: 5,
  exact_to: 'line', facts: [{ name: 'this-call', text: 'ThisCall', given: false }],
};
const parse = (...rows: unknown[]) => parseFoundationProve(rows.map(r => JSON.stringify(r)).join('\r\n') + '\n');

test('Foundation prove retains coverage and assumptions without granting current verification', () => {
  const evidence = parse({ ...finish, checked: [covered], assumed: ['proved::getpid'], checked_may_lack: true,
    tests_not_run: 1, unconfined: 1, without_contract: 1, verified: true });
  assert.equal(evidence.freshness, 'unknown');
  assert.equal(evidence.summary.checked_may_lack, true);
  assert.deepEqual(evidence.summary.checked, [covered]);
  assert.deepEqual(evidence.summary.assumed, ['proved::getpid']);
  assert.equal(evidence.summary.tests_not_run, 1);
  assert.equal('verified' in evidence.summary, false);
  assert.equal('verified' in evidence, false);
  assert.equal(parse(finish).summary.checked, undefined);
  assert.deepEqual(parse({ ...finish, checked: [] }).summary.checked, []);
});

test('Foundation prove retains printed precision, counts only errors and skips new reasons', () => {
  const warning = { reason: 'error', version: 1, id: 1, severity: 'warning', message: 'unused',
    file: null, line: null, column: null, exact_to: null };
  const out = parse(goal, { version: 1, reason: 'future' }, warning, refused);
  assert.deepEqual(out.goals[0].facts, goal.facts);
  assert.equal(out.goals[0].exact_to, 'line');
  assert.equal(out.diagnostics[0].line, null);
  assert.equal(out.summary.verdict, 'refused');
  assert.equal(parse({ ...goal, exact_to: undefined }, refused).goals[0].exact_to, null);
  assert.equal(parse({ ...goal, exact_to: 'function' }, refused).goals[0].exact_to, 'function');
  assert.equal(parse({ ...finish, verdict: 'failed', exit_status: 1 }).summary.verdict, 'failed');
});

test('Foundation prove rejects incomplete, inconsistent or unsupported streams', () => {
  for (const rows of [
    [], [goal], [finish, finish], [{ reason: 'future', version: 2 }, finish],
    [goal, finish], [refused], [{ ...goal, id: 1 }, refused], [{ ...goal, exact_to: 'column' }, refused],
    [goal, { ...refused, checked: [covered] }], [{ ...finish, checked: [{ ...covered, end_line: 1 }] }],
    [{ ...finish, exit_status: 1 }], [{ ...finish, checked_may_lack: 'true' }],
  ]) assert.throws(() => parse(...rows));
});

test('Foundation prove exposes omissions and guards diagnostic counts', () => {
  const skipped = { version: 1, reason: 'left-out', count: 2, files: [] };
  const end = { ...finish, left_out: 2, taken: ['cached'], assumed_may_lack: true, axioms: ['Prim.Axiom.lem'] };
  const out = parse(skipped, end);
  assert.equal(out.summary.left_out, 2);
  assert.deepEqual(out.summary.taken, ['cached']);
  assert.equal(out.summary.assumed_may_lack, true);
  assert.throws(() => parse(skipped, finish));
  assert.throws(() => parse(end));
  const error = { reason: 'error', version: 1, id: 0, severity: 'error', message: 'undefined',
    file, line: 1, column: 2, exact_to: 'column' };
  const cut = { ...refused, errors: 1, goals: 0, errors_found: 109, errors_listed: 1 };
  const diagnostics = parse(error, cut);
  assert.equal(diagnostics.diagnostics[0].exact_to, 'column');
  assert.equal(diagnostics.summary.errors_found, 109);
  assert.throws(() => parse(error, { ...cut, errors_listed: 110 }));
});

test('embedded digests bind one exact file and cannot be overridden or silently dropped', () => {
  const raw = { format: 1, crate: 'app', files: [{ file, sha256: digest(source) }], obligations: [addition] };
  const parse = (data: unknown) => parseFoundationObligations(JSON.stringify(data));
  const current = parse(raw);
  assert.equal(current.crate, 'app');
  assert.equal(selectFoundationGoals(current, file, source, 1089).status, 'focus');
  assert.equal(selectFoundationGoals(current, file, source, 1089, 'a'.repeat(64)).status, 'stale');
  assert.equal(selectFoundationGoals(current, file, Buffer.concat([source, Buffer.from(' ')]), 1089).status, 'stale');
  assert.equal(selectFoundationGoals(current, 'src/lib.rt', source, 1089, digest(source)).status, 'missing-digest');
  for (const files of [null, {}, [...raw.files, ...raw.files], [{ file, sha256: 'bad' }]])
    assert.throws(() => parse({ ...raw, files }));
  assert.throws(() => parse({ ...raw, crate: '' }));
});

test('all focus hits outrank narrower spans even when answered flags differ', () => {
  const inner = { ...site('inner', 1089, 1091, 1089, 1090), answered: false };
  const raw = report(inner, addition, { ...addition, goal: 'other' });
  const pick = (at: number) => selectFoundationGoals(raw, file, source, at, digest(source));
  assert.deepEqual(pick(1089).goals.map(o => o.goal), ['inner', 'overflow_add-total', 'other']);
  assert.deepEqual(pick(1090).goals.map(o => o.goal), ['overflow_add-total', 'other']);
  assert.equal(pick(1091).status, 'span');
});
