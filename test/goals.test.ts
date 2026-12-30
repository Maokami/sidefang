import test, { type TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { runChecker } from '../checkerProcess';
import { Compiler } from '../compiler';
import { Workbench } from '../workbench';
import { index } from '../navigation';
import { scan } from '../language';
import { ProofGoals, readGoals } from '../goals';

test('trial rows require exact source and owner, including prefix collisions', () => {
  const rows = (name: string, file: string) =>
    [
      'owner\terror: `' + name + '` has goals that proofs/ does not answer',
      'source\t/input/app/src/' + file + ':100:5',
      'given\tgiven invariant : Type',
      'goal\t102\tbound\tx < 256',
      'fact\tx : ℕ',
      'hint\tknown.x = 199',
      'hint\tknown.y = 57',
      'goal\t103\treturns\ttrue',
    ].join('\n');
  const text = [rows('add-other', 'lib.rt'), rows('add', 'lib.rt'), rows('add', 'other.rt')].join(
    '\n',
  );
  assert.deepEqual(readGoals(text, 'add', 'src/lib.rt'), [
    {
      name: 'bound',
      line: 102,
      claim: 'x < 256',
      facts: ['x : ℕ'],
      hints: ['known.x = 199', 'known.y = 57'],
      given: ['given invariant : Type'],
    },
    {
      name: 'returns',
      line: 103,
      claim: 'true',
      facts: [],
      hints: [],
      given: ['given invariant : Type'],
    },
  ]);
});

const file = 'src/lib.rt';
const sources = (text = '') => [
  scan(TextDocument.create('file:///project/' + file, 'rattle', 1, text)),
];

function toolchain(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proofline-test-'));
  const previous = process.env.PROOFLINE_TOOLCHAIN;
  const workspace = process.env.PROOFLINE_WORKSPACE;
  delete process.env.PROOFLINE_WORKSPACE;
  fs.writeFileSync(path.join(dir, 'goal-reader'), '');
  process.env.PROOFLINE_TOOLCHAIN = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.PROOFLINE_TOOLCHAIN;
    else process.env.PROOFLINE_TOOLCHAIN = previous;
    if (workspace === undefined) delete process.env.PROOFLINE_WORKSPACE;
    else process.env.PROOFLINE_WORKSPACE = workspace;
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

test('reuse one trial across lines, share pending requests and evict least recent function', async (t) => {
  toolchain(t);
  const calls: string[] = [];
  const service = new ProofGoals(async (_, __, args) => {
    calls.push(args[1] + '/' + args[2]);
    return { all: [12, 4, 12].map((line, i) => ({
      line,
      name: 'x' + i,
      claim: 'y',
      hints: [],
      given: ['given'],
      facts: ['a : T', 'b : T'].slice(0, i),
    })) };
  });
  const query = (prefix: string, line = 1, remaining = false) =>
    service.query('/project', sources(), file, prefix, remaining, line);
  const [empty, goals] = await Promise.all([query('a'), query('a', 12)]);
  assert.equal(empty.reused, false);
  assert.equal(goals.reused, true);
  assert.deepEqual(empty.timeline, [
    { line: 4, name: 'x1', facts: 1, given: 1, added: [], removed: [] },
    { line: 12, name: 'x0', facts: 0, given: 1, added: [], removed: ['a'] },
    { line: 12, name: 'x2', facts: 2, given: 1, added: ['a', 'b'], removed: [] },
  ]);
  assert.deepEqual(empty.lines, [4, 12]);
  assert.deepEqual(empty.goals, []);
  assert.equal(goals.goals.length, 2);
  assert.match(goals.status, /no proof verdict/);
  for (const key of 'bcdefgh') await query(key);
  await query('a');
  await query('a', 1, true);
  await query('b');
  assert.equal(calls.length, 10);
  assert.deepEqual(calls.slice(-2), ['a/remaining', 'b/generated']);
});

test('cursor-only remaining requests share diagnostics without scheduling or cancelling edits', async t => {
  toolchain(t);
  const calls: string[] = [];
  const issues = [2, 3].map(line => ({ file: 'proofs/Lib.antt', diagnostic: {
    code: 'hole', message: 'this hole needs a value',
    range: { start: { line, character: 0 }, end: { line, character: 5 } },
  } }));
  const service = new ProofGoals(async (_, __, args) => {
    calls.push(args[1]);
    return { all: [], issues };
  });
  const cursor = (prefix: string, text = '') =>
    service.query('/project', sources(text), file, prefix, true, 1, 8, true);
  const miss = await cursor('a');
  assert.equal(miss.cachedMiss, true);
  const edit = service.query('/project', sources(''), file, 'a', true, 1, 8, false, true);
  const follower = cursor('a');
  const other = cursor('b');
  assert.equal((await other).cachedMiss, true);
  assert.deepEqual((await edit).issues, issues);
  assert.equal((await follower).reused, true);
  assert.deepEqual((await cursor('a')).issues, issues);
  assert.equal((await cursor('a', 'changed')).cachedMiss, true);
  assert.deepEqual(calls, ['a']);
});

test('an uncached cursor-only lookup starts neither a typed driver nor a proof trial', async t => {
  toolchain(t);
  const [source] = sources('fn f() {}');
  const compiler = new Compiler('/unused');
  const checked = t.mock.method(compiler, 'check', async () => ['ok']);
  const run = t.mock.fn(async () => ({ all: [] }));
  const bench = new Workbench(new ProofGoals(run), compiler);
  const result = await bench.query('/project', index([source]), source, source.doc.positionAt(4),
    true, 12, () => true, 1, { cachedOnly: true });
  assert('cachedMiss' in result && result.cachedMiss);
  assert.equal(checked.mock.callCount(), 0);
  assert.equal(run.mock.callCount(), 0);
});

test('discard stale active and queued results on snapshot changes', async (t) => {
  toolchain(t);
  const calls: string[] = [];
  const service = new ProofGoals(async (_, __, args, _file, _prefix, signal) => {
    calls.push(args[1]);
    if (args[1] === 'a')
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      );
    return { all: [] };
  });
  const query = (prefix: string, text = '') =>
    service.query('/project', sources(text), file, prefix, false, 1);
  const active = query('a');
  await Promise.resolve();
  const queued = query('b');
  const fresh = query('c', ' ');
  for (const result of await Promise.all([active, queued])) {
    assert.match(result.status, /superseded/);
    assert.ok(!('lines' in result));
  }
  assert.deepEqual((await fresh).lines, []);
  assert.deepEqual(calls, ['a', 'c']);
});

test('a source edit still aborts a full check and releases the queue', { timeout: 3000 }, async (t) => {
  toolchain(t);
  const service = new ProofGoals(async (_, __, args, _file, _prefix, signal) => {
    if (args[2] === 'verify')
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
    return { all: [] };
  });
  const stale = service.verify('/project', sources(), file);
  await Promise.resolve();
  service.invalidate(true, 'edit');
  const fresh = service.query('/project', sources(' '), file, 'f', false, 1);
  const result = await stale;
  assert.equal(result.passed, false);
  assert.match(result.status, /superseded/);
  assert.deepEqual((await fresh).lines, []);
});

test('cancelling queued and running candidates preserves shared trials and explicit checks', { timeout: 3000 }, async t => {
  toolchain(t);
  const proof = 'proofs/Lib.antt';
  const files = [...sources(), scan(TextDocument.create('file:///project/' + proof, 'antt', 1, '?hole'))];
  const calls: string[] = [];
  let release!: () => void, started!: () => void;
  const busy = new Promise<void>(resolve => { release = resolve; });
  const running = new Promise<void>(resolve => { started = resolve; });
  const service = new ProofGoals(async (_, data, args, _file, _prefix, signal) => {
    const name = data.get('app/' + proof);
    calls.push(args[2] + ':' + name);
    if (args[2] === 'remaining') await busy;
    if (name === 'active') {
      started();
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    } else assert.equal(signal.aborted, false);
    return { all: [] };
  });
  const query = () => service.query('/project', files, file, 'f', true, 1);
  const attempt = (text: string, { signal }: AbortController) =>
    service.verify('/project', files, proof, { file: proof, text, signal });
  const first = query(), second = query();
  const queued = new AbortController();
  const dropped = attempt('queued', queued);
  queued.abort();
  assert.match((await dropped).status, /superseded/);
  const active = new AbortController();
  const stale = attempt('active', active);
  const verify = service.verify('/project', files, file);
  release();
  assert.deepEqual((await first).lines, []);
  assert.equal((await second).reused, true);
  await running;
  active.abort();
  assert.match((await stale).status, /superseded/);
  assert.equal((await verify).passed, true);
  assert.equal((await query()).reused, true);
  assert.deepEqual(calls, ['remaining:?hole', 'verify:active', 'verify:?hole']);
});

test('output overflow and signals retire the private container and preserve the error', async t => {
  toolchain(t);
  const dir = process.env.PROOFLINE_TOOLCHAIN!;
  const original = process.env.PATH;
  t.after(() => { process.env.PATH = original; });
  fs.writeFileSync(path.join(dir, 'docker'), '#!/bin/sh\necho "$@" > "$(dirname "$0")/stopped"\n', { mode: 0o700 });
  process.env.PATH = dir + ':/usr/bin:/bin';
  const id = 'b'.repeat(64);
  fs.writeFileSync(path.join(dir, '.sidefang-cid'), id);
  for (const script of ["process.stdout.write('a'.repeat(4096))", "process.kill(process.pid, 'SIGTERM')"]) {
    const result = await runChecker(process.execPath, ['-e', script], dir, new AbortController().signal,
      { timeout: 5000, maxBuffer: 64 });
    assert(result.error);
    assert.equal(result.error.signal || result.error.code,
      script.includes('stdout') ? 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' : 'SIGTERM');
    assert.equal(fs.readFileSync(path.join(dir, 'stopped'), 'utf8').trim(), 'container kill ' + id);
    fs.unlinkSync(path.join(dir, 'stopped'));
  }
});

test('a stubborn trial is reaped by private container ID before the next check starts', { timeout: 10000 }, async t => {
  toolchain(t);
  const bin = process.env.PROOFLINE_TOOLCHAIN!;
  const original = process.env.PATH;
  t.after(() => { process.env.PATH = original; });
  // Exercise the production adapter, with a local executable in place of Docker.
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  fs.writeFileSync(path.join(bin, 'docker'), `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path');
const args = process.argv.slice(2);
const id = 'a'.repeat(64);
if (args[0] === 'container') {
  fs.writeFileSync(path.join(__dirname, 'killed'), args.join(' '));
} else {
  const cid = args[args.indexOf('--cidfile') + 1];
  const dir = path.dirname(cid);
  if (fs.readFileSync(path.join(dir, 'app/proofs/Lib.antt'), 'utf8') === 'slow') {
    process.on('SIGTERM', () => {});
    fs.writeFileSync(cid, id);
    fs.writeFileSync(path.join(__dirname, 'ready'), dir);
    setTimeout(() => process.exit(2), 15000);
  } else if (fs.existsSync(path.join(__dirname, 'killed'))) console.log('crate-theorem');
  else process.exit(2);
}
`, { mode: 0o700 });
  process.env.PATH = bin + ':/usr/bin:/bin';
  const proof = 'proofs/Lib.antt';
  const files = [...sources(), scan(TextDocument.create('file:///project/' + proof, 'antt', 1, '?hole'))];
  const service = new ProofGoals();
  t.after(() => service.stop());
  const controller = new AbortController();
  const pending = service.verify('/project', files, proof, { file: proof, text: 'slow', signal: controller.signal });
  const ready = path.join(bin, 'ready');
  for (let i = 0; i < 200 && !fs.existsSync(ready); i++) await wait(20);
  assert.ok(fs.existsSync(ready), 'adapter started the controlled process');
  const next = service.verify('/project', files, file);
  controller.abort();
  assert.match((await pending).status, /superseded/);
  assert.equal((await next).passed, true);
  assert.equal(fs.readFileSync(path.join(bin, 'killed'), 'utf8'), 'container kill ' + 'a'.repeat(64));
  assert.equal(fs.existsSync(fs.readFileSync(ready, 'utf8')), false);
});

test('retry errors and run the full theorem check independently on every explicit request', async (t) => {
  toolchain(t);
  const modes: string[] = [];
  const service = new ProofGoals(async (_, __, args) => {
    modes.push(args[2]);
    if (modes.length % 2) throw Error('compiler error');
    return { all: [] };
  });
  const query = () => service.query('/project', sources(), file, 'add', true, 7);
  assert.ok(!('lines' in (await query())));
  assert.deepEqual((await query()).lines, []);
  assert.equal((await service.verify('/project', sources(), file)).passed, false);
  assert.equal((await service.verify('/project', sources(), file)).passed, true);
  assert.deepEqual(modes, ['remaining', 'remaining', 'verify', 'verify']);
});

test('skip superseded queued cursor trials while preserving shared and explicit requests', async (t) => {
  toolchain(t);
  const calls: string[] = [];
  let release!: () => void;
  const busy = new Promise<void>((resolve) => {
    release = resolve;
  });
  const service = new ProofGoals(async (_, __, args) => {
    calls.push(args[1]);
    if (args[1] === 'a') await busy;
    return { all: [] };
  });
  const query = (prefix: string, panel?: number) =>
    service.query('/project', sources(), file, prefix, false, 1, panel);
  const active = query('a', 1);
  await Promise.resolve();
  const sharedLater = query('b', 1);
  const shared = query('c', 1);
  const duplicate = query('c', 2);
  const explicit = query('d');
  const latest = query('e', 1);
  const revisit = query('b', 3);
  const abandoned = query('f', 3);
  const returning = query('b', 3);
  release();
  await Promise.all([active, shared, duplicate, explicit, latest]);
  assert.deepEqual((await sharedLater).lines, []);
  assert.deepEqual((await revisit).lines, []);
  assert.deepEqual((await returning).lines, []);
  assert.match((await abandoned).status, /Cursor moved/);
  assert.deepEqual(calls, ['a', 'b', 'c', 'd', 'e']);
  await query('f', 1);
  assert.equal(calls.at(-1), 'f');
});

test('only completed generated trials survive ordinary answer edits', async (t) => {
  toolchain(t);
  const modes: string[] = [];
  const service = new ProofGoals(async (_, data, args) => {
    modes.push(args[2]);
    assert.equal(data.has('app/proofs/Nodes.antt'), args[2] !== 'generated');
    return { all: [] };
  });
  const files = sources();
  const add = (name: string, text: string) =>
    scan(TextDocument.create('file:///project/' + name + '.antt', 'antt', 1, text));
  files.push(add('proofs/Nodes', 'first'));
  const query = (remaining = false) => service.query('/project', files, file, 'f', remaining, 1);
  assert.equal((await query()).reused, false);
  assert.equal((await query(true)).reused, false);
  service.invalidate(true);
  files[1] = add('proofs/Nodes', 'second');
  assert.equal((await query()).reused, true);
  assert.equal((await query(true)).reused, false);
  assert.ok((await service.verify('/project', files, file)).passed);
  assert.ok((await service.verify('/project', files, file)).passed);
  assert.deepEqual(modes, ['generated', 'remaining', 'remaining', 'verify', 'verify']);
  for (const name of [
    'proofs/Invariants',
    'proofs/Invariants/X',
    'proofs/Impls',
    'proofs/Impls/Y',
    'specs/Lib',
    'lemmas/A',
  ]) {
    files.push(add(name, 'changed'));
    assert.equal((await query()).reused, false, name);
  }
  service.invalidate();
  assert.equal((await query()).reused, false);
});

test('saved dependency changes invalidate generated goals', async (t) => {
  toolchain(t);
  const base = process.env.PROOFLINE_TOOLCHAIN!;
  const root = path.join(base, 'app');
  process.env.PROOFLINE_WORKSPACE = base;
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'BUILD'), 'rattle_library(name = "app", deps = ["//lib"])');
  fs.mkdirSync(path.join(base, 'lib/src'), { recursive: true });
  fs.writeFileSync(path.join(base, 'lib/BUILD'), 'rattle_library(name = "lib")');
  const dep = path.join(base, 'lib/src/lib.rt');
  fs.writeFileSync(dep, 'first');
  const service = new ProofGoals(async () => ({ all: [] }));
  const files = [scan(TextDocument.create('file://' + root + '/' + file, 'rattle', 1, ''))];
  const query = () => service.query(root, files, file, 'f', false, 1);
  assert.equal((await query()).reused, false);
  assert.equal((await query()).reused, true);
  fs.writeFileSync(dep, 'other');
  assert.equal((await query()).reused, false);
});

