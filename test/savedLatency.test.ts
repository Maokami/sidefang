import assert from 'node:assert/strict';
import test from 'node:test';
import { EditSamples, stats, warmCount } from './savedLatency';

test('saved replay limits fit one session and report nearest-rank p95', () => {
  assert.equal(warmCount(), 20);
  assert.equal(warmCount('30'), 30);
  for (const value of ['0', '-5', '31', '1.5', '2e1', '']) assert.throws(() => warmCount(value));
  assert.deepEqual(stats([]), { n: 0 });
  assert.deepEqual(stats([5, 4, 6]), { n: 3, medianMs: 5, p95Ms: 6 });
  assert.deepEqual(stats(Array.from({ length: 20 }, (_, i) => 20 - i)), { n: 20, medianMs: 10.5, p95Ms: 19 });
});

test('keep the immediate edit and cached lookups out of warm edit samples', () => {
  for (const early of [false, true]) {
    const samples = new EditSamples();
    samples.record(1, !early, 999, early ? { check: 2, peak: 10 } : undefined);
    samples.record(2, false, 17, { check: early ? 3 : 2, peak: 12 });
    samples.cached.push(1);
    assert.deepEqual(samples.summary(), {
      retainedEdits: early ? 2 : 1, fallbackEdits: early ? 0 : 1, peakKiB: 12,
      warm: { n: 1, medianMs: 17, p95Ms: 17 }, cached: { n: 1, medianMs: 1, p95Ms: 1 },
    });
  }
});

test('a warm fallback or an unexpected held check still fails strict replay', () => {
  const samples = new EditSamples();
  samples.record(1, true, 100);
  assert.throws(() => samples.record(2, false, 50), /fallback/);
  assert.equal(samples.summary().fallbackEdits, 2);
  assert.throws(() => samples.record(2, false, 50, { check: 3, peak: 10 }), /sequence/);
  assert.equal(samples.summary().warm.n, 0);
  assert.throws(() => new EditSamples().record(1, false, 50), /fallback/);
});
