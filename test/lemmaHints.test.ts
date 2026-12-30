import assert from 'node:assert/strict';
import test from 'node:test';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { scan } from '../language';
import { index } from '../navigation';
import { answerScope, visibleLemmas } from '../answerScope';
import { rankLemmas } from '../proofSearch';

function source(name: string, text: string) {
  const lang = name.endsWith('.rt') ? 'rattle' : 'antt';
  return scan(TextDocument.create('file:///crate/' + name, lang, 1, text));
}

function probe(prior: string[], target: string, body = 'λ h. ?answer', modules: Record<string, string> = {}) {
  const file = source('proofs/Lib.antt', [
    ...prior, 'pub task : task-needs', 'task = record { returns = ' + body + '; }',
    'later : L', 'later = done',
  ].join('\n'));
  const graph = index([
    source('src/lib.rt', 'fn task() {}'), file,
    ...Object.entries(modules).map(([name, text]) => source('proofs/' + name + '.antt', text)),
  ]);
  const at = file.text.indexOf('?answer');
  const scope = answerScope(graph, file, at);
  assert(scope);
  const { inspect, eligible } = visibleLemmas(graph, file, at, scope, 'demo');
  const [claim, ...facts] = target.split('\n');
  const items = rankLemmas(eligible, scope.locals, ['this hole needs `' + claim + '`', ...facts].join('\n'));
  return { file, inspect, items };
}

test('rank the full local index before truncation and keep repeated metavariables consistent', () => {
  const prior = [
    'pair : (x : X) → Box x x', 'pair x = mk x',
    ...Array.from({length: 30}, (_, i) => 'f' + i + ' : Box a b\nf' + i + ' = proof'),
  ];
  const { file, items } = probe(prior, 'Box h h\nh : X');
  assert.equal(items.length, 24);
  assert.equal(items[0].application, 'pair h');
  assert.match(items[0].detail, /conclusion shape · argument type matches h/);
  assert.equal(items[0].uri, file.doc.uri);
  assert.equal(file.doc.getText(items[0].range), 'pair');
  assert.equal(items[0].evidence, 'source');
  assert.equal(items[0].rank, 5);
  assert.equal(items[1].rank, 2);
  const mixed = probe(prior, 'Box h j\nh : X');
  assert(!mixed.items.some(item => item.rank > 3));
});

test('use only visible matching assumptions, preserving unknown and ambiguous arguments', () => {
  const prior = [
    'wrap : {x : ℕ} → P x → Q x → Done', 'wrap p q = build p q',
    'other : R → Done', 'other r = build r',
  ];
  const { items } = probe(prior, 'Done\nh : P n\nr : R\nz : Q m', 'λ h z. ?answer');
  assert.deepEqual(items.map(item => item.application), ['wrap h _', 'other _']);
  assert.equal(probe(prior, 'Done\nh : P n\nz : P n', 'λ h z. ?answer').items[1].application, 'wrap _ _');
  assert.equal(probe(prior, 'Done\nh : R\nh : R').items[0].application, 'other _');
  assert.equal(probe(prior, 'Done', 'λ (h : R). ?answer').items[0].application, 'other h');
});

test('only visible public imports of this crate can provide a preview term', () => {
  const prior = [
    'from Rattle.demo.crate.proofs.A use build as make, hidden',
    'from Rattle.foreign.crate.proofs.A use build as external',
    'from Rattle.demo.crate.proofs.B use build as also',
    'from Rattle.demo.crate.proofs.C use build as absent',
  ];
  const modules = {
    A: 'hidden : Done\nhidden = secret\npub build : T → Done\nbuild x = go x',
    B: 'pub build : Done\nbuild = term',
  };
  const { items } = probe(prior, 'Done\nh : T', 'λ h. ?answer', modules);
  assert.deepEqual(items.map(item => item.application), ['make h', 'also']);
  assert.match(items[0].uri, /A\.antt$/);
  assert.match(items[0].detail, /^proofs\/A.antt:3/);
  const shadow = probe(prior, 'Done', 'λ make. ?answer', modules);
  assert.deepEqual(shadow.items.map(item => item.label), ['also']);
  const collision = probe(prior.map(s => s.replace('as also', 'as make')), 'Done', 'λ h. ?answer', modules);
  assert.deepEqual(collision.items, []);
  assert.deepEqual(collision.inspect.map(row => row.uri.split('/').at(-1)), ['A.antt', 'B.antt']);
});

test('homonyms stay distinct for inspection and never yield an unqualified template', () => {
  const { items, inspect } = probe(['same : T', 'same = x', 'same : U', 'same = y'], 'T');
  assert.deepEqual(items, []);
  assert.deepEqual(inspect.map(row => row.range.start.line), [2, 0]);
  assert(inspect.every(item => !('application' in item)));
});