test('keep unlocated goals, isolate missing source and never mark line zero', async (t) => {
  toolchain(t);
  const text = [
    'owner\terror: `f`', 'source\t/input/app/src/lib.rt:5:1', 'given\tfirst : A',
    'goal\t7\tsite\tx', 'goal\t0\tderived\ty', 'hint\tonly derived',
    'owner\terror: `f`', 'goal\t23\tbare\tz',
    'owner\terror: `f`', 'source\t/input/app/src/other.rt:5:1', 'goal\t0\tforeign\tx',
  ].join('\n');
  const all = readGoals(text, 'f', file);
  assert.deepEqual(all.map((g) => [g.line, g.name, g.hints, g.given]), [
    [7, 'site', [], ['first : A']], [0, 'derived', ['only derived'], ['first : A']], [0, 'bare', [], []],
  ]);
  let calls = 0;
  const service = new ProofGoals(async () => { calls++; return { all } });
  const query = (line: number | string, cached = false) =>
    service.query('/project', sources(), file, 'f', false, line, undefined, cached);
  assert.equal((await query('derived', true)).goals.length, 0);
  assert.equal(calls, 0);
  const r = await query(7);
  assert.deepEqual(r.lines, [7]);
  assert.equal(r.unlocated, 2);
  assert.equal(r.timeline?.find((g) => g.name === 'bare')?.missingSource, true);
  assert.equal(r.goals.length, 3);
  assert.equal((await query('derived', true)).goals[0].name, 'derived');
  assert.equal((await query('bare', true)).goals.length, 0);
  assert.equal(calls, 1);
});

