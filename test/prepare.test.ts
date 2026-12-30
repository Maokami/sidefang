import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { crateIndex } from '../analysis';
import * as checker from '../checkerProcess';
import { ProofGoals } from '../goals';

const rows = ['dep.rti', 'dep.contracts', 'dep.contracts.below'].map(name =>
  'artifact\t' + name + '\t' + Buffer.from(name).toString('base64') + '\n').join('');

function fixture(t: TestContext) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-prepare-')));
  const root = path.join(base, 'app'), dep = path.join(base, 'dep');
  const corpus = path.join(__dirname, '../../test/corpus/operation-links-v1');
  for (const dir of [root, dep]) fs.cpSync(corpus, dir, { recursive: true });
  fs.writeFileSync(path.join(root, 'BUILD'), 'rattle_library(name = "app", deps = ["//dep"])');
  fs.writeFileSync(path.join(dep, 'BUILD'), 'rattle_library(name = "dep")');
  function write(name: string, value = 'original') {
    const file = path.join(base, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, value);
  }
  for (const name of ['goal-reader', 'bin/rattle', 'UPSTREAM_COMMIT', 'SHA256SUMS']) write(name);
  write('toolchain/steps/theorem.args', [
    '--logic', 'std=logic/src', '--checked-logic', 'bazel-out/checked', '--logic-hashes', 'logic.hashes',
    '--interface', 'std.rti', '--contracts', 'std.contracts',
  ].join('\n'));
  for (const name of ['logic/src/A.antt', 'bazel-out/checked/A.oantt', 'logic.hashes', 'std.rti',
    'std.contracts', 'std.contracts.below']) write('toolchain/root/' + name);
  for (const [key, value] of Object.entries({
    PROOFLINE_WORKSPACE: base, PROOFLINE_TOOLCHAIN: base, SIDEFANG_WORKER_BUILD: path.join(base, 'worker'),
  })) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  const service = new ProofGoals();
  t.after(async () => {
    await service.stop();
    fs.rmSync(base, { recursive: true, force: true });
  });
  const files = () => [...crateIndex().files(root, undefined, true)];
  const prepare = (signal?: AbortSignal) => service.prepare(root, files(), signal);
  return { root, dep, base, service, files, prepare };
}

test('explicit preparation builds only dependencies and serves the first panel, never verification', async t => {
  const { root, dep, files, service, prepare } = fixture(t);
  const calls: string[] = [];
  t.mock.method(checker, 'runChecker', async (...args: Parameters<typeof checker.runChecker>) => {
    const [, argv, dir] = args;
    const mode = argv[4];
    calls.push(mode);
    if (mode === 'prepare') {
      assert.deepEqual(fs.readdirSync(dir).sort(), ['deps', 'graph']);
      assert.equal(args[4].env?.PROOFLINE_EXPORT, '1');
    } else if (mode === 'remaining') {
      assert.equal(fs.readFileSync(path.join(dir, 'artifacts/dep.contracts'), 'utf8'), 'dep.contracts');
    } else {
      assert.equal(mode, 'verify');
      assert(!fs.existsSync(path.join(dir, 'artifacts')));
    }
    return { error: null, stderr: '', stdout: mode === 'prepare' ? rows : mode === 'verify' ? 'crate-theorem' : '' };
  });
  assert.equal((await prepare()).prepared, true);
  assert.equal((await prepare()).reused, true);
  fs.appendFileSync(path.join(root, 'src/lib.rt'), '\n');
  const trial = await service.query(root, files(), 'src/lib.rt', 'repeat', true, 5, 7);
  assert.equal(trial.reused, false, trial.status);
  assert((await service.verify(root, files(), 'src/lib.rt')).passed);
  fs.appendFileSync(path.join(dep, 'src/lib.rt'), '\n');
  assert.equal((await prepare()).reused, false);
  assert.deepEqual(calls, ['prepare', 'remaining', 'verify', 'prepare']);
});

test('preparation refuses incomplete exports and changed dependency or checker inputs', async t => {
  const { base, dep, prepare } = fixture(t);
  let state = 0;
  const actions = [
    () => '',
    () => rows.slice(0, -1),
    () => rows + 'extra',
    () => { fs.appendFileSync(path.join(dep, 'src/lib.rt'), '\n'); return rows; },
    () => { fs.appendFileSync(path.join(base, 'goal-reader'), '\n'); return rows; },
  ];
  t.mock.method(checker, 'runChecker', async () => ({ error: null, stderr: '', stdout: actions[state++]() }));
  for (let i = 0; i < actions.length; i++) assert.equal((await prepare()).prepared, false);
  assert.equal(state, actions.length);
});

