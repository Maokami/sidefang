import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { admitTrial } from './engine/host';
import { isHole, type TrialIssue } from './trialIssues';

// The opt-in worker keeps one selected trial's module environment between edits
// of the same hole lines. It only repeats diagnostics. Everything it does not
// answer exactly goes through the ordinary trial.
const maxText = 1 << 20;
const maxMessage = 1 << 18;
const maxChecks = 64;
const drainMs = 250;
const maxHoles = 8;
const maxHeader = 288;
const unsigned = /^(0|[1-9]\d{0,9})$/;

export type Limits = { boot: number; warm: number; idle: number; checks: number };
const defaults: Limits = { boot: 120000, warm: 20000, idle: 180000, checks: maxChecks };
export type Held = { check: number; rss: number; peak: number };
export type HeldReply = { issues: TrialIssue[]; held: Held };
type Outcome<T> = { all: T[]; issues?: TrialIssue[]; failure?: string; held?: Held };
type Launch = (args: string[]) => ChildProcessWithoutNullStreams;

export function digest(bytes: Buffer) {
  const length = Buffer.alloc(8);
  length.writeBigUInt64LE(BigInt(bytes.length));
  return createHash('sha256').update(length).update(bytes).digest('hex');
}

const decode = (bytes: Buffer) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);

function readIssue(file: string, source: Buffer, lines: string[], start: number, until: number, body: Buffer): TrialIssue {
  const [before, hole, text] = [source.subarray(0, start), source.subarray(start, until), body].map(decode);
  const line = before.split('\n').length - 1;
  const from = before.length - (before.lastIndexOf('\n') + 1);
  const range = { start: { line, character: from }, end: { line, character: from + hole.length } };
  if (!isHole(lines[line], from, from + hole.length) || !/^this hole needs `.+`(\n|$)/.test(text))
    throw Error('Worker reported something other than a hole');
  // The same layout and limit as the CLI diagnostic in trialIssues.ts.
  const [message, ...notes] = text.split('\n');
  const detail = notes.map((note) => note.trim()).join('\n');
  return {
    file,
    diagnostic: {
      message: (message + (detail ? '\n' + detail : '')).slice(0, 4096),
      range, code: 'hole', severity: 1, source: 'Rattle theorem',
    },
  };
}

// The original one-hole header remains valid. In a group, the complete
// descriptor list and all the messages belong to a single checked source.
export function readFrame(input: Buffer, sequence: number, file: string, source: Buffer,
    expectedLines?: number[]): HeldReply | undefined {
  const end = input.indexOf(10);
  if ((end < 0 ? input.length : end) > maxHeader) throw Error('Oversized worker header');
  if (end < 0) return;
  const fields = input.toString('latin1', 0, end).split('\t');
  const [kind, request, hash] = fields;
  if (!unsigned.test(request) || !/^[0-9a-f]{64}$/.test(hash)) throw Error('Invalid worker identity');
  const spans = kind === 'hole' && fields.length === 8 ? [fields.slice(3, 6)] :
    kind === 'holes' && fields.length === 6 ? fields[3].split(',').map((span) => span.split(':')) : [];
  const memory = fields.slice(-2);
  const [rss, peak] = memory.map(Number);
  if (spans.length < (kind === 'hole' ? 1 : 2) || spans.length > maxHoles ||
      !memory.every((n) => unsigned.test(n)) || !rss || rss > peak) throw Error('Malformed worker header');
  let length = 0;
  const rows = spans.map((parts) => {
    const [start, until, size] = parts.map(Number);
    if (parts.length !== 3 || !parts.every((n) => unsigned.test(n)) ||
        start >= until || until > source.length || !size) throw Error('Invalid worker fields');
    const offset = length;
    length += size;
    return { start, until, offset, size };
  });
  if (length > maxMessage) throw Error('Oversized worker message');
  const body = input.subarray(end + 1);
  if (body.length < length) return;
  if (body.length > length) throw Error('Unexpected worker output');
  const lines = decode(source).split('\n');
  const issues = rows.map(({ start, until, offset, size }) =>
    readIssue(file, source, lines, start, until, body.subarray(offset, offset + size)));
  const actual = holeLines(issues);
  if (!admitTrial(sequence, Number(request), expectedLines ?? actual, actual, hash === digest(source)))
    throw Error('Worker answered a different request, source or set of holes');
  return { issues, held: { check: sequence, rss, peak } };
}

const runner = path.join(__dirname, '../tools/run-trial-worker.sh');

// `toolchainId` covers the release and the opt-in worker build.
export type Trial = {
  root: string; toolchain: string; toolchainId: string; data: Map<string, string>; args: string[]; signal: AbortSignal; live?: boolean;
};

