// Compares name evidence with a real driver session. Usage: node dist/test/identities.js <driver> [args]
import assert from 'node:assert/strict';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { scan } from '../language';
import { Compiler, schema } from '../compiler';
import { apply, changedMeaning, evidence, fits, lookup, plan, visible, type Evidence } from '../references';

const [executable, ...args] = process.argv.slice(2);
const session = new Compiler(executable, args);
const root = 'src/lib.rt';
type Sources = Record<string, string>;
const input = (files: Sources | string) => new Map(Object.entries(typeof files === 'string' ? { [root]: files } : files));

async function names(files: Sources | string) {
  const rows = await session.references(input(files));
  assert.equal(rows.at(-1), 'ok', rows.filter((it) => it.startsWith('error')).join('\n') || rows.join('\n'));
  assert.equal(schema(rows), 2);
  const found = evidence(rows);
  assert.ok(found.complete && fits(found, input(files)), rows.filter((it) => /^(un)?resolved/.test(it)).join());
  return { found, rows };
}
// The byte of the `nth` time that `needle` occurs, plus where `inner` starts in it.
function byte(text: string, needle: string, inner = '', nth = 0) {
  let at = -1;
  for (let i = 0; i <= nth; i++) at = text.indexOf(needle, at + 1);
  assert.ok(at >= 0, needle);
  return Buffer.byteLength(text.slice(0, at + needle.indexOf(inner)));
}
function target(found: Evidence, text: string, needle: string, inner = '', module = root) {
  const hit = lookup(found, module, byte(text, needle, inner));
  return hit.state === 'exact' ? hit.target.path : hit.state === 'unsettled' ? '? ' + hit.reason : hit.state;
}

async function associated() {
  const text = `// 가 🐍
pub trait Gives { type Out; fn give(&self) -> Self::Out; }
pub trait Other { type Out; }
pub struct X {}
impl Gives for X { type Out = bool; fn give(&self) -> bool { true } }
pub fn generic<T: Gives>(x: &T) -> T::Out { x.give() }
pub fn concrete(x: &X) -> bool { x.give() }
pub fn written(x: <X as Gives>::Out) -> bool { x }
`;
  const { found } = await names(text);
  assert.equal(target(found, text, 'type Out; fn', 'Out'), 'app::Gives::Out');
  assert.equal(target(found, text, 'type Out; }', 'Out'), 'app::Other::Out');
  // Two traits share the name. Only the witness says which one a use means.
  for (const [needle, inner] of [['T::Out', 'Out'], ['>::Out', 'Out'], ['Self::Out', 'Out']])
    assert.equal(target(found, text, needle, inner), 'app::Gives::Out', needle);
  assert.equal(target(found, text, 'T: Gives', 'Gives'), 'app::Gives');
  assert.equal(target(found, text, 'Gives for X'), 'app::Gives');
  assert.equal(target(found, text, 'for X', 'X'), 'app::X');
  assert.equal(target(found, text, '&X', 'X'), 'app::X');
  const [generic, concrete] = [byte(text, 'x.give() }', 'give'), byte(text, 'x.give() }', 'give', 1)]
    .map((at) => lookup(found, root, at));
  assert.ok(generic.state === 'exact' && generic.target.path === 'app::Gives::give');
  assert.ok(concrete.state === 'exact' && concrete.target.path === 'app::impl-Gives-for-X::give', JSON.stringify(concrete));
}

