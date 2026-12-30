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
  fs.writeFileSync(path.join(base, 'goal-reader'), '');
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
