import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { substitute } from '../analysis';
import { ProofGoals } from '../goals';
import { savedTerm } from '../savedTerm';
import { scan } from '../language';
import { candidateEvidence, replacementRange } from '../trialIssues';

const file = 'proofs/Nodes.antt';
const key = 'app/' + file;
const prefix = '  field = λ 𝓁. ';
const start = { line: 0, character: prefix.length };
const range = (term: string) => ({
  start,
  end: { ...start, character: prefix.length + term.length },
});
const text = (term: string) => prefix + term + ';\n  next = λ known. ?other;';
const source = text('known.requires');
const data = new Map([[key, source]]);
const local = [
  'error: expected a different type',
  ' --> /input/app/proofs/Nodes.antt:1:' + ([...prefix].length + 1),
  '  |',
  '1 | ' + source.split('\n')[0],
  '  | ' + ' '.repeat([...prefix].length) + '^^^^^^^^^^^^^^',
  '    expected ℕ',
].join('\n');
const sibling = [
  'error: this hole needs `index + 1 < limit`',
  ' --> /input/app/proofs/Nodes.antt:2:19',
  '  |',
  '2 |   next = λ known. ?other;',
  '  |                   ^^^^^^',
  '    known : Context',
].join('\n');
const report = (...blocks: string[]) =>
  blocks.join('\n\n') +
  '\n\nfound ' +
  blocks.length +
  (blocks.length === 1 ? ' error\n' : ' errors\n');
const read = (s: string) => candidateEvidence(s, data, file, range('known.requires'));

test('replace a complete AnTT hole token including operator and non-BMP characters', () => {
  for (const token of ['?goal≤', '?target+tail', '?𝓁', '?_a?!']) {
    const edit = { start: { line: 0, character: 0 }, end: { line: 0, character: token.length } };
    assert.equal(replacementRange(token + ';', 'answer;', edit).end.character, 6);
  }
  const partial = { start: { line: 0, character: 0 }, end: { line: 0, character: 7 } };
  assert.throws(() => replacementRange('?target+tail', 'answer+tail', partial));
  assert.throws(() => replacementRange('a?target', 'aanswer',
    { start: { line: 0, character: 1 }, end: { line: 0, character: 8 } }));
});

test('attribute an overlay diagnostic by exact UTF-16 range and retain every other issue', () => {
  const result = read(report(sibling, local, sibling));
  assert.equal(result.kind, 'atCandidate');
  assert.deepEqual(
    result.issues.map((issue) => issue.diagnostic.range.start.line),
    [0, 1, 1],
  );
  assert.deepEqual(result.issues[0].diagnostic.range, range('known.requires'));
  assert.equal(result.issues[0].diagnostic.message, 'expected a different type\nexpected ℕ');
  const large = read(report(sibling + '\n    ' + 'a'.repeat(5000), local));
  assert.equal(large.kind, 'atCandidate');
  assert.ok(large.issues[1].diagnostic.message.length > 5000);
  assert.equal(read(report(sibling)).kind, 'otherHoles');
  assert.equal(
    read(report(sibling.replace('this hole needs', 'unknown field'))).kind,
    'inconclusive',
  );
  assert.equal(
    read(report(local.replace('expected a different type', 'this hole needs `X`'))).kind,
    'inconclusive',
  );
});

test('equal terms on one line are distinguished by location, including edits of equal length', () => {
  const first = '?x; ?x';
  const edit = replacementRange(first, '?x; tt', {
    start: { line: 0, character: 4 },
    end: { line: 0, character: 6 },
  });
  const diagnostic = report(
    [
      'error: this hole needs `X`',
      ' --> /input/app/proofs/Nodes.antt:1:1',
      '  |',
      '1 | ?x; tt',
      '  | ^^',
    ].join('\n'),
  );
  const overlay = new Map([[key, '?x; tt']]);
  assert.equal(candidateEvidence(diagnostic, overlay, file, edit).kind, 'otherHoles');
  assert.throws(() => replacementRange(first, 'tt; ?x', edit), /outside the selected hole/);
  const same = replacementRange(first, first, edit);
  const sameLine = diagnostic
    .replace('?x; tt', first)
    .replace('1:1', '1:5')
    .replace('| ^^', '|     ^^');
  assert.equal(
    candidateEvidence(sameLine, new Map([[key, first]]), file, same).kind,
    'inconclusive',
  );
});

