import path from 'node:path';
import { URI } from 'vscode-uri';
import type { Diagnostic, Range } from 'vscode-languageserver/node';
import { holeAt } from './analysis';
import { anttBoundary } from './language';
import type { Graph } from './navigation';
import { answerFields } from './proofRefs';
import { isHole } from './trialIssues';

type Row = { file: string; range: Range; name: string; kind: 'reported' | 'source' | 'unlinked' | 'unread' | 'answer' };

// An inventory of visible proof source, not a count of unsolved obligations.
// Keep reported holes and incomplete links ahead of navigable answer records.
export function dashboard(root: string, graph: Graph, reports?: Map<string, Diagnostic[]>) {
  const counts = { reported: 0, source: 0, unlinked: 0, unread: 0, answer: 0 };
  const buckets = new Map<keyof typeof counts, Row[]>();
  const limit = 500;
  function add(kind: Row['kind'], file: string, range: Range, name: string) {
    if (++counts[kind] > limit) return;
    if (!buckets.has(kind)) buckets.set(kind, []);
    buckets.get(kind)!.push({ file, range, name: name.slice(0, 120), kind });
  }
  const relative = (uri: string) => path.relative(root, URI.parse(uri).fsPath);
  for (const src of graph.files) {
    const file = relative(src.doc.uri);
    if (src.rt || !file.startsWith('proofs/')) continue;
    const raw = src.doc.getText();
    const issues = reports?.get(src.doc.uri) ?? [];
    for (let at = src.text.indexOf('?'); at !== -1; at = src.text.indexOf('?', at + 1)) {
      if (!anttBoundary(raw[at - 1])) continue;
      let end = at + 1;
      while (!anttBoundary(raw[end])) end++;
      if (!isHole(raw, at, end)) continue;
      const start = src.doc.positionAt(at);
      const report = issues.length ? holeAt(src, start, issues) : undefined;
      const kind = report && src.doc.offsetAt(report.start) === at && src.doc.offsetAt(report.end) === end
        ? 'reported' : 'source';
      add(kind, file, { start, end: src.doc.positionAt(end) }, raw.slice(at, end));
    }
  }
  const answers = graph.items.filter(item => /-(needs|goal)$/.test(item.query));
  const fields = answers.map(item => answerFields(item));
  const seen = new Map<Graph['functions'][number], Map<string, number>>();
  for (const [i, item] of answers.entries()) {
    if (!item.owner) continue;
    const names = seen.get(item.owner) ?? new Map<string, number>();
    for (const field of fields[i]) names.set(field.name, (names.get(field.name) ?? 0) + 1);
    seen.set(item.owner, names);
  }
  for (const [i, item] of answers.entries()) {
    const names = item.owner && seen.get(item.owner);
    const readable = fields[i].length && fields[i].every(f => names?.get(f.name) === 1);
    const kind = !item.owner ? 'unlinked' : readable ? 'answer' : 'unread';
    add(kind, relative(item.file.doc.uri), item.symbol.selectionRange, item.symbol.name);
  }
  const order = Object.keys(counts) as Row['kind'][];
  const rows = order.flatMap(kind => buckets.get(kind) ?? []).slice(0, limit);
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  return { counts, rows, truncated: total > rows.length };
}
