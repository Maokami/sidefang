import { mock } from 'node:test';
import { HeldTrial } from '../heldTrial';

type Startup = 'ready' | 'timed-out' | 'failed' | 'not-started';

// Observe just the initial session. Waiting here would hide startup in the
// first saved response and make the next edit look artificially fast.
export function observeStartup(record: (state: Startup, ms: number) => void) {
  const run = HeldTrial.prototype.run;
  let done!: (state: Startup) => void;
  const settled = new Promise<Startup>(resolve => { done = resolve; });
  const request = mock.method(HeldTrial.prototype, 'run', function (this: HeldTrial, ...args: Parameters<typeof run>) {
    const start = performance.now();
    const result = run.apply(this, args);
    const report = (state: Startup) => {
      record(state, performance.now() - start);
      done(state);
    };
    const observe = () => {
      const ready = this['session']?.ready;
      if (!ready) return report('not-started');
      ready.then(() => report('ready'), error =>
        report(error?.message === 'Worker timed out' ? 'timed-out' : 'failed'));
    };
    // Without a hole hint, the session can be launched after the control.
    if (this['session']) observe();
    else result.then(observe, () => report('failed'));
    return result;
  }, { times: 1 });
  return { mock: request.mock, settled };
}
