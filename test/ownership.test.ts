import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { ProofGoals } from '../goals';
import { Workbench } from '../workbench';
import { answerScope } from '../answerScope';
import { scan } from '../language';
import { focus, index, operationAt, origin, related } from '../navigation';
import { fieldAt, proofField, proofRefs } from '../proofRefs';
import { stepAnchor } from '../operations';

function source(name: string, text: string) {
  return scan(TextDocument.create('file:///example/' + name, name.endsWith('.rt') ? 'rattle' : 'antt', 1, text));
}
function program(name: string, file: string) {
  return source(file, readFileSync(join(process.env.RATTLE_ROOT!, 'rattle/tests/programs', name, file), 'utf8'));
}
const upstream = { skip: !process.env.RATTLE_ROOT };

test('cancellation clauses and let-bound proof records in cancel', upstream, () => {
  const rt = program('cancel', 'src/main.rt');
  const proof = program('cancel', 'proofs/Callers.antt');
  const graph = index([rt, proof, program('cancel', 'proofs/Tickets.antt')]);
  const ticket = rt.text.indexOf('*next +=');
  const owner = focus(graph, rt, ticket)!;
  assert.equal(owner.path, 'take_ticket');
  assert.equal(proofField(owner, 'overflow_add-next')!.loc.range.start.line + 1, 13);
  assert.equal(proofField(owner, 'overflow_sub-result')!.loc.range.start.line + 1, 14);
  assert.equal(focus(graph, rt, rt.text.indexOf('first + second'))?.path, 'take_two');
  assert.ok(rt.inProof(rt.text.indexOf('canceled { next.new') + 'canceled { '.length));
  assert.ok(related(graph, rt, ticket).some(site => site.kind === 'contract' && site.label === 'canceled'));
  const poll = focus(graph, rt, rt.text.indexOf('polls -= 1'))!;
  const answer = proofField(poll, 'overflow_sub-polls')!;
  assert.equal(answer.file, proof);
  assert.equal(answer.loc.range.start.line + 1, 36);
  assert.equal(fieldAt(poll, proof, answer.expression)?.name, 'overflow_sub-polls');
  assert.deepEqual(proofRefs(graph, poll, 'overflow_sub-polls').map(ref => ref.label), ['known.loop-polls-test.is']);
});

test('async body does not inherit the call or block creation goal', upstream, () => {
  const file = program('blocks', 'src/main.rt');
  const graph = index([file, program('blocks', 'proofs/Lib.antt')]);
  assert.equal(focus(graph, file, file.text.indexOf('run(async'))?.path, 'main');
  assert.equal(focus(graph, file, file.text.indexOf('async move'))?.path, 'main');
  assert.equal(focus(graph, file, file.text.lastIndexOf('+')), undefined);
  assert.equal(focus(graph, file, file.text.indexOf('nothing().await')), undefined);
});

test('thread closures and effect clauses respect function boundaries', upstream, () => {
  for (const [programName, name, clause, outside, inside] of [
    ['local', 'main', 'ensures', '40 + 4', 'visit()'],
    ['printers', 'main', 'always', 'io::stdout_session', 'say(other'],
    ['endless', 'start_worker', 'spec', 'thread::spawn_endless', 'serve()'],
  ]) {
    const file = program(programName, 'src/main.rt');
    const graph = index([file]);
    const at = file.text.indexOf(outside);
    assert.equal(focus(graph, file, at)?.path, name, programName);
    assert.ok(related(graph, file, at).some(s => s.kind === 'contract' && s.label === clause));
    const body = file.text.lastIndexOf(inside);
    assert.ok(body >= 0 && file.inNestedBody(body), programName);
    assert.equal(focus(graph, file, body), undefined);
  }
});