async function values() {
  const text = `pub mod a { pub const N: usize = 3; pub struct S { pub n: usize } pub enum E { P, Q(usize) } pub fn f() -> usize { N } }
use a::{f as g, S};
pub fn n() -> usize { a::N }
pub fn make(n: usize) -> S { S { n } }
pub fn read(s: &S) -> usize { s.n }
pub fn pick(e: &a::E) -> usize { match e { a::E::P => 0, a::E::Q(n) => *n } }
pub fn pointer() -> fn() -> usize { g }
pub fn shadow() -> usize { let f = 1; f }
pub fn block() -> usize { fn n() -> usize { 7 } n() }
`;
  const { found } = await names(text);
  assert.equal(target(found, text, 'a::N', 'N'), 'app::a::N');
  assert.equal(target(found, text, '{ N }', 'N'), 'app::a::N');
  assert.equal(target(found, text, '-> S {', 'S'), 'app::a::S');
  assert.equal(target(found, text, 'S { n } }'), 'app::a::S');
  assert.equal(target(found, text, 'a::E::P', 'P'), 'app::a::E#0');
  assert.equal(target(found, text, 'a::E::Q', 'Q'), 'app::a::E#1');
  assert.equal(target(found, text, '{ g }', 'g'), 'app::a::f');
  assert.equal(target(found, text, 'f as g'), 'app::a::f');
  for (const [needle, inner] of [['=> *n }', 'n'], ['1; f', 'f'], ['s.n', 'n']]) assert.match(target(found, text, needle, inner), /^\?/);
  assert.notEqual(target(found, text, '} n() }', 'n'), 'app::n');
  const seen = (prefix: string, at = byte(text, 'use a')) => visible(found, root, at, prefix)!.map((it) => it.name + ' ' + it.path);
  assert.ok(seen('S').includes('S app::a::S') && seen('g').every((it) => !it.startsWith('g ')));
  // Private to `a`, or never imported here.
  assert.deepEqual(seen('N'), []);
  assert.deepEqual(seen('f'), []);
  assert.deepEqual(seen('N', byte(text, 'pub fn f')), ['N app::a::N']);
}

async function expansions() {
  const text = `fn yes() -> bool { true }
fn no() -> bool { false }
#[macro_export] macro_rules! inner { ($e:expr) => { $e || crate::no() }; }
#[macro_export] macro_rules! outer { ($e:expr) => { crate::inner!($e) && crate::inner!(crate::yes()) }; }
pub fn run() -> bool { crate::outer!(yes()) }
pub fn plain() -> bool { yes() }
`;
  const { found, rows } = await names(text);
  const call = byte(text, 'crate::outer!(yes())');
  const own = rows.filter((it) => it.startsWith('expansion\t')).map((it) => it.split('\t'));
  assert.ok(own.length >= 4, rows.filter((it) => /^(site|expansion)/.test(it)).join('\n'));
  // Each generated call has its own place in the expanded body, though they share an invocation.
  assert.equal(new Set(own.map((it) => it[5] + ':' + it[6])).size, own.length);
  for (const row of own) assert.ok(Number(row[7]) >= call && Number(row[7]) < call + 'crate::outer!(yes())'.length, row.join(' '));
  const written = byte(text, 'outer!(yes())', 'yes');
  assert.ok(own.some((it) => Number(it[3]) === written && Number(it[4]) === 5 && it[9] === 'app::yes'));
  assert.ok(own.some((it) => Number(it[3]) !== written && it[9] === 'app::yes'));
  assert.equal(target(found, text, 'outer!(yes())', 'yes'), 'app::yes');
  assert.ok(found.made.some((it) => it.path === 'app::no'));
  // The macro's own `yes` has no identity, so a rename can't be offered.
  const old = lookup(found, root, byte(text, 'yes'));
  assert.ok(old.state === 'exact');
  const file = scan(TextDocument.create('file:///app/src/lib.rt', 'rattle', 1, text));
  const result = plan(found, [{ name: root, file }], old.target, 'sure');
  assert.ok(typeof result !== 'string' && result.blocks.length === 1 && result.blocks[0].start === byte(text, 'crate::yes', 'yes'));
}

async function indirect() {
  const text = 'pub fn f(x: bool) -> bool { x }\npub fn run(f: fn(bool) -> bool, g: &dyn Fn(bool) -> bool) -> bool { f(true) && crate::f(true) }\n';
  const { found, rows } = await names(text);
  assert.deepEqual(found.indirect, [{ module: root, start: byte(text, 'f(true)'), length: 7 }]);
  assert.match(target(found, text, '{ f(true)', 'f('), /^\? local/);
  assert.equal(target(found, text, 'crate::f', 'f'), 'app::f');
  assert.ok(!rows.some((it) => it.startsWith('site\t' + root + '\t' + byte(text, 'f(true)') + '\t')));
}