test('detached snapshots disclose scope and configured BUILD roots constrain open buffers', async (t) => {
  toolchain(t);
  const root = process.env.PROOFLINE_TOOLCHAIN!;
  const files = [scan(TextDocument.create('file://' + root + '/' + file, 'rattle', 1, ''))];
  let calls = 0;
  const service = new ProofGoals(async () => { calls++; return { all: [] }; });
  const verify = () => service.verify(root, files, file);
  assert.match((await verify()).status, /detached/);
  fs.writeFileSync(path.join(root, 'BUILD'), 'rattle_binary(name = "example")');
  process.env.PROOFLINE_WORKSPACE = root;
  assert.equal((await verify()).passed, false);
  assert.equal(calls, 1);
  fs.writeFileSync(path.join(root, 'BUILD'), 'rattle_library(name = "example")');
  assert.equal((await verify()).detached, false);
  assert.equal(calls, 2);
});

test('closure contracts and manual Entry obligations do not inherit the previous goal context', () => {
  const text = [
    'owner\terror: `f`', 'source\t/input/app/src/lib.rt:3:1', 'given\told : Type',
    'scope', 'given\tinv : Type', 'goal\t4\tbound\tx < 256', 'fact\tx : ℕ',
    'hand\t0\tf-step\t(e : Entry f-subject) → f-step-goal e',
  ].join('\n');
  const [normal, hand] = readGoals(text, 'f', file);
  assert.deepEqual(normal.given, ['inv : Type']);
  assert.deepEqual(hand, {
    line: 0, name: 'f-step', claim: '(e : Entry f-subject) → f-step-goal e',
    given: [], facts: [], hints: ['by hand f-step'],
  });
});

