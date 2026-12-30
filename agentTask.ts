import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { crateIndex } from './analysis';
import { dashboard } from './dashboard';
import { candidateBatch, proposals } from './proofCandidates';
import { crateInputs, sha256 } from './proofIdentity';
import { checkerIdentity } from './receipt';
import { cursor, result } from './savedQueries';

const label = z.string().regex(/^[a-zA-Z0-9_.-]{1,64}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const budgetSchema = z.strictObject({
  attempts: z.int().min(1).max(8), jobs: z.int().min(1).max(2), timeoutMs: z.int().min(1).max(600_000),
});
const taskSchema = z.strictObject({
  schema: z.literal('sidefang.task.v1'), id: z.uuid(), agent: label,
  target: z.strictObject({
    directory: z.string().max(4096), crate: z.string().min(1), revision: digest,
    cursor: z.string().max(4096), hole: z.string().min(1).max(120),
  }),
  budget: budgetSchema,
});
type Task = z.infer<typeof taskSchema>;
const taskFile = z.strictObject({
  schema: z.literal('sidefang.cli.v1'), status: z.literal('task'), task: taskSchema, inputDigest: digest,
});
const submissionFile = z.strictObject({
  schema: z.literal('sidefang.cli.v1'), status: z.literal('submitted'),
  submission: z.strictObject({
    schema: z.literal('sidefang.result.v1'), taskId: z.uuid(), agent: label, inputDigest: digest,
    provenance: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('proposed') }),
      z.strictObject({ kind: z.literal('temporary'), toolchain: digest, checker: digest, engine: digest,
        sidefang: z.string().min(1).max(64), elapsedMs: z.int().nonnegative(), jobs: z.int().min(1).max(2) }),
    ]),
    attempts: z.array(z.strictObject({
      id: label, term: z.string().max(8192), termDigest: digest,
      outcome: z.enum(['unchecked', 'passed', 'rejected', 'inconclusive', 'unavailable']),
    })).min(1).max(8),
  }),
});

// Only an explicit local root can choose which files to read. The cursor must
// address the first character of a source hole in the saved proof inventory.
function target(root: string, where: string) {
  const graph = crateIndex().graph(root, undefined, true);
  const { file, name, position } = cursor(root, graph, where);
  const row = dashboard(root, graph).rows.find(r => r.kind === 'source' && r.file === name &&
    r.range.start.line === position.line && r.range.start.character === position.character);
  if (!row) throw Error('Choose a source hole cursor from sidefang dashboard');
  const workspace = process.env.PROOFLINE_WORKSPACE;
  if (!workspace) throw Error('Expected SIDEFANG_WORKSPACE for an attached task');
  const { crate, revision } = crateInputs(root, workspace, graph.files);
  return { directory: path.relative(fs.realpathSync(workspace), root) || '.', crate, revision,
    cursor: where, hole: file.doc.getText(row.range) };
}

function inputDigest({ schema, id, agent, target: t, budget: b }: Task) {
  return sha256(JSON.stringify([schema, id, agent, t.directory, t.crate, t.revision, t.cursor, t.hole,
    b.attempts, b.jobs, b.timeoutMs]));
}

export function createTask(root: string, where: string, agent: string, budget: Task['budget']) {
  const parsed = taskSchema.safeParse({
    schema: 'sidefang.task.v1', id: randomUUID(), agent, target: target(root, where), budget,
  });
  if (!parsed.success) throw Error('Expected an ASCII agent ID, a short hole and a bounded task budget');
  return result(0, 'task', { task: parsed.data, inputDigest: inputDigest(parsed.data) });
}

function current(root: string, task: Task) {
  try { return isDeepStrictEqual(task.target, target(root, task.target.cursor)); }
  catch { return false; }
}

function readTask(data: unknown) {
  const checked = taskFile.safeParse(data);
  if (!checked.success || checked.data.inputDigest !== inputDigest(checked.data.task))
    throw Error('Invalid task or input digest');
  return checked.data;
}

function stale() {
  return result(2, 'stale', { proofState: 'invalidated' });
}

export async function submitTask(root: string, data: unknown, terms: unknown, checks = false, signal?: AbortSignal) {
  const { task, inputDigest } = readTask(data);
  const { id: taskId, agent, target, budget } = task;
  const entries = proposals(terms);
  if (entries.length > budget.attempts) throw Error('Too many proposals for this task');
  if (!current(root, task)) return stale();
  const submission: z.infer<typeof submissionFile>['submission'] = {
    schema: 'sidefang.result.v1', taskId, agent, inputDigest, provenance: { kind: 'proposed' },
    attempts: entries.map(({ id, term }) => ({ id, term, termDigest: sha256(term), outcome: 'unchecked' })),
  };
  const cancelled = () => result(2, 'cancelled');
  if (signal?.aborted) return cancelled();
  if (!checks) return result(0, 'submitted', { submission });

  const stop = new AbortController();
  const abort = () => stop.abort();
  const start = performance.now();
  const deadline = start + budget.timeoutMs;
  const timer = setTimeout(abort, budget.timeoutMs);
  signal?.addEventListener('abort', abort, { once: true });
  const expired = () => stop.signal.aborted || performance.now() >= deadline;
  try {
    const dir = process.env.PROOFLINE_TOOLCHAIN;
    if (!dir) throw Error('Expected a local toolchain for --checks');
    const identity = checkerIdentity(dir);
    if (expired()) return cancelled();
    const batch = await candidateBatch(root, target.cursor, entries, budget.jobs, {
      signal: stop.signal, deadline, crate: target.revision, toolchain: identity.toolchain,
    });
    if (!batch || !current(root, task) || !isDeepStrictEqual(identity, checkerIdentity(dir))) return stale();
    for (const [i, { result: row }] of batch.results.entries()) {
      submission.attempts[i].outcome = row.scope === 'temporary' && row.original === target.hole &&
        (row.status === 'passed' || row.status === 'rejected' || row.status === 'inconclusive')
        ? row.status : 'unavailable';
    }
    const end = performance.now();
    if (stop.signal.aborted || end >= deadline) return cancelled();
    submission.provenance = { kind: 'temporary', ...identity, jobs: budget.jobs, elapsedMs: Math.ceil(end - start) };
    return result(0, 'submitted', { submission });
  } catch (e) {
    if (expired()) return cancelled();
    throw e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

// A sender may invent any outcome. Export every proposed expression in author
// order, never a winner, a checker verdict, an edit or a destination path.
export function extractProposals(root: string, data: unknown, input: unknown) {
  const { task, inputDigest } = readTask(data);
  const parsed = submissionFile.safeParse(input);
  if (!parsed.success) throw Error('Invalid task submission');
  const s = parsed.data.submission;
  if (s.inputDigest !== inputDigest || s.taskId !== task.id || s.agent !== task.agent ||
      !current(root, task)) return stale();
  const { attempts, provenance } = s;
  const terms = proposals(attempts.map(({ id, term }) => ({ id, term })));
  if (attempts.length > task.budget.attempts || (provenance.kind === 'temporary' &&
      (provenance.jobs !== task.budget.jobs || provenance.elapsedMs > task.budget.timeoutMs)) ||
      attempts.some((row, i) => row.term !== terms[i].term || row.termDigest !== sha256(row.term) ||
        (row.outcome === 'unchecked') !== (provenance.kind === 'proposed')))
    throw Error('Inconsistent submission or exceeded task budget');
  if (Buffer.byteLength(JSON.stringify(terms)) + 1 > 256 * 1024) throw Error('Proposals exceed the review file limit');
  return result(0, 'proposals', { proposals: terms });
}
