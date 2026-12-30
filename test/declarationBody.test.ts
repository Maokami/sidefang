import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { replaceDeclarationBody, selectDeclarationBody } from '../declarationBody';

const read = (kind: string) => fs.readFileSync(path.resolve(__dirname, '../../engine', kind, 'Lib.antt'), 'utf8');
const specs = read('specs');
const name = 'trial-no-replay';
const statement = 'pub trial-no-replay : (old next count positions source : ℕ)\n' +
  '  → old < next → ¬ (TrialFrame next old count positions source)\n' +
  'trial-no-replay old next count positions source newer accepted =';
const lemma = statement + ' omega accepted.2';

test('the real engine declaration exposes its signature, equation prefix and exact proof only', () => {
  const { start, end, statement: pinned } = selectDeclarationBody(specs, name);
  assert.equal(pinned, statement);
  assert.equal(specs.slice(start, end), 'omega accepted.2');
  for (const [source, owner, original] of [
    [specs, name, 'omega accepted.2'],
    [specs, 'outside-end', 'omega hit.1'],
    [specs, 'focus-end-excluded', 'omega hit.3'],
    [specs, 'receipt-once', 'grind'],
    [specs, 'ambiguous-argument', 'omega available.0'],
    [read('proofs'), 'checked_context', 'valid-context text_eq text_eq-eq'],
  ]) {
    const span = selectDeclarationBody(source, owner);
    assert.equal(source.slice(span.start, span.end), original);
    const masked = source.slice(0, span.start) + '?goal' + source.slice(span.end);
    assert.equal(replaceDeclarationBody(masked, owner, original), source);
    assert.equal(replaceDeclarationBody(source, owner, 'refl'), masked.replace('?goal', 'refl'));
  }
});

test('the reviewer keeps whitespace, comments, non-BMP characters and all surrounding declarations', () => {
  const prefix = '-- 🐍 ' + lemma.split('\n')[0] + '\n{-\n' + lemma + '\n-}\n';
  const suffix = '   \n\npub other : (x : ℕ) → x ≡ x\nother x = refl\n';
  const seed = prefix + statement + '    ?goal' + suffix;
  assert.equal(selectDeclarationBody(seed, name).statement, statement);
  for (const next of ['omega', 'omega only (newer, accepted.2)', 'grind_qf', 'grind (newer, accepted.2)', 'accepted.2']) {
    assert.equal(replaceDeclarationBody(seed, name, next), prefix + statement + '    ' + next + suffix);
  }
});

test('reject ambiguous, hidden, patterned, attributed or multi-line equations', () => {
  for (const source of [
    '', lemma + '\n' + lemma, lemma + '\ntrial-no-replay x = refl',
    lemma + '\n  trial-no-replay x = refl', lemma + '\ntrial-no-replay (suc x) = refl',
    'pub trial-no-replay : \ntrial-no-replay x = refl', 'pub trial-no-replay : Type 0\ntrial-no-replay = ?goal',
    'from elsewhere use trial-no-replay\n' + lemma, 'unfoldable\n' + lemma, 'mod M where\n' + lemma,
    '#[attr]\n' + lemma, '@[attr]\n' + lemma, lemma + '\n  "hidden"', lemma + '\npub trial-no-replay x = refl',
    '  ' + lemma, 'abbrev ' + lemma, 'axiom ' + lemma, 'private ' + lemma,
    'from other use newer\n' + lemma, lemma.replace('newer accepted', 'true accepted'),
    'pub data D : Type 0 where\n  newer : D\n' + lemma, lemma + '\n\u00a0trial-no-replay x = refl',
    'pub axiom extra : ℕ\n' + lemma, '(\n' + lemma + '\n)', '{-\n' + lemma + '\n-}',
    lemma.replace('newer accepted', 'newer newer'), lemma.replace('newer accepted', 'newer (suc n)'),
    lemma.replace('newer accepted', 'newer _'), lemma.replace('newer accepted', 'newer axiom'),
    lemma.replace('  →', '  -- hidden\n  →'), lemma.replace('  →', 'unfolding TrialFrame\n  →'),
    lemma + '\n  where\n    extra = refl', lemma + '\n\n  other', lemma + ' -- tail',
    lemma + '; other = refl', lemma + '\n«trial-no-replay» x = refl',
    lemma.replace('omega accepted.2', 'omega\n  accepted.2'), lemma.replace('= omega', '=\n  omega'),
    lemma.replace('trial-no-replay old', 'other old'), lemma.replace('→ ¬', '→ ?goal'),
    lemma.replace('omega accepted.2', 'not-imported'), lemma.replace('newer accepted', 'newer accepted.0'),
  ]) assert.throws(() => selectDeclarationBody(source, name), Error, source);
  for (const invalid of ['', 'trial', 'trial-no-replay ', name + '\n', name + '.*', 'pub', '_']) {
    assert.throws(() => selectDeclarationBody(lemma, invalid));
  }
});

test('a proposal can name only permitted proof forms and in-scope references', () => {
  for (const body of [
    '', '  ', ' refl', 'refl ', 'refl\n', '?goal', '_', 'omega ?hole', 'step', 'grind ?', 'grind only ()',
    'omega unknown', 'omega accepted.other', 'omega accepted.2, newer', 'grind (accepted.2, )', 'omega steps 1000',
    'omega only (accepted.2, unknown)', 'omega only (accepted.2) in x', 'refl -- stuff',
    'omega {- comment -}', 'refl\npub axiom fake : ℕ', 'refl; axiom fake : ℕ', 'refl\rpub weak',
    'axiom', 'admit', 'postulate', 'unsafe', 'from other use axiom', 'unfolding TrialFrame',
    'refl\u2028pub', 'refl\u202e', '«refl»', '\x00', 'x'.repeat(8193),
  ]) assert.throws(() => replaceDeclarationBody(lemma, name, body), Error, body);

  const proof = read('proofs');
  assert.throws(() => replaceDeclarationBody(proof, 'checked_context', 'valid-context text_eq unknown'));
  assert.throws(() => replaceDeclarationBody(proof, 'checked_context', 'Rattle.proofline.specs.valid-context'));
});
