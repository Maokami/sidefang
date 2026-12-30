import assert from 'node:assert/strict';
import test from 'node:test';
import { beginReceipt, readReceipt, type Receipt } from '../receipt';
import { receiptState } from '../engine/host';

const inputs: Receipt = {
  schema: 'sidefang.receipt.v1', scope: 'crate', dependencies: 'contracts', crate: 'example',
  sources: '1'.repeat(64), toolchain: '2'.repeat(64), engine: '3'.repeat(64), checker: '4'.repeat(64), sidefang: '1.0.0',
};

test('record a fresh verdict once and only for the same inputs', () => {
  const finish = beginReceipt(inputs, { ...inputs })!;
  assert.deepEqual(finish('crate', { ...inputs }), inputs);
  assert.equal(finish('crate', inputs), undefined);
  for (const key of ['crate', 'sources', 'toolchain', 'checker', 'engine', 'sidefang']) {
    const changed = { ...inputs, [key]: '0'.repeat(64) };
    assert.equal(beginReceipt(inputs, changed), undefined);
    assert.equal(beginReceipt(inputs)!('crate', changed), undefined);
  }
  for (const verdict of ['preview', 'generated', 'empty', 'failed', 'detached', undefined]) {
    const complete = beginReceipt(inputs)!;
    assert.equal(complete(verdict, inputs), undefined);
    assert.equal(complete('crate', inputs), undefined);
  }
  assert.equal(receiptState('new', 'complete', true, 'crate'), 'retired');
});

test('imported receipts cannot carry edit targets or a temporary judgment', () => {
  const good = { schema: 'sidefang.cli.v1', status: 'verified', scope: 'crate', verified: true,
    proofState: 'crate', dependencies: 'contracts', receipt: inputs };
  assert.deepEqual(readReceipt(good), inputs);
  for (const change of [{ verified: false }, { proofState: 'preview' }, { scope: 'temporary' },
    { receipt: { ...inputs, toolchain: '/tmp/other' } }, { receipt: { ...inputs, path: '../a' } }])
    assert.throws(() => readReceipt({ ...good, ...change }));
});