test('checking a candidate leaves the original trial snapshot and diagnostics reusable', async (t) => {
  toolchain(t);
  const proof = 'proofs/Lib.antt';
  const files = [...sources(), scan(TextDocument.create('file:///project/' + proof, 'antt', 1, '?hole'))];
  const calls: string[] = [];
  const service = new ProofGoals(async (_, data, args) => {
    calls.push(args[2] + ':' + data.get('app/' + proof));
    return { all: [] };
  });
  const query = () => service.query('/project', files, file, 'f', true, 1);
  assert.equal((await query()).reused, false);
  const attempt = () => service.verify('/project', files, proof, { file: proof, text: 'refl' });
  assert.ok((await attempt()).passed);
  assert.ok((await attempt()).passed);
  assert.equal((await query()).reused, true);
  assert.equal(files[1].doc.getText(), '?hole');
  assert.equal((await service.verify('/project', files, file, { file, text: '' })).passed, false);
  assert.deepEqual(calls, ['remaining:?hole', 'verify:refl', 'verify:refl']);
});

for (const [kind, key] of [
  ['worker', 'SIDEFANG_WORKER_BUILD'],
  ['application', 'SIDEFANG_APPLICATION_BUILD'],
] as const) {
  test('replacing the opt-in ' + kind + ' checker retires completed answers at the same document version', async (t) => {
    toolchain(t);
    const build = fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-build-'));
    const previous = process.env[key];
    delete process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
      fs.rmSync(build, { recursive: true, force: true });
    });
    const names = ['upstream/rattle/build/stage2/rattle', 'profile/compiler.sha256', 'profile/' + kind + '.manifest'];
    for (const name of names) {
      fs.mkdirSync(path.dirname(path.join(build, name)), { recursive: true });
      fs.writeFileSync(path.join(build, name), 'same bytes');
    }
    let calls = 0;
    const service = new ProofGoals(async () => ({ all: [], issues: [], calls: ++calls }));
    const query = () => service.query('/project', sources(), file, 'f', true, 1);
    await query();
    process.env[key] = 'relative/build';
    assert.equal((await query()).reused, true);
    process.env[key] = build;
    assert.equal((await query()).reused, false);
    assert.equal((await query()).reused, true);
    for (const name of names) {
      const at = path.join(build, name);
      fs.copyFileSync(at, at + '.next');
      fs.renameSync(at + '.next', at);
      const next = await query();
      assert.equal(next.reused, false, name);
      assert.equal((await query()).reused, true);
    }
    assert.equal(calls, 2 + names.length);
  });
}

