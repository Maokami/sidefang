import fs from 'node:fs';
import path from 'node:path';
import { URI } from 'vscode-uri';
import { crateIndex } from './analysis';
import { ProofGoals } from './goals';
import type { Graph } from './navigation';
import { answerFields, proofField } from './proofRefs';
import { crateInputs, sha256, toolchainDigest } from './proofIdentity';
import { savedTerm } from './savedTerm';
import { result } from './savedQueries';
import { anttBoundary } from './language';

type Owner = Graph['functions'][number];

function capture(root: string, workspace?: string) {
  const graph = crateIndex().graph(root, undefined, true);
  return { root, graph, ...crateInputs(root, workspace, graph.files) };
}

type Snapshot = ReturnType<typeof capture>;
function relative(root: string, uri: string) {
  return path.relative(root, URI.parse(uri).fsPath);
}

// Only accept a single, named precondition whose name is the entire source diff.
function clauses(owner: Owner) {
  const { fn, file } = owner;
  return [...file.text.slice(fn.at, fn.body).matchAll(/\brequires\s+([A-Za-z_]\w*)\s*\{/g)]
    .map(match => ({ name: match[1], at: fn.at + match.index + match[0].lastIndexOf(match[1]) }));
}

function rename(base: Snapshot, head: Snapshot) {
  if (base.crate !== head.crate || base.files.size !== head.files.size) return;
  const changed = [...base.files].filter(([file, digest]) => head.files.get(file) !== digest);
  if (changed.length !== 1 || !changed[0][0].startsWith('app/src/')) return;
  const source = changed[0][0].slice(4);
  const matches = [];
  for (const owner of head.graph.functions) {
    if (relative(head.root, owner.file.doc.uri) !== source) continue;
    const previous = base.graph.functions.filter(f => f.path === owner.path);
    if (previous.length !== 1 || head.graph.functions.filter(f => f.path === owner.path).length !== 1) continue;
    const earlier = previous[0];
    const old = earlier.file.doc.getText(), text = owner.file.doc.getText();
    const a = clauses(earlier), b = clauses(owner);
    if (a.length !== b.length || [a, b].some(rows => new Set(rows.map(x => x.name)).size !== rows.length))
      continue;
    for (const [i, { name, at }] of a.entries()) {
      const next = b[i].name;
      if (at === b[i].at && name !== next &&
          old.slice(0, at) + next + old.slice(at + name.length) === text)
        matches.push({ owner, source, name, next });
    }
  }
  return matches.length === 1 ? matches[0] : undefined;
}

function suggest(head: Snapshot, { owner, name, next }: NonNullable<ReturnType<typeof rename>>) {
  // Standalone equations can extend through an unrelated declaration.
  const fields = owner.answers.filter(answer => answer.kind === 2).flatMap(answer => answerFields(answer));
  if (new Set(fields.map(f => f.name)).size !== fields.length) return;
  const replacements = [];
  for (const field of fields) {
    const { file, binder, expression, end } = field;
    if (!binder || !/^[A-Za-z_]\w*$/.test(binder)) continue;
    const text = file.text.slice(expression, end);
    const use = binder + '.requires.' + name;
    if (!text.includes(use)) continue;
    // A nested binder or hidden token can change the meaning of a projection.
    if (/λ|\b(?:let|elim|where)\b|[«»"]/.test(text) ||
        text !== file.doc.getText().slice(expression, end)) return;
    for (let at = text.indexOf(use); at >= 0; at = text.indexOf(use, at + use.length)) {
      if (!anttBoundary(text[at - 1]) || text[at - 1] === '.' || !anttBoundary(text[at + use.length])) continue;
      const offset = expression + at + use.length - name.length;
      replacements.push({ file, offset, field: field.name });
    }
  }
  // The compiler also names caller obligations after the precondition.
  // Limit these edits to unqualified calls to one local free function.
  const callee = owner.fn.name;
  if (owner.path === callee && /^[A-Za-z_]\w*$/.test(callee) &&
      head.graph.functions.filter(f => f.fn.name === callee).length === 1) {
    const target = callee + '-requires-clause-' + name;
    const call = new RegExp('(?<![\\w.:])' + callee + '\\s*\\(', 'g');
    for (const caller of head.graph.functions) {
      const { fn, file } = caller;
      const sites = [...file.text.slice(fn.body, fn.until).matchAll(call)].filter(m =>
        !file.inProof(fn.body + m.index) && !file.inNestedBody(fn.body + m.index));
      if (sites.length !== 1) continue;
      const matches = caller.answers.filter(a => a.kind === 2)
        .flatMap(a => answerFields(a)).filter(field => field.name === target);
      if (matches.length > 1) return;
      if (matches.length) {
        const { file, start } = matches[0];
        replacements.push({ file, offset: start + target.length - name.length, field: target });
      }
    }
  }
  if (!replacements.length || replacements.length > 64) return;
  const input = replacements[0].file;
  const proof = relative(head.root, input.doc.uri);
  if (!proof.startsWith('proofs/') || replacements.some(r => r.file !== input)) return;
  let overlay = input.doc.getText();
  const edits = [];
  for (const { offset, field } of replacements.sort((a, b) => b.offset - a.offset)) {
    if (!overlay.startsWith(name, offset)) return;
    edits.push({ field, range: input.range(offset, name.length), original: name, newText: next });
    overlay = overlay.slice(0, offset) + next + overlay.slice(offset + name.length);
  }
  return { proof, edits, overlay, originalDigest: sha256(input.doc.getText()) };
}

// An inferred sibling is a reading aid. Only the explicit preview path can test a term.
function postcondition(owner: Owner) {
  const { file, fn } = owner;
  if (owner.path !== fn.name || file.diagnostics.length) return;
  const header = file.text.slice(fn.at, fn.body);
  const signature = /\bfn\s+\w+\s*\(\s*(\w+)\s*:\s*(\w+)\s*\)\s*->\s*(\w+)(?=\s+(?:requires|ensures)\b)/.exec(header);
  const clauses = [...header.matchAll(/\bensures\s*\{/g)].filter(m => !file.inProof(fn.at + m.index));
  if (!signature || clauses.length !== 1) return;
  const start = fn.at + clauses[0].index;
  const end = file.pairs.get(start + clauses[0][0].length - 1);
  if (!end || end > fn.body || end - start > 512) return;
  const text = file.text.slice(start, end + 1);
  if (file.doc.getText().slice(start, end + 1) !== text) return;
  const shape = text.replace(/\b\w+\b/g, s => s === signature[1] ? '$input' : /^\d+$/.test(s) ? '$n' : s)
    .replace(/\s+/g, ' ');
  return { start, text, key: [signature[2], signature[3], shape].join(' ') };
}

function guidance(a: Snapshot, b: Snapshot) {
  if (a.crate !== b.crate || a.files.size !== b.files.size || Math.max(a.graph.functions.length, b.graph.functions.length) > 1024) return;
  const changed = [...a.files.keys()].filter(f => a.files.get(f) !== b.files.get(f));
  if (changed.length !== 1 || !changed[0].startsWith('app/src/')) return;
  const source = changed[0].slice(4);
  const owners = b.graph.functions.filter(o => relative(b.root, o.file.doc.uri) === source);
  const counts = new Map<string, number>();
  for (const { path } of b.graph.functions) counts.set(path, (counts.get(path) ?? 0) + 1);
  for (const owner of owners) {
    const after = postcondition(owner);
    const old = a.graph.functions.filter(o => o.path === owner.path);
    if (!after || counts.get(owner.path) !== 1 || old.length !== 1 || relative(a.root, old[0].file.doc.uri) !== source) continue;
    const before = postcondition(old[0]);
    if (!before || before.start !== after.start || before.text === after.text) continue;
    const original = old[0].file.doc.getText();
    if (original.slice(0, before.start) + after.text + original.slice(before.start + before.text.length)
        !== owner.file.doc.getText()) return;
    const target = proofField(owner, 'returns');
    if (!target?.binder || target.outer.length || target.bound !== target.binder) return;
    const file = relative(b.root, target.file.doc.uri);
    if (!file.startsWith('proofs/') || target.file.diagnostics.length) return;
    const examples = [];
    for (const sibling of owners) {
      if (sibling === owner || counts.get(sibling.path) !== 1 || postcondition(sibling)?.key !== after.key) continue;
      const field = proofField(sibling, 'returns');
      if (!field || field.file !== target.file || field.outer.length || field.bound !== target.binder) continue;
      const term = field.file.doc.getText().slice(field.expression, field.end).trim();
      if (!term || term.length > 512 || /[?\r\n;]/.test(term)) continue;
      try { savedTerm(term); } catch { continue; }
      examples.push({ owner: sibling.path, file, line: field.loc.range.start.line + 1, term });
      if (examples.length === 3) break;
    }
    if (examples.length) return { evidence: 'source', base: a.revision, head: b.revision,
      owner: owner.path, field: 'returns', source, before: before.text, after: after.text, examples };
  }
}

export async function repairContract(baseDir: string, headDir: string) {
  const base = fs.realpathSync(baseDir), head = fs.realpathSync(headDir);
  if (base === head || base.startsWith(head + path.sep) || head.startsWith(base + path.sep))
    throw Error('Expected two separate crate directories');
  const previous = () => capture(base, process.env.SIDEFANG_BASE_WORKSPACE ?? process.env.PROOFLINE_WORKSPACE);
  const current = () => capture(head, process.env.PROOFLINE_WORKSPACE);
  const a = previous(), b = current();
  const change = rename(a, b);
  const proposal = change && suggest(b, change);
  if (!change || !proposal) {
    const hints = guidance(a, b);
    if (hints && (previous().revision !== a.revision || current().revision !== b.revision))
      return result(2, 'stale', { proofState: 'invalidated' });
    return result(2, 'unresolved', hints
      ? { guidance: hints, message: 'Similar return proofs in source. Check any proposed term against the new contract.' }
      : { message: 'Expected one renamed requires label with unambiguous uses in one unchanged answer module' });
  }
  const compiler = () => toolchainDigest(process.env.PROOFLINE_TOOLCHAIN ?? '');
  const toolchain = compiler();
  const fresh = () => {
    try { return toolchain === compiler() && a.revision === previous().revision && b.revision === current().revision; }
    catch { return false; }
  };
  const revoked = () => result(2, 'stale', { proofState: 'invalidated' });
  if (!fresh()) return revoked();
  const checker = new ProofGoals();
  try {
    const { proof, overlay, edits, originalDigest } = proposal;
    const checked = await checker.verify(head, b.graph.files, proof, { file: proof, text: overlay });
    if (!fresh()) return revoked();
    if (!checked.passed || checked.detached !== false)
      return result(2, 'unresolved', { message: checked.status });
    return result(0, 'repair', { proofState: 'preview', scope: 'temporary', source: change.source,
      owner: change.owner.path, base: a.revision, head: b.revision, toolchain, file: proof, originalDigest,
      edits, proposedDigest: sha256(overlay) });
  } finally { checker.stop(); }
}
