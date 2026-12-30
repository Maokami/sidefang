import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { URI } from 'vscode-uri';
import { crateIndex } from './analysis';
import { dashboard } from './dashboard';
import type { Source } from './language';
import { index } from './navigation';
import { answerFields } from './proofRefs';
import { crateInputs, sha256, toolchainDigest } from './proofIdentity';
import { SavedQueries, type SavedReply } from './savedQueries';

function relative(root: string, src: Source) {
  return path.relative(root, URI.parse(src.doc.uri).fsPath);
}

function gitHead(root: string) {
  const git = spawnSync('git', ['-C', root, 'rev-parse', '--verify', 'HEAD'], {
    encoding: 'utf8', timeout: 2000, env: { PATH: process.env.PATH },
  });
  const head = git.stdout?.trim();
  return head && /^[\da-f]{40,64}$/.test(head) ? head : null;
}

function snapshot(dir: string, workspace?: string) {
  const root = fs.realpathSync(dir);
  const sources = [...crateIndex().files(root, undefined, true)];
  let inputs;
  try {
    inputs = crateInputs(root, workspace, sources);
  } catch {
    // The source diff remains useful when the BUILD graph cannot be resolved.
  }
  const files = inputs?.files ?? new Map(sources.map(file =>
    ['app/' + relative(root, file), sha256(file.doc.getText())]));
  const identity = { root, gitHead: gitHead(root), revision: inputs?.revision ?? null,
    environment: inputs?.environment ?? null, crate: inputs?.crate ?? null };
  return { sources, files, identity, stamp: JSON.stringify([identity, [...files].sort()]) };
}

type Snapshot = ReturnType<typeof snapshot>;

function installation() {
  const dir = process.env.PROOFLINE_TOOLCHAIN;
  try { return dir ? toolchainDigest(dir) : null; }
  catch { return null; }
}