for (const action of ['abort', 'verify', 'stop']) {
  test('a pending preparation ignores late exports after ' + action, async t => {
    const { prepare, service, root, files } = fixture(t);
    let calls = 0;
    t.mock.method(checker, 'runChecker', async (...args: Parameters<typeof checker.runChecker>) => {
      if (args[1][4] === 'verify') {
        assert(!fs.existsSync(path.join(args[2], 'artifacts')));
        return { error: null, stderr: '', stdout: 'crate-theorem' };
      }
      if (++calls === 1) await new Promise<void>(resolve =>
        args[3].addEventListener('abort', () => resolve(), { once: true }));
      return { error: null, stderr: '', stdout: rows };
    });
    const cancel = new AbortController();
    const first = prepare(cancel.signal);
    assert.equal((await prepare()).status, 'Checker busy');
    assert.equal(calls, 1);
    if (action === 'abort') cancel.abort();
    if (action === 'stop') await service.stop();
    if (action === 'verify') assert((await service.verify(root, files(), 'src/lib.rt')).passed);
    assert.equal((await first).prepared, false);
    if (action !== 'stop') {
      const retry = await prepare();
      assert(retry.prepared && !retry.reused);
      assert.equal(calls, 2);
    }
  });
}

test('explicit preparation rejects changed logic while exporting and reusing dependencies', async t => {
  const { root, base, files, service, prepare } = fixture(t);
  const logic = path.join(base, 'toolchain/root/logic/src/A.antt');
  const checked = path.join(base, 'toolchain/root/bazel-out/checked/A.oantt');
  const seen: boolean[] = [];
  let n = 0;
  t.mock.method(checker, 'runChecker', async (...args: Parameters<typeof checker.runChecker>) => {
    const mode = args[1][4];
    if (mode === 'prepare' && ++n === 1) fs.writeFileSync(logic, 'modified');
    if (mode === 'remaining') {
      seen.push(fs.existsSync(path.join(args[2], 'artifacts')));
      if (seen.length === 2) fs.writeFileSync(checked, 'modified');
    }
    return { error: null, stderr: '', stdout: mode === 'prepare' ? rows : '' };
  });
  assert.equal((await prepare()).prepared, false);
  assert.equal((await prepare()).prepared, true);
  fs.writeFileSync(checked, 'new file');
  assert.equal((await prepare()).reused, false);
  assert.equal((await prepare()).reused, true);
  fs.writeFileSync(logic, 'original');
  const trial = () => service.query(root, files(), 'src/lib.rt', 'repeat', true, 5, 7);
  assert.equal((await trial()).reused, false);
  assert.deepEqual(seen, [false]);
  assert.equal((await prepare()).prepared, true);
  fs.appendFileSync(path.join(root, 'src/lib.rt'), '\n');
  const changed = await trial();
  assert.deepEqual(seen, [false, true]);
  assert.equal(changed.timeline, undefined, changed.status);
  assert.match(changed.status, /changed/i);
});

test('unsupported prepared logic inputs fail before invoking the checker', async t => {
  const { base, prepare } = fixture(t);
  const logic = path.join(base, 'toolchain/root/logic/src/A.antt');
  fs.unlinkSync(logic);
  fs.symlinkSync(path.join(base, 'goal-reader'), logic);
  const run = t.mock.method(checker, 'runChecker', async () => ({ error: null, stderr: '', stdout: rows }));
  assert.equal((await prepare()).prepared, false);
  assert.equal(run.mock.callCount(), 0);
});

test('prepared trial reports track nested logic without an application edit', async t => {
  const { root, base, files, service, prepare } = fixture(t);
  const logic = path.join(base, 'toolchain/root/logic/src/A.antt');
  const calls: string[] = [];
  t.mock.method(checker, 'runChecker', async (...args: Parameters<typeof checker.runChecker>) => {
    const mode = args[1][4];
    calls.push(mode);
    return { error: null, stderr: '', stdout: mode === 'prepare' ? rows : '' };
  });
  const query = () => service.query(root, files(), 'src/lib.rt', 'repeat', true, 5, 7);
  assert((await prepare()).prepared);
  assert.equal((await query()).reused, false);
  assert.equal((await query()).reused, true);
  fs.appendFileSync(logic, 'changed');
  assert.equal((await prepare()).reused, false);
  assert.equal((await query()).reused, false);
  fs.appendFileSync(logic, 'again');
  assert.equal((await query()).reused, false);
  assert.deepEqual(calls, ['prepare', 'remaining', 'prepare', 'remaining', 'remaining']);
});

