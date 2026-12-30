import path from 'node:path';
import { URI } from 'vscode-uri';
import type { Range } from 'vscode-languageserver/node';
import type { Source } from './language';
import { focus, type Graph } from './navigation';
import { fieldAt } from './proofRefs';
import { projectedSources, sha256 } from './proofIdentity';
import { checkerIdentity, readReceipt, receiptInputs, receiptSchema, type Receipt } from './receipt';
import { reviewProofs } from './proofReview';
import { SavedQueries } from './savedQueries';
import { reviewMatches } from './engine/host';

export const reviewVersion = 'sidefang.review.v1';

export function reviewTarget(root: string, graph: Graph, file: Source, range: Range,
    revision: number, message: string, id: string, term: string, replacement: string) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_.-]{1,64}$/.test(id)) throw Error('Invalid review proposal ID');
  const at = file.doc.offsetAt(range.start);
  const owner = focus(graph, file, at);
  const field = owner && fieldAt(owner, file, at);
  const relative = (src: Source) => path.relative(root, URI.parse(src.doc.uri).fsPath);
  const binding = message.split('\n').slice(1).filter(Boolean);
  const scope = {
    revision, owner: owner?.path, field: field?.name, file: relative(file), range,
    hole: file.doc.getText(range), source: owner && relative(owner.file),
    definition: owner && owner.file.doc.positionAt(owner.fn.at),
  };
  let expected: Receipt | undefined;
  const dir = process.env.PROOFLINE_TOOLCHAIN;
  if (dir && owner && field) {
    try {
      expected = { schema: 'sidefang.receipt.v1', scope: 'crate', dependencies: 'contracts',
        ...projectedSources(root, graph.files, file, replacement), ...checkerIdentity(dir) };
    } catch {
      // A detached preview cannot predict a saved verification.
    }
  }
  return { schema: reviewVersion, scope, binding, selected: { id, term: sha256(term) }, expected };
}

function matches(current: Receipt, expected: Receipt) {
  return reviewMatches(current.sources === expected.sources,
    current.crate === expected.crate && current.scope === expected.scope &&
      current.dependencies === expected.dependencies,
    current.toolchain === expected.toolchain && current.checker === expected.checker &&
      current.engine === expected.engine && current.sidefang === expected.sidefang);
}

const stale = { schema: reviewVersion, status: 'stale', verified: false } as const;

// The editor can constrain a new check. No imported record supplies its verdict.
export async function verifyReview(root: string, files: Source[], action: 'verify' | 'replay',
    expected: unknown, previous: unknown, current: () => boolean, signal: AbortSignal) {
  const target = receiptSchema.safeParse(expected);
  if (!target.success || signal.aborted || !current()) return stale;
  const saved = new SavedQueries(root, { retainWorker: false });
  try {
    const live = () => !signal.aborted && current() && matches(receiptInputs(root, files), target.data);
    if (!live()) return stale;
    const replay = action === 'replay' ? readReceipt(previous) : undefined;
    if (replay && !matches(replay, target.data)) return stale;
    const { body } = await saved.check({ command: 'verify', receipt: true, replay }, undefined, signal);
    if (!live() || body.status === 'stale') return stale;
    if (body.status !== 'verified') return { schema: reviewVersion, status: body.status,
      verified: false, message: String(body.message ?? '').slice(0, 512) };
    if (!matches(readReceipt(body), target.data) || body.replayed !== !!replay) return stale;
    return { schema: reviewVersion, status: 'verified', verified: true, result: body };
  } catch {
    return stale;
  } finally { saved.dispose(); }
}

export async function compareReview(base: string, root: string) {
  if (!path.isAbsolute(base) || base.length > 4096) throw Error('Select a separate base crate directory');
  const view = await reviewProofs(base, root);
  if (!('contracts' in view) || !view.contracts) return { schema: reviewVersion,
    status: view.status, comparison: 'unknown', unknowns: view.unknowns };
  const rows = [];
  let count = 0;
  for (const { file, base, head } of view.contracts) {
    for (const [sign, items] of [['-', base], ['+', head]] as const)
      for (const item of items) {
        if (++count <= 40) rows.push({ file, sign, line: item.range.start.line + 1, text: item.text, clipped: item.clipped });
      }
  }
  return { schema: reviewVersion, status: view.status, comparison: view.comparison,
    unknowns: view.unknowns, base: view.base.revision, head: view.head.revision,
    rows, truncated: count > rows.length, coverage: view.coverage };
}