test('unfamiliar notation and incomplete imports never invent an applicable declaration', () => {
  const prior = ['mystery : @', 'mystery = done'];
  const { items } = probe(prior, '@');
  assert.equal(items[0].rank, 0);
  assert.equal(items[0].evidence, 'source');
  const wildcard = probe(['from Unavailable use ..', ...prior], 'T');
  assert.equal(wildcard.items.length, 0);
  assert.equal(wildcard.inspect[0].label, 'mystery');
});

test('clause patterns and implicit binders never become extra trial arguments', () => {
  const prior = [
    'lemma : {A : Type 0} (xs : List A) → length xs ≤ 0 → xs ≡ []',
    'lemma [] _ = refl', 'lemma (x ∷ xs) h = absurd omega',
    'direct :', '    x ≡ []', 'unfolding x', 'direct = refl',
  ];
  const { items } = probe(prior, 'h ≡ []  (unfolded: x ≡ [])\nh : List ℕ');
  assert.deepEqual(items.map(item => item.application), ['lemma h _', 'direct']);
  assert.equal(items[0].rank, 5);
});

test('nested imports cannot escape into a later top-level answer', () => {
  const prior = [
    'mod Private where',
    '  from Rattle.demo.crate.proofs.A use build as hidden',
    '',
    'from Rattle.demo.crate.proofs.A use other,',
    '  build as visible',
  ];
  const { items } = probe(prior, 'Done', 'λ h. ?answer', { A: 'pub build : Done\nbuild = proof' });
  assert.deepEqual(items.map(item => item.label), ['visible']);
});

test('an import following a helper does not become part of its equations', () => {
  const prior = ['pub local : Done', 'local = proof', 'from Rattle.demo.crate.proofs.A use build'];
  const { items } = probe(prior, 'Done', 'λ h. ?answer', { A: 'pub build : Done\nbuild = proof' });
  assert.deepEqual(items.map(item => item.label), ['local', 'build']);
});

test('duplicate exports stay inspection-only across many aliases, even with one usable equation', () => {
  const aliases = Array.from({ length: 300 }, (_, i) => 'build as m' + i);
  const prior = ['from Rattle.demo.crate.proofs.A use ' + aliases.join(', ')];
  const declaration = 'pub build : Done\nbuild = proof\n';
  for (const A of [declaration.repeat(300), declaration + 'pub build : Done\nbuild = ?']) {
    const { items, inspect } = probe(prior, 'Done', 'λ h. ?answer', { A });
    assert.deepEqual(items, []);
    assert.equal(inspect.length, 24);
    assert(inspect.every(item => !('application' in item)));
  }
});

test('a visible local with incomplete evidence blocks an otherwise unique argument', () => {
  const prior = ['make : T → Done', 'make x = witness x'];
  for (const incomplete of ['', '\nb : T\nb : Q', '\nb : (', '\nb : _', '\nb : P ?x']) {
    const { items } = probe(prior, 'Done\na : T' + incomplete, 'λ a b. ?answer');
    assert.equal(items[0].application, 'make _');
    assert.match(items[0].detail, /arg 1: incomplete/);
    assert.equal(items[0].missing, 1);
  }
  const closed = probe(prior, 'Done\na : T', 'λ a. (λ b. b, ?answer)');
  assert.equal(closed.items[0].application, 'make a');
});

test('distinguish a missing argument from ambiguity, even with an unreadable alternative', () => {
  const prior = ['choose : (x : T) → U → Done', 'choose x y = witness x y'];
  const absent = probe(prior, 'Done\na : Q', 'λ a. ?answer').items[0];
  assert.match(absent.detail, /arg 1 \(x\): no match/);
  assert.match(absent.detail, /arg 2: no match/);
  const uncertain = probe(prior, 'Done\na : T\nb : T', 'λ a b c. ?answer').items[0];
  assert.equal(uncertain.application, 'choose _ _');
  assert.match(uncertain.detail, /arg 1 \(x\): ambiguous/);
  assert.match(uncertain.detail, /arg 2: incomplete/);
  assert.equal(uncertain.evidence, 'source');
});

test('a conclusion can determine an implicit type for the next explicit argument', () => {
  const prior = ['box : {A : Type 0} → A → Box A', 'box x = wrap x'];
  assert.equal(probe(prior, 'Box T\nh : T').items[0].application, 'box h');
  assert.equal(probe(prior, 'Box T\nh : U').items[0].application, 'box _');
  assert.equal(probe(prior, 'Box T\nh : T\nk : T', 'λ h k. ?answer').items[0].application, 'box _');
  assert.equal(probe(prior, 'Other\nh : T').items[0].application, 'box _');
});