test('nested bodies cannot supply operation hints or anchors to the enclosing function', async () => {
  const text = [
    'async fn push(canceled: bool) {',
    '  if canceled || ready { before(); }',
    '  let f = |x: u8| x + 1;',
    '  call(move || { n += 1; while wait {} }, |y| y * 3);',
    '  let a = async move ensures { result ≡ 2 } { helper() + 1 };',
    '  let b = async { run() };',
    '  after();',
    '}',
  ].join('\n');
  const file = source('src/lib.rt', text);
  const proof = source('proofs/Lib.antt', 'pub push : push-needs\npush = record { overflow_add-n = λ _. refl }');
  const graph = index([file, proof]);
  const owner = graph.functions[0];
  for (const word of ['before', 'call(', 'async move', 'after'])
    assert.equal(focus(graph, file, text.indexOf(word)), owner, word);
  for (const word of ['x +', 'n +=', 'wait', 'y *', 'helper', 'run()'])
    assert.equal(focus(graph, file, text.indexOf(word)), undefined, word);
  const bench = new Workbench(new ProofGoals());
  const result = await bench.query('/example', graph, file, file.doc.positionAt(text.indexOf('n +=')), false);
  assert.deepEqual(result.goals, []);
  assert.ok(!('owner' in result));
  assert.deepEqual(owner.loops, []);
  assert.equal(operationAt(owner, text.indexOf('n +='), ['overflow_add-n']), undefined);
  const token = [...proof.tokens()].find(t => t.name === 'overflow_add-n')!;
  assert.deepEqual(origin(graph, proof, token), []);
  const start = text.indexOf('async move');
  const range = file.range(start, text.indexOf('};', start) + 1 - start);
  const step = { range, kind: 'call' as const, label: 'async-block' };
  assert.equal(stepAnchor(owner, step, [step])?.line, range.start.line);
  assert.equal(stepAnchor(owner, step, [step])?.character, range.start.character);
});

test('let wrappers skip initializers, preserve scope and refuse ambiguous or malformed records', () => {
  const file = source('src/lib.rt', 'fn sum() {}');
  const wrap = (rhs: string) => source('proofs/Lib.antt',
    'helper : Type\nhelper = Set\npub sum : sum-needs\nsum = ' + rhs);
  const proof = wrap('let helper = record { returns = λ k. k.fake; } in\n' +
    '  let local = (helper, helper) in record { returns = λ k. local helper k.real; }');
  const graph = index([file, proof]);
  const owner = graph.functions[0];
  assert.equal(fieldAt(owner, proof, proof.text.indexOf('k.fake')), undefined);
  const links = related(graph, file, file.text.indexOf('sum')).filter(s => s.label === 'returns');
  assert.deepEqual(links.map(s => s.range), [proofField(owner, 'returns')!.loc.range]);
  assert.equal(proofField(owner, 'returns')?.body, 'λ k. local helper k.real');
  assert.deepEqual(proofRefs(graph, owner, 'returns').map(ref => ref.label), ['k.real']);
  assert.deepEqual(answerScope(graph, proof, proof.text.indexOf('k.real'))?.locals.map(v => [v.name, v.kind]),
    [['k', 'lambda'], ['local', 'let'], ['helper', 'let']]);
  const record = 'record { returns = λ k. k.args; }';
  for (const rhs of [
    'let x = ' + record + ' in x',
    'let x = in ' + record,
    'let x = y ' + record,
    'let x = f in wrap ' + record,
    'let x = f in ' + record + '.returns',
    'let x = y in ' + record + '\nsum = ' + record,
    'let x = f.in ' + record,
    'let x = f . in ' + record,
    record + '.returns',
  ]) assert.equal(proofField(index([file, wrap(rhs)]).functions[0], 'returns'), undefined, rhs);
});

test('only outer record fields appear as navigation destinations', () => {
  const file = source('src/lib.rt', 'fn f() {}');
  const destinations = (rhs: string) => {
    const proof = source('proofs/Lib.antt', 'pub f : f-needs\nf = ' + rhs);
    return related(index([file, proof]), file, 0).map(s => s.label);
  };
  const local = 'record { nested = λ k. k.args; }';
  assert.deepEqual(destinations('record { top = λ t. ' + local + ' }'), ['f', 'f', 'top']);
  assert.deepEqual(destinations('let x = ' + local + ' in x'), ['f', 'f']);
  assert.deepEqual(destinations('let x = ' + local + ' in wrap ' + local), ['f', 'f']);
});