test('a panel queued during first preparation consumes the completed bundle', async t => {
  const { root, files, service, prepare } = fixture(t);
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  t.mock.method(checker, 'runChecker', async (...args: Parameters<typeof checker.runChecker>) => {
    if (args[1][4] === 'prepare') {
      await gate;
      return { error: null, stderr: '', stdout: rows };
    }
    assert(fs.existsSync(path.join(args[2], 'artifacts/dep.contracts')));
    return { error: null, stderr: '', stdout: '' };
  });
  const loading = prepare();
  const panel = service.query(root, files(), 'src/lib.rt', 'repeat', true, 5, 7);
  finish();
  assert((await loading).prepared);
  const reply = await panel;
  assert(reply.timeline, reply.status);
});

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

for (const change of ['proof', 'dependency', 'logic', 'other panel', 'ordinary', 'cached only', 'verify']) {
  test('interrupted cold panel followed by ' + change, async t => {
    const { root, base, dep, files, service } = fixture(t);
    const calls: string[] = [];
    const start = gate();
    const preparing = gate();
    const release = gate();
    const panel = (live = true, id = 7, cached = false) =>
      service.query(root, files(), 'src/lib.rt', 'repeat', true, 5, id, cached, live);
    t.mock.method(checker, 'runChecker', async (...args: Parameters<typeof checker.runChecker>) => {
      const [, argv, dir, signal] = args;
      const mode = argv[4];
      calls.push(mode + (fs.existsSync(path.join(dir, 'artifacts')) ? ':warm' : ':cold'));
      if (calls.length === 1) {
        start.resolve();
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        // A checker can race cancellation and leave a complete-looking export.
        return { error: null, stderr: '', stdout: rows };
      }
      if (mode === 'prepare') {
        assert.deepEqual(fs.readdirSync(dir).sort(), ['deps', 'graph']);
        preparing.resolve();
        await release.promise;
        assert.equal(signal.aborted, change === 'verify');
      }
      return { error: null, stderr: '', stdout: mode === 'prepare' ? rows : mode === 'verify' ? 'crate-theorem' : '' };
    });

    const initial = panel(false);
    await start.promise;
    service.invalidate(true, 'edit');
    assert.equal((await initial).timeline, undefined);
    if (change === 'cached only') {
      assert((await panel(true, 7, true)).cachedMiss);
      assert.deepEqual(calls, ['remaining:cold']);
      return;
    }
    if (change === 'other panel' || change === 'ordinary') {
      assert((await panel(change !== 'ordinary', change === 'other panel' ? 8 : 7)).timeline);
      assert.deepEqual(calls, ['remaining:cold', 'remaining:cold']);
      return;
    }

    const second = panel();
    await Promise.race([preparing.promise, second.then(() => assert.fail('expected a dependency build'))]);
    if (change === 'verify') {
      const verify = service.verify(root, files(), 'src/lib.rt');
      release.resolve();
      assert((await verify).passed);
      assert((await second).timeline);
      assert.deepEqual(calls, ['remaining:cold', 'prepare:cold', 'verify:cold', 'remaining:cold']);
      return;
    }
    if (change === 'dependency') fs.appendFileSync(path.join(dep, 'src/lib.rt'), '\n');
    if (change === 'logic') fs.appendFileSync(path.join(base, 'toolchain/root/logic/src/A.antt'), '\n');
    fs.mkdirSync(path.join(root, 'proofs'), { recursive: true });
    fs.appendFileSync(path.join(root, 'proofs/Lib.antt'), '\n');
    service.invalidate(true, 'edit');
    const latest = panel();
    release.resolve();
    assert.equal((await second).timeline, undefined);
    assert((await latest).timeline);
    assert.deepEqual(calls, ['remaining:cold', 'prepare:cold', 'remaining:' + (change === 'proof' ? 'warm' : 'cold')]);
  });
}

test('interrupting a warm panel does not schedule a second preparation', async t => {
  const { root, files, service } = fixture(t);
  const calls: string[] = [];
  const ready = gate();
  const panel = () => service.query(root, files(), 'src/lib.rt', 'repeat', true, 5, 7, false, true);
  t.mock.method(checker, 'runChecker', async (...args: Parameters<typeof checker.runChecker>) => {
    calls.push(args[1][4]);
    if (calls.length === 1) return { error: null, stderr: '', stdout: rows };
    assert(fs.existsSync(path.join(args[2], 'artifacts/dep.contracts')));
    if (calls.length === 2) {
      ready.resolve();
      await new Promise<void>(resolve => args[3].addEventListener('abort', () => resolve(), { once: true }));
    }
    return { error: null, stderr: '', stdout: '' };
  });
  assert((await panel()).timeline);
  service.invalidate(true, 'edit');
  const editing = panel();
  await ready.promise;
  service.invalidate(true, 'edit');
  assert.equal((await editing).timeline, undefined);
  assert((await panel()).timeline);
  assert.deepEqual(calls, ['remaining', 'remaining', 'remaining']);
});