test('no attribution from partial, malformed, over-limit or unmatched reports', () => {
  const valid = report(sibling);
  for (const raw of [
    '',
    sibling,
    'found 0 errors',
    valid.slice(0, -3),
    'noise\n' + valid,
    valid + 'noise',
    valid.replace('1 error', '2 errors'),
    valid.replace('1 error', '1 errors'),
    valid.replace('?other', '?wrong'),
    valid.replace('^^^^^^', '^^^^^^^^'),
    valid.replace('^^^^^^', '^^'),
    valid.replace('Nodes.antt', 'Other.antt'),
    valid.replace(':2:19', ':2:20'),
    valid.replace('  |\n', ''),
    valid.replace('    known', 'unknown'),
    report('no matching location', sibling),
    report(sibling, 'error: unplaced'),
    report(sibling + '\n    ' + 'ℕ'.repeat(90000)),
    report(...Array(101).fill(sibling)),
  ]) {
    assert.equal(read(raw).kind, 'inconclusive', raw.slice(0, 90));
  }
});

test('one fresh theorem per overlay and no attribution after input changes', async (t) => {
  const old = process.env.PROOFLINE_TOOLCHAIN;
  const workspace = process.env.PROOFLINE_WORKSPACE;
  const toolchain = fs.mkdtempSync(path.join(os.tmpdir(), 'proofline-candidate-'));
  fs.writeFileSync(path.join(toolchain, 'goal-reader'), '');
  process.env.PROOFLINE_TOOLCHAIN = toolchain;
  delete process.env.PROOFLINE_WORKSPACE;
  t.after(() => {
    if (old === undefined) delete process.env.PROOFLINE_TOOLCHAIN;
    else process.env.PROOFLINE_TOOLCHAIN = old;
    if (workspace === undefined) delete process.env.PROOFLINE_WORKSPACE;
    else process.env.PROOFLINE_WORKSPACE = workspace;
    fs.rmSync(toolchain, { recursive: true, force: true });
  });
  const windows = text('?target').replaceAll('\n', '\r\n');
  const files = [
    scan(TextDocument.create('file:///project/src/lib.rt', 'rattle', 1, '')),
    scan(TextDocument.create('file:///project/' + file, 'antt', 1, windows)),
  ];
  const modes: string[] = [];
  let failure: string | undefined;
  let changed = false;
  let expected = source;
  const service = new ProofGoals(async (_, overlay, args) => {
    modes.push(args[2]);
    assert.equal(overlay.get(key), expected);
    if (changed) fs.writeFileSync(path.join(toolchain, 'goal-reader'), 'different');
    return { all: [], failure };
  });
  const attempt = (input = source) =>
    service.verify('/project', files, file, { file, text: input, range: range('?target') });
  failure = report(sibling);
  const other = await attempt();
  assert.equal(other.passed, false);
  assert.equal(other.evidence?.kind, 'otherHoles');
  assert.match(other.status, /Only other holes reported .*Nodes.antt:2/);
  failure = report(local, sibling);
  const wrong = await attempt();
  assert.equal(wrong.passed, false);
  assert.equal(wrong.evidence?.kind, 'atCandidate');
  failure = '';
  assert.equal((await attempt()).evidence?.kind, 'inconclusive');
  failure = undefined;
  const successful = await attempt();
  assert.ok(successful.passed);
  assert.equal('verified' in successful, false);
  assert.ok((await attempt()).passed);
  assert.equal((await attempt(source.replace('?other', '?changed'))).passed, false);
  expected = text('𝓁\n  known.requires');
  failure = report([
    'error: expected a different type',
    ' --> /input/app/proofs/Nodes.antt:2:3',
    '  |',
    '2 |   known.requires;',
    '  |   ^^^^^^^^^^^^^^',
  ].join('\n'));
  const multiline = substitute(files[1].doc, range('?target'), savedTerm('𝓁\r\n  known.requires'));
  const rejected = await attempt(multiline);
  assert.equal(rejected.evidence?.kind, 'atCandidate');
  assert.equal(rejected.evidence.issues[0].diagnostic.range.start.line, 1);
  assert.equal(rejected.passed, false);
  expected = source;
  failure = report(local, sibling);
  changed = true;
  const stale = await attempt();
  assert.equal(stale.passed, false);
  assert.equal(stale.evidence, undefined);
  assert.match(stale.status, /inputs changed/);
  assert.deepEqual(modes, Array(7).fill('verify'));
  assert.equal(files[1].doc.getText(), windows);
});