test('an answer cannot close beyond the next declaration', () => {
  const file = source('src/lib.rt', 'fn f() {}\nfn g() {}');
  for (const prefix of ['', 'let x = test in ']) {
    const proof = source('proofs/Lib.antt', [
      'pub f : f-needs',
      'f = ' + prefix + 'record { wrong = λ k. k.args;',
      'pub g : g-needs',
      'g = record { right = λ k. k.other; }',
      '}',
    ].join('\n'));
    const graph = index([file, proof]);
    assert.deepEqual(related(graph, file, 0).map(s => s.label), ['f', 'f']);
    assert.equal(proofField(graph.functions[0], 'wrong'), undefined);
    assert.equal(proofField(graph.functions[0], 'right'), undefined);
    assert.equal(proofField(graph.functions[1], 'right')?.body, 'λ k. k.other');
  }
});

test('typed fields nested in the counter invariant do not end the owner', upstream, () => {
  const file = program('counter', 'src/main.rt');
  const proof = program('counter', 'proofs/Invariants.antt');
  const graph = index([file, proof]);
  const labels = related(graph, proof, proof.text.indexOf('loop-done =')).map(s => s.label);
  assert.ok(labels.includes('loop-done'));
  assert.ok(labels.includes('loop-done-measure'));
});

test('borrowed closures and destructured parameters retain their own bodies', () => {
  for (const [closure, inner] of [
    ['&|x| x + 1', 'x + 1'],
    ['&mut |x| { total += x; }', 'total += x'],
    ['|Point { x, y }| x + y', 'x + y'],
    ['&mut |Point { x, y }, z: [u8; 3]| { total += x + z[y]; }', 'total += x'],
  ]) {
    const file = source('src/lib.rt', 'fn update() { apply(' + closure + '); finish(); }');
    const graph = index([file]);
    assert.equal(focus(graph, file, file.text.indexOf(inner)), undefined, closure);
    for (const outer of ['apply', 'finish'])
      assert.equal(focus(graph, file, file.text.indexOf(outer))?.path, 'update', closure);
  }
});

test('contextual clause words distinguish ordinary conditions from closure signatures', () => {
  for (const word of ['canceled', 'always', 'spec']) {
    for (const op of ['||', '|', '||\n']) {
      const file = source('src/lib.rt', 'fn update() { if stopped ' + op + ' ' + word + ' { total += 1; } }');
      const at = file.text.indexOf('total');
      const owner = focus(index([file]), file, at)!;
      assert.equal(file.inProof(at), false, op + ' ' + word);
      assert.equal(operationAt(owner, at, ['overflow_add-total']), 'overflow_add-total');
    }
    for (const head of ['||', '&mut |x|', '|Point { x, y }|', 'async move']) {
      const text = 'fn run() { let task = ' + head + ' ' + word + ' { fact } { nested() }; after(); }';
      const file = source('src/lib.rt', text);
      const graph = index([file]);
      assert.equal(file.inProof(text.indexOf('fact')), true, head + ' ' + word);
      assert.equal(focus(graph, file, text.indexOf('nested')), undefined, head + ' ' + word);
      assert.equal(focus(graph, file, text.indexOf('after'))?.path, 'run');
    }
  }
});

test('return type suffixes cannot turn the function body into a proof', () => {
  for (const type of ['Codespec', 'Uncanceled', 'Notalways', 'spec']) {
    const file = source('src/lib.rt', 'fn make() -> ' + type + ' { build() }');
    const at = file.text.indexOf('build');
    assert.equal(file.inProof(at), false, type);
    assert.equal(focus(index([file]), file, at)?.path, 'make');
  }
});

test('contextual clauses can follow result types and logic binders', () => {
  for (const header of [
    'fn run()->T',
    'fn run() -> [u8; 8]',
    'fn run<level l>()\n    logic l',
    'fn run<T>()\nwhere\n    T: Send,',
  ]) {
    const text = header + '\n    spec { contract }\n{ action() }';
    const file = source('src/lib.rt', text);
    assert.ok(file.inProof(text.indexOf('contract')), header);
    assert.equal(focus(index([file]), file, text.indexOf('action'))?.path, 'run', header);
  }
});
