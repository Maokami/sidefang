import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { URI } from 'vscode-uri';
import { crateIndex, holeAt, substitute, theoremVerdict } from './analysis';
import { dashboard } from './dashboard';
import { beginReceipt, receiptInputs, type Receipt } from './receipt';
import { suggestionsAt } from './suggestions';
import { savedTerm } from './savedTerm';
import { Compiler } from './compiler';
import { candidateOutcome, evidence } from './engine/host';
import { ProofGoals } from './goals';
import type { Graph } from './navigation';
import { Workbench } from './workbench';

export type SavedQuery = {
  command: 'goals' | 'context' | 'locate' | 'suggest';
  file: string;
  remaining?: boolean;
  goal?: string;
  revision?: string;
};

export type SavedReply = {
  code: number;
  body: { schema: 'sidefang.cli.v1'; status: string; [field: string]: unknown };
  revision?: string;
};

export function result(code: number, status: string, data: object = {}): SavedReply {
  return { code, body: { schema: 'sidefang.cli.v1', status, ...data } };
}

export function cursor(root: string, graph: Graph, value: string) {
  const parts = /^(.+):([1-9]\d*):([1-9]\d*)$/.exec(value);
  if (!parts) throw Error('Expected FILE:LINE:COLUMN');
  const [, name, line, column] = parts;
  const absolute = path.resolve(root, name);
  const file = graph.files.find(f => f.doc.uri === URI.file(absolute).toString());
  if (!file || path.relative(root, absolute) !== name) throw Error('File outside the active crate snapshot');
  const position = { line: Number(line) - 1, character: Number(column) - 1 };
  const offset = file.doc.offsetAt(position);
  const actual = file.doc.positionAt(offset);
  const text = file.doc.getText();
  if (actual.line !== position.line || actual.character !== position.character ||
      /[\uDC00-\uDFFF]/.test(text[offset] ?? '') || text.slice(offset - 1, offset + 1) === '\r\n')
    throw Error('Invalid UTF-16 cursor');
  return { file, position, name };
}

function stale() {
  return result(2, 'stale', { proofState: 'invalidated' });
}

// One changed, existing proof module. The worker independently checks the
// exact lines, declarations, owner and snapshot on the next remaining trial.
function proofEdit(root: string, before: Graph, after: Graph) {
  if (before.files.length !== after.files.length) return false;
  let changed = false;
  for (const [i, file] of after.files.entries()) {
    const old = before.files[i];
    if (file === old) continue;
    const name = path.relative(root, URI.parse(file.doc.uri).fsPath);
    if (changed || old.doc.uri !== file.doc.uri || !name.startsWith('proofs/') ||
        /^proofs\/(Impls|Invariants)(\/|\.antt$)/.test(name)) return false;
    changed = true;
  }
  return changed;
}

function open(root: string, retainWorker: boolean) {
  if (fs.realpathSync(root) !== root) throw Error('Saved crate root changed');
  const index = crateIndex();
  let graph = index.graph(root, undefined, true);
  let revision = index.revision();
  let token = randomUUID();
  const { target, installation } = index;
  const driver = process.env.PROOFLINE_DRIVER;
  const compiler = driver && path.isAbsolute(driver) ? new Compiler(driver) : undefined;
  const trials = new ProofGoals(undefined, { retainWorker });
  const bench = new Workbench(trials, compiler, () => index.target);
  let current = true;
  function savedGraph() {
    try {
      if (current && fs.realpathSync(root) === root) return index.graph(root, undefined, true);
    } catch { current = false; }
  }
  function live() {
    return current &&= savedGraph() === graph && index.revision() === revision;
  }
  return {
    root, index, bench, trials, live, uses: 0,
    get graph() { return graph; },
    get revision() { return revision; },
    get token() { return token; },
    // Only rotate between operations. Edits during a query revoke publication
    // and retire the entire session, as do changes to non-proof inputs.
    refresh() {
      const next = savedGraph();
      if (next === graph) return index.revision() === revision;
      if (!next || !target || target.detached || installation !== index.installation ||
          !isDeepStrictEqual(target, index.target) || !proofEdit(root, graph, next)) return false;
      trials.invalidate(true, 'edit');
      graph = next;
      revision = index.revision();
      token = randomUUID();
      return true;
    },
    close() {
      current = false;
      trials.stop();
      compiler?.stop();
      // A check submitted this turn may still be queued in Compiler.check.
      if (compiler) queueMicrotask(() => { if (compiler.running) compiler.stop(); });
    },
  };
}

