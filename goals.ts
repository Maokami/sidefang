import { runChecker } from './checkerProcess';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { URI } from 'vscode-uri';
import type { Range } from 'vscode-languageserver/node';
import type { Source } from './language';
import { snapshot } from './compiler';
import { project, sameSnapshot } from './workspace';
import { candidateEvidence, isRejection, replacementRange, trialIssues, type TrialIssue } from './trialIssues';
import { type StagedBundle, toolchainIdentity, TrialSession } from './trialSession';
import { printTrace } from './fieldTrace';
import { observeOrigin } from './compilerOrigin';
import type { Observation } from './observations';
import { application, observeApplication, observerBuild, type ApplicationEvidence } from './application';
import { HeldTrial, type Held } from './heldTrial';
import { TrialQueue } from './trialQueue';

export type Goal = {
  name: string;
  line: number;
  missingSource?: boolean;
  claim: string;
  facts: string[];
  given: string[];
  hints: string[];
};
type Selection = number | string | Promise<number | string> | ((hasGoals: boolean) => Promise<string>);
type Candidate = { file: string; text: string; range?: Range; signal?: AbortSignal };
type TrialRequest =
  | { mode: 'generated' | 'remaining'; selection: Selection; panel?: number; cachedOnly: boolean; live: boolean }
  | { mode: 'verify'; candidate?: Candidate };
type Report = { all: Goal[]; issues?: TrialIssue[]; failure?: string; held?: Held };
type Result = {
  issues?: TrialIssue[];
  status: string;
  goals: Goal[];
  lines?: number[];
  unlocated?: number;
  reused?: boolean;
  detached?: boolean;
  held?: Held;
  cachedMiss?: boolean;
  worker?: ReturnType<HeldTrial['status']>;
  crate?: string;
  timeline?: ReturnType<typeof timeline>;
};

function timeline(goals: Goal[]) {
  let previous: Set<string> | undefined;
  return goals.slice().sort((a, b) => (a.line || Infinity) - (b.line || Infinity)).map(({ line, name, facts, given, missingSource }) => {
    const names = new Set(facts.map((fact) => fact.split(' : ', 1)[0]));
    const added = previous ? [...names].filter((key) => !previous!.has(key)) : [];
    const removed = previous ? [...previous].filter((key) => !names.has(key)) : [];
    previous = names;
    return { line, name, ...(missingSource ? { missingSource } : {}), facts: facts.length, given: given.length, added, removed };
  });
}

export function readGoals(text: string, prefix: string, file: string) {
  const goals: Goal[] = [];
  let owner = false,
    source: boolean | undefined;
  let given: string[] = [];
  let current: Goal | undefined;
  for (const row of text.split('\n')) {
    const [kind, value, name, ...claim] = row.split('\t');
    if (kind === 'owner') {
      owner = value.split('`')[1] === prefix;
      source = undefined;
      given = [];
      current = undefined;
    } else if (owner && kind === 'scope') {
      current = undefined;
      given = [];
    } else if (owner && kind === 'source') {
      current = undefined;
      given = [];
      source = value.replace(/:\d+:\d+$/, '') === '/input/app/' + file;
    } else if (owner && source !== false && kind === 'given') given.push(row.slice(6));
    else if (owner && source !== false && (kind === 'goal' || kind === 'hand')) {
      const manual = kind === 'hand';
      current = undefined;
      if (!name || !claim.length || !/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(+value))
        continue;
      current = {
        name,
        line: source && !manual ? Number(value) : 0,
        ...(source ? {} : { missingSource: true }),
        claim: claim.join('\t'),
        facts: [],
        hints: manual ? [`by hand ${name}`] : [],
        given: manual ? [] : [...given],
      };
      goals.push(current);
    } else if (kind === 'fact' && current) current.facts.push(row.slice(5));
    else if (kind === 'hint' && current) current.hints.push(row.slice(5));
  }
  return goals;
}

function dependencyInputs(root: string, files: Source[]) {
  const src = snapshot(root, files);
  const meta = project(root, src);
  const data = meta.deps;
  const deps = [...new Set([...data.keys()].map((k) => k.split('/')[1]))];
  for (const [name, direct] of meta.graph)
    data.set('graph/' + name, direct.map((dep) => dep + '\n').join(''));
  return { data, args: [meta.crate, ...deps], detached: meta.detached, src };
}

