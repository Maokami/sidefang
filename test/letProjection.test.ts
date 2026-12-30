import assert from 'node:assert/strict';
import test from 'node:test';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { scan } from '../language';
import { index } from '../navigation';
import { suggestionsAt } from '../suggestions';

const imports = 'from Demo.Trace use Parcel, open_box, Hit, Miss, depth';
const rule = '{r : Response} {n k : ℕ} (p : Parcel) → r ≡ open_box Hit (λ m. Miss m) p.data ' +
  '→ r ≡ Hit n → depth p < k → n < k';
const prior = 'prior = λ prev. let u = prev.archived.contract in let ok = limit u.0 u.3 prev.branch.reason u.2.bound in ok;';
const body = 'let pack = state.sent.post in ?hole';
const diagnostic = 'this hole needs `state.chosen.value < length state.args.queue`\nstate : Context\n' +
  'pack ≔ state.sent.post\n: Contract state.args.queue state.sent.res';
const tuple = '(item : specs.trace.Parcel) × Ticket item × HasDepth xs item × Audit item × (r ≡ specs.trace.open_box Hit Miss item.data)';
const contract = '⟦' + tuple + '⟧ where xs = args.queue, r = sent.res';
const fact = 'sent.res ≡ reply-make-Hit ℕ chosen.value';
const branch = 'chosen : { value : ℕ; why : ' + fact + '; }';

function probe(options: {
  tuple?: string; branch?: string; rule?: string; diagnostic?: string; prior?: string; body?: string;
  imports?: string; rows?: string[]; detached?: boolean; proof?: string; result?: string;
} = {}) {
  const text = [options.imports ?? imports, 'limit : ' + (options.rule ?? rule), 'limit x d e b = proof',
    'pub action : action-needs', 'action = record {', '  ' + (options.prior ?? prior),
    '  done = λ state. ' + (options.body ?? body) + ';', '}'].join('\n');
  const file = scan(TextDocument.create('file:///demo/proofs/Lib.antt', 'antt', 1, text));
  const src = scan(TextDocument.create('file:///demo/src/lib.rt', 'rattle', 1, 'fn action() {}'));
  const proof = { uri: options.proof ?? file.doc.uri, range: file.range(text.indexOf('done'), 4) };
  const facts = ['args : { queue : List ℕ; }', 'sent : { res : ' + (options.result ?? 'reply-Value ℕ') + '; post : ' +
    (options.tuple ?? contract) + '; }', options.branch ?? branch, ...(options.rows ?? [])];
  return suggestionsAt(index([src, file]), file, text.indexOf('?hole'), options.detached ? undefined : 'demo',
    options.diagnostic ?? diagnostic, { name: 'done', facts, proof })?.helpers.find(h => h.label === 'limit');
}

test('tie witness and equality to this alias, then separately preview the two unconfirmed projections', () => {
  const hint = probe()!;
  assert.equal(hint.application, 'limit pack.0 _ state.chosen.why _');
  assert.equal(hint.missing, 2);
  assert.deepEqual(hint.arguments.map(a => a.reason), ['let projection', 'no match', 'generated equality', 'no match']);
  assert.equal(hint.compositionTrial, 'limit pack.0 pack.4 state.chosen.why pack.2.bound');
  assert.equal(hint.evidence, 'source');
  assert.match(hint.detail, /earlier selector pack\.2\.bound/);
  assert.equal(probe({ diagnostic: diagnostic.replace('\n:', ' :'), rule: rule.replace('(λ m. Miss m)', 'Miss') })
    ?.compositionTrial, hint.compositionTrial);
});

test('an earlier selector is an analogy, so missing or competing evidence leaves a partial template', () => {
  for (const source of ['', prior + '\n  ' + prior.replace('prior', 'two').replace('bound', 'width'),
    prior.replace('u.2.bound', 'u.1.bound'), prior.replace('u.2.bound', 'v.2.bound'),
    prior.replace('limit', 'other'), prior.replace('in ok', 'in ?incomplete')]) {
    const hint = probe({ prior: source })!;
    assert.equal(hint?.application, 'limit pack.0 _ state.chosen.why _');
    assert.equal(hint.compositionTrial, undefined);
  }
  assert.equal(probe({ tuple: contract.replace('xs = args.queue', 'xs = args.other') })?.compositionTrial, undefined);
  assert.equal(probe({ rows: ['args : Other'] })?.compositionTrial, undefined);
});

test('decline stale or hidden binders, conflicting projections and different decoder or result shapes', () => {
  for (const bad of [
    { detached: true }, { proof: 'file:///other' }, { body: 'let state = x in ' + body },
    { body: body.replace('state.sent', 'state.earlier') }, { body: body.replace('?hole', 'sym ?hole') },
    { diagnostic: diagnostic.replace('pack ≔', 'prev ≔') }, { diagnostic: diagnostic.replace('post', 'other') },
    { diagnostic: diagnostic + '  (not in scope)' }, { diagnostic: diagnostic.replace('sent.res', 'old.res') },
    { diagnostic: diagnostic + '\npack ≔ state.sent.post : C state.sent.res' },
    { diagnostic: diagnostic.replace('chosen.value', 'earlier.value') },
    { tuple: contract.replace('Parcel', 'Other') }, { tuple: contract.replace(' × Ticket', ' × ?hidden × Ticket') },
    { tuple: contract.replace('Hit Miss', 'Miss Hit') }, { tuple: contract.replace('item.data', 'item.other') },
    { tuple: contract.replace('open_box', 'open_bag') }, { tuple: contract.replace('r =', 'r = other.res, r =') },
    { tuple: contract.replace('sent.res', 'old.res') }, { tuple: contract.replace('Audit item', '(Audit item') },
    { result: 'other-Value ℕ' }, { rows: [branch] }, { rows: Array(64).fill('other : Bool') },
    { branch: branch.replace('Hit', 'Miss') }, { branch: branch.replace('sent.res', 'other.res') },
    { branch: branch.replace('why : ', 'also : ' + fact + '; why : ') },
    { imports: imports.replace('open_box, ', '') }, { imports: imports + '\nfrom Other use Parcel' },
    { imports: imports.replace('Miss, ', '') }, { rule: rule.replace('Miss m', 'Miss other') },
    { rule: rule.replace('depth p', 'depth q') }, { rule: rule.replace('Hit n', 'Hit k') },
  ]) assert(!probe(bad)?.arguments.some(a => a.reason === 'let projection'),
    JSON.stringify(bad));
});