test('a crate check tells a rejection from a failed run', async (t) => {
  toolchain(t);
  const report = 'error: type mismatch\n  --> /input/app/src/main.rt:1:1\n\nfound 1 error\n';
  const outcomes = [report, 'container stopped', undefined];
  const service = new ProofGoals(async () => {
    if (!outcomes.length) throw Error('Theorem check failed · timeout');
    return { all: [], failure: outcomes.shift() };
  });
  const verify = async () => {
    const { passed, rejected } = await service.verify('/project', sources(), file);
    return { passed, rejected };
  };
  assert.deepEqual(await verify(), { passed: false, rejected: true });
  assert.deepEqual(await verify(), { passed: false, rejected: false });
  assert.deepEqual(await verify(), { passed: true, rejected: undefined });
  assert.deepEqual(await verify(), { passed: false, rejected: undefined });
});

function overlap(t: TestContext) {
  toolchain(t);
  const text = 'fn f() {\n  child(\n    x\n  );\n}';
  const [source] = sources(text);
  const graph = index([source]);
  const rows = [
    ['step', file, text.indexOf('f()'), text.indexOf('child('), 'child(\n    x\n  )'.length, 'call', 'child'].join('\t'),
    'ok',
  ];
  const cursor = source.doc.positionAt(text.indexOf('x'));
  const driver = new Compiler('/unused');
  let finish!: (rows: string[]) => void;
  driver.check = () => new Promise<string[]>(resolve => { finish = resolve; });
  let calls = 0;
  const service = new ProofGoals(async () => {
    calls++;
    return { all: [
      { line: 2, name: 'child-requires', claim: 'x', facts: [], given: [], hints: [] },
      { line: 3, name: 'cursor-line', claim: 'y', facts: [], given: [], hints: [] },
    ] };
  });
  const bench = new Workbench(service, driver);
  const ask = () => bench.query('/project', graph, source, cursor, false);
  return {
    ask, service, calls: () => calls, finish: () => finish(rows),
    unavailable: () => finish(['error']), malformed: () => finish([null as unknown as string, 'ok']),
  };
}