test('tuple spacing and a hole beside a comma never hide a competing local', () => {
  for (const [type, target] of [['P (x, y) → Done', 'Done'], ['{A : Type 0} → A → Box A', 'Box (P (x, y))']]) {
    const prior = ['mk : ' + type, 'mk p = witness p'];
    for (const tuple of ['(x,y)', '(x , y)', '(_, y)', '(x,_)', '(x,?v)']) {
      const { items } = probe(prior, target + '\na : P (x, y)\nb : P ' + tuple, 'λ a b. ?answer');
      assert.equal(items[0].application, 'mk _', tuple);
      assert.match(items[0].detail, /[_?]/.test(tuple) ? /arg 1: incomplete/ : /arg 1: ambiguous/);
    }
  }
});

test('copy an in-scope projection from the selected goal and keep its premise open', () => {
  const prior = ['empty : (xs : List ℕ) → length xs ≤ 0 → xs ≡ []', 'empty xs h = proof'];
  const claim = 'row.bytes.now ≡ []  (unfolded: outer.loop.bytes.now ≡ [])';
  const facts = '\nrow ≔ outer.loop : record {bytes : Bytes; state : T}\nouter : Context';
  const item = probe(prior, claim + facts, 'λ outer. let row = outer.loop in ?answer').items[0];
  assert.equal(item.application, 'empty row.bytes.now _');
  assert.equal(item.arithmeticTrial, 'empty row.bytes.now omega');
  assert.equal(item.missing, 1);
  assert.equal(item.evidence, 'source');
  assert.equal(item.rank, 4);
  assert.match(item.detail, /arg 1 \(xs\): goal projection row.bytes.now/);
  assert.match(item.detail, /arg 2: no match/);
  assert.doesNotMatch(item.detail, /argument type matches/);
});

test('a matched projection may constrain a later local without resolving competing proofs', () => {
  const prior = ['rule : (x : X) → P x → Pair x x', 'rule x p = make x p'];
  const target = 'Pair h.part.0 h.part.0\nh : Container\np : P h.part.0';
  const unique = probe(prior, target, 'λ h p. ?answer').items[0];
  assert.equal(unique.application, 'rule h.part.0 p');
  assert.match(unique.detail, /argument type matches p/);
  const duplicate = probe(prior, target + '\nq : P h.part.0', 'λ h p q. ?answer').items[0];
  assert.equal(duplicate.application, 'rule h.part.0 _');
  assert.match(duplicate.detail, /arg 2: ambiguous/);
  const near = probe(prior, target.replace('0 h.part.0', '0 h.part.1'), 'λ h p. ?answer').items[0];
  assert.doesNotMatch(near.application, /h\.part/);
});

test('do not project from invisible, ambiguous, malformed or composite goal expressions', () => {
  const prior = ['rule : (x : X) → Box x', 'rule x = proof'];
  const unresolved = (claim: string, body = 'λ h. ?answer') => {
    const item = probe(prior, claim, body).items[0];
    assert.equal(item.application, 'rule _', claim);
    assert.doesNotMatch(item.detail, /goal projection/);
  };
  unresolved('Box h.field\nh : Record', 'λ outer. (λ h. h, ?answer)');
  unresolved('Box h.field\nh : Outer\nh : Inner', 'λ h. (λ h. ?answer)');
  unresolved('Box h.field', 'λ (h : Record). ?answer');
  for (const type of ['_', 'Unknown ?a', '(']) unresolved('Box h.field\nh : ' + type);
  for (const path of ['other.field', 'h..field', 'h._', 'h.x--tail', '(f h.field)', 'h' + '.part'.repeat(9)]) {
    unresolved('Box ' + path + '\nh : Record');
  }
});

test('never infer a projection from an argument match or a shadowed helper parameter', () => {
  const prior = ['link : (x : X) → P x → Done', 'link x f = proof'];
  const hidden = ['rule : (x : X) → {x : Y} → Box x', 'rule x = proof'];
  assert.equal(probe(hidden, 'Box h.part\nh : Record').items.length, 0);
  const local = probe(prior, 'Done\nh : Record\np : P h.part', 'λ h p. ?answer');
  assert.equal(local.items[0].application, 'link _ p');
});

