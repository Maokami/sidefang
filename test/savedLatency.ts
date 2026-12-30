import assert from 'node:assert/strict';

export function warmCount(value = '20') {
  // Two saved requests per warm edit (check and cached lookup) plus two initial requests.
  if (!/^(?:[1-9]|[12]\d|30)$/.test(value)) throw Error('Expected 1–30 warm edits per session');
  return Number(value);
}

export function stats(samples: number[]) {
  const sorted = samples.slice().sort((a, b) => a - b);
  const n = sorted.length;
  if (!n) return { n };
  const median = (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2;
  return { n, medianMs: +median.toFixed(3), p95Ms: +sorted[Math.ceil(0.95 * n) - 1].toFixed(3) };
}

export class EditSamples {
  private held = 0;
  private fallback = 0;
  private peak?: number;
  private warm: number[] = [];
  readonly cached: number[] = [];

  record(edit: number, starting: boolean, ms: number, frame?: { check: number; peak: number }) {
    if (!frame) {
      this.fallback++;
      assert(edit === 1 && starting, 'Ordinary fallback outside startup');
      return;
    }
    assert.equal(frame.check, this.held + 2, 'Unexpected retained check sequence');
    this.held++;
    this.peak = Math.max(this.peak ?? 0, frame.peak);
    if (edit > 1) this.warm.push(ms);
  }

  summary() {
    return {
      retainedEdits: this.held, fallbackEdits: this.fallback, peakKiB: this.peak ?? null,
      warm: stats(this.warm), cached: stats(this.cached),
    };
  }
}