test('start the trial before typed steps finish, then select the start of a multiline operation', async t => {
  const run = overlap(t);
  const pending = run.ask();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(run.calls(), 1);
  run.finish();
  const result = await pending;
  assert.deepEqual(result.goals.map(goal => goal.name), ['child-requires']);
  assert('focus' in result);
  assert.deepEqual(result.focus, ['child-requires']);
});

test('a failed driver keeps cursor-line goals, without pretending the position is precise', async t => {
  const run = overlap(t);
  const pending = run.ask();
  run.unavailable();
  const result = await pending;
  assert.deepEqual(result.goals.map(goal => goal.name), ['cursor-line']);
  assert('driver' in result);
  assert.equal(result.driver, 'failed');
  assert.deepEqual(result.focus, []);
});

test('a decoding error remains contained when the trial exits before line selection', async t => {
  const run = overlap(t);
  const pending = run.ask();
  fs.rmSync(path.join(process.env.PROOFLINE_TOOLCHAIN!, 'goal-reader'));
  run.malformed();
  const result = await pending;
  assert.equal(run.calls(), 0);
  assert.deepEqual(result.goals, []);
});

test('an edit between the trial and typed steps discards the old result', async t => {
  const run = overlap(t);
  const pending = run.ask();
  await new Promise(resolve => setImmediate(resolve));
  run.service.invalidate(true, 'edit');
  run.finish();
  const result = await pending;
  assert.match(result.status, /superseded/);
  assert.deepEqual(result.goals, []);
  assert.equal(run.calls(), 1);
});