async function generated() {
  const text = `mod made;
pub trait Named { fn name(&self) -> usize; }
#[macro_export] macro_rules! named { ($t:ident, $n:expr) => { pub struct $t {} impl crate::Named for $t { fn name(&self) -> usize { $n } } }; }
crate::named!(One, 1);
pub fn run(x: &One) -> usize { x.name() + made::value() }
`;
  const files = { [root]: text, 'src/made.rt': '// @generated\npub fn value() -> usize { 2 }\n' };
  const { found } = await names(files);
  assert.equal(target(found, text, 'made::value', 'value'), 'app::made::value');
  assert.equal(target(found, text, 'x: &One', 'One'), 'app::One');
  const hit = lookup(found, root, byte(text, 'x: &One', 'One'));
  assert.ok(hit.state === 'exact');
  const file = scan(TextDocument.create('file:///app/src/lib.rt', 'rattle', 1, text));
  const result = plan(found, [{ name: root, file }], hit.target, 'Two');
  assert.ok(typeof result === 'string' && /generated/.test(result), 'a macro declared it');
  // The other declaration has an identity, but a tool owns its file.
  const value = lookup(found, root, byte(text, 'made::value', 'value'));
  assert.ok(value.state === 'exact');
  const both = plan(found, Object.entries(files).map(([name, it]) => ({ name, file: scan(TextDocument.create('file:///app/' + name, 'rattle', 1, it)) })), value.target, 'other');
  assert.ok(typeof both !== 'string' && both.blocks.some((it) => it.file === 'src/made.rt' && it.reason === 'generated file'));
  // A module without its file is an input error, not a missing name.
  const missing = await session.references(input({ [root]: text }));
  assert.notEqual(missing.at(-1), 'ok');
  assert.ok(!evidence(missing).complete);
}

async function rename() {
  const lib = `mod util;
use crate::util::{helper, Item};
pub const LIMIT: usize = 4;
/* helper */
pub fn run(x: &Item) -> usize { let y = helper(x); y + LIMIT }
pub fn pointer() -> fn(&Item) -> usize { crate::util::helper }
`;
  const util = 'pub struct Item { pub n: usize }\nimpl Item { pub fn new() -> Item { Item { n: 가() } } }\npub fn helper(x: &Item) -> usize { x.n }\nfn 가() -> usize { 1 }\n'
    .replaceAll('가', 'ga');
  const files = input({ [root]: lib, 'src/util.rt': util });
  const { found } = await names(Object.fromEntries(files));
  const sources = [...files].map(([name, text]) => ({ name, file: scan(TextDocument.create('file:///app/' + name, 'rattle', 1, text)) }));
  // Each has a session of its own, so they can run side by side.
  await Promise.all(([
    ['= helper(', 'helper', 'assist', 4], ['x: &Item)', 'Item', 'Thing', 8], ['+ LIMIT', 'LIMIT', 'MOST', 2],
  ] as const).map(async ([needle, inner, next, count]) => {
    const hit = lookup(found, root, byte(lib, needle, inner));
    assert.ok(hit.state === 'exact', needle + JSON.stringify(hit));
    const result = plan(found, sources, hit.target, next);
    assert.ok(typeof result !== 'string', String(result));
    assert.deepEqual(result.blocks, []);
    assert.equal(result.edits.length, count, inner);
    const copy = apply(files, result.edits);
    const clean = new Compiler(executable, args);
    try {
      const rows = await clean.references(copy);
      assert.equal(rows.at(-1), 'ok', rows.join('\n'));
      assert.equal(changedMeaning(found, evidence(rows), result), undefined);
      // An edit that is left out must not pass.
      const short = { ...result, edits: result.edits.slice(1) };
      const wrong = await clean.references(apply(files, short.edits));
      assert.ok(wrong.at(-1) !== 'ok' || changedMeaning(found, evidence(wrong), short) !== undefined);
    } finally {
      clean.stop();
    }
  }));
}

