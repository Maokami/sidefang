import type { Position, Range } from 'vscode-languageserver/node';
import type { Graph } from './navigation';
import { byteOffset } from './compiler';
import { cursorSite } from './engine/host';

export type Owner = Graph['functions'][number];
export type Step = { kind: 'compute' | 'call' | 'loop'; label: string; range: Range };
export type Operation = Step & { goals: string[] };

const suffixes = {
  compute: [''],
  call: ['-requires', '-smaller', '-allowed', '-ends'],
  loop: ['-init', '-preserved', '-smaller', '-measure'],
};

export function stepsFor(rows: string[], file: string, owner: Owner): Step[] {
  const doc = owner.file.doc;
  const source = doc.getText().replaceAll('\r\n', '\n');
  const bytes = Buffer.from(source);
  const offset = (at: number) => byteOffset(owner.file, at);
  const fn = offset(doc.offsetAt(owner.fn.selectionRange.start));
  const lower = offset(owner.fn.body);
  const upper = offset(owner.fn.until + 1);
  const steps: { kind: Step['kind']; label: string; start: number; end: number }[] = [];
  const endpoints = new Set<number>();
  for (const row of rows) {
    if (!row.startsWith('step\t')) continue;
    const [, module, header, raw, size, kind, label] = row.split('\t');
    if (module !== file || header !== String(fn) || !label ||
        (kind !== 'compute' && kind !== 'call' && kind !== 'loop')) continue;
    const start = Number(raw);
    const end = start + Number(size);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        start < lower || end > upper || start >= end ||
        (bytes[start] & 192) === 128 || (bytes[end] & 192) === 128) continue;
    endpoints.add(start).add(end);
    steps.push({ kind, label, start, end });
  }

  // Driver spans can overlap and arrive out of order. Decode each byte once,
  // splitting only at checked UTF-8 boundaries, then restore driver order.
  const positions = new Map<number, Position>();
  let previous = 0, line = 0, character = 0;
  for (const offset of [...endpoints].sort((a, b) => a - b)) {
    const text = bytes.toString('utf8', previous, offset);
    const lines = text.split('\n');
    line += lines.length - 1;
    character = lines.length === 1 ? character + text.length : lines[lines.length - 1].length;
    positions.set(offset, { line, character });
    previous = offset;
  }
  return steps.map(({ kind, label, start, end }) => ({
    kind, label, range: { start: positions.get(start)!, end: positions.get(end)! },
  }));
}

// Keep unmatched steps in cursor selection so an inner call without a goal
// cannot inherit the proof obligations of the expression around it.
export function operations(steps: Step[], goals: { line: number; name: string }[]): Operation[] {
  const span = ({ range: { start, end } }: Step) =>
    [start.line, start.character, end.line, end.character].join(':');
  const spans = new Map<string, number>();
  const byName = new Map<string, Step[]>();
  for (const step of steps) {
    spans.set(span(step), (spans.get(span(step)) ?? 0) + 1);
    for (const suffix of suffixes[step.kind]) {
      const key = step.label + suffix;
      const bucket = byName.get(key) ?? [];
      bucket.push(step);
      byName.set(key, bucket);
    }
  }
  const result = new Map<Step, Operation>();
  const unique = new Set<string>();
  const duplicates = new Set<string>();
  for (const { name } of goals) {
    if (unique.has(name)) duplicates.add(name);
    unique.add(name);
  }
  for (const { line, name } of goals) {
    const hits = byName.get(name);
    if (!line || duplicates.has(name) || hits?.length !== 1) continue;
    const step = hits[0];
    // Expansion labels point at the invocation, not the generated operation.
    // Two steps at one span differ from several obligations on one call.
    if (step.label.includes('!') || spans.get(span(step)) !== 1 ||
        step.range.start.line !== line - 1) continue;
    const operation = result.get(step) ?? { ...step, goals: [] as string[] };
    operation.goals.push(name);
    result.set(step, operation);
  }
  return [...result.values()];
}

