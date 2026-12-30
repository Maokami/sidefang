import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { crateDigest, sha256, toolchainDigest } from './proofIdentity';
import { SavedQueries, result, type SavedReply } from './savedQueries';
import { savedTerm } from './savedTerm';
import { driverIdentity } from './installation';
import { toolchainIdentity } from './trialSession';

const list = z.array(z.strictObject({
  id: z.string().regex(/^[a-zA-Z0-9_.-]{1,64}$/), term: z.string(),
})).min(1).max(8);

export function proposals(input: unknown) {
  const parsed = list.safeParse(input);
  if (!parsed.success || new Set(parsed.data.map(x => x.id)).size !== parsed.data.length)
    throw Error('Expected 1–8 candidates with distinct ASCII ids and terms');
  return parsed.data.map(({ id, term }) => ({ id, term: savedTerm(term) }));
}

type Limits = { signal: AbortSignal; deadline: number; crate: string; toolchain: string };

export async function candidateBatch(root: string, file: string, data: unknown, jobs: number, limits?: Limits) {
  const signal = limits?.signal;
  signal?.throwIfAborted();
  const entries = proposals(data);
  if (jobs !== 1 && jobs !== 2) throw Error('Use one or two candidate workers');
  const identity = () => ({
    crate: crateDigest(root), toolchain: toolchainDigest(process.env.PROOFLINE_TOOLCHAIN ?? ''),
    installation: sha256(JSON.stringify([toolchainIdentity(process.env.PROOFLINE_TOOLCHAIN ?? ''), driverIdentity()])),
  });
  const { installation, ...before } = identity();
  if (limits && (limits.crate !== before.crate || limits.toolchain !== before.toolchain)) return;
  const unchanged = () => isDeepStrictEqual(identity(), { installation, ...before });
  const results: { id: string; termDigest: string; result: SavedReply['body'] }[] = [];
  let next = 0, stale = false;
  const stop = new AbortController();
  async function lane() {
    const queries = new SavedQueries(root, { retainWorker: false });
    try {
      while (!stale && !stop.signal.aborted && next < entries.length) {
        const i = next++;
        const { id, term } = entries[i];
        if (!unchanged()) { stale = true; break; }
        if (limits && performance.now() >= limits.deadline) throw Error('Candidate deadline exceeded');
        const reply = await queries.check({ command: 'try', file, term }, undefined, stop.signal);
        if (reply.body.status === 'stale' || !unchanged()) {
          stale = true;
          break;
        }
        results[i] = { id, termDigest: sha256(term), result: reply.body };
      }
    } catch (e) {
      if (!stop.signal.aborted) { stop.abort(); throw e; }
    } finally {
      if (stale) stop.abort();
      queries.dispose();
    }
  }
  const cancel = () => stop.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const lanes = Array.from({ length: Math.min(jobs, entries.length) }, lane);
    const error = (await Promise.allSettled(lanes)).find(r => r.status === 'rejected');
    signal?.throwIfAborted();
    if (error) throw error.reason;
    if (!stale && unchanged()) return { inputs: before, results };
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

export async function compareCandidates(root: string, file: string, data: unknown, jobs = 1) {
  const batch = await candidateBatch(root, file, data, jobs);
  if (!batch) return result(2, 'stale', { proofState: 'invalidated' });
  const { results } = batch;
  const passed = results.filter(r => r.result.status === 'passed' && r.result.scope === 'temporary').map(r => r.id);
  const code = passed.length ? 0 : results.every(r => r.result.status === 'rejected') ? 1 : 2;
  return result(code, 'candidates', { scope: 'temporary', file, ...batch, passed });
}
