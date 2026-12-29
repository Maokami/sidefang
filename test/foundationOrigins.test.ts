import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { parseFoundationObligations, selectFoundationGoals } from '../foundation';
import { foundationOrigins } from '../foundationOrigins';
import { corpus } from './operationCorpus';

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const report = (...obligations: unknown[]) => parseFoundationObligations(JSON.stringify({ format: 1, obligations }));
const cursor = (line: number, character: number) => ({ line, character });
const file = 'src/main.rt';
const buffer = (text: string, uri = 'file:///app/' + file) => TextDocument.create(uri, 'rattle', 7, text);
const entry = (goal: string, start: number, end: number, from: number, to: number) => ({
  function: 'impl-Node-sum', goal, span: { file, start, end }, focus: { start: from, end: to },
  precision: 'operation', answered: true,
});

const vec = process.env.PROOFLINE_VEC ||
  (process.env.RATTLE_ROOT && path.join(process.env.RATTLE_ROOT, 'rattle/tests/programs/vec/app'));

test('handwritten #820 byte report and editor agree on the pinned vec/app source', { skip: !vec }, () => {
  const fixture = corpus.find(c => c.program === 'vec/app')!;
  const pathName = path.join(vec!, file);
  const doc = buffer(readFileSync(pathName, 'utf8'), URI.file(pathName).toString());
  assert.equal(digest(doc.getText()), fixture.hash);
  const draft = report(entry('at-requires', 1092, 1115, 1106, 1108),
    entry('sum-requires', 1092, 1121, 1116, 1119), entry('sum-smaller', 1092, 1121, 1116, 1119),
    entry('overflow_add-total', 1083, 1121, 1089, 1091));
  const bytes = Buffer.from(doc.getText());
  for (const [byte, character, status, names] of [
    [1089, 18, 'focus', ['overflow_add-total']], [1106, 35, 'focus', ['at-requires']],
    [1116, 45, 'focus', ['sum-requires', 'sum-smaller']], [1119, 48, 'span', ['sum-requires', 'sum-smaller']],
    [1121, 50, 'none', []],
  ] as const) {
    const selected = foundationOrigins(draft, vec!, doc, cursor(46, character), fixture.hash);
    const raw = selectFoundationGoals(draft, file, bytes, byte, fixture.hash);
    assert.equal(selected.status, status);
    assert.equal(selected.status, raw.status);
    assert.deepEqual(selected.goals.map(g => g.goal), names);
    assert.deepEqual(selected.goals.map(g => g.goal), raw.goals.map(g => g.goal));
    assert.equal(selected.version, doc.version);
    assert.equal(selected.source, 'foundation/obligations-draft');
    assert.equal('verified' in selected, false);
    for (const goal of selected.goals) {
      const site = fixture.sites.find(s => s.name === goal.goal)!;
      assert.equal(doc.getText(goal.source.range), site.expression);
      assert.equal(doc.getText(goal.focus!), site.cursor.replace('(', ''));
      assert.equal(goal.function, fixture.owner);
      assert.equal(goal.source.uri, doc.uri);
      assert.equal(goal.answered, true);
      assert.equal('verified' in goal, false);
      assert.deepEqual(foundationOrigins(draft, vec!, doc, goal, fixture.hash).goals, [goal]);
    }
  }
});

const text = '\uFEFF한글𝓁 foo(\r\n  값)\r\n';
const sha = digest(text);
const key = { function: 'caller', goal: 'foo-requires' };
const call = { ...entry(key.goal, 14, 26, 14, 17), ...key, answered: false };

