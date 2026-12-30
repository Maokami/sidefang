import assert from 'node:assert/strict';
import test from 'node:test';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { ProofGoals } from '../goals';
import { scan } from '../language';
import { index } from '../navigation';
import { Observations, uniqueRows } from '../observations';
import { Workbench } from '../workbench';

const context = { revision: 3, crate: 'app', owner: 'f', file: 'src/main.rt', mode: 'generated' } as const;
const scope = { start: { line: 1, character: 0 }, end: { line: 5, character: 0 } };
const goal = { line: 3, name: 'returns' };

test('an occurrence belongs to a specific trial, owner, file, revision and mode', () => {
  const observations = new Observations();
  const rows = [{ name: 'call-requires', line: 3 }, goal];
  const id = observations.record(context, scope, rows).get(goal.name)!;
  assert.equal(id.occurrence, 2);
  assert(observations.matches(3, 'f', goal.name, id));
  assert(!observations.matches(3, 'other', goal.name, id));
  assert(!observations.matches(3, 'f', 'call-requires', id));
  assert(!observations.matches(4, 'f', goal.name, id));
  for (const change of [{ crate: 'other' }, { owner: 'other' }, { file: 'src/lib.rt' },
    { name: 'other' }, { line: 4 }, { occurrence: 1 }, { revision: 4 }, { mode: 'remaining' as const }])
    assert(!observations.matches(3, 'f', goal.name, { ...id, ...change }));
  observations.record({ ...context, mode: 'remaining' }, scope, [goal]);
  assert(observations.matches(3, 'f', goal.name, id));
  observations.record({ ...context, revision: 4 }, scope, [goal]);
  assert.equal(observations.record(context, scope, rows).size, 0);
  assert(!observations.matches(3, 'f', goal.name, id));
});

test('missing lines, out-of-scope and duplicate names cannot acquire an identity', () => {
  const observations = new Observations();
  const id = observations.record(context, scope, [goal]).get(goal.name)!;
  for (const rows of [[goal, goal], [goal, { ...goal, line: 4 }], [goal, { ...goal, line: 0 }],
    [{ ...goal, line: 1 }], [{ ...goal, line: 7 }], [{ ...goal, missingSource: true }]]) {
    assert.equal(observations.record(context, scope, rows).size, 0);
    assert(!observations.matches(3, 'f', goal.name, id));
  }
});

test('identical numeric occurrence queries still use the current names and source flags', () => {
  const call = { name: 'call', line: goal.line };
  assert.deepEqual([...uniqueRows(scope, [goal]).keys()], ['returns']);
  assert.deepEqual([...uniqueRows(scope, [call]).keys()], ['call']);
  assert.equal(uniqueRows(scope, [{ ...call, missingSource: true }]).size, 0);
  assert.equal(uniqueRows({ ...scope, start: { line: goal.line, character: 0 } }, [call]).size, 0);
  assert.deepEqual([...uniqueRows(scope, [call]).keys()], ['call']);
});

test('owner boundaries are inclusive and unknown rows still compete in the complete timeline', () => {
  const rows = [
    { name: 'first', line: 2 }, { name: 'before', line: 1 }, { name: 'last', line: 6 },
    { name: 'after', line: 7 }, { name: 'fraction', line: 3.5 }, { name: 'unlocated', line: 0 },
    { name: 'unknown', line: NaN }, { name: '', line: 4 }, goal, { ...goal, missingSource: true },
  ];
  assert.deepEqual([...uniqueRows(scope, rows)], [
    ['first', { line: 2, occurrence: 1 }], ['last', { line: 6, occurrence: 3 }],
  ]);
  assert.equal(uniqueRows({ ...scope, start: { line: -1, character: 0 } }, rows).size, 0);
  assert.equal(uniqueRows({ start: scope.end, end: scope.start }, rows).size, 0);
  const many = Array.from({ length: 3500 }, (_, i) => ({ name: 'other-' + i, line: 4 }));
  const split = uniqueRows(scope, [goal, ...many, { ...goal, line: 0 }]);
  assert.equal(split.size, many.length);
  assert(!split.has(goal.name));
});

