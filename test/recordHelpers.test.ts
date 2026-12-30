import assert from 'node:assert/strict';
import test from 'node:test';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { scan } from '../language';
import { index } from '../navigation';
import { suggestionsAt } from '../suggestions';

const signature = 'assemble {𝓁} : (step : Model) → Laws {𝓁} run step';
const clause = [
  'assemble _ = record {',
  '  ready = λ _. tt;',
  '  nested = record { value = refl; }; -- }',
  '}',
].join('\n');
const declaration = signature + '\n' + clause;

function probe(prior: string, binder = '_', imported?: string) {
  const make = (file: string, text: string) =>
    scan(TextDocument.create('file:///demo/' + file, file.endsWith('.rt') ? 'rattle' : 'antt', 1, text));
  const proof = make('proofs/Lib.antt', [
    prior, 'pub launch {𝓁} : launch-needs {𝓁}',
    'launch = record { requires = λ ' + binder + '. ?probe; }',
  ].join('\n'));
  const sources = [make('src/lib.rt', 'fn launch() {}'), proof];
  if (imported) sources.push(make('proofs/Tools.antt', imported));
  const diagnostic = 'this hole needs `Laws (run {𝓁}) (pair zero before.code)`\nbefore : Context  (not in scope)';
  const hints = suggestionsAt(index(sources), proof, proof.text.indexOf('?probe'), 'demo', diagnostic);
  assert(hints);
  return hints;
}

test('a multiline record helper keeps only its explicit argument at an anonymous lambda', () => {
  for (const body of [declaration, declaration.replaceAll('\n', '\r\n')]) {
    const { helpers, items } = probe(body);
    assert.equal(items.length, 1);
    assert.equal(helpers[0].application, 'assemble _');
    assert.equal(helpers[0].missing, 1);
    assert.equal(helpers[0].evidence, 'source');
    assert.equal(helpers[0].range.start.line, 0);
  }
  const cases = [signature, clause.replace('assemble _', 'assemble first'), 'assemble second = done'].join('\n');
  assert.equal(probe(cases).helpers[0].application, 'assemble _');
});

test('strings supply record fields while comments containing quotes do not', () => {
  for (const value of ['"present"', '""', '"⟦?hidden⟧; }"', '{- "ignored" -} "present"', '⟦refl⟧']) {
    const body = 'assemble _ = record { name = ' + value + '; }';
    assert.equal(probe(signature + '\n' + body).helpers[0]?.application, 'assemble _', value);
  }
  for (const value of ['{- "ignored" -}', '-- "ignored"\n', '⟦?hidden⟧'])
    assert.deepEqual(probe(declaration.replace('refl', value)).helpers, [], value);
});

test('a closing delimiter cannot hide incomplete or unrelated equations', () => {
  for (const body of [
    clause.slice(0, -1), clause + '\n}', clause + '\nother = done', clause + '\nassemble x =',
    clause.replace('refl', '?nested'), clause.replace('refl', ''), clause.replace('refl', '(tt]'),
    clause.replace('refl', '⦃?hidden⦄'), clause.replace('refl', '{! refl !}'),
    clause.replace('tt;', ';'), clause.replace('nested', 'nested : T\n  nested'),
    clause.replace('  nested', 'other = done\n  nested'), clause.replace('  nested', 'assemble x = done\n  nested'),
    clause + ' extra',
  ]) assert.deepEqual(probe(signature + '\n' + body).helpers, [], body);
  assert.deepEqual(probe(declaration.replace('Model', '?missing')).helpers, []);
});

test('record helpers follow shadowing, duplicate and explicit import visibility', () => {
  assert.deepEqual(probe(declaration, 'assemble').helpers, []);
  assert.deepEqual(probe('mod Inner where\n  ' + declaration.replaceAll('\n', '\n  ')).helpers, []);
  const same = probe(declaration + '\n' + declaration);
  assert.deepEqual(same.helpers, []);
  assert.equal(same.inspect.length, 2);
  const use = 'from Rattle.demo.crate.proofs.Tools use assemble as build';
  assert.deepEqual(probe(use, '_', declaration).helpers, []);
  assert.equal(probe(use, '_', 'pub ' + declaration).helpers[0].application, 'build _');
});
