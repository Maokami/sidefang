import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { URI } from 'vscode-uri';
import { crateIndex } from './analysis';
import { Compiler } from './compiler';
import { evidence } from './engine/host';
import { ProofGoals } from './goals';
import type { Graph } from './navigation';
import { Workbench } from './workbench';

export type SavedQuery = {
  command: 'goals' | 'context' | 'locate';
  file: string;
  remaining?: boolean;
  goal?: string;
  revision?: string;
};

type SavedReply = {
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

function open(root: string) {
  if (fs.realpathSync(root) !== root) throw Error('Saved crate root changed');
  const index = crateIndex();
  let graph = index.graph(root, undefined, true);
  let revision = index.revision();
  let token = randomUUID();
  const { target, installation } = index;
  const driver = process.env.PROOFLINE_DRIVER;
  const compiler = driver && path.isAbsolute(driver) ? new Compiler(driver) : undefined;
  const trials = new ProofGoals();
  const bench = new Workbench(trials, compiler, () => index.target);
  let current = true;
  function savedGraph() {
    try {
      if (current && fs.realpathSync(root) === root) return index.graph(root, undefined, true);
    } catch { current = false; }
  }
  function live() {
    return current &&= savedGraph() === graph;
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
      if (next === graph) return true;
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
  const { command, remaining = false, goal } = input;
  const { root, index, graph, revision, bench, live } = session;
  const { file, position } = cursor(root, graph, input.file);
  const reply = await bench.query(root, graph, file, position, remaining, undefined, live, revision);
  if (!('focus' in reply) || !reply.timeline)
    return result(2, 'unavailable', { message: reply.status });
  const diagnostics = reply.issues?.map(({ file, diagnostic }) => ({ file, diagnostic })) ?? [];
  const owner = { revision, owner: reply.ownerOrdinal };
  const proofState = evidence({ revision: index.revision(), owner: reply.ownerOrdinal }, owner,
    remaining ? 'remaining' : 'generated', reply.detached === false, reply.goals.length);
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
    proofState, focus, goals: view, diagnostics, message: reply.status };
  if (command === 'locate' && (!view.length || view.some(g => !g.proof || !g.source?.anchor)))
    return result(2, 'unresolved', data);
  if (!view.length && (diagnostics.length || (command === 'context' && reply.goals.length)))
    return result(2, 'unresolved', data);
  return result(view.length ? 0 : 1, view.length ? 'reported' : 'none', data);
}

// One saved crate, one active request. A revision names only the retained
// graph and cannot be replayed after eviction or cancellation.
export class SavedQueries {
  private readonly root: string;
  private session?: ReturnType<typeof open>;
  private idle?: NodeJS.Timeout;
  private interrupt?: (reason: Error) => void;
  private disposed = false;

  constructor(root: string) {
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
    if (this.disposed) throw Error('Saved queries disposed');
    if (this.interrupt) throw Error('Saved query already active');
    signal?.throwIfAborted();
    if (!['goals', 'context', 'locate'].includes(input.command)) throw Error('Expected a read-only query');
    if (this.session && !this.session.refresh()) this.retire();
    if (input.revision !== undefined && input.revision !== this.session?.token) return stale();
    const session = this.session ??= open(this.root);
    clearTimeout(this.idle);
    const stopped = new Promise<never>((_, reject) => { this.interrupt = reject; });
    const cancel = () => this.cancel('Saved query aborted');
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      const reply = await Promise.race([read(session, input), stopped]);
      signal?.throwIfAborted();
      if (this.disposed) throw Error('Saved queries disposed');
      if (!session.live()) {
        this.retire();
        return stale();
      }
      return { ...structuredClone(reply), revision: session.token };
    } catch (error) {
      if (this.session !== session) throw error;
      const current = session.live();
      this.retire();
      if (current) throw error;
      return stale();
    } finally {
      signal?.removeEventListener('abort', cancel);
      this.interrupt = undefined;
      if (++session.uses >= 64) this.retire();
      else if (this.session) this.idle = setTimeout(() => this.retire(), 60000).unref();
    }
  }
}
