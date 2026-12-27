import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { scan } from '../language';
import { Compiler, schema } from '../compiler';
import { apply, changedMeaning, evidence, fits, lookup, plan, visible } from '../references';

const file = (name: string, text: string) => ({
  name,
  file: scan(TextDocument.create('file:///app/' + name, name.endsWith('rt') ? 'rattle' : 'antt', 1, text)),
});
// Marks every `name` in `text`, in order, with the given row for each. '' leaves one unmarked.
function mark(text: string, name: string, rows: string[], module = 'src/lib.rt') {
  let from = 0;
  return rows.flatMap((row) => {
    const at = text.indexOf(name, from);
    assert.ok(at >= 0);
    from = at + name.length;
    const [tag, ...rest] = row.split(' ');
    return tag ? [[tag, module, Buffer.byteLength(text.slice(0, at)), Buffer.byteLength(name), ...rest].join('\t')] : [];
  });
}
// The driver counts its name rows. Most cases here are about their contents.
const seal = (list: string[]) => [...list.filter((it) => !it.startsWith('resolved')),
  'resolved\t' + list.filter((it) => /^(item|ref|made|gap|lost|scope|name)\t/.test(it)).length];
const text = '// 가\npub fn old() {}\npub fn run() { old(); let f = old; }\n';
const rows = [...mark(text, 'old', ['item function app::old', 'ref function app::old', 'ref function app::old']), 'resolved\t3'];

test('a rename edits exact UTF-8 spans and nothing else', () => {
  const found = evidence(rows);
  const hit = lookup(found, 'src/lib.rt', Buffer.byteLength(text.slice(0, text.lastIndexOf('old'))));
  assert.ok(hit.state === 'exact' && hit.declaration);
  const result = plan(found, [file('src/lib.rt', text)], hit.target, 'fresh');
  assert.ok(typeof result !== 'string');
  assert.deepEqual(result.blocks, []);
  const next = apply(new Map([['src/lib.rt', text]]), result.edits).get('src/lib.rt')!;
  assert.equal(next, text.replaceAll('old', 'fresh'));
  const after = [...mark(next, 'fresh', ['item function app::fresh', 'ref function app::fresh', 'ref function app::fresh']), 'resolved\t3'];
  assert.equal(changedMeaning(found, evidence(after), result), undefined);
  // The same places, but one use now means another function.
  const moved = after.with(2, after[2].replace('app::fresh', 'app::other'));
  assert.match(changedMeaning(found, evidence(moved), result)!, /changed meaning/);
  assert.match(changedMeaning(found, evidence(after.slice(0, -1)), result)!, /incomplete/);
});

test('preserve every direct and indirect call when rechecking the renamed copy', () => {
  const source = file('src/lib.rt', text);
  const span = Buffer.byteLength(text.slice(0, text.indexOf('old();')));
  const site = 'site\tsrc/lib.rt\t' + span + '\t5\tapp::old';
  const found = evidence([site, site, ...rows]);
  const result = plan(found, [source], found.items[0], 'fresh');
  assert.ok(typeof result !== 'string' && !result.blocks.length);
  const next = text.replaceAll('old', 'fresh');
  const refs = seal(mark(next, 'fresh', ['item function app::fresh', 'ref function app::fresh', 'ref function app::fresh']));
  const changed = 'site\tsrc/lib.rt\t' + (span + 2) + '\t7\tapp::fresh';
  const reason = (...calls: string[]) => changedMeaning(found, evidence([...calls, ...refs]), result);
  assert.equal(reason(changed, changed), undefined);
  assert.match(reason(changed)!, /call/);
  assert.match(reason(changed, changed.replace('app::fresh', 'other::fresh'))!, /call/);
  assert.match(reason(changed, changed, 'indirect\tsrc/lib.rt\t0\t1')!, /call/);
  assert.equal(evidence([site + '\textra', ...rows]).complete, false);
  assert.equal(evidence(['indirect\tsrc/lib.rt\tNaN\t7', ...rows]).complete, false);
  assert.equal(fits(evidence([site.replace('src/lib.rt', 'missing.rt'), ...rows]),
    new Map([['src/lib.rt', text]])), false);
  const conflict = evidence([site, site.replace('app::old', 'other::old'), ...rows]);
  const ambiguous = plan(conflict, [source], conflict.items[0], 'fresh');
  assert.ok(typeof ambiguous !== 'string' && ambiguous.blocks.some((block) => block.reason.includes('typed call')));
});

test('a spelling without an identity refuses the whole preview', () => {
  const target = { module: '', start: 0, length: 0, kind: 'function' as const, path: 'app::old' };
  const blocks = (found: string[], files: ReturnType<typeof file>[], name = 'fresh') => {
    const result = plan(evidence(seal(found)), files, target, name);
    return typeof result === 'string' ? result : result.blocks.map((it) => it.file + ' ' + it.reason);
  };
  const lib = file('src/lib.rt', text);
  assert.deepEqual(blocks(rows.toSpliced(2, 1), [lib]), ['src/lib.rt no compiler identity']);
  assert.deepEqual(blocks([...rows, rows[2].replace('app::old', 'app::b::old')], [lib]), ['src/lib.rt several targets']);
  const gap = rows[1].split('\t').slice(1, 4).join('\t');
  assert.deepEqual(blocks([...rows.toSpliced(1, 1), 'gap\t' + gap + '\ttrait'], [lib]), ['src/lib.rt unresolved trait']);
  assert.deepEqual(blocks(rows, [lib, file('proofs/Lib.antt', 'old-needs = old_x\n')]), ['proofs/Lib.antt proof text']);
  assert.deepEqual(blocks(rows, [lib, file('src/unused.rt', 'fn old() {}')]), ['src/unused.rt no compiler identity']);
  assert.deepEqual(blocks(rows, [lib], 'run'), ['src/lib.rt new name in use']);
  const site = ['site', 'src/lib.rt', Buffer.byteLength(text.slice(0, text.indexOf('old();'))), 5, 'app::b::old'].join('\t');
  assert.deepEqual(blocks([...rows, site], [lib]), ['src/lib.rt disagrees with the typed call']);
  assert.deepEqual(blocks([...rows, site.replace('app::b::old', 'app::old')], [lib]), []);
  assert.ok(blocks(rows, [file('src/lib.rt', text.replace('// 가', '//@generated')) ]).length);
  for (const name of ['old', 'fn', '_', 'a-b', 'a b', '1a', '']) assert.equal(typeof blocks(rows, [lib], name), 'string');
});