for (const change of ['proof', 'partial', 'malformed', 'extra', 'oversized', 'logic while building',
  'logic after export', 'checker', 'dependency', 'other panel', 'explicit', 'verify']) {
  test('a streamed dependency export followed by ' + change, async t => {
    const { base, root, dep, service, files } = fixture(t);
    const calls: string[] = [];
    const ready = gate();
    const logic = path.join(base, 'toolchain/root/logic/src/A.antt');
    const panel = (id = 7, live = true) => service.query(root, files(), 'src/lib.rt', 'repeat', true, 5, id, false, live);
    t.mock.method(checker, 'runChecker', async (...args: Parameters<typeof checker.runChecker>) => {
      const [, argv, dir, signal, options] = args;
      const mode = argv[4];
      const warm = fs.existsSync(path.join(dir, 'artifacts'));
      calls.push(mode + (warm ? ':warm' : ':cold'));
      if (calls.length === 1) {
        const emit = options.onStdout!;
        if (change === 'logic while building') fs.appendFileSync(logic, 'updated');
        const text = change === 'malformed' ? rows.replace('dep.contracts', 'other.contracts') :
          change === 'partial' ? rows.slice(0, -1) : rows;
        if (change === 'oversized') {
          // Canonical base64 over the adapter's decoded limit, inside the wire limit.
          emit(rows.replace(/\t[^\t]+?\n/, '\t' + 'A'.repeat(16 * 1024 * 1024) + '\n'));
        } else for (const char of text) emit(char);
        if (change === 'extra') emit('goal\t1\n');
        if (change === 'logic after export') fs.appendFileSync(logic, 'new');
        if (change === 'checker') fs.appendFileSync(path.join(base, 'goal-reader'), 'changed');
        if (change === 'dependency') fs.appendFileSync(path.join(dep, 'src/lib.rt'), '\n');
        ready.resolve();
        await new Promise<void>(done => signal.addEventListener('abort', () => done(), { once: true }));
        emit('\n');
        return { error: null, stderr: '', stdout: rows + 'owner\t`repeat`\ngoal\t5\tstale\t1\n' };
      }
      if (warm) {
        assert.equal(options.onStdout, undefined);
        assert.equal(fs.readFileSync(path.join(dir, 'artifacts/dep.contracts'), 'utf8'), 'dep.contracts');
      }
      return { error: null, stderr: '', stdout: mode === 'prepare' ? rows : mode === 'verify' ? 'crate-theorem' : '' };
    });
    const first = panel(7, false);
    await Promise.race([ready.promise, first.then(() => assert.fail('expected a live trial'))]);
    service.invalidate(true, 'edit');
    assert.equal((await first).timeline, undefined);
    if (change === 'verify') {
      assert((await service.verify(root, files(), 'src/lib.rt')).passed);
      assert.deepEqual(calls, ['remaining:cold', 'verify:cold']);
      return;
    }
    const after = await panel(change === 'other panel' ? 9 : 7, change !== 'explicit');
    assert.deepEqual(after.timeline, [], after.status);
    const expected = change === 'other panel' || change === 'explicit' ? ['remaining:cold'] :
      change === 'proof' ? ['remaining:warm'] : ['prepare:cold', 'remaining:warm'];
    assert.deepEqual(calls, ['remaining:cold', ...expected]);
  });
}

test('a real checker pipe can stage an export before an edit terminates the process', async t => {
  const { root, service, files } = fixture(t);
  const run = checker.runChecker;
  let calls = 0;
  t.mock.method(checker, 'runChecker', async (...args: Parameters<typeof run>) => {
    const [, argv, dir, signal, options] = args;
    assert.equal(argv[4], 'remaining');
    if (++calls === 1) {
      let received = 0;
      const script = 'process.stdout.write(' + JSON.stringify(rows) + ');setInterval(() => {}, 1000)';
      return run(process.execPath, ['-e', script], dir, signal, {
        ...options, timeout: 5000,
        onStdout(chunk) {
          options.onStdout!(chunk);
          received += chunk.length;
          if (received === rows.length) service.invalidate(true, 'edit');
        },
      });
    }
    assert.equal(fs.readFileSync(path.join(dir, 'artifacts/dep.rti'), 'utf8'), 'dep.rti');
    return { error: null, stdout: '', stderr: '' };
  });
  const panel = (live: boolean) => service.query(root, files(), 'src/lib.rt', 'repeat', true, 5, 7, false, live);
  assert.match((await panel(false)).status, /superseded/);
  const latest = await panel(true);
  assert.deepEqual(latest.timeline, [], latest.status);
  assert.equal(calls, 2);
});
