import assert from 'node:assert/strict';
import test from 'node:test';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { scan } from '../language';
import { index } from '../navigation';
import { containsCursor, operations as match, operationAtCursor, stepAnchor, stepIndex, stepsFor, type Step } from '../operations';

const source = '// 𝓁한\r\nfn f() { n += child(a); n += child(b); }';
const file = 'src/lib.rt';
const doc = TextDocument.create('file:///' + file, 'rattle', 1, source);
const owner = index([scan(doc)]).functions[0];
const at = (value: string) => Buffer.byteLength(source.slice(0, source.indexOf(value)).replaceAll('\r\n', '\n'));
const step = (value: string, label: string, kind = 'call') =>
  ['step', file, at('f()'), at(value), Buffer.byteLength(value), kind, label].join('\t');
const rows = [
  step('child(a)', 'child'), step('child(b)', 'child-2'),
  step('n += child(b)', 'overflow_add-n-2', 'compute'),
];
function operations(input: string[], file: string, fn: typeof owner, goals: { name: string; line: number }[]) {
  return match(stepsFor(input, file, fn), goals);
}
const goals = ['child-requires', 'child-2-requires', 'child-2-smaller', 'overflow_add-n-2']
  .map((name) => ({ line: 2, name }));

test('compiler spans disambiguate repeated calls, group obligations and keep UTF-16 coordinates', () => {
  const ops = operations(rows, file, owner, goals);
  const pick = (word: string) => operationAtCursor(ops, doc.positionAt(source.indexOf(word)));
  assert.deepEqual(pick('child(a)')?.goals, ['child-requires']);
  assert.deepEqual(pick('child(b)')?.goals, ['child-2-requires', 'child-2-smaller']);
  assert.equal(doc.getText(pick('n += child(b)')!.range), 'n += child(b)');
  assert.equal(pick(';'), undefined);
});

test('do not manufacture operation spans for ambiguous or inconsistent evidence', () => {
  assert.deepEqual(operations([...rows, ...rows], file, owner, goals), []);
  assert.deepEqual(operations(rows, file, owner, [...goals, ...goals]), []);
  assert.deepEqual(operations(rows, file, owner, goals.map((g) => ({ ...g, line: 1 }))), []);
  assert.deepEqual(operations(rows, 'other', owner, goals), []);
  assert.deepEqual(operations([step('f()', 'child')], file, owner, goals), []);
  const same = operations([rows[0], step('child(a)', 'child-2')], file, owner, goals);
  assert.deepEqual(same, []);
});

test('a macro invocation cannot claim an exact step or fall through to its enclosing operation', () => {
  const steps = stepsFor([rows[2], step('child(b)', 'check!abort')], file, owner);
  const ops = match(steps, [...goals, { line: 2, name: 'check!abort-ends' }]);
  assert.deepEqual(ops.map((op) => op.goals), [['overflow_add-n-2']]);
  assert.equal(operationAtCursor(steps, doc.positionAt(source.indexOf('child(b)'))), undefined);
});


test('a reverse jump lands on the requested operation in a nested expression', () => {
  const source = 'fn sum() { n += xs.at(i).sum(); }';
  const doc = TextDocument.create('file:///src/lib.rt', 'rattle', 1, source);
  const owner = index([scan(doc)]).functions[0];
  const row = (text: string, label: string, kind = 'call') =>
    ['step', file, '3', source.indexOf(text), text.length, kind, label].join('\t');
  const steps = stepsFor([
    row('n += xs.at(i).sum()', 'overflow_add-n', 'compute'),
    row('xs.at(i)', 'at'), row('xs.at(i).sum()', 'sum'),
  ], file, owner);
  const lookup = stepIndex(steps);
  assert.deepEqual(steps.map((s) => stepAnchor(owner, s, lookup)?.character),
    ['+=', 'at(', 'sum('].map((text) => source.lastIndexOf(text)));
});

