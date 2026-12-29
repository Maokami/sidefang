import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isHole, type TrialIssue } from './trialIssues';

// The opt-in worker keeps one selected trial's module environment between edits
// of a single hole line. It only repeats a diagnostic. Everything it does not
// answer exactly goes through the ordinary trial.
const maxText = 1 << 20;
const maxMessage = 1 << 18;
const maxChecks = 64;
const drainMs = 250;
const header = /^hole\t([1-9]\d{0,2})\t([0-9a-f]{64})\t(0|[1-9]\d{0,7})\t([1-9]\d{0,7})\t([1-9]\d{0,6})\t([1-9]\d{0,9})\t([1-9]\d{0,9})$/;

export type Limits = { boot: number; warm: number; idle: number; checks: number };
const defaults: Limits = { boot: 120000, warm: 20000, idle: 180000, checks: maxChecks };
export type Held = { check: number; rss: number; peak: number };
export type HeldReply = { issue: TrialIssue; held: Held };
type Outcome<T> = { all: T[]; issues?: TrialIssue[]; failure?: string; held?: Held };
type Launch = (args: string[]) => ChildProcessWithoutNullStreams;

export function digest(bytes: Buffer) {
  const length = Buffer.alloc(8);
  length.writeBigUInt64LE(BigInt(bytes.length));
  return createHash('sha256').update(length).update(bytes).digest('hex');
}

// The first complete frame for this request, nothing while bytes are missing.
export function readFrame(input: Buffer, sequence: number, file: string, source: Buffer) {
  const end = input.indexOf(10);
  if (end < 0) {
    if (input.length > 256) throw Error('Oversized worker header');
    return;
  }
  const row = end <= 256 ? header.exec(input.toString('latin1', 0, end)) : null;
  if (!row) throw Error('Malformed worker header');
  const [start, until, size, rss, peak] = row.slice(3).map(Number);
  if (Number(row[1]) !== sequence || row[2] !== digest(source)) throw Error('Worker answered another text');
  if (start >= until || until > source.length || size > maxMessage || rss > peak) throw Error('Invalid worker fields');
  const body = input.subarray(end + 1);
  if (body.length < size) return;
  if (body.length > size) throw Error('Unexpected worker output');
  const decode = (bytes: Buffer) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const [before, hole, text] = [source.subarray(0, start), source.subarray(start, until), body].map(decode);
  const line = before.split('\n').length - 1;
  const from = before.length - (before.lastIndexOf('\n') + 1);
  const range = { start: { line, character: from }, end: { line, character: from + hole.length } };
  if (!isHole(decode(source).split('\n')[line], from, from + hole.length) || !/^this hole needs `.+`(\n|$)/.test(text))
    throw Error('Worker reported something other than a hole');
  // The same layout and limit as the CLI diagnostic in trialIssues.ts.
  const [message, ...notes] = text.split('\n');
  const detail = notes.map((note) => note.trim()).join('\n');
  const issue: TrialIssue = {
    file,
    diagnostic: {
      message: (message + (detail ? '\n' + detail : '')).slice(0, 4096),
      range, code: 'hole', severity: 1, source: 'Rattle theorem',
    },
  };
  return { issue, held: { check: sequence, rss, peak } };
}

const runner = path.join(__dirname, '../tools/run-trial-worker.sh');

// `toolchainId` covers the release and the opt-in worker build.
export type Trial = {
  root: string; toolchain: string; toolchainId: string; data: Map<string, string>; args: string[]; signal: AbortSignal; live?: boolean;
};

// A single file and hole line. Any other difference needs a fresh trial.
class Session {
  readonly closed: Promise<void>;
  private child: ChildProcessWithoutNullStreams;
  private dir: string;
  private sequence = 0;
  private input = Buffer.alloc(0);
  private waiting?: { source: Buffer; resolve: (reply: HeldReply) => void; reject: (error: Error) => void };
  private timer?: NodeJS.Timeout;
  private error?: Error;
  // Settles once the worker has repeated the ordinary trial's diagnostic.
  readonly ready: Promise<void>;
  booting = true;

