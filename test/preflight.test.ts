import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';

function fixture(t: TestContext) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-doctor-')));
  t.after(() => fs.rmSync(base, { force: true, recursive: true }));
  function write(name: string, contents = 'test') {
    const file = path.join(base, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents, { mode: 0o755 });
  }
  const root = path.join(base, 'crate');
  write('crate/BUILD', 'rattle_library(name = "example", deps = ["//dep"])');
  write('crate/src/lib.rt', 'pub fn f() {}');
  write('dep/BUILD', 'rattle_library(name = "dep")');
  write('dep/src/lib.rt', 'pub fn g() {}');
  const env: NodeJS.ProcessEnv = { PATH: base };
  function doctor(exit: number, ...args: string[]) {
    const child = spawnSync(process.execPath, [path.resolve(__dirname, '../cli.js'), 'doctor', ...args],
      { cwd: base, encoding: 'utf8', timeout: 10000, env });
    assert.equal(child.status, exit, child.stdout + child.stderr);
    const json = JSON.parse(child.stdout);
    assert.equal(json.schema, 'sidefang.cli.v1');
    for (const key of ['verified', 'receipt', 'proofState']) assert(!(key in json));
    return json;
  }
  const check = () => {
    const report = doctor(2, '--crate', root);
    assert.equal(report.scope, 'saved-inputs');
    assert.equal(report.status, 'incomplete');
    const issues = report.blockers.map((entry: {code: string, action: string}) => {
      assert(entry.action);
      return entry.code;
    });
    return { ...report, issues };
  };
  return { base, env, root, write, check, doctor };
}

test('crate preflight gives recovery without changing the bare doctor or executing local tools', t => {
  const { base, env, write, check, doctor } = fixture(t);
  const missing = check();
  assert.deepEqual(missing.issues, ['workspace', 'toolchain', 'docker']);
  assert.equal(missing.target, undefined);
  assert.equal(doctor(2, '--crate', '.', '--crate', '.').status, 'error');
  assert.equal(doctor(2, '--checks').status, 'error');
  const sentinel = '#!/bin/sh\necho ran > executed\n';
  for (const file of ['docker', 'kit/bin/rattle', 'kit/goal-reader', 'driver']) write(file, sentinel);
  write('kit/toolchain/steps/theorem.args', 'invalid');
  env.SIDEFANG_DRIVER = path.join(base, 'driver');
  env.SIDEFANG_TOOLCHAIN = path.join(base, 'kit');
  env.SIDEFANG_WORKSPACE = base;
  const bare = doctor(0);
  assert.equal(bare.scope, 'local-files');
  assert.equal(bare.status, 'configured');
  assert.equal(bare.blockers, undefined);
  const report = check();
  assert.deepEqual(report.issues, ['theorem-inputs']);
  assert.equal(report.target.crate, 'example');
  assert.match(report.target.sources, /^[a-f0-9]{64}$/);

  write('kit/toolchain/steps/theorem.args', [
    '--logic', 'std=src', '--checked-logic', 'checked', '--logic-hashes', 'hashes',
    '--interface', 'std.rti', '--contracts', 'std.contracts',
  ].join('\n'));
  write('kit/UPSTREAM_COMMIT', report.toolchain.upstream);
  write('kit/SHA256SUMS');
  for (const file of ['src/Lib.antt', 'checked/core.oantt', 'hashes', 'std.rti', 'std.contracts', 'std.contracts.below'])
    write('kit/toolchain/root/' + file);
  const mismatch = check();
  assert.deepEqual(mismatch.issues, ['mismatch']);
  assert.match(mismatch.toolchain.observed, /^[a-f0-9]{64}$/);
  assert.notEqual(mismatch.toolchain.expected, mismatch.toolchain.observed);
  assert(!fs.existsSync(path.join(base, 'executed')));
});

test('preflight rejects a detached, unsupported or ambiguous target and tracks dependency changes', t => {
  const { base, env, root, write, check } = fixture(t);
  env.SIDEFANG_WORKSPACE = path.join(base, 'dep');
  assert(check().issues.includes('detached'));
  env.SIDEFANG_WORKSPACE = base;
  const target = check().target;
  write('dep/src/lib.rt', 'pub fn changed() {}');
  assert.notEqual(check().target.sources, target.sources);
  write('crate/src/not supported.rt');
  assert(check().issues.includes('inputs'));
  fs.unlinkSync(path.join(root, 'src/not supported.rt'));
  write('crate/src/main.rt');
  assert(check().issues.includes('inputs'));
  fs.unlinkSync(path.join(root, 'src/main.rt'));
  write('crate/BUILD', 'rattle_library(name = computed())');
  assert(check().issues.includes('inputs'));
  fs.unlinkSync(path.join(root, 'BUILD'));
  assert(check().issues.includes('build'));
  fs.rmSync(root, { recursive: true });
  assert(check().issues.includes('crate'));
});
