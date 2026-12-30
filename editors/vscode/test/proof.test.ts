import { createHash } from 'node:crypto';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { jumpTargets, render, renderPreview, serverPath } from '../src/proof';

const start = { line: 10, character: 3 };
const anchor = { line: 10, character: 7 };
const range = { start, end: { line: 11, character: 0 } };

test('a configured program must be an absolute file on a trusted host', () => {
  assert.equal(serverPath(false, process.execPath), undefined);
  assert.equal(serverPath(true, 'node'), undefined);
  assert.equal(serverPath(true, process.cwd()), undefined);
  assert.equal(serverPath(true, process.execPath), process.execPath);
});

test('keep source and proof jumps inside the crate and require the operation anchor', t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'test π');
  fs.mkdirSync(root);
  const file = (name: string) => {
    const absolute = path.join(root, name);
    fs.writeFileSync(absolute, '');
    return { uri: pathToFileURL(absolute).toString(), range };
  };
  const source = { ...file('lib.rt'), anchor };
  const proof = file('Proof.antt');
  const pair = { label: 'answer', source, proof };
  assert.deepEqual(jumpTargets(root, true, pair), [{ label: 'answer', file: path.join(root, 'Proof.antt'), position: start }]);
  assert.deepEqual(jumpTargets(root, false, { pairs: [pair] }), [{ label: 'answer', file: path.join(root, 'lib.rt'), position: anchor }]);
  const outside = file('../Another.antt');
  const symlink = path.join(root, 'Link.antt');
  fs.symlinkSync(path.join(base, 'Another.antt'), symlink);
  assert.deepEqual(jumpTargets(root, true, { pairs: [
    { ...pair, missing: true },
    { ...pair, source: { ...source, anchor: undefined } },
    { ...pair, proof: outside },
    { ...pair, proof: { ...proof, uri: pathToFileURL(symlink).toString() } },
    { ...pair, proof: { ...proof, uri: 'command:workbench.action.closeWindow' } },
  ] }), []);
});

test('show only genuine focus first and keep assumptions separate from givens', () => {
  const goal = { name: 'overflow', claim: 'n < 256', facts: ['n : ℕ'], given: ['f : Type'] };
  const reply = { status: 'recorded', detached: true, focus: ['overflow'],
    goals: [{ ...goal, name: 'another' }, goal], issues: [{ file: 'Lib.antt', diagnostic: { range, message: 'hole' } }] };
  const view = render(reply, 'src/main.rt:5:20', true);
  assert.match(view, /Remaining goals.*src\/main.rt:5:20/);
  assert.match(view, /No proof verdict/);
  assert.match(view, /Detached trial/);
  assert.match(view, /▶ overflow\n  ⊢ n < 256/);
  assert.ok(view.indexOf('▶ overflow') < view.indexOf('another'));
  assert.match(view, /Given\n    f : Type\n\n  Assumptions\n    n : ℕ/);
  assert.match(view, /Lib.antt:11\nhole/);
  assert.doesNotMatch(render({ ...reply, proofState: 'invalidated' }, 'source', true), /overflow/);
});

test('shared review preview reports the current trial only, with no edit capability', () => {
  const term = 'known.fact', file = 'proofs/One.antt';
  const review = {
    schema: 'sidefang.review.v1', elapsedMs: 26, outcome: 'passed' as const,
    selected: { id: 'editor', term: createHash('sha256').update(term).digest('hex') },
    scope: { owner: 'f', field: 'returns', file, revision: 3, hole: '?g' },
    claim: 'x = x', binding: ['known : Facts'],
  };
  const reply = { status: 'local', original: '?g', passed: true, detached: false, proofState: 'preview', review, revision: 3 };
  const text = renderPreview(reply, file, term);
  assert.match(text, /Temporary pass/);
  assert.match(text, /- \?g\n\+ known.fact/);
  assert.match(text, /known : Facts/);
  assert.match(text, /Saved verification · not checked/);
  for (const other of [{ edit: {} }, { stale: true }, { revision: 1 }, { detached: true }, { original: '?other' }])
    assert.doesNotMatch(renderPreview({ ...reply, ...other }, file, term), /Temporary pass/);
  assert.doesNotMatch(renderPreview(reply, file, 'another'), /Temporary pass/);
  assert.doesNotMatch(renderPreview(reply, 'other', term), /Temporary pass/);
});