  constructor(
    launch: Launch, private build: string, private trial: Trial,
    readonly file: string, private line: number, control: TrialIssue, private limits: Limits,
    write: (dir: string) => void,
  ) {
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-held-'));
    try {
      write(this.dir);
      const [crate, prefix, mode, ...deps] = trial.args;
      this.child = launch([build, trial.toolchain, this.dir, file, crate, prefix, mode, ...deps]);
    } catch (error) {
      fs.rmSync(this.dir, { recursive: true, force: true });
      throw error;
    }
    this.closed = new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        this.retire(Error('Worker exited'));
        fs.rmSync(this.dir, { recursive: true, force: true });
        resolve();
      };
      this.child.once('close', finish);
      this.child.once('error', () => { if (this.child.pid === undefined) finish(); });
    });
    this.child.stdin.on('error', () => this.retire(Error('Worker closed its input')));
    // Compiler text on stderr is the control's diagnostic, never an answer.
    this.child.stderr.resume();
    this.child.stdout.on('data', (bytes: Buffer) => this.receive(bytes));
    this.ready = this.check(trial.data.get('app/' + file)!).then(({ issue }) => {
      if (!isDeepStrictEqual(issue, control)) throw Error('Worker disagrees with the ordinary trial');
      this.booting = false;
    });
    this.ready.catch((error) => this.retire(error));
  }

  get alive() { return !this.error; }
  get prefix() { return this.trial.args[1]; }

  private receive(bytes: Buffer) {
    if (this.error) return;
    try {
      if (!this.waiting) throw Error('Unexpected worker output');
      this.input = Buffer.concat([this.input, bytes]);
      const reply = readFrame(this.input, this.sequence, this.file, this.waiting.source);
      if (!reply) return;
      if (reply.issue.diagnostic.range.start.line !== this.line) throw Error('Worker answered another hole');
      const { resolve } = this.waiting;
      this.waiting = undefined;
      this.input = Buffer.alloc(0);
      this.arm(this.limits.idle, 'Worker expired');
      resolve(reply);
    } catch (error) {
      this.retire(error as Error);
    }
  }

  private arm(ms: number, reason: string) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.retire(Error(reason)), ms);
    this.timer.unref();
  }

  // Never reuse a stream after losing its place. The runner removes its container.
  retire(error = Error('Worker retired')) {
    if (this.error) return;
    this.error = error;
    this.booting = false;
    clearTimeout(this.timer);
    this.waiting?.reject(error);
    this.waiting = undefined;
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    this.child.stdin.destroy();
    this.child.kill('SIGTERM');
    const force = setTimeout(() => {
      this.child.kill('SIGKILL');
      // A client left behind by the runner must not keep the next trial waiting.
      this.child.stdout.destroy();
      this.child.stderr.destroy();
    }, 15000);
    force.unref();
    void this.closed?.then(() => clearTimeout(force));
  }

  // 'other' retires the session. 'unsupported' leaves it for a later edit.
  suits(build: string, trial: Trial): 'yes' | 'unsupported' | 'other' {
    const { trial: base, file, line } = this;
    if (!this.alive || build !== this.build || trial.root !== base.root ||
        trial.toolchain !== base.toolchain ||
        trial.toolchainId !== base.toolchainId || !isDeepStrictEqual(trial.args, base.args) ||
        trial.data.size !== base.data.size) return 'other';
    const key = 'app/' + file;
    for (const [name, text] of base.data) if (name !== key && trial.data.get(name) !== text) return 'other';
    const text = trial.data.get(key);
    if (text === undefined) return 'other';
    const before = base.data.get(key)!.split('\n'), after = text.split('\n');
    if (before.length !== after.length || before.some((row, i) => i !== line && row !== after[i])) return 'other';
    if (this.sequence >= this.limits.checks) return 'other';
    const changed = answer(after[line]);
    const initial = answer(before[line]);
    return changed && initial && changed.head === initial.head && changed.tail === initial.tail &&
      Buffer.byteLength(text) <= maxText ? 'yes' : 'unsupported';
  }

  check(text: string, signal?: AbortSignal): Promise<HeldReply> {
    if (this.error) return Promise.reject(this.error);
    if (this.waiting) return Promise.reject(Error('Worker is busy'));
    const source = Buffer.from(text);
    let drain: NodeJS.Timeout | undefined;
    const cancel = () => {
      const expire = () => this.retire(Error('Trial superseded'));
      // On a new edit the queue can briefly wait for this complete frame. Leave
      // the original watchdog in place and never return the obsolete answer.
      if (signal?.reason === 'edit') drain = setTimeout(expire, drainMs).unref();
      else expire();
    };
    return new Promise<HeldReply>((resolve, reject) => {
      if (signal?.aborted) return reject(Error('Trial superseded'));
      this.waiting = { source, resolve, reject };
      this.sequence++;
      this.arm(this.sequence === 1 ? this.limits.boot : this.limits.warm, 'Worker timed out');
      signal?.addEventListener('abort', cancel, { once: true });
      this.child.stdin.write(`edit\t${this.sequence}\t${source.length}\n`);
      this.child.stdin.write(source);
    }).finally(() => {
      clearTimeout(drain);
      signal?.removeEventListener('abort', cancel);
    });
  }

  kill() {
    this.retire();
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
}

