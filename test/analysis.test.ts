import { driverProject, sameProject } from '../compiler';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { URI } from 'vscode-uri';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { crateIndex, theoremVerdict } from '../analysis';
import { scan } from '../language';

test('strict snapshots re-read disk, preserve identical overlay revisions and notice new inputs', (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-index-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'src'));
  const file = path.join(dir, 'src/main.rt'), uri = URI.file(file).toString();
  const text = 'fn foo() {}';
  fs.writeFileSync(file, text);
  const { graph, opened, revision } = crateIndex();
  const read = () => graph(dir, undefined, true);
  const original = read();
  assert.equal(read(), original);
  const version = revision();
  opened.set(uri, scan(TextDocument.create(uri, 'rattle', 1, text)));
  assert.notEqual(read(), original);
  assert.equal(revision(), version);
  fs.writeFileSync(file, 'fn bar() {}');
  assert.equal(read().functions[0].fn.name, 'foo');
  opened.clear();
  assert.equal(read().functions[0].fn.name, 'bar');
  assert.ok(revision() > version);
  const prior = read(), stamp = fs.statSync(file);
  fs.writeFileSync(file, text);
  fs.utimesSync(file, stamp.atime, stamp.mtime);
  assert.notEqual(read(), prior);
  assert.equal(read().functions[0].fn.name, 'foo');
  fs.symlinkSync(file, path.join(dir, 'src/link.rt'));
  assert.throws(read, /Unsupported proof input/);
});

test('only trial inputs can supply a proof link or consume a strict overlay budget', t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-scope-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { graph, opened } = crateIndex();
  const add = (name: string, text: string) => {
    const uri = URI.file(path.join(root, name)).toString();
    const file = scan(TextDocument.create(uri, name.endsWith('.rt') ? 'rattle' : 'antt', 1, text));
    opened.set(uri, file);
    return file;
  };
  const main = add('src/main.rt', 'fn f() {}');
  const sibling = add('../other/proofs/Lib.antt', 'pub f : f-needs\nf = record { returns = tt; }');
  add('src/Wrong.antt', 'pub f : f-needs');
  add('proofs/unused.rt', 'fn g() {}');
  fs.writeFileSync(path.join(root, 'Out.antt'), 'pub f : f-needs');
  const first = graph(root, main, true);
  assert.deepEqual(first.files.map(f => f.doc.uri), [main.doc.uri]);
  assert.deepEqual(first.functions[0].answers, []);
  add('../oversized/proofs/Large.antt', ' '.repeat(512 * 1024 + 1));
  assert.equal(graph(root, main, true), first);
  assert.throws(() => graph(root, sibling, true), /outside/);
});

test('a failed strict read retires prior evidence and recovery creates a new snapshot', t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-recover-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src/main.rt'), 'fn f() {}');
  const retired: number[] = [];
  const index = crateIndex(r => retired.push(r));
  const read = () => index.graph(root, undefined, true);
  const before = read();
  assert.ok(index.target);
  fs.symlinkSync('src', path.join(root, 'proofs'));
  assert.throws(read, /Unsupported/);
  assert.equal(index.target, undefined);
  assert.deepEqual(retired, [1, 2]);
  assert.throws(read, /Unsupported/);
  assert.deepEqual(retired, [1, 2]);
  fs.unlinkSync(path.join(root, 'proofs'));
  assert.notEqual(read(), before);
  assert.deepEqual(retired, [1, 2, 3]);
});

test('source navigation cannot change a trial revision by visiting another input set', t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-navigate-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { graph, opened, revision } = crateIndex();
  const main = scan(TextDocument.create(URI.file(path.join(root, 'src/main.rt')).toString(), 'rattle', 1, 'fn f() {}'));
  const notes = scan(TextDocument.create(URI.file(path.join(root, 'src/notes.antt')).toString(), 'antt', 1, 'x : A'));
  for (const f of [main, notes]) opened.set(f.doc.uri, f);
  const original = graph(root, main, true);
  const id = revision();
  assert.ok(graph(root, notes).files.includes(notes));
  assert.equal(graph(root, main).files.length, 1);
  assert.equal(graph(root, main, true), original);
  assert.equal(revision(), id);
  const changed = scan(TextDocument.create(main.doc.uri, 'rattle', 2, 'fn g() {}'));
  opened.set(main.doc.uri, changed);
  graph(root, changed);
  assert.notEqual(graph(root, changed, true), original);
  assert.ok(revision() > id);
});

test('only a current attached theorem can report verified', () => {
  for (const live of [3, 4]) for (const current of [true, false]) {
    for (const attached of [true, false]) for (const passed of [true, false]) {
      const result = theoremVerdict(live, 3, current, { detached: !attached, passed });
      assert.equal(result.verified, live === 3 && current && attached && passed);
    }
  }
});

test('an incorrectly typed buffer or URI alias cannot hide or duplicate a trial input', t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-overlay-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'proofs/Lib.antt');
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, 'fromDisk');
  const uri = URI.file(file).toString(), alias = uri.replace('Lib.antt', '%4Cib.antt');
  const index = crateIndex();
  const read = () => index.graph(root, undefined, true);
  const open = (key: string, language: string) =>
    index.opened.set(key, scan(TextDocument.create(key, language, 1, 'fromEditor')));
  assert.equal(read().files[0].doc.getText(), 'fromDisk');
  open(uri, 'rattle');
  assert.throws(read, /language/);
  index.opened.clear();
  open(alias, 'antt');
  assert.deepEqual(read().files.map(file => file.doc.getText()), ['fromEditor']);
  open(uri, 'antt');
  assert.throws(read, /Duplicate/);
});

test('an absent checker result and a detached run cannot report an attached rejection', () => {
  for (const outcome of [
    { passed: false },
    { passed: false, detached: false, rejected: false },
    { passed: false, detached: false, rejected: true },
    { passed: false, detached: true, rejected: true },
  ]) {
    const expected = outcome.detached ? 'detached' : outcome.rejected ? 'failed' : 'unavailable';
    assert.deepEqual(theoremVerdict(3, 3, true, outcome), { verified: false, proofState: expected });
    assert.equal(theoremVerdict(4, 3, true, outcome).proofState, 'invalidated');
    assert.equal(theoremVerdict(3, 3, false, outcome).proofState, 'invalidated');
  }
});

test('replacing the driver or its adjacent stdlib retires both typed and strict snapshots', t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-install-')));
  const prior = process.env.SIDEFANG_LINUX_BINARY;
  const binary = process.env.SIDEFANG_LINUX_BINARY = path.join(root, 'driver');
  t.after(() => {
    if (prior === undefined) delete process.env.SIDEFANG_LINUX_BINARY;
    else process.env.SIDEFANG_LINUX_BINARY = prior;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const src = new Map([['src/main.rt', 'fn main() {}']]);
  fs.mkdirSync(path.join(root, 'src'));
  fs.mkdirSync(path.join(root, 'stdlib'));
  fs.writeFileSync(path.join(root, 'src/main.rt'), src.get('src/main.rt')!);
  const index = crateIndex();
  for (const file of [binary, path.join(root, 'stdlib', 'core.rti')]) {
    fs.writeFileSync(file, 'old');
    const snapshot = index.graph(root, undefined, true);
    const project = driverProject(root, src);
    assert.equal(index.graph(root, undefined, true), snapshot);
    assert(sameProject(project, driverProject(root, src)));
    fs.writeFileSync(file + '.new', 'new');
    fs.renameSync(file + '.new', file);
    assert.notEqual(index.graph(root, undefined, true), snapshot);
    assert(!sameProject(project, driverProject(root, src)));
  }
});