function before(a: Position, b: Position) {
  return a.line < b.line || (a.line === b.line && a.character < b.character);
}

export function containsCursor({ range, kind }: Step, cursor: Position) {
  return (kind !== 'loop' || cursor.line === range.start.line) &&
    !before(cursor, range.start) && before(cursor, range.end);
}

// A winner must attain both bounds of the intersection. Crossing or tied
// spans do not imply an ordering, even if one range is shorter.
function narrowest<T extends Step>(hits: Map<number, T>) {
  let start: Position | undefined, end: Position | undefined;
  for (const { range } of hits.values()) {
    if (!start || before(start, range.start)) start = range.start;
    if (!end || before(range.end, end)) end = range.end;
  }
  if (!start || !end) return;
  let winner: T | undefined;
  for (const step of hits.values()) {
    if (before(step.range.start, start) || before(end, step.range.end)) continue;
    if (winner || step.label.includes('!')) return;
    winner = step;
  }
  return winner;
}

export function operationAtCursor<T extends Step>(ops: T[], cursor: Position) {
  const hits = ops.filter(step => containsCursor(step, cursor));
  if (!hits.length) return;
  // Each LSP component is an unsigned 31-bit integer. Preserve lexicographic
  // order without converting a packed coordinate through a JS number.
  const key = (p: Position) => (BigInt(p.line) << 32n) + BigInt(p.character);
  const winner = cursorSite(key(cursor), hits.map(({ range, label }) => ({
    start: key(range.start), end: key(range.end), macro: label.includes('!'),
  })));
  return winner === undefined ? undefined : hits[winner];
}

// The active steps change only at endpoints. Loops participate on their
// first line but compete using the full span. Keep unmatched steps as blockers.
export function stepIndex(steps: Step[]) {
  const events = steps.flatMap(({ range, kind }, id) => {
    if (!before(range.start, range.end)) return [];
    const end = kind === 'loop' && range.end.line > range.start.line
      ? { line: range.start.line + 1, character: 0 } : range.end;
    return [{ at: range.start, id, open: true }, { at: end, id, open: false }];
  });
  events.sort((a, b) => a.at.line - b.at.line || a.at.character - b.at.character);
  const active = new Map<number, Step>();
  const spans: { at: Position; winner?: Step }[] = [];
  for (const [i, event] of events.entries()) {
    if (event.open) active.set(event.id, steps[event.id]);
    else active.delete(event.id);
    if (i + 1 < events.length && !before(event.at, events[i + 1].at)) continue;
    const winner = narrowest(active);
    spans.push({ at: event.at, winner });
  }
  return (cursor: Position) => {
    let lo = 0, hi = spans.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (before(cursor, spans[mid].at)) hi = mid;
      else lo = mid + 1;
    }
    return spans[lo - 1]?.winner;
  };
}

// A chained call can start at exactly the same byte as its receiver. Jump to
// an operator or callee whose cursor selection round-trips to this very step.
export function stepAnchor(owner: Owner, step: Step, lookup: ReturnType<typeof stepIndex>) {
  const { doc } = owner.file;
  const start = doc.offsetAt(step.range.start);
  const text = owner.file.text.slice(start, doc.offsetAt(step.range.end));
  const marker = step.kind === 'call' ? /\b[A-Za-z_]\w*(?=\s*\()/g
    : step.kind === 'loop' ? /\b(?:while|loop|for)\b/g
    : /[+*%\-/]=?|<<|>>/g;
  for (const match of text.matchAll(marker)) {
    if (owner.file.inProof(start + match.index) || owner.file.inNestedBody(start + match.index)) continue;
    const pos = doc.positionAt(start + match.index);
    if (lookup(pos)?.range === step.range) return pos;
  }
  if (!owner.file.inNestedBody(start) && !owner.file.inProof(start) &&
      lookup(step.range.start)?.range === step.range) return step.range.start;
}