// A comment can hide a later export. A new hyphenated word can change the
// compiler's choice of generated modules (prover/src/theorem/words.rt).
// Keep a fixed field and its terminator, with a simple open term in between.
function answer(line: string) {
  const match = /^([ \t]*[\p{L}_][\p{L}\p{N}_'-]*[ \t]*=)([ \t\p{L}\p{N}_'.]*)(\?[\p{L}\p{N}_']*)(;?)[ \t]*$/u.exec(line);
  if (!match || match[1].includes('--')) return;
  const start = match[1].length + match[2].length;
  if (isHole(line, start, start + match[3].length)) return { head: match[1], tail: match[4], start };
}

// The ordinary trial decides eligibility: one hole, in one authored answer file.
export function target(report: Outcome<unknown>, data: Map<string, string>) {
  const [issue, ...others] = report.issues ?? [];
  if (!issue || others.length || report.all.length || report.failure !== undefined || issue.diagnostic.code !== 'hole')
    return;
  if (!/^proofs\/([A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.antt$/.test(issue.file) ||
      /^proofs\/(Impls|Invariants)(\/|\.antt$)/.test(issue.file)) return;
  const text = data.get('app/' + issue.file);
  const { start, end } = issue.diagnostic.range;
  const line = text?.split('\n')[start.line];
  if (!text || !line || start.line !== end.line || Buffer.byteLength(text) > maxText ||
      !isHole(line, start.character, end.character) ||
      answer(line)?.start !== start.character) return;
  return { file: issue.file, line: start.line, issue };
}

// Wait for the first answer. A superseded caller leaves and the worker goes on starting.
function started(ready: Promise<void>, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const leave = () => reject(Error('Trial superseded'));
    if (signal.aborted) return leave();
    signal.addEventListener('abort', leave, { once: true });
    const go = () => { signal.removeEventListener('abort', leave); resolve(); };
    ready.then(go, go);
  });
}

export class HeldTrial {
  private session?: Session;
  private readonly limits: Limits;

  constructor(
    private readonly write: (dir: string, data: Map<string, string>) => void,
    limits: Partial<Limits> = {},
    private readonly launch: Launch = (args) => spawn(runner, args, { stdio: 'pipe' }),
  ) {
    this.limits = { ...defaults, ...limits };
  }

  private async drop() {
    const old = this.session;
    this.session = undefined;
    old?.retire();
    await old?.closed;
  }

  get booting() { return !!this.session?.booting; }

  // This describes session availability, never the evidence for a response.
  // In particular, a cached cold diagnostic may outlive worker startup or expiry.
  status(report: Outcome<unknown>, data: Map<string, string>, prefix: string) {
    const build = process.env.SIDEFANG_WORKER_BUILD;
    if (!build || !path.isAbsolute(build)) return 'disabled';
    const found = target(report, data);
    if (!found) return 'unsupported';
    if (!this.session?.alive || this.session.prefix !== prefix || this.session.file !== found.file)
      return 'unavailable';
    return this.session.booting ? 'starting' : 'ready';
  }

  // Free the memory of a worker that has not answered yet for another trial.
  async yield() {
    if (this.booting) await this.drop();
  }

  async run<T>(trial: Trial, cold: () => Promise<Outcome<T>>): Promise<Outcome<T>> {
    const build = process.env.SIDEFANG_WORKER_BUILD;
    if (!build || !path.isAbsolute(build)) {
      await this.drop();
      return cold();
    }
    const suits = this.session?.suits(build, trial);
    if (this.session && suits === 'other') await this.drop();
    if (this.session && suits === 'yes') {
      const session = this.session;
      // Live editing must not block on a lengthy cold bootstrap. The ordinary
      // checker owns its own private snapshot and cancellation signal. A user
      // request or benchmark can still wait explicitly for the first frame.
      if (trial.live && session.booting) return cold();
      await started(session.ready, trial.signal);
      let reply: HeldReply | undefined;
      try {
        await session.ready;
        reply = await session.check(trial.data.get('app/' + session.file)!, trial.signal);
      } catch {
        await this.drop();
      }
      if (trial.signal.aborted) throw Error('Trial superseded');
      if (reply) return { all: [], issues: [reply.issue], held: reply.held };
    }
    const report = await cold();
    if (this.session || trial.signal.aborted) return report;
    const found = target(report, trial.data);
    if (found) {
      try {
        this.session = new Session(this.launch, build, trial, found.file, found.line, found.issue,
          this.limits, (dir) => this.write(dir, trial.data));
      } catch { /* A worker that cannot start leaves every trial ordinary. */ }
    }
    return report;
  }

  // For a process that exits now. The runner still reaps its own container.
  stop() {
    this.session?.kill();
    this.session = undefined;
  }
}