async function read(session: ReturnType<typeof open>, input: SavedQuery) {
  const { command, goal } = input;
  const remaining = command === 'suggest' || input.remaining === true;
  const { root, index, graph, revision, bench, live } = session;
  const { name, file, position } = cursor(root, graph, input.file);
  if (command === 'suggest' && (file.rt || goal !== undefined || input.remaining !== undefined))
    throw Error('Suggest expects only the position of an AnTT proof hole');
  // Like editor typing, saved edits should not queue behind a worker still starting.
  const reply = await bench.query(root, graph, file, position, remaining, undefined, live, revision, { live: remaining });
  if (!('focus' in reply) || !reply.timeline)
    return result(2, 'unavailable', { message: reply.status });
  const diagnostics = reply.issues?.map(({ file, diagnostic }) => ({ file, diagnostic })) ?? [];
  const owner = { revision, owner: reply.ownerOrdinal };
  const proofState = evidence({ revision: index.revision(), owner: reply.ownerOrdinal }, owner,
    remaining ? 'remaining' : 'generated', reply.detached === false, reply.goals.length);
  if (proofState === 'invalidated') return stale();
  if (command === 'suggest') {
    const range = holeAt(file, position, diagnostics.filter(d => d.file === name).map(d => d.diagnostic));
    if (!live()) return stale();
    if (!range || reply.detached !== false || !reply.crate)
      return result(2, 'unavailable', { message: 'Expected one reported hole in an attached crate', diagnostics });
    const diagnostic = diagnostics.find(d => d.diagnostic.range === range)!.diagnostic;
    // The local hole gives the actual goal. An enclosing answer can contribute facts only.
    const generated = await bench.query(root, graph, file, position, false, undefined, live, revision);
    if (!live()) return stale();
    const matches = 'focus' in generated && generated.detached === false && generated.owner === reply.owner &&
      generated.crate === reply.crate && generated.answer === reply.answer
      ? generated.goals.filter(g => g.name === reply.answer && g.observation && g.proof) : [];
    const enclosing = matches.length === 1 ? matches[0] : undefined;
    const hints = suggestionsAt(graph, file, file.doc.offsetAt(range.start), reply.crate,
      diagnostic.message, enclosing);
    if (!hints) return result(2, 'unavailable', { message: 'No unambiguous scope for this hole' });
    const locals = hints.items.filter(item => !('label' in item));
    return result(0, 'suggestions', {
      evidence: 'source', scope: 'hole', owner: reply.owner, answer: reply.answer,
      range, diagnostic: diagnostic.message, context: enclosing ? 'generated' : 'unavailable',
      locals: locals.slice(0, 32), helpers: hints.helpers.slice(0, 16),
      truncated: locals.length > 32 || hints.helpers.length > 16,
    });
  }
  const focus = reply.focus;
  const atCursor = reply.goals.filter(g => focus.includes(g.name) && g.observation);
  const selected = command === 'goals' ? reply.goals : atCursor;
  const goals = selected.filter(g => goal === undefined || g.name === goal);
  if (goal !== undefined && goals.length > 1) return result(2, 'ambiguous');
  const view = goals.map(({ name, line, claim, facts, given, hints, source, proof, step }) => ({
    name, line, claim, source, proof, step,
    ...(command === 'context' ? { facts, given, hints } : {}),
  }));
  const data = { owner: reply.owner, crate: reply.crate, detached: reply.detached, driver: reply.driver,
    proofState, focus, goals: view, diagnostics, message: reply.status,
    ...(goal === undefined ? {} : { filter: { goal, before: selected.length, matched: view.length } }) };
  if (command === 'locate' && (!view.length || view.some(g => !g.proof || !g.source?.anchor)))
    return result(2, 'unresolved', data);
  if (!view.length && (diagnostics.length || (command === 'context' && reply.goals.length)))
    return result(2, 'unresolved', data);
  return result(view.length ? 0 : 1, view.length ? 'reported' : 'none', data);
}

type Session = ReturnType<typeof open>;
type Check = { command: 'verify'; receipt?: boolean; replay?: Receipt } | { command: 'try'; file: string; term: string };