test('a unique line-only obligation round trips across source and answer, ambiguous and stale replies do not', async () => {
  const source = scan(TextDocument.create('file:///crate/src/main.rt', 'rattle', 1, 'fn f() -> u8 {\n\n  1\n}'));
  const proof = scan(TextDocument.create('file:///crate/proofs/Lib.antt', 'antt', 1,
    'from Rattle.app.crate.needs use f-needs\npub f {𝓁} : f-needs {𝓁}\nf = record { returns = λ known. refl; }'));
  const graph = index([source, proof]);
  const trials = new ProofGoals();
  let duplicate = false;
  const row = { ...goal, facts: 0, given: 0, added: [], removed: [] };
  trials.query = async () => ({
    status: 'trial', crate: 'app', detached: false,
    goals: [{ ...goal, claim: 'test', facts: [], given: [], hints: [] }],
    timeline: duplicate ? [row, row] : [row],
  });
  const bench = new Workbench(trials);
  const at = { line: 2, character: 2 };
  const result = await bench.query('/crate', graph, source, at, false, undefined, undefined, 8);
  assert('timeline' in result && result.timeline);
  const id = result.goals[0].observation;
  assert(id && id.revision === 8);
  assert.deepEqual(result.timeline[0].observation, id);
  assert.deepEqual(result.goals[0].source!.range.start, { line: 2, character: 0 });
  const answer = proof.doc.positionAt(proof.text.indexOf('returns'));
  const pair = await bench.pair('/crate', graph, proof, answer, undefined, 8);
  assert('observation' in pair && 'proof' in pair);
  assert.deepEqual(pair.observation, id);
  let checks = 0;
  const stale = await bench.pair('/crate', graph, proof, answer, () => ++checks === 1, 8);
  assert(!('observation' in stale));
  duplicate = true;
  const ambiguous = await bench.query('/crate', graph, source, at, false, undefined, undefined, 8);
  assert('timeline' in ambiguous && ambiguous.timeline);
  assert(ambiguous.goals[0].source && !ambiguous.goals[0].proof && !ambiguous.goals[0].observation);
  assert(!('observation' in await bench.pair('/crate', graph, proof, answer, undefined, 8)));
});

test('one query reads each written field once and never carries links over to another proof', async () => {
  const source = scan(TextDocument.create('file:///crate/src/main.rt', 'rattle', 1, 'fn f() {\n  g();\n}'));
  const fields = ['g-requires', 'g-smaller', 'returns'];
  const trials = new ProofGoals();
  trials.query = async () => ({
    status: 'trial', crate: 'app',
    goals: fields.map((name) => ({ name, line: 2, claim: 'test', facts: [], given: [], hints: [] })),
    timeline: fields.map((name) => ({ name, line: 2, facts: 0, given: 0, added: [], removed: [] })),
  });
  const bench = new Workbench(trials);
  async function links(revision: number, names: string[]) {
    const body = names.map((name) => name + ' = λ known. known.requires;').join('\n');
    const proof = scan(TextDocument.create('file:///crate/proofs/Lib.antt', 'antt', revision,
      'pub f : f-needs\nf = record {\n' + body + '\n}'));
    const graph = index([source, proof]);
    const range = proof.range;
    let lookups = 0;
    proof.range = (...args) => { lookups++; return range(...args); };
    const result = await bench.query('/crate', graph, source, { line: 1, character: 2 }, false, undefined, undefined, revision);
    assert('timeline' in result && result.timeline);
    assert.deepEqual(result.timeline.map((g) => g.proof), result.goals.map((g) => g.proof));
    assert(lookups <= names.length, 'repeated field scans: ' + lookups);
    return result.goals.map((g) => g.proof?.range.start.line);
  }
  assert.deepEqual(await links(1, fields), [2, 3, 4]);
  assert.deepEqual(await links(2, ['returns', 'g-requires', 'g-requires', 'g-requires']), [undefined, undefined, 2]);
  assert.deepEqual(await links(3, ['g-smaller']), [undefined, 2, undefined]);
});