test('step conversion preserves driver order and UTF-16 positions across nested and multiline byte spans', () => {
  const text = '// λ 𝓁 한글\r\n'.repeat(200) + 'fn f() {\r\n  /* 🐍 */ n += child(\r\n    x);\r\n}';
  const doc = TextDocument.create('file:///src/lib.rt', 'rattle', 1, text);
  const owner = index([scan(doc)]).functions[0];
  const bytes = Buffer.from(text.replaceAll('\r\n', '\n'));
  const row = (start: number, end: number) =>
    ['step', file, bytes.indexOf('f()'), start, end - start, 'compute', 'op'].join('\t');
  const inner = bytes.indexOf('child('), outer = bytes.indexOf('n +='), end = bytes.indexOf(';');
  const snake = bytes.indexOf('🐍');
  const steps = stepsFor([
    row(inner, end), row(outer, end), row(snake + 1, end), row(snake, snake + 3),
    row(snake, snake + 4), row(outer, bytes.indexOf('\n', outer)),
  ], file, owner);
  assert.deepEqual(steps.map((s) => doc.getText(s.range)), [
    'child(\r\n    x)', 'n += child(\r\n    x)', '🐍', 'n += child(',
  ]);
});

test('indexed selection agrees with cursor scanning for overlaps, loops, macros and duplicate spans', () => {
  const pos = (i: number) => ({ line: Math.floor(i / 12), character: i % 12 });
  const at = (p: ReturnType<typeof pos>) => p.line * 12 + p.character;
  let seed = 42;
  const next = (mod: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 5) % mod;
  };
  for (let count = 1; count <= 50; count++) {
    const steps: Step[] = Array.from({ length: count }, (_, i) => {
      const start = next(72);
      return {
        kind: (['call', 'compute', 'loop'] as const)[next(3)], label: i % 9 ? 'call-' + i : 'macro!',
        range: { start: pos(start), end: pos(start + 1 + next(30)) },
      };
    });
    if (count % 2 === 0) steps.push({ ...steps[1], kind: 'loop' });
    if (count % 3 === 0) steps.push(steps[2]);
    if (count % 5 === 0) steps.push({ ...steps[0], range: { start: pos(20), end: pos(18) } });
    const lookup = stepIndex(steps);
    for (let p = 0; p <= 102; p++) {
      const cursor = pos(p);
      const hits = steps.filter(s => containsCursor(s, cursor));
      const winners = hits.filter(s => hits.every(t =>
        at(s.range.start) >= at(t.range.start) && at(s.range.end) <= at(t.range.end)));
      const expected = winners.length === 1 && !winners[0].label.includes('!') ? winners[0] : undefined;
      assert.equal(operationAtCursor(steps, cursor), expected);
      assert.equal(lookup(cursor), expected, 'count=' + count + ' cursor=' + p);
    }
  }
});

test('unlinked and macro calls still block a broader reverse anchor, and loop bodies remain selectable', () => {
  const text = 'fn f() { while check() {\r\n  x.inner().wrap().outer();\r\n} }';
  const doc = TextDocument.create('file:///src/lib.rt', 'rattle', 1, text);
  const owner = index([scan(doc)]).functions[0];
  const call = (name: string, expr: string, kind: Step['kind'] = 'call'): Step => ({
    kind, label: name, range: owner.file.range(text.indexOf(expr), expr.length),
  });
  const steps = [
    call('outer', 'x.inner().wrap().outer()'),
    call('loop-x', text.slice(text.indexOf('while'), text.indexOf('}') + 1), 'loop'),
    call('inner', 'x.inner()'),
    call('generated!', 'x.inner().wrap()'),
  ];
  const lookup = stepIndex(steps);
  const cursor = (word: string) => doc.positionAt(text.indexOf(word));
  assert.equal(lookup(cursor('inner')), steps[2]);
  assert.equal(lookup(cursor('wrap')), undefined);
  assert.equal(lookup(cursor(';')), undefined);
  assert.deepEqual(stepAnchor(owner, steps[0], lookup), cursor('outer'));
  assert.deepEqual(stepAnchor(owner, steps[1], lookup), cursor('while'));
});
