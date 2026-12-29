import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { parseFoundationObligations, selectFoundationGoals } from '../foundation';
import { foundationOrigins } from '../foundationOrigins';
import { corpus } from './operationCorpus';

const digest = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');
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
const blocks = process.env.RATTLE_ROOT && path.join(process.env.RATTLE_ROOT, 'rattle/tests/programs/blocks');

function replay(t: test.TestContext, root: string, hash: string, draft: ReturnType<typeof report>) {
  const pathName = path.join(root, file);
  const bytes = readFileSync(pathName);
  const doc = buffer(bytes.toString('utf8'), URI.file(pathName).toString());
  assert.equal(digest(bytes), hash);
  const dir = mkdtempSync(path.join(tmpdir(), 'sf-origins-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'draft.json');
  writeFileSync(input, JSON.stringify({ format: draft.format, obligations: draft.obligations }));
  function pick(byte: number) {
    const raw = selectFoundationGoals(draft, file, bytes, byte, hash);
    const child = spawnSync(process.execPath, [path.resolve(__dirname, '../../bin/sidefang'), 'origins', input,
      '--crate', root, '--source', file, '--byte', String(byte), '--sha256', hash], { encoding: 'utf8', timeout: 10000 });
    assert.equal(child.status, raw.goals.length ? 0 : 1, child.stderr + child.stdout);
    assert.deepEqual(JSON.parse(child.stdout), {
      schema: 'sidefang.cli.v1', source: draft.source, format: draft.format, ...raw,
    });
    return raw;
  }
  return { doc, pick };
}

test('CLI and editor agree on the handwritten #820 report for pinned vec/app', { skip: !vec }, t => {
  const fixture = corpus.find(c => c.program === 'vec/app')!;
  const draft = report(entry('at-requires', 1092, 1115, 1106, 1108),
    entry('sum-requires', 1092, 1121, 1116, 1119), entry('sum-smaller', 1092, 1121, 1116, 1119),
    entry('overflow_add-total', 1083, 1121, 1089, 1091));
  const { doc, pick } = replay(t, vec!, fixture.hash, draft);
  for (const [byte, character, status, names] of [
    [1089, 18, 'focus', ['overflow_add-total']], [1106, 35, 'focus', ['at-requires']],
    [1116, 45, 'focus', ['sum-requires', 'sum-smaller']], [1119, 48, 'span', ['sum-requires', 'sum-smaller']],
    [1121, 50, 'none', []],
  ] as const) {
    const selected = foundationOrigins(draft, vec!, doc, cursor(46, character), fixture.hash);
    const raw = pick(byte);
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

test('handwritten blocks report keeps the addition inside the async body in CLI and editor', { skip: !blocks }, t => {
  // Hand-labelled ranges on 3237c1496. The two owners are in proofs/Lib.antt at lines 25 and 31.
  const hash = 'f7f2334d925428108b1b2fd65d908643886cc96379fa842d1aa9af486daab8a5';
  const outer = { ...entry('async-block-requires', 707, 858, 707, 712), function: 'main' };
  const inner = { ...entry('overflow_add-result', 841, 852, 846, 847), function: 'main-closure-1-async-block' };
  const draft = report(outer, inner);
  const { doc, pick } = replay(t, blocks!, hash, draft);
  for (const [byte, position, status, expected] of [
    [707, cursor(26, 8), 'focus', outer], [846, cursor(31, 13), 'focus', inner],
    [848, cursor(31, 15), 'span', inner], [857, cursor(32, 4), 'span', outer],
  ] as const) {
    assert.deepEqual(pick(byte), { status, goals: [expected] });
    const hit = foundationOrigins(draft, blocks!, doc, position, hash);
    assert.equal(hit.status, status);
    const [goal] = hit.goals;
    assert.equal(hit.goals.length, 1);
    assert.equal(goal.function, expected.function);
    assert.equal(goal.goal, expected.goal);
    assert.equal(doc.getText(goal.focus!), expected === inner ? '+' : 'async');
    assert.deepEqual(goal.source.range, expected === inner
      ? { start: cursor(31, 8), end: cursor(31, 19) }
      : { start: cursor(26, 8), end: cursor(32, 5) });
    assert.deepEqual(foundationOrigins(draft, blocks!, doc, expected, hash).goals, [goal]);
  }
  const wrongOwner = { function: outer.function, goal: inner.goal };
  assert.equal(foundationOrigins(draft, blocks!, doc, wrongOwner, hash).status, 'none');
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

test('format 1 draft places returns on the signature or contract and leaves the body alone',
  { skip: !blocks }, t => {
    const sha256 = 'f7f2334d925428108b1b2fd65d908643886cc96379fa842d1aa9af486daab8a5';
    const source = readFileSync(path.join(blocks!, file));
    assert.equal(digest(source), sha256);
    const doc = buffer(source.toString(), URI.file(path.join(blocks!, file)).toString());
    const key = { function: 'main', goal: 'returns' };
    const draft = {
      format: 1, crate: 'blocks', files: [{ file, sha256 }],
      obligations: [
        { ...key, answered: true, precision: 'function', span: { file, start: 630, end: 645 } },
        { ...entry('overflow_add-result', 841, 852, 846, 847), function: 'main-closure-1-async-block' },
      ],
    };
    const parsed = parseFoundationObligations(JSON.stringify(draft));
    const at = (byte: number) => selectFoundationGoals(parsed, file, source, byte);
    for (const byte of [630, 635, 644]) assert.deepEqual(at(byte).goals, [parsed.obligations[0]]);
    for (const byte of [645, 649, 650, 682, 697, 698]) assert.equal(at(byte).status, 'none');
    assert.equal(at(846).goals[0].function, 'main-closure-1-async-block');
    const [reverse] = foundationOrigins(parsed, blocks!, doc, key).goals;
    assert.equal(doc.getText(reverse.source.range), 'fn main() -> u8');
    assert.equal(reverse.precision, 'function');
    const dir = mkdtempSync(path.join(tmpdir(), 'sf-head-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const input = path.join(dir, 'draft.json');
    const run = (byte: number) => {
      writeFileSync(input, JSON.stringify(draft));
      return spawnSync(process.execPath, [path.resolve(__dirname, '../cli.js'), 'origins', input,
        '--crate', blocks!, '--source', file, '--byte', String(byte)], { encoding: 'utf8', timeout: 10000 });
    };
    assert.deepEqual(JSON.parse(run(635).stdout).goals, [draft.obligations[0]]);
    assert.equal(run(682).status, 1);
    draft.obligations[0].span = { file, start: 650, end: 675 };
    draft.obligations[0].answered = false;
    const contract = parseFoundationObligations(JSON.stringify(draft));
    assert.equal(foundationOrigins(contract, blocks!, doc, cursor(22, 3)).status, 'none');
    const [specific] = foundationOrigins(contract, blocks!, doc, key).goals;
    assert.equal(doc.getText(specific.source.range), 'ensures { result ≡ 42 }');
    assert.equal(specific.answered, false);
    assert.equal('verified' in specific, false);
    draft.crate = 'other';
    assert.equal(run(650).status, 2);
  });
