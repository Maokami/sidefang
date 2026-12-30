// Each checker owns the queue until it finishes cleaning up. A candidate can
// leave the queue or stop its own checker without aborting the shared snapshot.
export class TrialQueue {
  private readonly pending = new Set<() => Promise<void>>();
  private readonly checks = new Set<() => Promise<void>>();
  private active?: Promise<void>;

  get running() { return this.active; }

  private advance() {
    if (this.active) return;
    const queue = this.checks.size ? this.checks : this.pending;
    const next = queue.values().next().value;
    if (!next) return;
    queue.delete(next);
    this.active = Promise.resolve().then(next);
  }

  run<T>(snapshot: AbortSignal, attempt: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>,
      priority: 'ordinary' | 'interrupt-preparation' = 'ordinary') {
    const queue = priority === 'interrupt-preparation' ? this.checks : this.pending;
    return new Promise<T>((resolve, reject) => {
      if (snapshot.aborted || attempt?.aborted) return reject(Error('Trial superseded'));
      const controller = attempt && new AbortController();
      const signal = controller?.signal ?? snapshot;
      const dispose = () => {
        if (!attempt) return;
        snapshot.removeEventListener('abort', cancel);
        attempt.removeEventListener('abort', cancel);
      };
      const cancel = () => {
        controller?.abort();
        if (queue.delete(start)) {
          dispose();
          reject(Error('Trial superseded'));
        }
      };
      const start = async () => {
        try {
          if (signal.aborted) throw Error('Trial superseded');
          const result = await work(signal);
          if (signal.aborted) throw Error('Trial superseded');
          resolve(result);
        } catch (error) {
          reject(error);
        } finally {
          dispose();
          this.active = undefined;
          this.advance();
        }
      };
      if (attempt) {
        snapshot.addEventListener('abort', cancel, { once: true });
        attempt.addEventListener('abort', cancel, { once: true });
      }
      queue.add(start);
      this.advance();
    });
  }
}
