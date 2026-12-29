import test from 'node:test';
import assert from 'node:assert/strict';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { scan } from '../language';
import { index } from '../navigation';
import { dashboard } from '../dashboard';

function source(file: string, code: string) {
  return scan(TextDocument.create('file:///pkg/' + file, file.endsWith('.rt') ? 'rattle' : 'antt', 1, code));
}

test('current reports, possible holes and incomplete links remain different', () => {
  const proof = source('proofs/Lib.antt', [
    'pub foo : foo-needs', 'foo = record { result = λ 𝓁. ?a+tail; }',
    'pub unknown : unknown-needs', 'unknown = record { result = ?other; }',
    '-- ?no', '{- ?no -}', '"?no" x?no',
  ].join('\r\n'));
  const graph = index([source('src/lib.rt', 'pub fn foo() {}'), proof, source('specs/Lib.antt', '?ignored')]);
  const view = dashboard('/pkg', graph);
  assert.deepEqual(view.counts, { reported: 0, source: 2, unlinked: 1, unread: 0, answer: 1 });
  assert.equal(proof.doc.getText(view.rows[0].range), '?a+tail');
  const range = view.rows[0].range;
  const issue = { code: 'hole', range, message: 'test' };
  const next = dashboard('/pkg', graph, new Map([[proof.doc.uri, [issue]]]));
  assert.equal(next.rows[0].kind, 'reported');
  assert.equal(next.counts.source, 1);
  const ambiguous = dashboard('/pkg', graph, new Map([[proof.doc.uri, [issue, issue]]]));
  assert.equal(ambiguous.counts.reported, 0);
});

test('inventory is bounded and an empty list never implies verification', () => {
  const many = dashboard('/pkg', index([source('proofs/Open.antt', '? '.repeat(501))]));
  assert.equal(many.counts.source, 501);
  assert.equal(many.rows.length, 500);
  assert(many.truncated);
  assert(!('verified' in dashboard('/pkg', index([]))));
});

test('duplicate owner fields do not count as uniquely navigable answer source', () => {
  const code = 'pub foo : foo-needs\nfoo = record { result = λ x. x; }';
  const graph = index([source('src/lib.rt', 'pub fn foo() {}'),
    source('proofs/A.antt', code), source('proofs/B.antt', code)]);
  const view = dashboard('/pkg', graph);
  assert.equal(view.counts.unread, 2);
  assert.equal(view.counts.answer, 0);
});