test('a lost or altered row spoils the whole report', () => {
  const complete = (list: string[]) => { const it = evidence(list); return it.complete && fits(it, new Map([['src/lib.rt', text]])); };
  assert.ok(complete(rows));
  for (let i = 0; i < rows.length; i++) assert.ok(!complete(rows.toSpliced(i, 1)), 'without row ' + i);
  assert.ok(!complete([...rows, rows[0]]));
  assert.ok(!complete([...rows, 'resolved\t3']));
  assert.ok(!complete(['unresolved\tsession', ...rows]));
  const cells = rows[0].split('\t');
  for (const [i, value] of [[1, ''], [2, '-1'], [2, 'x'], [2, '0'], [3, '9999'], [3, '2'], [4, 'thing'], [5, 'app::other'], [5, '']] as const)
    assert.ok(!complete([cells.with(i, value).join('\t'), ...rows.slice(1)]), i + ' ' + value);
  assert.ok(!complete([rows[0] + '\textra', ...rows.slice(1)]));
  assert.match(String(plan(evidence(rows.slice(0, -1)), [file('src/lib.rt', text)], { module: '', start: 0, length: 0, kind: 'function', path: 'app::old' }, 'x')), /incomplete/);
});

test('identities outside the crate or in a trait are refused', () => {
  const at = { module: 'src/lib.rt', start: 0, length: 3 };
  const files = [file('src/lib.rt', '')];
  assert.match(String(plan(evidence(rows), files, { ...at, kind: 'method', path: 'alloc::vec::impl-Vec-T::new' }, 'x')), /outside this crate/);
  const member = evidence(['item\tsrc/lib.rt\t0\t1\ttrait\tapp::Gives', 'item\tsrc/lib.rt\t2\t4\tfunction\tapp::Gives::give',
    'item\tsrc/lib.rt\t9\t4\tfunction\tapp::impl-Gives-for-X::give', 'resolved\t3']);
  for (const path of ['app::Gives::give', 'app::impl-Gives-for-X::give'])
    assert.match(String(plan(member, files, { ...at, kind: 'method', path }, 'x')), /trait member/);
});

test('conflicting and unsettled names have no target', () => {
  const found = evidence(['ref\ta.rt\t0\t3\tfunction\tapp::a', 'ref\ta.rt\t0\t3\ttype\tapp::b', 'gap\ta.rt\t5\t3\ttrait',
    'ref\ta.rt\t9\t1\tlocal\t', 'made\ta.rt\t20\t9\tfunction\tapp::a', 'lost\ta.rt\t20\t9\tmodule',
    'scope\ta.rt\t0\t90', 'scope\ta.rt\t40\t20',
    'name\ta.rt\t0\t90\tapp\tfunction\tapp::x', 'name\ta.rt\t0\t90\tapp\ttype\tapp::y',
    'name\ta.rt\t0\t90\tA::new\tfunction\tapp::A::new', 'name\ta.rt\t0\t90\tA\ttype\tapp::A',
    'name\ta.rt\t40\t20\tAll\ttype\tapp::b::All']);
  const state = (byte: number) => { const it = lookup(found, 'a.rt', byte); return it.state === 'unsettled' ? it.reason : it.state; };
  assert.deepEqual([0, 5, 9, 20, 30].map(state), ['several targets', 'trait', 'local', 'unseen', 'unseen']);
  const seen = (byte: number, prefix: string) => visible(found, 'a.rt', byte, prefix)?.map((it) => it.name);
  assert.deepEqual(seen(5, 'A'), ['A']);
  assert.deepEqual(seen(5, 'A::'), ['A::new']);
  assert.deepEqual(seen(5, 'a'), []);
  assert.deepEqual(seen(45, 'A'), ['All']);
  assert.equal(seen(95, 'A'), undefined);
  assert.equal(visible(found, 'b.rt', 0, ''), undefined);
});

test('an older driver never receives a refs request', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sidefang-driver-'));
  try {
    const old = join(dir, 'old'), next = join(dir, 'new');
    const body = (announce: string) => `#!/usr/bin/env node
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  if (line.startsWith('check\\t')) console.log(${JSON.stringify(announce)} + 'ok');
  if (line.startsWith('refs\\t')) ${announce ? "console.log('resolved\\t0\\nok')" : 'process.exit(3)'};
});
`;
    writeFileSync(old, body(''));
    writeFileSync(next, body('schema\t2\n'));
    for (const it of [old, next]) chmodSync(it, 0o755);
    const source = new Map([['src/lib.rt', '']]);
    for (const [name, expected] of [[old, ['ok']], [next, ['resolved\t0', 'ok']]] as const) {
      const driver = new Compiler(name);
      assert.deepEqual(await driver.references(source), expected);
      assert.deepEqual(await driver.references(source), expected);
      driver.stop();
    }
    assert.equal(schema(['ok']), 1);
    assert.equal(schema(['schema\t3', 'ok']), 0);
    assert.equal(schema(['schema\t2', 'schema\t2', 'ok']), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