// A single file and fixed hole lines. Any other difference needs a fresh trial.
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
  lines: number[] = [];

  constructor(
    launch: Launch, private build: string, private trial: Trial,
    readonly file: string, control: Promise<Outcome<unknown>>, private limits: Limits,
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
    const ordinary = control.then(report => {
      const found = target(report, trial.data);
      if (trial.signal.aborted || !found || file !== found.file || !supports(build, found.lines.length))
        throw Error('Ordinary trial did not confirm the worker target');
      this.lines = found.lines;
      return found.issues;
    });
    const first = this.check(trial.data.get('app/' + file)!);
    this.ready = Promise.all([ordinary, first]).then(([expected, { issues }]) => {
      if (!isDeepStrictEqual(issues, expected)) throw Error('Worker disagrees with the ordinary trial');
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
      const reply = readFrame(this.input, this.sequence, this.file, this.waiting.source, this.lines.length ? this.lines : undefined);
      if (!reply) return;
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
    const { trial: base, file, lines } = this;
    if (!this.alive || build !== this.build || trial.root !== base.root ||
        trial.toolchain !== base.toolchain ||
        trial.toolchainId !== base.toolchainId || !isDeepStrictEqual(trial.args, base.args) ||
        trial.data.size !== base.data.size) return 'other';
    const key = 'app/' + file;
    for (const [name, text] of base.data) if (name !== key && trial.data.get(name) !== text) return 'other';
    const text = trial.data.get(key);
    if (text === undefined) return 'other';
    const before = base.data.get(key)!.split('\n'), after = text.split('\n');
    if (before.length !== after.length || before.some((row, i) => !lines.includes(i) && row !== after[i])) return 'other';
    if (this.sequence >= this.limits.checks) return 'other';
    const supported = lines.every((line) => {
      const changed = answer(after[line]);
      const initial = answer(before[line]);
      return changed && initial && changed.head === initial.head && changed.tail === initial.tail;
    });
    return supported && Buffer.byteLength(text) <= maxText ? 'yes' : 'unsupported';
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

function holeLines(issues: TrialIssue[]) {
  return issues.map((issue) => issue.diagnostic.range.start.line);
}

function authored(file: string) {
  return /^proofs\/([A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.antt$/.test(file) &&
    !/^proofs\/(Impls|Invariants)(\/|\.antt$)/.test(file);
}

// A hint may start a single private worker, never supply its diagnostic.
// Ambiguous or large workspaces keep the ordinary-first path.
function hint(data: Map<string, string>) {
  let budget = maxText;
  let candidate: { file: string; count: number } | undefined;
  for (const [name, text] of data) {
    if (!name.startsWith('app/proofs/')) continue;
    const file = name.slice(4);
    if (!authored(file)) continue;
    budget -= Buffer.byteLength(text);
    if (budget < 0) return;
    if (!text.includes('?')) continue;
    let count = 0;
    for (const row of text.split('\n')) {
      if (row.includes('?') && answer(row) && ++count > maxHoles) return;
    }
    if (!count) continue;
    if (candidate) return;
    candidate = { file, count };
  }
  return candidate;
}

// The ordinary trial decides eligibility. Require the entire set of diagnostics
// to be separate open answers in one authored module.
export function target(report: Outcome<unknown>, data: Map<string, string>) {
  const issues = report.issues ?? [];
  if (!issues.length || issues.length > maxHoles || report.all.length || report.failure !== undefined) return;
  const { file } = issues[0];
  if (!authored(file)) return;
  const text = data.get('app/' + file);
  if (!text || Buffer.byteLength(text) > maxText) return;
  const source = text.split('\n');
  const lines = holeLines(issues);
  if (new Set(lines).size !== issues.length) return;
  for (const issue of issues) {
    const { start, end } = issue.diagnostic.range;
    const line = source[start.line];
    if (issue.file !== file || issue.diagnostic.code !== 'hole' || !line || start.line !== end.line ||
        !isHole(line, start.character, end.character) || answer(line)?.start !== start.character) return;
  }
  return { file, lines, issues };
}

// Avoid launching a v1 profile for multiple holes. The runner independently
// validates the entire manifest and compiler before opening the session.
function supports(build: string, count: number) {
  if (count === 1) return true;
  try {
    return JSON.parse(fs.readFileSync(path.join(build, 'profile/worker.manifest'), 'utf8')).protocol === 'sidefang-trial-v2';
  } catch {
    return false;
  }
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
    if (!found || !supports(build, found.lines.length)) return 'unsupported';
    if (!this.session?.alive || this.session.prefix !== prefix || this.session.file !== found.file ||
        !isDeepStrictEqual(this.session.lines, found.lines))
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
      // A failed worker can have exhausted its time or memory budget. Give the
      // fallback the whole machine before considering another launch next edit.
      if (!reply) return cold();
      return { all: [], issues: reply.issues, held: reply.held };
    }
    const control = cold();
    if (this.session || trial.signal.aborted) return control;
    const predicted = hint(trial.data);
    let file: string | undefined;
    if (predicted && supports(build, predicted.count)) file = predicted.file;
    else {
      const found = target(await control, trial.data);
      if (found && supports(build, found.lines.length)) file = found.file;
    }
    if (file && !trial.signal.aborted) {
      try {
        this.session = new Session(this.launch, build, trial, file, control,
          this.limits, (dir) => this.write(dir, trial.data));
      } catch { /* A worker that cannot start leaves every trial ordinary. */ }
    }
    return control;
  }

  // For a process that exits now. The runner still reaps its own container.
  stop() {
    this.session?.kill();
    this.session = undefined;
  }
}