test('multiline overlays preserve both sides of the complete hole and count UTF-16 positions', () => {
  const hole = '?𝓁';
  const original = 'before\n' + text(hole);
  const located = { start: { ...start, line: 1 }, end: { line: 1, character: start.character + hole.length } };
  const overlay = (term: string) => original.replace(hole, term);
  for (const [term, line, character] of [
    ['a\n𝓁β', 2, 3], ['\n x\n', 3, 0], ['𝓁', 1, start.character + 2],
  ] as const) {
    assert.deepEqual(replacementRange(original, overlay(term), located), {
      start: located.start, end: { line, character },
    });
  }
  const changed = overlay('a\n𝓁β');
  for (const other of [overlay(''), changed.replace('before', 'BEFORE'), changed.replace('field', 'other'),
    changed.replace('?other', '?changed'), changed.replace('β;', 'β'), changed + '\n'])
    assert.throws(() => replacementRange(original, other, located));
});

test('only complete non-hole diagnostics intersecting the temporary lines reject a multiline candidate', () => {
  const original = text('?target');
  const overlay = text('a\n𝓁 b\nπ');
  const edit = replacementRange(original, overlay, range('?target'));
  const inputs = new Map([[key, overlay]]);
  const block = (row: number, column: number, width = 1) => [
    'error: unexpected term',
    ' --> /input/app/' + file + ':' + row + ':' + column,
    '  |',
    row + ' | ' + overlay.split('\n')[row - 1],
    '  | ' + ' '.repeat(column - 1) + '^'.repeat(width),
  ].join('\n');
  const check = (s: string) => candidateEvidence(s, inputs, file, edit);
  const first = [...prefix].length + 1;
  const middle = block(2, 3);
  const last = block(3, 1);
  const other = block(4, 19, 6).replace('unexpected term', 'this hole needs `T`');
  for (const issue of [block(1, first), middle, last]) {
    const evidence = check(report(other, issue));
    assert.equal(evidence.kind, 'atCandidate');
    assert.equal(evidence.issues[0].diagnostic.message, 'unexpected term');
    assert.equal(evidence.issues[1].diagnostic.range.start.line, 3);
  }
  assert.equal(check(report(middle)).issues[0].diagnostic.range.start.character, 3);
  assert.equal(check(report(other)).kind, 'otherHoles');
  for (const issue of [block(1, first - 1), block(3, 2), block(4, 1), last.replace('π', 'x'),
    middle.replace('unexpected term', 'this hole needs `T`'), middle.replace('Nodes', 'Unknown')])
    assert.equal(check(report(issue)).kind, 'inconclusive');
  assert.equal(check(middle).kind, 'inconclusive');
  const trailing = text('a\n');
  const beforeSemicolon = replacementRange(original, trailing, range('?target'));
  const semicolon = block(2, 1).replace('𝓁 b', ';');
  assert.equal(candidateEvidence(report(semicolon), new Map([[key, trailing]]), file, beforeSemicolon).kind, 'inconclusive');
});
