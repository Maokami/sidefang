import type { Location } from 'vscode-languageserver/node';
import type { Source } from './language';
import type { Graph } from './navigation';
import { localBinding, shadowed } from './proofContext';

type Owner = Graph['functions'][number];
type Reference = Location & { label: string; detail: string };

function parameters(body: string, offset: number, args = '') {
  const lambda = !args.trim() ? /^λ\s+([^.]+)\./u.exec(body) : undefined;
  const bound = (lambda?.[1] ?? args).trim();
  const binder = bound.split(/\s+/)[0] || undefined;
  return { binder, bound, expression: offset + (lambda?.[0].length ?? 0) };
}

// Only peel simple outer lets. A record in an initializer, application or
// projection is not itself the answer. Never search ahead for a likely record.
function answerRecord(file: Source, at: number, until: number) {
  const lets: string[] = [];
  const binding = /let\s+([\p{L}_][\p{L}\p{N}_'-]*)\s+=\s+/uy;
  const token = /[^\s(){}⦃⦄.,;]+|[(){}⦃⦄.,;]/gu;
  while (at < until) {
    binding.lastIndex = at;
    const m = binding.exec(file.text);
    if (!m) break;
    lets.push(m[1]);
    const value = binding.lastIndex;
    token.lastIndex = value;
    let previous: string | undefined;
    for (;;) {
      const part = token.exec(file.text);
      if (!part || part.index >= until) return;
      const end = file.pairs.get(part.index);
      if (end !== undefined) {
        token.lastIndex = end + 1;
        previous = file.text[end];
        continue;
      }
      if (part[0] === 'in' && /\s/.test(file.text[part.index - 1])) {
        if (!previous || previous === '.') return;
        at = token.lastIndex;
        while (at < until && /\s/.test(file.text[at])) at++;
        break;
      }
      if (/^(?:let|=|[(){}⦃⦄,;])$/.test(part[0])) return;
      previous = part[0];
    }
  }
  const head = /^record\s*\{/.exec(file.text.slice(at, until));
  if (!head) return;
  const start = at + head[0].length;
  const end = file.pairs.get(start - 1);
  if (end === undefined || end >= until) return;
  const tail = file.text.slice(end + 1, until).trimStart();
  if (tail.startsWith('.') || (lets.length && tail)) return;
  return { start, end, lets };
}

function* recordFields(file: Source, start: number, end: number) {
  let from = start;
  for (let i = start; i <= end; i++) {
    if (i !== end && file.text[i] !== ';') {
      i = file.pairs.get(i) ?? i;
      continue;
    }
    const field = file.text.slice(from, i);
    const head = /^\s*([\w!*-]+)\s*=\s*/.exec(field);
    if (head) {
      const name = head[1];
      const start = from + head[0].indexOf(name);
      const offset = from + head[0].length;
      const body = file.text.slice(offset, i);
      const loc = { uri: file.doc.uri, range: file.range(start, name.length) };
      yield { file, offset, body, name, loc, start, end: i };
    }
    from = i + 1;
  }
}

// Navigation can show fields from several pattern equations. Only answerFields
// below can identify a unique equation and bind its parameters for a proof.
export function recordSites(file: Source, at: number, until: number) {
  const sites = [];
  for (let i = at; i < until; i++) {
    if (file.text[i] !== '=' || !/\s/.test(file.text[i - 1])) {
      i = file.pairs.get(i) ?? i;
      continue;
    }
    let rhs = i + 1;
    while (rhs < until && /\s/.test(file.text[rhs])) rhs++;
    const record = answerRecord(file, rhs, until);
    if (!record) return [];
    for (const { body, name, loc } of recordFields(file, record.start, record.end)) {
      if (body.startsWith('λ')) sites.push({ name, loc });
    }
    i = record.end;
  }
  return sites;
}

export function answerFields(answer: Owner['answers'][number], given = false) {
  const { file, at, until, symbol, query, ownerKey } = answer;
  if (!ownerKey) return [];
  const named = !given && answer.kind === 10 && query === symbol.name + '-goal';
  const record = answer.kind === (given ? 3 : 2) && symbol.name === ownerKey;
  if (!named && !record) return [];
  // Count all clauses first. A simple clause next to a pattern clause is
  // ambiguous, even if only the former has binders we can read.
  const equation = /^([ \t]*)([\w!*-]+)(?=[ \t({⦃=]|$)(?:([^=\r\n]*)=[ \t\r\n]*)?/gm;
  const equations = [...file.text.slice(at, until).matchAll(equation)]
    .filter(m => m.index > 0 && m[2] === symbol.name);
  if (equations.length !== 1 || equations[0][3] === undefined) return [];
  const [eq] = equations;
  const rhs = at + eq.index + eq[0].length;
  const args = [];
  for (const arg of eq[3].trim().split(/\s+/).filter(Boolean)) {
    const name = !named && arg.startsWith('⦃') && arg.endsWith('⦄') ? arg.slice(1, -1) : arg;
    if (!/^[\p{L}\p{N}_'-]+$/u.test(name)) return [];
    args.push(name);
  }
  const outer = args.map(name => ({ name, kind: 'parameter' as const }));
  if (named) {
    const name = symbol.name.slice(ownerKey.length + 1);
    const start = at + eq.index + eq[1].length;
    const body = file.text.slice(rhs, until).trimEnd();
    return [
      {
        file,
        name,
        start,
        end: rhs + body.length,
        offset: rhs,
        body,
        ...parameters(body, rhs, args.join(' ')),
        outer,
        loc: { uri: file.doc.uri, range: file.range(start, symbol.name.length) },
      },
    ];
  }
  const result = answerRecord(file, rhs, until);
  if (!result) return [];
  const { start, end, lets } = result;
  const bindings = [...outer, ...lets.map(name => ({ name, kind: 'let' as const }))];
  const matches = [];
  for (const field of recordFields(file, start, end)) {
    const params = parameters(field.body, field.offset);
    matches.push({
      ...field,
      ...params,
      outer: bindings,
      bound: [...args, ...lets, params.bound].join(' ').trim(),
    });
  }
  return matches;
}

export function proofField(owner: Owner, name: string) {
  const matches = owner.answers.flatMap(answer => answerFields(answer)).filter((field) => field.name === name);
  if (matches.length === 1) return matches[0];
}

export function fieldAt(owner: Owner, file: Owner['file'], cursor: number) {
  const fieldsHere = owner.answers.flatMap(answer => answerFields(answer));
  const found = fieldsHere.filter((f) => f.file === file && f.start <= cursor && cursor <= f.end);
  if (found.length === 1 && fieldsHere.filter((f) => f.name === found[0].name).length === 1)
    return found[0];
}

// Report occurrences in the masked source, not elaborator or kernel dependencies.
export function proofRefs(graph: Graph, owner: Owner, name: string): Reference[] {
  const field = proofField(owner, name);
  if (!field) return [];
  const { file, expression: offset, binder } = field;
  const body = file.text.slice(offset, field.end);
  const bound = new Set(field.bound.split(/\s+/));
  const isLocal = localBinding(body);
  const helpers = new Map<string, number>();
  for (const src of graph.files) {
    if (src.rt || !src.doc.uri.includes('/proofs/')) continue;
    for (const s of src.symbols) helpers.set(s.name, (helpers.get(s.name) ?? 0) + 1);
  }
  const refs: Reference[] = [];
  for (const m of body.matchAll(/[^\s(){}⦃⦄⟦⟧.,;:@"]+(?:\.[^\s(){}⦃⦄⟦⟧.,;:@"]+)*/gu)) {
    const label = m[0];
    const projection = !!binder && binder !== '_' && label.startsWith(binder + '.');
    if (projection && shadowed(body.slice(0, m.index), binder)) continue;
    if (!projection && (bound.has(label) || helpers.get(label) !== 1 || isLocal(label, m.index))) continue;
    refs.push({
      label,
      uri: file.doc.uri,
      range: file.range(offset + m.index, label.length),
      detail: projection ? 'Explicit source projection' : 'Possible helper by name',
    });
  }
  return refs;
}
