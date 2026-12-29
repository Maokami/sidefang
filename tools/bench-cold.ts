// Run once per process. Observe the real trial adapter and the typed driver in a saved query.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import path from 'node:path';
import { configureEnvironment } from '../analysis';
import { Compiler } from '../compiler';
import { SavedQueries } from '../savedQueries';

async function main() {
  configureEnvironment();
  const root = process.env.PROOFLINE_VEC;
  assert(root && process.env.PROOFLINE_DRIVER && process.env.PROOFLINE_TOOLCHAIN,
    'Set PROOFLINE_VEC and configure the driver and toolchain');
  const client = new SavedQueries(root);
  const check = Compiler.prototype.check;
  const exec = childProcess.execFile;
  let driverMs = 0, trialMs = 0;
  const start = performance.now();
  Compiler.prototype.check = async function (...args) {
    const rows = await check.apply(this, args);
    driverMs = performance.now() - start;
    return rows;
  };
  childProcess.execFile = new Proxy(exec, {
    apply(target, receiver, args) {
      const child = Reflect.apply(target, receiver, args);
      if (path.basename(args[0]) === 'run-proof-trial.sh') trialMs = performance.now() - start;
      return child;
    },
  });
  try {
    const { code, body } = await client.query({ command: 'context', file: 'src/main.rt:47:19' });
    const totalMs = performance.now() - start;
    assert.equal(code, 0, String(body.message));
    assert.equal(body.driver, 'responded');
    assert.equal(body.proofState, 'generated');
    assert.deepEqual(body.focus, ['overflow_add-total']);
    const goals = body.goals as { proof: { range: { start: { line: number } } } }[];
    assert.equal(goals[0].proof.range.start.line, 69);
    assert(driverMs && trialMs);
    console.log(JSON.stringify({ driverMs, trialMs, totalMs }));
  } finally {
    client.dispose();
    Compiler.prototype.check = check;
    childProcess.execFile = exec;
  }
}
void main();
