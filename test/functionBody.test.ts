import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { replaceFunctionBody, selectFunctionBody } from '../functionBody';

const engine = fs.readFileSync(path.resolve(__dirname, '../../engine/src/main.rt'), 'utf8');
const rule = `#[total]
pub fn choose(x: u8, ok: bool) -> u8
    requires limit { x < 42 }
    ensures { result ≡ specs.choose x ok }
{
    if ok { x } else { 0 }
}`;

test('real engine functions expose only the implementation between the braces', () => {
  for (const name of [
    'argument_choice', 'lemma_rank', 'candidate_outcome', 'decide', 'unique', 'evidence',
    'review_matches', 'receipt_state', 'at_intersection', 'admit_trial', 'contains',
  ]) {
    const { start, end } = selectFunctionBody(engine, name);
    const original = engine.slice(start, end);
    const declaration = engine.indexOf('pub fn ' + name + '(');
    assert.ok(declaration >= 0, name);
    assert.equal(start, engine.indexOf('\n{', declaration) + 2, name);
    assert.equal(end, engine.indexOf('\n}', declaration) + 1, name);
    assert.equal(replaceFunctionBody(engine, name, original), engine);
    const seed = replaceFunctionBody(engine, name, ' 0 ');
    assert.equal(seed, engine.slice(0, start) + ' 0 ' + engine.slice(end));
    assert.equal(replaceFunctionBody(seed, name, original), engine);
  }
});

test('comments, quoted text and Unicode leave unambiguous UTF-16 offsets and outside bytes intact', () => {
  const before = '// 🐍 fn choose() {}\r\n/* nested /* } */ fn choose() */\r\nfn other() { print!("fn choose() {"); }\r\n';
  const source = before + rule.replaceAll('\n', '\r\n') + '\r\nfn tail() {}';
  const next = '\r\n    if !ok || (x == 0) { return 0; }\r\n    x\r\n';
  assert.equal(replaceFunctionBody(source, 'choose', next),
    source.replace('\r\n    if ok { x } else { 0 }\r\n', next));
});

test('only a unique top-level total scalar function with an explicit postcondition is eligible', () => {
  const reject = (s: string) => assert.throws(() => selectFunctionBody(s, 'choose'), Error, s);
  for (const input of [
    rule + '\n' + rule, rule + ' fn choose() {}', rule + '\nimpl A { fn choose() {} }',
    'mod inner {\n' + rule + '\n}', 'm!(\n' + rule + '\n);',
    '#![dialect(Rust)]\nuse std::io;\n' + rule, '#[cfg(feature)]\n' + rule,
    rule.replace('#[total]', '#[partial]'), rule.slice(9),
    rule.replace('ensures { result ≡ specs.choose x ok }', 'ensures { }'),
    rule.replace('ensures', 'requires'), rule.replace('ensures', 'ghost'),
    rule.replace('x: u8', 'x: &str'), rule.replace('x: u8', 'ok: u8'),
    rule.replace('x: u8', 'unsafe: u8'), rule.replace('x: u8', 'return: u8'),
    rule.replace('choose(', 'choose<T>('), rule.replace('-> u8', '-> (u8, u8)'),
    rule.replace('if ok', 'unsafe'), rule.slice(0, -1), '/*' + rule, rule + '\n}',
    rule + '\nfn r#choose() {}', 'const CODE: &str = r#"\n' + rule + '\n"#;',
  ]) reject(input);
  for (const name of ['', 'choose.*', 'choose\n', 'x', 'Choose', 'choose::method']) {
    assert.throws(() => selectFunctionBody(rule, name));
  }
});

test('unsupported tokens, escaped boundaries and extra statements cannot become proposals', () => {
  for (const body of [
    '', ' ', '0 } fn hidden() { 0', '} {', '{ 1 }', 'if ok { 1 } else { 0 } } {',
    '0 //', '0 /*', '/* */ 0', '#[partial] 0', '#![dialect(Rust)] 0',
    'unsafe { 0 }', 'prove! { ⊥ }; 0', 'ghost { _ }; 0', 'fn hidden() {} 0',
    'loop {}', 'return unchecked()', 'ok!(0)', 'ok ! { 0 }', 'x(0)', '(x)(0)', '|| true',
    'returnx', 'return0', 'x0', '0x', 'x == 0u8', 'let x = 1; x', 'return 0; x', 'x; 0',
    'x\u202e', 'x\x00', 'x\r', 'оk', '"x"', 'x + 1', '((x)', '1'.padEnd(8193), '('.repeat(1024) + 'x' + ')'.repeat(1024),
  ]) assert.throws(() => replaceFunctionBody(rule, 'choose', body), /body/, body);
});