test('a toolchain change while a typed result is pending invalidates the trial', async t => {
  const run = overlap(t);
  const pending = run.ask();
  await new Promise(resolve => setImmediate(resolve));
  fs.appendFileSync(path.join(process.env.PROOFLINE_TOOLCHAIN!, 'goal-reader'), 'replacement');
  run.finish();
  const result = await pending;
  assert.match(result.status, /inputs changed/);
  assert.deepEqual(result.goals, []);
  assert.equal(run.calls(), 1);
});

function answerPanel(t: TestContext, outstanding: boolean) {
  toolchain(t);
  const text = 'fn f() {\n  child()\n}';
  const [source] = sources(text);
  const proof = scan(TextDocument.create('file:///project/proofs/Lib.antt', 'antt', 1,
    'pub f : f-needs\nf = record { child-requires = λ known. ?proof; }'));
  const graph = index([source, proof]);
  const pos = proof.doc.positionAt(proof.text.indexOf('?proof'));
  const issue = { file: 'proofs/Lib.antt', diagnostic: {
    code: 'hole', message: 'this hole needs a proof', range: { start: pos, end: { ...pos, character: pos.character + 6 } },
  } };
  const goal = { name: 'child-requires', line: 2, claim: 'true', facts: [], hints: [], given: [] };
  const events: string[] = [];
  const driver = new Compiler('/unused');
  let proceed!: () => void;
  const gate = new Promise<void>(resolve => { proceed = resolve; });
  driver.check = async () => {
    events.push('driver');
    await gate;
    return [['step', file, text.indexOf('f()'), text.indexOf('child()'), 7, 'call', 'child'].join('\t'), 'ok'];
  };
  const service = new ProofGoals(async () => {
    events.push('trial');
    return { all: outstanding ? [goal] : [], issues: [issue] };
  });
  const bench = new Workbench(service, driver);
  const ask = (cachedOnly = false) => bench.query('/project', graph, proof, pos, true, 1, () => true, 2, { cachedOnly });
  return { events, service, ask, proceed };
}

test('remaining AnTT diagnostics without operations need no typed driver, even on a cache hit', async t => {
  const { ask, events, proceed } = answerPanel(t, false);
  proceed();
  for (const cached of [false, true]) {
    const result = await ask(cached);
    assert('answer' in result, result.status);
    assert.equal(result.answer, 'child-requires');
    assert.equal(result.driver, 'configured');
    assert.equal(result.reused, cached);
    assert.equal(result.issues?.[0].diagnostic.code, 'hole');
    assert.deepEqual(result.operations, []);
    assert.deepEqual(events, ['trial']);
  }
});

test('remaining AnTT goals still acquire typed links alongside diagnostics', async t => {
  const { ask, events, proceed } = answerPanel(t, true);
  proceed();
  const result = await ask();
  assert('answer' in result, result.status);
  assert.equal(result.issues?.[0].diagnostic.code, 'hole');
  assert.equal(result.goals[0].step, 'child');
  assert.equal(result.selectedStep?.label, 'child');
  assert.deepEqual(events, ['trial', 'driver']);
});

test('a toolchain change during deferred AnTT linking invalidates the report', async t => {
  const { ask, events, proceed } = answerPanel(t, true);
  const pending = ask();
  await new Promise(resolve => setImmediate(resolve));
  fs.appendFileSync(path.join(process.env.PROOFLINE_TOOLCHAIN!, 'goal-reader'), 'replacement');
  proceed();
  const result = await pending;
  assert.match(result.status, /inputs changed/);
  assert.deepEqual(result.goals, []);
  assert.deepEqual(events, ['trial', 'driver']);
});
