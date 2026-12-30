import assert from 'node:assert/strict';
import test from 'node:test';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { scan } from '../language';
import { index } from '../navigation';
import { suggestionsAt } from '../suggestions';

const header = 'from Demo.List use lookup?\nfrom Demo.Maybe use Found';
const rule = '(xs : V) (item : N) → lookup? xs 2 ≡ Found item → item ≡ pick xs';
const target = 'this hole needs `ctx.event.data ≡ pick ctx.input.items.now`\nctx : Entry';
const evidence = 'lookup? input.items.now 2 ≡ Found event.data';
const facts = [
  'input : { items : Ref V; }',
  'event : { data : N; link : ' + evidence + '; }',
  'extra : { contract : { inner : ' + evidence + '; }; no : ¬ (' + evidence + '); }',
];
const template = 'observe ctx.input.items.now ctx.event.data ';

function probe(options: {
  rows?: string[]; name?: string; body?: string; imports?: string; signature?: string;
  message?: string; detached?: boolean; wrongFile?: boolean;
} = {}) {
  const text = [options.imports ?? header, 'observe : ' + (options.signature ?? rule), 'observe xs item eq = proof',
    'pub action : action-needs', 'action = record { done = λ ctx. ' + (options.body ?? '?hole') + '; }'].join('\n');
  const file = scan(TextDocument.create('file:///demo/proofs/Lib.antt', 'antt', 1, text));
  const src = scan(TextDocument.create('file:///demo/src/lib.rt', 'rattle', 1, 'fn action() {}'));
  const proof = { uri: options.wrongFile ? 'file:///other' : file.doc.uri, range: file.range(text.indexOf('done'), 4) };
  const goal = { name: options.name ?? 'done', facts: options.rows ?? facts, proof };
  return suggestionsAt(index([src, file]), file, text.indexOf('?hole'), options.detached ? undefined : 'demo',
    options.message ?? target, goal)?.helpers.find(h => h.label === 'observe');
}

test('supply an exact equality from a printed answer record after substituting goal projections', () => {
  const hint = probe()!;
  assert.equal(hint.application, template + 'ctx.event.link');
  assert.equal(hint.evidence, 'source');
  assert.equal(hint.missing, 0);
  assert.equal(hint.arguments[2].reason, 'generated equality');
  assert.match(hint.detail, /arg 3: generated equality ctx\.event\.link/);
  assert.equal(hint.compositionTrial, undefined);
  const renamed = 'other : { why : ' + evidence + '; }';
  const data = 'event : { data : N; }';
  assert.equal(probe({ rows: [facts[0], data, renamed] })!.application, template + 'ctx.other.why');
  for (const other of [renamed, 'also : ' + evidence]) {
    const duplicate = probe({ rows: [...facts, other] })!;
    assert.equal(duplicate.application, template + '_');
    assert.equal(duplicate.arguments[2].reason, 'ambiguous');
  }
});

test('use a top-level fact for a helper with an unrelated conclusion shape', () => {
  const hint = probe({
    signature: '(a b : N) → a ≡ b → Aligned a b',
    message: 'this hole needs `Aligned ctx.cursor.left ctx.cursor.right`\nctx : Entry',
    imports: '',
    rows: ['cursor : { left : N; right : N; }', 'same : cursor.left ≡ cursor.right'],
  });
  assert.equal(hint?.application, 'observe ctx.cursor.left ctx.cursor.right ctx.same');
});

test('do not infer a final proof from partial, mismatched or inaccessible printed fields', () => {
  for (const rows of [
    [], [...facts, 'Found : N'], [facts[0], facts[1].replace('data : N', 'data : Bool')],
    [facts[1]], [facts[0], facts[2]], [...facts, facts[1]], [facts[0], facts[1].slice(0, -1)],
    [facts[0], facts[1].replace('link :', 'link : N; link :')],
    [facts[0], facts[1].replace(' 2 ', ' 0 ')], [facts[0], facts[1].replace('event.data', 'event.sibling')],
    [facts[0], facts[1].replace(evidence, 'Found event.data ≡ lookup? input.items.now 2')],
    [facts[0], facts[1].replace('link', 'end--comment')],
    [...facts, 'extra2 : { eq : ' + 'f '.repeat(260) + evidence + '; }'],
    [...facts, 'overflow : { ' + Array.from({ length: 64 }, (_, i) => 'tag' + i + ' : p ≡ q; ').join('') + '}'],
    [...facts, ...Array.from({ length: 62 }, (_, i) => 'more' + i + ' : N')],
  ]) assert.equal(probe({ rows })!.application, template + '_');
});

test('walk all explicit record fields and withhold unsupported opaque projections', () => {
  const typed = (type: string) => probe({ rows: [facts[0].replace('Ref V', type), facts[1]] })!.application;
  assert.equal(typed('{ now : V; }'), template + 'ctx.event.link');
  const slice = probe({ signature: rule.replace('xs : V', 'xs : List N'),
    rows: [facts[0].replace('Ref V', 'slice-RefSlice-Value N'), facts[1]] });
  assert.equal(slice!.application, template + 'ctx.event.link');
  for (const type of ['{ now : Bool; }', '{ then : V; }', '{ now : V; now : V; }', 'Bool', 'Opaque V', 'Ref Bool'])
    assert.equal(typed(type), template + '_', type);
  for (const path of ['items.other', 'items.now.later']) {
    const rows = [facts[0], facts[1].replace('items.now', path)];
    assert.equal(probe({ rows, message: target.replace('items.now', path) })!.missing, 1);
  }
});

test('never fill an argument from a binder the checker marks out of scope', () => {
  const hint = probe({ message: target + '  (not in scope)' })!;
  assert.equal(hint.application, 'observe _ _ _');
  assert.equal(probe({ message: target + '\nother : Item  (not in scope)' })!.missing, 0);
});

test('preserve scope and argument uncertainty for generated equalities', () => {
  for (const options of [
    { detached: true }, { name: 'else' }, { wrongFile: true }, { body: 'λ ctx. ?hole' },
    { body: 'let ctx = other in ?hole' }, { body: 'λ lookup?. ?hole' },
    { message: target + '\nctx : Alias' }, { message: target.split('\n')[0] },
    { imports: header + '\nfrom Other use lookup?' }, { imports: header.replace('Found', 'Fake as Found') },
    { imports: 'from Other use lookup?' }, { signature: rule.replace('lookup? xs', 'lookup? ?xs') },
    { signature: rule.replace(' 2 ', ' _ ') }, { signature: rule.replace('Found item', 'Found ?item') },
  ]) assert(!probe(options)?.application.includes('ctx.event.link'), JSON.stringify(options));
});