function contracts(file: Source) {
  const rows = [];
  const raw = file.doc.getText();
  const clauses = /\b(requires|ensures|canceled|always|spec|total_if|panics_only_if)\b\s*(?:[\w-]+\s*)?\{|#!?\[\s*(total|never_panics|partial|unconfined)\s*\]/g;
  for (const m of file.text.matchAll(clauses)) {
    if (file.inProof(m.index)) continue;
    const open = m.index + m[0].length - 1;
    const end = m[2] ? open : file.pairs.get(open);
    if (end === undefined || (!m[2] && !file.inProof(open + 1))) continue;
    const text = raw.slice(m.index, end + 1);
    rows.push({ clause: m[1] || m[2], range: file.range(m.index, text.length),
      sha256: sha256(text), text: text.slice(0, 512), clipped: text.length > 512 });
  }
  return rows;
}

type Field = ReturnType<typeof answerFields>[number];
function surroundingText(file: Source, fields: Field[]) {
  const text = file.doc.getText();
  const parts = [];
  let at = 0;
  for (const field of fields) {
    if (field.offset < at || field.offset >= field.end) return;
    parts.push(text.slice(at, field.offset));
    at = field.end;
  }
  parts.push(text.slice(at));
  return sha256(JSON.stringify(parts));
}

function inspect(side: Snapshot, label: string, unknowns: Set<string>) {
  const graph = index(side.sources);
  const view = dashboard(side.identity.root, graph);
  const issues = (name: string) => unknowns.add(label + ':' + name);
  if (!side.identity.revision) issues('unresolved-inputs');
  if (view.truncated) issues('truncated-inventory');
  if (view.counts.unlinked || view.counts.unread) issues('unresolved-answer-declarations');
  if (new Set(graph.functions.map(fn => fn.path)).size !== graph.functions.length) issues('ambiguous-owner');
  if (side.sources.some(file => file.diagnostics.length)) issues('syntax-diagnostics');
  const answers = new Map<string, { file: string; line: number; sha256: string }[]>();
  const clauses = new Map<string, ReturnType<typeof contracts>>();
  const surroundings = new Map<string, string | undefined>();
  const bodies = new Map<Source, Field[]>();
  let total = 0;
  for (const item of graph.items) {
    if (!item.owner || !/-(needs|goal)$/.test(item.query)) continue;
    const file = relative(side.identity.root, item.file);
    for (const field of answerFields(item)) {
      if (++total > 500) {
        issues('truncated-fields');
        continue;
      }
      const key = item.owner.path + '/' + field.name;
      const found = answers.get(key) ?? [];
      found.push({ file, line: field.loc.range.start.line + 1,
        sha256: sha256(item.file.doc.getText().slice(field.offset, field.end)) });
      answers.set(key, found);
      // Standalone equations can extend into subsequent unindexed syntax.
      // Only use delimited record fields to localize surrounding changes.
      if (item.kind === 2) {
        if (!bodies.has(item.file)) bodies.set(item.file, []);
        bodies.get(item.file)!.push(field);
      }
    }
  }
  if (!total) issues('no-readable-answer-fields');
  let remaining = 500;
  for (const src of side.sources) {
    const file = 'app/' + relative(side.identity.root, src);
    if (src.rt) {
      const found = contracts(src);
      if (found.length > remaining) issues('truncated-contracts');
      clauses.set(file, found.slice(0, remaining));
      remaining = Math.max(0, remaining - found.length);
    }
    if (bodies.has(src)) surroundings.set(file, surroundingText(src, bodies.get(src)!));
  }
  const details = { ...side.identity, inventory: view, fields: total };
  return { answers, clauses, surroundings, details };
}

function category(name: string) {
  if (name.startsWith('deps/')) return 'dependency';
  if (name.startsWith('app/src/')) return 'implementation';
  if (name.startsWith('app/specs/')) return 'specification';
  if (name.startsWith('app/lemmas/')) return 'lemma';
  if (/^app\/proofs\/Invariants(?:\.antt$|\/)/.test(name)) return 'invariant';
  if (/^app\/proofs\/Impls(?:\.antt$|\/)/.test(name)) return 'impl';
  if (name.startsWith('app/proofs/')) return 'proof';
  return 'build';
}

function compare(base: Snapshot, head: Snapshot, toolchain: string | null) {
  const unknowns = new Set<string>();
  const left = inspect(base, 'base', unknowns), right = inspect(head, 'head', unknowns);
  if (base.identity.environment !== head.identity.environment) unknowns.add('different-build-or-dependencies');
  if (!toolchain) unknowns.add('unavailable-toolchain');
  const files = [], contracts = [];
  for (const file of [...new Set([...base.files.keys(), ...head.files.keys()])].sort()) {
    // An unavailable dependency inventory cannot establish deleted files.
    if ((!base.identity.revision || !head.identity.revision) &&
        (category(file) === 'dependency' || category(file) === 'build')) continue;
    const a = base.files.get(file), b = head.files.get(file);
    if (a === b) continue;
    const outside = left.surroundings.get(file);
    files.push({ file, kind: category(file), base: a ?? null, head: b ?? null,
      outsideRecordBodies: outside !== undefined && outside === right.surroundings.get(file) ? 'same' : 'changed-or-unknown' });
    const before = left.clauses.get(file) ?? [], after = right.clauses.get(file) ?? [];
    if (JSON.stringify(before.map(c => c.sha256)) !== JSON.stringify(after.map(c => c.sha256)))
      contracts.push({ file, base: before, head: after });
  }
  const answers = [];
  for (const key of [...new Set([...left.answers.keys(), ...right.answers.keys()])].sort()) {
    const a = left.answers.get(key) ?? [], b = right.answers.get(key) ?? [];
    const change = a.length > 1 || b.length > 1 ? 'duplicate'
      : !a.length ? 'head-only' : !b.length ? 'base-only'
      : a[0].file !== b[0].file ? 'moved'
      : a[0].sha256 === b[0].sha256 ? 'text-identical' : 'text-changed';
    if (!change.startsWith('text-')) unknowns.add('uncertain-answer-correspondence');
    answers.push({ key, change, base: a, head: b });
  }
  return {
    status: 'review' as const, scope: 'saved-source' as const,
    comparison: unknowns.size ? 'unknown' as const : 'observed' as const,
    base: left.details, head: right.details, toolchain, files, contracts, answers,
    coverage: { matching: 'owner-and-field-name', contracts: 'source-text',
      generatedObligations: 'unknown', assumptions: 'not-compared' },
    unknowns: [...unknowns],
  };
}

// Match unchanged clauses in source order, including repeats. Each inventory has at most 500 rows.
export function changedClauses({ file, base, head }: ReturnType<typeof compare>['contracts'][number]) {
  const common = Array.from({ length: base.length + 1 }, () => new Uint16Array(head.length + 1));
  for (let i = base.length - 1; i >= 0; i--) {
    for (let j = head.length - 1; j >= 0; j--) {
      common[i][j] = base[i].sha256 === head[j].sha256
        ? 1 + common[i + 1][j + 1] : Math.max(common[i + 1][j], common[i][j + 1]);
    }
  }
  const lines = [];
  let i = 0, j = 0;
  while (i < base.length || j < head.length) {
    if (base[i]?.sha256 === head[j]?.sha256) {
      i++; j++;
      continue;
    }
    const remove = j === head.length || (i < base.length && common[i + 1][j] >= common[i][j + 1]);
    const row = remove ? base[i++] : head[j++];
    lines.push({ sign: remove ? '-' : '+', file, line: row.range.start.line + 1,
      text: row.text, clipped: row.clipped });
  }
  return lines;
}

function stale() {
  return { status: 'stale' as const, proofState: 'invalidated' as const,
    comparison: 'unknown' as const, unknowns: ['inputs-changed'] };
}

export async function reviewProofs(base: string, head: string, verify = false) {
  let first: Snapshot, second: Snapshot;
  const captureBase = () => snapshot(base, process.env.SIDEFANG_BASE_WORKSPACE ?? process.env.PROOFLINE_WORKSPACE);
  const captureHead = () => snapshot(head, process.env.PROOFLINE_WORKSPACE);
  try {
    first = captureBase();
    second = captureHead();
  } catch {
    return { status: 'review' as const, scope: 'saved-source' as const,
      comparison: 'unknown' as const, unknowns: ['unreadable-or-unsupported-source'] };
  }
  const a = first.identity.root, b = second.identity.root;
  if (a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep))
    throw Error('Expected two separate saved crate directories');
  const toolchain = installation();
  const report = compare(first, second, toolchain);
  function current() {
    try {
      return toolchain === installation() && first.stamp === captureBase().stamp && second.stamp === captureHead().stamp;
    } catch { return false; }
  }
  let verification: SavedReply['body'] | undefined;
  if (verify && second.identity.revision && toolchain) {
    if (!current()) return stale();
    const queries = new SavedQueries(b);
    try {
      const reply = await queries.check({ command: 'verify' });
      if (reply.body.status === 'stale') return stale();
      verification = reply.body;
    } catch {
      verification = { schema: 'sidefang.cli.v1', status: 'unavailable' };
    } finally { queries.dispose(); }
  } else if (verify) {
    verification = { schema: 'sidefang.cli.v1', status: 'unavailable' };
  }
  if (!current()) return stale();
  return { ...report, ...(verification ? { verification } : {}) };
}