function inputs(root: string, files: Source[]) {
  const { data, args, detached, src } = dependencyInputs(root, files);
  for (const [name, text] of src) data.set('app/' + name, text);
  for (const file of files) {
    const uri = URI.parse(file.doc.uri);
    const name = path.relative(root, uri.fsPath);
    if (uri.scheme === 'file' && /^(proofs|specs|lemmas)\/.+\.antt$/.test(name))
      data.set('app/' + name, file.doc.getText().replaceAll('\r\n', '\n'));
  }
  return { data, args, detached };
}

// Mirror collect_specs and generated --antt selection in tools/proof-trial.sh.
// Omit answers from the actual trial directory as well as its reuse key.
function generatedInputs(data: Map<string, string>) {
  const selected = new Map(data);
  for (const name of data.keys()) {
    if (name.startsWith('app/proofs/') && !/^app\/proofs\/(Impls|Invariants)(\.antt$|\/)/.test(name))
      selected.delete(name);
  }
  return selected;
}

const session = new TrialSession();

export function checkSnapshotPath(name: string) {
  if (!/^[\w./-]+$/.test(name) || name.split('/').includes('..'))
    throw Error('Unsupported source path');
}

function writeSnapshot(dir: string, data: Map<string, string>) {
  for (const [name, text] of data) {
    checkSnapshotPath(name);
    const dest = path.join(dir, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, text);
  }
}

