import assert from 'node:assert/strict';
import test from 'node:test';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { ProofGoals } from '../goals';
import { scan } from '../language';
import { index } from '../navigation';
import { suggestionsAt } from '../suggestions';
import { Workbench } from '../workbench';

const header = 'from std.Path use ap, sym\nfrom Rattle.demo.specs use table';
const relation = '(i : ℕ) {x y : Map} → x ≡ y → x.find i ≡ y.find i';
const facts = [
  'args : { source : RefValue Tree; number : ℕ; }',
  'branch : { size : ℕ; value : args.source.now ≡ empty; }',
];
const diagnostic = 'this hole needs `(table context.args.source.now).find context.args.number ≡ zero`\ncontext : Entry';

function fixture(imports = header, body = 'λ context. sym (?answer)', type = relation) {
  const proof = [
    imports, 'preserve : ' + type, 'preserve i is = refl',
    'pub task : task-needs', 'task = record { returns = ' + body + '; }',
  ].join('\n');
  const file = scan(TextDocument.create('file:///demo/proofs/Lib.antt', 'antt', 1, proof));
  const src = scan(TextDocument.create('file:///demo/src/lib.rt', 'rattle', 1, 'fn task() {}'));
  const graph = index([src, file]);
  const at = proof.indexOf('?answer');
  const goal = { name: 'returns', facts, proof: { uri: file.doc.uri, range: file.range(proof.indexOf('returns'), 7) } };
  const suggest = (message = diagnostic, generated?: typeof goal) =>
    suggestionsAt(graph, file, at, 'demo', message, generated)?.helpers.find(h => h.label === 'preserve');
  return { graph, file, at, goal, suggest };
}

test('preview one mapped equality at a hole, keeping the template and evidence separate', () => {
  const { suggest, goal } = fixture();
  const item = suggest(diagnostic, goal)!;
  assert.equal(item.application, 'preserve _ _');
  assert.equal(item.signature, relation);
  assert.equal(item.missing, 2);
  assert.equal(item.evidence, 'source');
  assert.deepEqual(item.arguments.map(a => [a.index, a.name, a.value, a.reason]),
    [[1, 'i', '_', 'no match'], [2, undefined, '_', 'no match']]);
  assert.equal(item.compositionTrial, 'preserve context.args.number (ap table context.branch.value)');
  assert.match(item.detail, /map generated equality context.branch.value through table/);
  assert.equal(item.arithmeticTrial, undefined);
  assert.equal(suggest()!.compositionTrial, undefined);
  const inferred = fixture(header, undefined, relation.replace('i : ℕ', 'i : _'));
  assert.equal(inferred.suggest(diagnostic, inferred.goal)?.compositionTrial, item.compositionTrial);
});

test('decline unbound, duplicate, malformed, competing and out-of-field projections', () => {
  const { suggest, goal } = fixture();
  const other = facts[1].replace('branch', 'second');
  for (const entries of [
    [], [facts[0]], [facts[1]], [...facts, other], [...facts, facts[1]],
    [...facts, 'same : args.source.now ≡ empty'],
    [facts[0], facts[1].replace('source.now', 'different.now')], [facts[0], facts[1].slice(0, -1)],
    [facts[0], facts[1].replace('empty', '_')], [facts[0], facts[1].replace('branch', 'end--comment')],
    [facts[0], facts[1].replace('size', 'value')], [facts[0].replace('number : ℕ', 'number : Bool'), facts[1]],
    [...facts, other.replace('empty', 'f '.repeat(260) + 'empty')],
    [...facts, ...Array.from({ length: 64 }, (_, i) => 'row' + i + ' : Entry')],
  ]) assert.equal(suggest(diagnostic, { ...goal, facts: entries })?.compositionTrial, undefined);
  assert.equal(suggest(diagnostic, { ...goal, name: 'other' })?.compositionTrial, undefined);
  assert.equal(suggest(diagnostic, { ...goal, proof: { ...goal.proof, uri: 'file:///other' } })?.compositionTrial, undefined);
  for (const message of [
    diagnostic + '  (not in scope)', diagnostic.split('\n')[0], diagnostic + '\ncontext : Alias',
    diagnostic.replace('find', 'lookup'),
    diagnostic.replace(/context\./g, 'other.'), diagnostic.replace('table', 'foreign'),
    diagnostic.replace('zero', '?rest'), diagnostic.replace('context.args.number', 'context.args.unknown'),
  ]) assert.equal(suggest(message, goal)?.compositionTrial, undefined);
});

test('do not infer equality transport under shadowing, ambiguous imports or reversed endpoints', () => {
  for (const [imports, body, type] of [
    [header, 'λ context. let context = other in ?answer'], [header, 'λ context. λ context. ?answer'],
    [header, 'λ context context. ?answer'], [header, 'λ context. λ ap. ?answer'], [header.replace('std.Path', 'Custom')],
    [header + '\nfrom Other use table'], [header + '\nfrom Other use ap'], [header + '\nfrom Other use *'],
    [header, undefined, relation.replace('x ≡ y', 'y ≡ x')],
    [header, undefined, relation.replace('y.find i', 'y.find j')],
    [header, undefined, relation.replace('y.find', 'y.test')],
    [header, undefined, relation.replace('x ≡ y', '?x ≡ ?y')],
  ]) {
    const { suggest, goal } = fixture(imports, body, type);
    assert.equal(suggest(diagnostic, goal)?.compositionTrial, undefined);
  }
});

test('the editor can only read previously generated facts for this owner and field', async t => {
  const { graph, file, at, goal } = fixture();
  const service = new ProofGoals();
  let row = { name: 'returns', line: 1 };
  let timeline: (typeof row & { missingSource?: boolean })[] = [row];
  const query = t.mock.method(service, 'query', async (...args: Parameters<ProofGoals['query']>) => {
    assert.deepEqual(args.slice(2), ['src/lib.rt', 'task', false, 'returns', undefined, true]);
    return { status: 'cached', crate: 'demo', detached: false, timeline, goals: [{ ...row, facts }] };
  });
  const bench = new Workbench(service);
  const answer = (crate = 'demo') => bench.cachedAnswer('/demo', graph, file, file.doc.positionAt(at), crate);
  assert.deepEqual(await answer(), goal);
  assert.equal(query.mock.callCount(), 1);
  assert.equal(await answer('other'), undefined);
  timeline = [row, { ...row, line: 0, missingSource: true }];
  assert.equal(await answer(), undefined);
  for (const line of [0, 2]) {
    row = { ...row, line };
    timeline = [row];
    assert.equal(await answer(), undefined);
  }
});