test('offer a separate arithmetic trial only for one final bound on a traced argument', () => {
  const prior = ['small : (n : ℕ) → n < 16 → Small n', 'small n proof = witness n proof'];
  const projected = probe(prior, 'Small h.n\nh : Record').items[0];
  assert.equal(projected.application, 'small h.n _');
  assert.equal(projected.arithmeticTrial, 'small h.n omega');
  assert.equal(projected.missing, 1);
  assert.equal(projected.evidence, 'source');
  const local = probe(prior, 'Small h\nh : ℕ').items[0];
  assert.equal(local.arithmeticTrial, 'small h omega');
  const proved = probe(prior, 'Small h\nh : ℕ\nf : h < 16', 'λ h f. ?answer').items[0];
  assert.equal(proved.application, 'small h f');
  assert.equal(proved.arithmeticTrial, undefined);
  const ambiguous = probe(prior, 'Small h\nh : ℕ\nf : h < 16\ng : h < 16', 'λ h f g. ?answer').items[0];
  assert.equal(ambiguous.application, 'small h _');
  assert.equal(ambiguous.arithmeticTrial, undefined);
});

test('do not guess arithmetic under incomplete scope, implicit binders or unrelated premises', () => {
  const trial = (type: string, target = 'Small h.n\nh : Record', body = 'λ h. ?answer') =>
    probe(['small : ' + type, 'small n proof = witness n proof'], target, body).items[0]?.arithmeticTrial;
  const shape = '(n : ℕ) → n ≤ 3 → Small n';
  assert.equal(trial(shape, 'Other h.n\nh : Record'), undefined);
  assert.equal(trial(shape, 'Small h.n\nh : Record', 'λ x. ?answer'), undefined);
  assert.equal(trial(shape, 'Small h.n\nh : Record\nh : Outer'), undefined);
  assert.equal(trial(shape, 'Small h.n\nh : Record', 'λ h x. ?answer'), undefined);
  assert.equal(trial(shape, 'Small h', 'λ (h : ℕ). ?answer'), undefined);
  for (const type of [
    '{m : ℕ} (n : ℕ) → n ≤ m → Small n', '{m : ℕ} (n : ℕ) → n ≤ 3 → Small n',
    '(n : ℕ) → (p : n ≤ 3) → Small n', '(n : ℕ) → n ≡ 3 → Small n',
    '(n : ℕ) → n ≤ 3 → n < 4 → Small n', '(n : ℕ) → 0 ≤ 3 → Small n',
    '(n : ℕ) → custom n ≤ 3 → Small n', '(n : ℤ) → n < 0 → Small n',
    '(n : X) → length n < 0 → Small n', '(n : ℕ) → n < unknown → Small n',
  ]) assert.equal(trial(type), undefined, type);
});

test('a repeated function in a computed goal breaks only the lowest source ties', () => {
  const prior = [
    'first {ℓ} : Start (build {ℓ} checks)', 'first = proof',
    'second : (n : ℕ) → Later (build checks) n', 'second n = next n',
    'near : Other', 'near = proof',
    'useful : X → Another', 'useful x = wrap x',
    'product : Tag × Tag', 'product = pair',
  ];
  const goal = 'Box (checks empty) × ((item : T) → Box (checks (add item)))';
  const { items } = probe(prior, goal + '\nh : X');
  assert.deepEqual(items.map(item => item.application), ['product', 'useful h', 'second _', 'first', 'near']);
  assert.deepEqual(items.map(item => item.rank), [2, 1, 0, 0, 0]);
  for (const item of items.slice(2, 4)) {
    assert.match(item.detail, /repeated function checks/);
    assert.equal(item.evidence, 'source');
  }
});

test('only a fixed argument and distinct visible calls can break a source tie', () => {
  const prior = [
    'rule : Goal (wrap pred)', 'rule = proof',
    'shadow : (pred : T) → Goal (wrap pred)', 'shadow p = proof',
    'premise : Goal pred → Other', 'premise p = proof',
    'near : Unrelated', 'near = proof',
  ];
  const target = 'pred a × pred b';
  assert.deepEqual(probe(prior, target).items.map(i => i.label), ['rule', 'near', 'premise', 'shadow']);
  for (const goal of ['pred a × pred a', 'pred a × other b', 'pred × pred', 'other.pred a × other.pred b',
    '(pred : T) → pred a × pred b', 'pred a × pred ?b', 'pred a × pred _', '@']) {
    assert.equal(probe(prior, goal).items[0].label, 'near', goal);
  }
  assert.equal(probe(prior, target, 'λ pred. ?answer').items[0].label, 'near');
  const imported = probe(['from Rattle.demo.crate.proofs.F use lift', 'near : Other', 'near = proof'],
    target, 'λ h. ?answer', { F: 'pub lift : Goal (wrap pred)\nlift = proof' });
  assert.deepEqual(imported.items.map(item => item.label), ['near', 'lift']);
});