async function run(
  toolchain: string,
  data: Map<string, string>,
  args: string[],
  file: string,
  prefix: string,
  signal: AbortSignal,
  interruptedBuild?: (staged?: StagedBundle) => void,
): Promise<Report> {
  const verify = args[2] === 'verify';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proofline-'));
  try {
    writeSnapshot(dir, data);
    const plan = session.prepare(toolchain, data, args, dir, interruptedBuild && signal);
    const { collect, validate } = plan;
    const { error, stdout, stderr } = await runChecker(
      path.join(__dirname, '../tools/run-proof-trial.sh'), [toolchain, dir, ...args], dir, signal,
      {
        timeout: verify ? 300000 : 120000,
        maxBuffer: (collect ? 25 : 8) * 1024 * 1024,
        env: { PROOFLINE_EXPORT: collect ? '1' : '0' },
        onStdout: plan.onStdout,
      },
    ).finally(() => {
      if (collect && signal.reason === 'edit') interruptedBuild?.(plan.staged);
    });
    if (signal.aborted) throw Error('Trial superseded');
    validate?.();
    if (verify) {
      if (error?.code === 1 && !error.killed && !stdout) return { all: [], failure: stderr };
      if (error || stdout.trim() !== 'crate-theorem')
        throw Error('Theorem check unavailable · ' +
          (stderr.trim() || error?.message || 'Missing compiler evidence').slice(0, 800));
      return { all: [] };
    }
    const output = collect && (!error || error.code === 1) ? collect(stdout) : stdout;
    const goals = readGoals(output, prefix, file);
    const issues = trialIssues(stderr, data);
    if (error && (error.code !== 1 || (!goals.length && !issues.length)))
      throw Error('Trial failed · ' + (stderr.trim() || error.message).slice(0, 800));
    return { all: goals, issues };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function identity(root: string, checkerId: string, args: string[], detached: boolean) {
  return JSON.stringify([root, checkerId, detached, ...args]);
}

export class ProofGoals {
  private readonly queue = new TrialQueue();
  private preparing?: AbortController;
  private interrupted?: { root: string; panel: number; staged?: StagedBundle };
  private snapshot?: { id: string; data: Map<string, string>; controller: AbortController };
  private generated?: { id: string; data: Map<string, string> };
  private completedGenerated = new WeakSet<Promise<Report>>();
  private cache = new Map<string, Promise<Report>>();

  // Each live panel follows only its latest function. Explicit callers stay subscribed.
  private waiting = new Map<string, Set<number | undefined>>();

  private readonly held?: HeldTrial;

  constructor(private readonly trial = run, { retainWorker = true } = {}) {
    if (retainWorker) this.held = new HeldTrial(writeSnapshot);
  }

  stop() {
    this.preparing?.abort();
    this.invalidate();
    this.held?.stop();
    return this.queue.running;
  }

  invalidate(keepGenerated = false, reason?: 'edit') {
    this.snapshot?.controller.abort(reason);
    this.snapshot = undefined;
    if (!keepGenerated) this.generated = undefined;
    for (const [key, trial] of this.cache) {
      if (!keepGenerated || !this.completedGenerated.has(trial)) this.cache.delete(key);
    }
    this.waiting.clear();
  }

  // A user can prepare saved dependencies before editing a proof. App edits
  // leave that work useful. Only trial requests can consume the resulting bundle.
  async prepare(root: string, files: Source[], attempt?: AbortSignal, staged?: StagedBundle) {
    const failed = (status: string) => ({ prepared: false, reused: false, status });
    if (this.queue.running || this.held?.booting) return failed('Checker busy');
    const controller = new AbortController();
    this.preparing = controller;
    try {
      const { args, data, detached } = dependencyInputs(root, files);
      const [crate, ...deps] = args;
      if (detached) return failed('Open a configured Rattle workspace');
      if (!deps.length) return failed('No local dependencies to prepare');
      const toolchain = process.env.PROOFLINE_TOOLCHAIN;
      if (!toolchain || !path.isAbsolute(toolchain) || !fs.existsSync(path.join(toolchain, 'goal-reader')))
        return failed('Run tools/install-goals.sh and set SIDEFANG_TOOLCHAIN');
      const id = identity(root, toolchainIdentity(toolchain), args, detached);
      const collect = session.preload(toolchain, data, crate, deps, staged);
      return await this.queue.run(controller.signal, attempt, async signal => {
        if (collect) {
          const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-prepare-'));
          try {
            writeSnapshot(dir, data);
            const { error, stdout, stderr } = await runChecker(
              path.join(__dirname, '../tools/run-proof-trial.sh'),
              [toolchain, dir, crate, 'dependencies', 'prepare', ...deps], dir, signal,
              { timeout: 120000, maxBuffer: 17 * 1024 * 1024, env: { PROOFLINE_EXPORT: '1' } });
            if (error) return failed('Preparation failed · ' + (stderr.trim() || error.message).slice(0, 800));
            const latest = dependencyInputs(root, files);
            if (signal.aborted || id !== identity(root, toolchainIdentity(toolchain), latest.args, latest.detached)
              || !sameSnapshot(data, latest.data)) return failed('Dependency inputs changed, retry');
            if (!stdout || collect(stdout)) return failed('Incomplete or oversized dependency export');
          } finally { fs.rmSync(dir, { recursive: true, force: true }); }
        }
        return { prepared: true, reused: !collect, dependencies: deps.length,
          status: 'Dependencies ready for trials · no proof verdict' };
      });
    } catch (error) {
      return failed(String(error));
    } finally { this.preparing = undefined; }
  }

  private async execute(
    root: string,
    files: Source[],
    file: string,
    prefix: string,
    request: TrialRequest,
  ) {
    const { mode } = request;
    const candidate = request.mode === 'verify' ? request.candidate : undefined;
    if (candidate?.signal?.aborted) throw Error('Trial superseded');
    const interrupted = mode === 'verify' && this.preparing;
    if (interrupted) interrupted.abort();
    const { selection, panel, cachedOnly, live } = request.mode === 'verify' ? {} : request;
    const toolchain = process.env.PROOFLINE_TOOLCHAIN;
    if (
      !toolchain ||
      !path.isAbsolute(toolchain) ||
      !fs.existsSync(path.join(toolchain, 'goal-reader'))
    ) {
      this.invalidate();
      throw Error('Run tools/install-goals.sh and set SIDEFANG_TOOLCHAIN');
    }
    const { data, args, detached } = inputs(root, files);
    if (!data.has('app/' + file)) throw Error('Open a Rattle file under src/');
    if (!cachedOnly && this.interrupted) {
      const prior = this.interrupted;
      this.interrupted = undefined;
      // Admit a completed dependency export or queue a dependency-only build
      // before taking the new snapshot. Neither path publishes the old report.
      if (live && mode === 'remaining' && panel === prior.panel && root === prior.root && !detached && args.length > 1)
        void this.prepare(root, files, undefined, prior.staged);
    }
    const toolchainId = session.checkerId(toolchain);
    const id = identity(root, toolchainId, args, detached);
    if (!this.snapshot || this.snapshot.id !== id || !sameSnapshot(this.snapshot.data, data)) {
      const selected = generatedInputs(data);
      this.invalidate(this.generated?.id === id && sameSnapshot(this.generated.data, selected));
      this.generated = { id, data: selected };
      this.snapshot = { id, data, controller: new AbortController() };
    }
    const snapshot = this.snapshot;
    let trialData = mode === 'generated' ? this.generated!.data : snapshot.data;
    let edit: Range | undefined;
    if (candidate) {
      const key = 'app/' + candidate.file;
      if (
        file !== candidate.file ||
        !key.startsWith('app/proofs/') || !snapshot.data.has(key)
      )
        throw Error('Expected a proof file in the current snapshot');
      trialData = new Map(snapshot.data);
      const overlay = candidate.text.replaceAll('\r\n', '\n');
      if (candidate.range) edit = replacementRange(snapshot.data.get(key)!, overlay, candidate.range);
      trialData.set(key, overlay);
    }
    const key = JSON.stringify([file, prefix, mode]);
    if (panel !== undefined && !cachedOnly) {
      for (const subscribers of this.waiting.values()) subscribers.delete(panel);
    }
    let trial = mode === 'verify' ? undefined : this.cache.get(key);
    // An editor moving between holes can join a pending trial for this owner.
    // A miss neither starts a checker nor retires the panel's outstanding edit.
    if (cachedOnly && (!trial || (mode === 'generated' && !this.completedGenerated.has(trial)))) return;
    const reused = !!trial;
    if (trial) {
      if (!cachedOnly) this.waiting.get(key)?.add(panel);
      this.cache.delete(key);
    } else {
      const [crate, ...deps] = args;
      const options = [crate, prefix, mode, ...deps];
      const subscribers = new Set([panel]);
      if (mode !== 'verify') this.waiting.set(key, subscribers);
      trial = this.queue.run(snapshot.controller.signal, candidate?.signal, (signal) => {
        if (this.waiting.get(key) === subscribers) this.waiting.delete(key);
        if (!subscribers.size) throw Error('Cursor moved before trial started');
        if (snapshot !== this.snapshot || (mode !== 'verify' && this.cache.get(key) !== trial))
          throw Error('Trial superseded');
        const cold = () => {
          if (signal.aborted) throw Error('Trial superseded');
          const interruptedBuild = panel !== undefined && mode === 'remaining' && !detached
            ? (staged?: StagedBundle) => { this.interrupted = { root, panel, staged }; } : undefined;
          return this.trial(toolchain, trialData, options, file, prefix, signal, interruptedBuild);
        };
        if (!this.held) return cold();
        if (mode !== 'remaining' || detached)
          return this.held.booting ? this.held.yield().then(cold) : cold();
        const startup = panel !== undefined ? 'foreground' : live ? 'overlap' : 'wait';
        return this.held.run({ root, toolchain, toolchainId, data: trialData, args: options, signal, startup }, cold);
      }, interrupted ? 'interrupt-preparation' : 'ordinary');
      void trial.catch(() => {
        if (this.cache.get(key) === trial) this.cache.delete(key);
      });
    }
    if (mode !== 'verify') this.cache.set(key, trial);
    if (this.cache.size > 8) {
      const oldest = this.cache.keys().next().value!;
      this.cache.delete(oldest);
      this.waiting.delete(oldest);
    }
    // The typed driver picks the line, but the trial computes the entire owner.
    // Validate both inputs after the slower side returns, in either order.
    const selected = typeof selection === 'function'
      ? trial.then(report => selection(snapshot === this.snapshot && report.all.length > 0)) : selection;
    const [report, line] = await Promise.all([trial, selected]);
    if (snapshot !== this.snapshot) throw Error('Trial superseded');
    const latest = inputs(root, files);
    if (
      !sameSnapshot(snapshot.data, latest.data) ||
      id !== identity(root, session.checkerId(toolchain), latest.args, latest.detached)
    ) {
      this.invalidate();
      throw Error('Trial inputs changed, retry');
    }
    if (mode === 'generated') this.completedGenerated.add(trial);
    const evidence =
      report.failure !== undefined && edit
        ? candidateEvidence(report.failure, trialData, file, edit)
        : undefined;
    const worker = mode !== 'remaining' ? undefined
      : detached ? 'unsupported' : this.held?.status(report, trialData, prefix) ?? 'disabled';
    return { ...report, line, evidence, reused, detached, crate: args[0], worker } as const;
  }

  // Share cancellation and scheduling with the trial that issued the selected
  // goal. Never cache artifacts or use the dependency bundle for this check.
  private async inspect<T>(root: string, files: Source[], inspect: (
    toolchain: string, dir: string, args: string[], data: Map<string, string>, signal: AbortSignal,
  ) => Promise<T>, attempt?: AbortSignal) {
    const toolchain = process.env.PROOFLINE_TOOLCHAIN;
    const snapshot = this.snapshot;
    if (!toolchain || !snapshot) return;
    const current = () => {
      if (snapshot !== this.snapshot) return;
      const { args, data, detached } = inputs(root, files);
      if (!detached && identity(root, session.checkerId(toolchain), args, detached) === snapshot.id &&
          sameSnapshot(snapshot.data, data)) return args;
    };
    return this.queue.run(snapshot.controller.signal, attempt, async (signal) => {
      await this.held?.yield();
      const args = current();
      if (signal.aborted || !args) return;
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-inspect-'));
      try {
        writeSnapshot(dir, snapshot.data);
        const result = await inspect(toolchain, dir, args, snapshot.data, signal);
        if (current()) return result;
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  trace(root: string, files: Source[], proof: string, owner: string, field: string) {
    return this.inspect(root, files, async (toolchain, dir, args, data, signal) => {
      const source = data.get('app/' + proof);
      if (source) return printTrace(toolchain, dir, args, proof, owner, field, source, signal);
    });
  }

  origin(root: string, files: Source[], goal: Observation, bodyStart: number, bodyEnd: number) {
    return this.inspect(root, files, (toolchain, dir, args, data, signal) =>
      observeOrigin(toolchain, dir, { root, args, data, goal, bodyStart, bodyEnd }, signal));
  }

  // A separate observation of one term. It never changes the theorem result.
  async application(
    root: string, files: Source[], file: string, prefix: string, range: Range, term: string, attempt?: AbortSignal,
  ): Promise<ApplicationEvidence | undefined> {
    const build = observerBuild();
    if (!build) return;
    return this.inspect(root, files, async (toolchain, dir, args, data, signal) => {
      const source = data.get('app/' + file);
      const asked = source === undefined ? undefined : application(file, source, range, term);
      if (!asked) return;
      fs.writeFileSync(path.join(dir, 'app', file), asked.text);
      return observeApplication(build, toolchain, dir, args, prefix, asked, signal);
    }, attempt);
  }

  async verify(root: string, files: Source[], file: string, candidate?: Candidate) {
    try {
      const result = await this.execute(root, files, file, 'crate', { mode: 'verify', candidate });
      if (!result) throw Error('Missing theorem result');
      if (result.failure !== undefined) {
        const { evidence, detached } = result;
        const site = (issue: TrialIssue) => issue.file + ':' + (issue.diagnostic.range.start.line + 1);
        let reason = result.failure.trim() || 'Missing compiler evidence';
        if (evidence?.kind === 'atCandidate') {
          const [first] = evidence.issues;
          reason = 'Diagnostic at candidate · ' + site(first) + ' · ' + first.diagnostic.message;
        } else if (evidence?.kind === 'otherHoles') {
          reason = 'Only other holes reported · ' + evidence.issues.map(site).join(', ');
        } else if (candidate) {
          reason = 'Candidate inconclusive · ' + reason;
        }
        const rejected = isRejection(result.failure);
        return {
          status: (rejected ? 'Theorem check failed · ' : 'Theorem check unavailable · ') + reason.slice(0, 800) +
            (detached ? ' · detached snapshot, BUILD not used' : ''),
          evidence, detached, passed: false, rejected,
        };
      }
      return {
        status:
          'Crate theorem checked for compiler-selected obligations under dependency contracts · no executable verdict' +
          (result.detached ? ' · detached snapshot, BUILD not used' : ''),
        detached: result.detached,
        passed: true,
      };
    } catch (error) {
      return { status: String(error), passed: false };
    }
  }

  async query(
    root: string,
    files: Source[],
    file: string,
    prefix: string,
    remaining: boolean,
    selection: Selection,
    panel?: number,
    cachedOnly = false,
    live = false,
  ): Promise<Result> {
    try {
      const response = await this.execute(root, files, file, prefix, {
        mode: remaining ? 'remaining' : 'generated', panel, cachedOnly, live, selection,
      });
      if (response?.line === undefined)
        return { status: 'No current trial · run :RattleGoals' + (remaining ? '!' : ''), goals: [], cachedMiss: true };
      const { all, reused, issues, line } = response;
      const unlocated = all.filter((g) => !g.line);
      const goals = typeof line === 'number'
        ? [...all.filter((g) => g.line === line && g.line > 0), ...unlocated]
        : all.filter((g) => g.name === line && !g.missingSource);
      if (typeof line === 'string' && goals.length > 1)
        return { status: 'Ambiguous answer · multiple goals with this name', goals: [] };
      const where = typeof line === 'number' ? 'line ' + line : 'answer ' + line;
      return {
        status:
          (issues?.length ? 'Trial diagnostics' : goals.length ? 'Compiler trial' : 'No goals reported') +
          ' · ' + where +
          ' · this trial gives no proof verdict' +
          (response.detached ? ' · detached snapshot, BUILD not used' : ''),
        goals,
        detached: response.detached,
        crate: response.crate,
        issues,
        held: response.held,
        worker: response.worker,
        reused,
        unlocated: unlocated.length,
        timeline: timeline(all),
        lines: [...new Set(all.map((g) => g.line).filter(Boolean))].sort((a, b) => a - b),
      };
    } catch (error) {
      return { status: String(error), goals: [] };
    }
  }
}