async function capture() {
  // Both compile after the edit. Only the comparison sees that `f` now reads the inner module's name.
  const text = `pub mod a { pub fn value() -> bool { true } }
pub mod b { use crate::a::*; pub fn run() -> bool { value() } }
`;
  const { found } = await names(text);
  const edited = text.replace('pub fn run', 'pub fn value() -> bool { false } pub fn run');
  const after = (await names(edited)).found;
  assert.ok(changedMeaning(found, after, { edits: [] }));
}

async function external() {
  // The dependency and the crate share a name. Only the dependency's is called.
  const text = 'use util::value;\npub mod own { pub fn value() -> usize { 1 } }\npub fn run() -> usize { value() + own::value() }\n';
  const other = new Compiler(executable, args);
  const project = {
    args: ['util=deps/util/src/lib.rt,', '@root=app,util'], detached: false, locations: new Map<string, string>(),
    deps: new Map([['deps/util/src/lib.rt', 'pub fn value() -> usize { 2 }\n']]),
  };
  try {
    const rows = await other.references(input(text), project);
    assert.equal(rows.at(-1), 'ok', rows.join('\n'));
    const found = evidence(rows);
    assert.ok(found.complete && fits(found, input(text)));
    assert.equal(target(found, text, '{ value()', 'value'), 'util::value');
    assert.equal(target(found, text, 'util::value', 'value'), 'util::value');
    assert.equal(target(found, text, 'own::value', 'value'), 'app::own::value');
    const file = scan(TextDocument.create('file:///app/src/lib.rt', 'rattle', 1, text));
    const rename = (needle: string) => {
      const hit = lookup(found, root, byte(text, needle, 'value'));
      assert.ok(hit.state === 'exact');
      return plan(found, [{ name: root, file }], hit.target, 'other');
    };
    assert.match(String(rename('{ value()')), /outside this crate/);
    // The crate's own may change, and the dependency's name stays.
    const mine = rename('own::value');
    assert.ok(typeof mine !== 'string');
    assert.deepEqual([mine.edits.length, mine.kept, mine.blocks.length], [2, 2, 0]);
  } finally {
    other.stop();
  }
}

async function bare() {
  // No item of its own gives the root a scope to resolve an import in, so the import stays unsettled.
  const files = { [root]: 'mod util;\npub use crate::util::value;\n', 'src/util.rt': 'pub fn value() -> bool { true }\n' };
  const { found } = await names(files);
  assert.equal(target(found, files[root], '::value', 'value'), '? import');
  assert.equal(visible(found, root, 0, ''), undefined);
}

async function entryPoint() {
  const text = [
    'pub fn main() {}',
    'pub mod util { pub fn main() {} }',
    'pub struct Runner {}',
    'impl Runner { pub fn main() {} }',
  ].join('\n') + '\n';
  const { found } = await names(text);
  const source = [{ name: root, file: scan(TextDocument.create('file:///app/' + root, 'rattle', 1, text)) }];
  for (let n = 0; n < 3; n++) {
    const hit = lookup(found, root, byte(text, 'fn main', 'main', n));
    assert.ok(hit.state === 'exact', JSON.stringify(hit));
    const edit = plan(found, source, hit.target, 'run');
    if (!n) {
      assert.equal(edit, 'main is the entry point');
      continue;
    }
    assert.ok(typeof edit !== 'string', String(edit));
    assert.deepEqual(edit.blocks, []);
    assert.equal(edit.edits.length, 1);
    const copy = apply(input(text), edit.edits);
    const after = await names(Object.fromEntries(copy));
    assert.equal(changedMeaning(found, after.found, edit), undefined);
  }
}

const all = { associated, values, expansions, indirect, generated, rename, capture, external, bare, entryPoint };
const only = process.env.CASES?.split(',');
const cases = Object.fromEntries(Object.entries(all).filter(([name]) => !only || only.includes(name)));
(async () => {
  let failed = 0;
  for (const [name, run] of Object.entries(cases)) {
    try {
      const start = Date.now();
      await run();
      console.log('ok ' + name + ' ' + (Date.now() - start) + ' ms');
    } catch (error) {
      failed++;
      console.log('FAILED ' + name + '\n' + (error as Error).stack);
    }
  }
  session.stop();
  if (failed) process.exitCode = 1;
})();