test('preserves raw BOM and CRLF, UTF-16 columns, multiline spans and escaped document URIs', () => {
  const doc = buffer(text, 'file:///app/src/%EA%B0%92%20x.rt');
  const draft = report({ ...call, span: { ...call.span, file: 'src/값 x.rt' } });
  const hit = foundationOrigins(draft, '/app', doc, cursor(0, 6), sha);
  assert.equal(hit.status, 'focus');
  assert.deepEqual(hit.goals, [{
    ...key, answered: false, precision: 'operation',
    source: { uri: doc.uri, range: { start: cursor(0, 6), end: cursor(1, 4) } },
    focus: { start: cursor(0, 6), end: cursor(0, 9) },
  }]);
  assert.deepEqual(foundationOrigins(draft, '/app', doc, cursor(1, 2), sha), { ...hit, status: 'span' });
  assert.deepEqual(foundationOrigins(draft, '/app', doc, key, sha), hit);
  assert.equal(foundationOrigins(draft, '/app', doc, cursor(1, 4), sha).status, 'none');
});

test('missing digests and buffer edits retire both directions without falling back to disk', () => {
  const draft = report(call);
  for (const query of [cursor(0, 6), key]) {
    const doc = buffer(text);
    const missing = foundationOrigins(draft, '/app', doc, query);
    assert.equal(missing.status, 'missing-digest');
    assert.deepEqual(missing.goals, []);
    const old = foundationOrigins(draft, '/app', doc, query, sha);
    assert.equal(old.version, 7);
    for (const edited of [text.replace('foo', 'bar'), text.slice(1), text.replaceAll('\r\n', '\n')]) {
      TextDocument.update(doc, [{ text: edited }], doc.version + 1);
      const stale = foundationOrigins(draft, '/app', doc, query, sha);
      assert.equal(stale.status, 'stale');
      assert.deepEqual(stale.goals, []);
      assert.equal(stale.version, doc.version);
      assert.equal(old.version, 7);
    }
  }
});

test('reverse lookup respects the owner, coarse precision, duplicate keys and unlocated entries', () => {
  const doc = buffer(text);
  const macro = { ...call, precision: 'macro', focus: undefined };
  const other = { ...macro, function: 'caller-closure-1-async-block', precision: 'statement' };
  const draft = report(macro, other);
  const hit = foundationOrigins(draft, '/app', doc, cursor(0, 6), sha);
  assert.equal(hit.status, 'span');
  assert.deepEqual(hit.goals.map(g => g.precision), ['macro', 'statement']);
  assert.ok(hit.goals.every(g => !g.focus));
  assert.deepEqual(foundationOrigins(draft, '/app', doc, key, sha).goals, [hit.goals[0]]);
  assert.deepEqual(foundationOrigins(draft, '/app', doc, other, sha).goals, [hit.goals[1]]);
  const missing = { ...key, answered: false };
  for (const [input, status] of [
    [report(missing), 'none'], [report(other), 'none'], [report(call, missing), 'ambiguous'],
    [report(call, macro), 'ambiguous'], [report({ ...call, span: { ...call.span, file: 'src/lib.rt' } }), 'none'],
  ] as const) {
    const result = foundationOrigins(input, '/app', doc, key, sha);
    assert.equal(result.status, status);
    assert.deepEqual(result.goals, []);
  }
});

test('rejects clamped positions, split scalars, CRLF interiors and non-local source URIs', () => {
  const doc = buffer(text);
  for (const position of [cursor(0, 4), cursor(0, 11), cursor(-1, 0), cursor(0, 2.5), cursor(10, 0)])
    assert.throws(() => foundationOrigins(report(call), '/app', doc, position, sha), /Invalid UTF-16 cursor/);
  for (const start of [8, 19]) {
    const bad = report({ ...call, focus: undefined, span: { ...call.span, start } });
    for (const query of [cursor(1, 2), key])
      assert.throws(() => foundationOrigins(bad, '/app', doc, query, sha), /invalid UTF-8 range|splits CRLF/);
  }
  assert.throws(() => foundationOrigins(report(call), '/app', buffer('\ud800'), key, sha), /Invalid UTF-16/);
  for (const uri of ['file:///other/src/main.rt', 'file:///app/src/../src/main.rt',
    'file:///app/proofs/Lib.antt', 'file://remote/app/src/main.rt', 'untitled:/app/src/main.rt'])
    assert.throws(() => foundationOrigins(report(call), '/app', buffer(text, uri), key, sha), /local Rattle/);
});