async function check(session: Session, input: Check) {
  const { root, graph: before, index, revision, trials, bench, live } = session;
  if (input.command === 'verify') {
    const entries = ['src/main.rt', 'src/lib.rt'].filter(name =>
      before.files.some(f => f.doc.uri === URI.file(path.join(root, name)).toString()));
    if (entries.length !== 1) throw Error('Expected a unique src/main.rt or src/lib.rt');
    const recording = input.receipt || input.replay;
    const finish = recording ? beginReceipt(receiptInputs(root, before.files), input.replay) : undefined;
    if (recording && (!finish || !live())) return stale();
    const checked = await trials.verify(root, before.files, entries[0]);
    if (!live()) return stale();
    const { proofState, verified } = theoremVerdict(index.revision(), revision, true, checked);
    if (proofState === 'invalidated') return stale();
    const receipt = finish?.(proofState, receiptInputs(root, before.files));
    if (verified && recording && !receipt) return stale();
    return result(verified ? 0 : proofState === 'failed' ? 1 : 2, verified ? 'verified' : proofState,
      { verified, proofState, message: checked.status, scope: 'crate', dependencies: 'contracts',
        ...(verified && receipt ? { receipt, replayed: !!input.replay } : {}) });
  }

  const term = savedTerm(input.term);
  const { name, file, position } = cursor(root, before, input.file);
  if (file.rt) throw Error('Expected an AnTT proof hole');
  const reply = await bench.query(root, before, file, position, true, undefined, live, revision, { live: true });
  if (!live()) return stale();
  if (!('focus' in reply) || !reply.timeline)
    return result(2, 'unavailable', { message: reply.status });
  const diagnostics = reply.issues?.map(({ file, diagnostic }) => ({ file, diagnostic })) ?? [];
  const range = holeAt(file, position, diagnostics.filter(d => d.file === name).map(d => d.diagnostic));
  if (!range || reply.detached !== false)
    return result(2, 'unavailable', { message: 'Expected one reported hole in an attached crate', diagnostics });
  const text = substitute(file.doc, range, term);
  const checked = await trials.verify(root, before.files, name, { file: name, text, range });
  if (!live()) return stale();
  const outcome = candidateOutcome(checked.detached === false, checked.passed, checked.evidence?.kind === 'atCandidate');
  const passed = outcome === 'passed';
  const scope = { revision, owner: reply.ownerOrdinal };
  const proofState = evidence({ revision: index.revision(), owner: reply.ownerOrdinal }, scope, 'preview',
    checked.detached === false, Number(passed));
  if (proofState === 'invalidated') return stale();
  return result(passed ? 0 : outcome === 'rejected' ? 1 : 2, outcome,
    { proofState, scope: 'temporary', file: name, range, original: file.doc.getText(range),
      message: checked.status, evidence: checked.evidence });
}

const maxRequests = 64;

// One saved crate, one active request. A revision names only the retained
// graph and cannot be replayed after eviction or cancellation.
export class SavedQueries {
  private readonly root: string;
  private session?: ReturnType<typeof open>;
  private idle?: NodeJS.Timeout;
  private interrupt?: (reason: Error) => void;
  private disposed = false;

  private readonly retainWorker: boolean;

  constructor(root: string, { retainWorker = true } = {}) {
    this.retainWorker = retainWorker;
    this.root = fs.realpathSync(root);
  }

  private retire() {
    clearTimeout(this.idle);
    this.session?.close();
    this.session = undefined;
  }

  private cancel(message: string) {
    this.retire();
    this.interrupt?.(Error(message));
  }

  dispose() {
    this.disposed = true;
    this.cancel('Saved queries disposed');
  }

  async query(input: SavedQuery, signal?: AbortSignal): Promise<SavedReply> {
    if (!['goals', 'context', 'locate', 'suggest'].includes(input.command)) throw Error('Expected a read-only query');
    return this.use(input.revision, signal, session => read(session, input));
  }

  inventory(revision?: string, signal?: AbortSignal, page?: { offset: number; limit: number }) {
    return this.use(revision, signal, async ({ root, graph }) => {
      const view = dashboard(root, graph);
      const offset = page?.offset ?? 0;
      const end = offset + (page?.limit ?? view.rows.length);
      const rows = view.rows.slice(offset, end).map(row => ({ ...row,
        cursor: [row.file, row.range.start.line + 1, row.range.start.character + 1].join(':'),
      }));
      const more = end < view.rows.length;
      return result(0, 'inventory', { scope: 'proof-source', counts: view.counts, rows,
        truncated: view.truncated || more, ...(more ? { nextOffset: end } : {}) });
    });
  }

  check(input: Check, revision?: string, signal?: AbortSignal) {
    return this.use(revision, signal, session => check(session, input));
  }

  private async use(revision: string | undefined, signal: AbortSignal | undefined,
      work: (session: Session) => Promise<SavedReply>): Promise<SavedReply> {
    if (this.disposed) throw Error('Saved queries disposed');
    if (this.interrupt) throw Error('Saved query already active');
    signal?.throwIfAborted();
    if (revision !== undefined && revision !== this.session?.token) return stale();
    if (this.session && !this.session.refresh()) this.retire();
    if (revision !== undefined && revision !== this.session?.token) return stale();
    const session = this.session ??= open(this.root, this.retainWorker);
    clearTimeout(this.idle);
    const stopped = new Promise<never>((_, reject) => { this.interrupt = reject; });
    const cancel = () => this.cancel('Saved query aborted');
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      const reply = await Promise.race([work(session), stopped]);
      signal?.throwIfAborted();
      if (this.disposed) throw Error('Saved queries disposed');
      if (!session.live()) {
        this.retire();
        return stale();
      }
      // The last answer is current, but its session cannot authorize another call.
      return session.uses + 1 >= maxRequests ? structuredClone(reply)
        : { ...structuredClone(reply), revision: session.token };
    } catch (error) {
      if (this.session !== session) throw error;
      const current = session.live();
      this.retire();
      if (current) throw error;
      return stale();
    } finally {
      signal?.removeEventListener('abort', cancel);
      this.interrupt = undefined;
      if (++session.uses >= maxRequests) this.retire();
      else if (this.session) this.idle = setTimeout(() => this.retire(), 60000).unref();
    }
  }
}
