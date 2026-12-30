import { isDeepStrictEqual } from 'node:util';
import { SymbolKind, type Location } from 'vscode-languageserver/node';
import type { Graph } from './navigation';
import type { Binding, Lemma } from './answerScope';
import { equalityContext, equalityProjection, projectionDetail } from './proofContext';
import { letArguments, type letContext } from './letProjection';
import { admitPreview, argumentChoice, lemmaRanks } from './engine/host';

type Candidate = Location & { label: string; detail: string };
type Term = { head: string; args: Term[] };
type Entry = { item: Candidate; type?: Term; conclusion?: Term; words: Set<string> };
const declarations = new WeakMap<Graph, Entry[]>();

const close = new Map([
  ['(', ')'],
  ['{', '}'],
  ['⦃', '⦄'],
  ['[', ']'],
  ['⟦', '⟧'],
]);
const ends = new Set(close.values());
const operators = [':', '→', '⊎', '×', '↔', '≡ ≢ < ≤ > ≥ <ℤ ≤ℤ', '++ ∷', '+ - +ℤ -ℤ', '* / % *ℤ', '^'];
const precedence = new Map(
  operators.flatMap((ops, i) => ops.split(' ').map((op) => [op, i] as const)),
);

// Parse a bounded fragment of written AnTT types. Unknown notation stays as application tokens.
function parse(text: string): Term | undefined {
  const parts = text.match(/[^\s,(){}⦃⦄\[\]⟦⟧]+|[,(){}⦃⦄\[\]⟦⟧]/gu) ?? [];
  if (!parts.length || parts.length > 256) return;
  let i = 0;
  function expression(depth: number, min = 0): Term | undefined {
    if (depth > 48) return;
    const terms: Term[] = [];
    while (i < parts.length && !ends.has(parts[i]) && !precedence.has(parts[i])) {
      const head = parts[i++];
      const end = close.get(head);
      if (!end) terms.push({ head, args: [] });
      else if (parts[i] === end) {
        i++;
        terms.push({ head: head + end, args: [] });
      } else {
        const inside = expression(depth + 1);
        if (!inside || parts[i++] !== end) return;
        terms.push(head === '(' || head === '⟦' ? inside : { head: head + end, args: [inside] });
      }
    }
    if (!terms.length) return;
    let left: Term = terms.length === 1 ? terms[0] : { head: '@', args: terms };
    while (i < parts.length) {
      const op = parts[i];
      const rank = precedence.get(op);
      if (rank === undefined || rank < min) break;
      i++;
      const right = expression(depth + 1, rank + (op === '→' || op === '∷' ? 0 : 1));
      if (!right) return;
      left = { head: op, args: [left, right] };
    }
    return left;
  }
  const term = expression(0);
  return i === parts.length ? term : undefined;
}

function matches(pattern: Term, term: Term, captures = new Map<string, Term>()): boolean {
  if (!pattern.args.length && pattern.head === '_') return true;
  if (!pattern.args.length && /^\?[\p{L}_][\p{L}\p{N}_'-]*$/u.test(pattern.head)) {
    if (!captures.has(pattern.head)) captures.set(pattern.head, term);
    return isDeepStrictEqual(captures.get(pattern.head), term);
  }
  return (
    pattern.head === term.head &&
    pattern.args.length === term.args.length &&
    pattern.args.every((arg, i) => matches(arg, term.args[i], captures))
  );
}

function conclusion(type?: Term) {
  while (type?.head === '→') type = type.args[1];
  return type;
}

// A declaration contributes only explicit arguments. Bindings under a level or
// implicit binder can still serve as repeated variables in the conclusion.
function signature(type: string) {
  let result = parse(type);
  const args: { name?: string; type: Term }[] = [];
  const variables = new Set<string>();
  function pattern(t: Term): Term {
    return { head: variables.has(t.head) ? '?' + t.head : t.head, args: t.args.map(pattern) };
  }
  while (result?.head === '→') {
    const left = result.args[0];
    result = result.args[1];
    const group = left.head === '@' ? left.args : [left];
    const binder = (t: Term) => ['{}', '⦃⦄'].includes(t.head) ? t.args[0] : t;
    if (!group.every(item => binder(item)?.head === ':')) {
      args.push({ type: pattern(left) });
      continue;
    }
    for (const item of group) {
      const [names, body] = binder(item).args;
      const type = pattern(body);
      for (const { head: name } of names.head === '@' ? names.args : [names]) {
        if (variables.has(name)) return;
        if (item.head === ':') args.push({ name, type });
        if (name !== '_') variables.add(name);
      }
    }
  }
  return result && { args, conclusion: pattern(result) };
}

export function lemmaTemplate(name: string, type: string) {
  const shape = signature(type);
  if (!shape || shape.args.length > 8) return;
  return { shape, application: name + ' _'.repeat(shape.args.length) };
}

function key(term?: Term) {
  if (!term) return;
  const head = term.head === '@' ? term.args[0]?.head : term.head;
  return !head || head.startsWith('?') || head === '_' ? undefined : head;
}

function localTypes(diagnostic: string, locals: Binding[]) {
  const types = new Map<string, string | undefined>();
  for (const line of diagnostic.split('\n').slice(1)) {
    const row = /^(\S+) (?:≔ .*? )?: (.+)$/u.exec(line);
    if (row) types.set(row[1], types.has(row[1]) || row[2].includes('(not in scope)') ? undefined : row[2]);
  }
  function unresolved(term: Term): boolean {
    return term.head === '_' || term.head.startsWith('?') || term.args.some(unresolved);
  }
  return locals.map(({ name, type }) => {
    const value = types.has(name) ? types.get(name) : type;
    const term = value ? parse(value) : undefined;
    return { name, reported: types.has(name), term: term && !unresolved(term) ? term : undefined };
  });
}

function goalProjection(term: Term | undefined, facts: ReturnType<typeof localTypes>) {
  if (!term || term.args.length || term.head.length > 256) return;
  const [root, ...fields] = term.head.split('.');
  if (!fields.length || fields.length > 8 || term.head.includes('--') ||
      !fields.every(f => f !== '_' && /^(?:[\p{L}_][\p{L}\p{M}\p{N}_'-]*|[0-9]+)$/u.test(f))) return;
  const roots = facts.filter(f => f.name === root);
  if (roots.length === 1 && roots[0].reported && roots[0].term) return term.head;
}

// Offer a trial only for a final natural-number comparison tied to a supplied input.
function arithmeticPremise({ type, shape: { args } }: Lemma) {
  if (/[{}⦃⦄?]/u.test(type)) return false;
  const last = args.at(-1);
  if (!last || last.name !== undefined || !['<', '≤'].includes(last.type.head)) return false;
  const numbers = new Set<string>(), lists = new Set<string>();
  for (const { name, type } of args.slice(0, -1)) {
    if (!name || name === '_') return false;
    if (type.head === 'ℕ') numbers.add('?' + name);
    else if (type.head === '@' && type.args.length === 2 && type.args[0].head === 'List' &&
        !type.args[1].args.length && /^[\p{L}][\p{L}\p{N}_'-]*$/u.test(type.args[1].head)) lists.add('?' + name);
    else return false;
  }
  let linked = false;
  for (const { head, args } of last.type.args) {
    if (/^\d+$/.test(head)) continue;
    if (!numbers.has(head) && !(head === '@' && args.length === 2 && args[0].head === 'length' &&
        lists.has(args[1].head))) return false;
    linked = true;
  }
  return linked;
}

type GeneratedScope = { alias?: ReturnType<typeof letContext>; binder: string; imports: Map<string, string>; facts: string[] };
type Trial = { kind: 'compositionTrial' | 'arithmeticTrial'; values: string[]; reason: string };

function generatedEqualities(scope: GeneratedScope) {
  const context = equalityContext(scope.facts);
  if (!context) return;
  const equalities = [];
  for (const [path, type] of context) {
    if (type.startsWith('{') || !type.includes('≡')) continue;
    if (equalities.length === 64) return;
    const eq = parse(type);
    if (!eq) return;
    equalities.push({ path, type, eq });
  }
  if (equalities.length) return { ...scope, context, equalities };
}

type Equalities = NonNullable<ReturnType<typeof generatedEqualities>>;

// Generated record types refer to other fields relative to the answer binder.
// Match a final equality only after its variables are fixed by the local goal.
function equalityArgument(
  lemma: Lemma, scope: Equalities, facts: ReturnType<typeof localTypes>, goal: Map<string, Term>,
) {
  const args = lemma.shape.args;
  if (lemma.origin || args.length < 2 || /[{}⦃⦄⟦⟧]|(?:^|[\s(])\?|\b_\b/u.test(lemma.type)) return;
  const bindings = new Map<string, Term>();
  for (const { name, type } of args.slice(0, -1)) {
    if (!name) return;
    const projected = goalProjection(goal.get('?' + name), facts);
    if (!projected || !projected.startsWith(scope.binder + '.')) return;
    const relative = projected.slice(scope.binder.length + 1);
    const declared = equalityProjection(scope.context, relative);
    if (!declared || !isDeepStrictEqual(parse(declared), type)) return;
    bindings.set('?' + name, { head: relative, args: [] });
  }
  const premise = args.at(-1)!.type;
  let linked = false;
  function grounded(t: Term): boolean {
    if (t.head === '@') return t.args.every(grounded);
    if (t.args.length) return false;
    if (bindings.has(t.head)) {
      linked = true;
      return true;
    }
    return /^\d+$/.test(t.head) || (scope.imports.get(t.head) === t.head && !scope.context.has(t.head));
  }
  if (!premise.args.every(grounded) || !linked) return;
  const paths: string[] = [];
  for (const { path, type, eq } of scope.equalities) {
    if (!matches(premise, eq, bindings)) continue;
    if (path.includes('--') || path.length > 256 || /[⟦⟧]/u.test(type)) return;
    paths.push(scope.binder + '.' + path);
    if (paths.length === 2) break;
  }
  return paths;
}

// For (f x).field k ≡ c, try transporting a generated x ≡ y through f.
// Only the checker can establish that (f y).field k reduces to c.
function mappedEquality(target: Term | undefined, facts: ReturnType<typeof localTypes>, scope?: Equalities) {
  if (!scope?.imports.has('ap') || target?.head !== '≡' || facts.length !== 1 || facts[0].name !== scope.binder) return;
  const [left, right] = target.args;
  if (left.head !== '@' || left.args.length !== 3 || right.args.length ||
      !/^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_'-]*$/u.test(right.head) || right.head === '_') return;
  const [mapping, field, argument] = left.args;
  if (mapping.head !== '@' || mapping.args.length !== 2 || field.args.length ||
      !/^\.[\p{L}_][\p{L}\p{M}\p{N}_'-]*$/u.test(field.head)) return;
  const [fn, input] = mapping.args;
  const x = goalProjection(input, facts), key = goalProjection(argument, facts);
  if (!x || !key || fn.args.length || !scope.imports.has(fn.head) ||
      !/^[\p{L}][\p{L}\p{M}\p{N}_'-]*$/u.test(fn.head)) return;
  const relative = x.slice(scope.binder.length + 1);
  const keyType = projectionDetail(scope.facts, key.slice(scope.binder.length + 1));
  if (!keyType || /[?]|\b_\b/u.test(keyType)) return;
  const paths: string[] = [];
  for (const { path, type, eq } of scope.equalities) {
    if (eq.head !== '≡') {
      if (path.includes('.')) return;
      continue;
    }
    if (eq.args[0].args.length || eq.args[0].head !== relative) continue;
    if (!path.includes('.') || path.includes('--') || path.length > 256 || /[?;=]|\b(?:where|_)\b/u.test(type)) return;
    paths.push(scope.binder + '.' + path);
    if (paths.length === 2) break;
  }
  return { fn: fn.head, field: field.head, key, keyType, paths };
}

// A congruence helper preserves one explicit argument across the same field
// of the two endpoints. Keep both slots empty in the ordinary source template.
function compositions(lemma: Lemma, goal: ReturnType<typeof mappedEquality>): Trial[] {
  const { args, conclusion } = lemma.shape;
  if (!goal?.paths.length || lemma.type.includes('?') || args.length !== 2 || !args[0].name || args[0].name === '_' || args[1].name ||
      args[1].type.head !== '≡' || conclusion.head !== '≡') return [];
  const [parameter, equality] = args;
  if (parameter.type.head !== '_' && !isDeepStrictEqual(parameter.type, parse(goal.keyType))) return [];
  const [a, b] = equality.type.args;
  if (a.head === b.head || !equality.type.args.every((endpoint, i) => {
    const side = conclusion.args[i];
    return !endpoint.args.length && endpoint.head.startsWith('?') && side.head === '@' && side.args.length === 2 &&
      side.args[0].head === endpoint.head.slice(1) + goal.field && side.args[1].head === '?' + parameter.name;
  })) return [];
  return goal.paths.map(path => ({
    kind: 'compositionTrial', values: [goal.key, '(ap ' + goal.fn + ' ' + path + ')'],
    reason: 'arg 1: goal projection ' + goal.key + ' · arg 2: map generated equality ' + path + ' through ' + goal.fn,
  }));
}

// A computed goal may have lost the outer predicate but still apply a
// function passed to it. Name overlap can break a tie, never bind a slot.
const opaqueCalls = /[λ↦=?"…]|\b(?:let|elim|where|_)\b/u;

function repeatedFunctions(target: Term, locals: Binding[]) {
  const blocked = new Set(['Type', ...locals.map(local => local.name)]);
  const first = new Map<string, Term>(), repeated = new Set<string>();
  function visit(term: Term) {
    const [f] = term.args;
    if (term.head === ':') {
      for (const name of f.head === '@' ? f.args : [f]) blocked.add(name.head);
      visit(term.args[1]);
      return;
    }
    if (term.head === '@' && f && !f.args.length && /^[\p{L}][\p{L}\p{M}\p{N}_'-]*$/u.test(f.head)) {
      const prior = first.get(f.head);
      if (!prior) first.set(f.head, term);
      else if (!isDeepStrictEqual(prior, term)) repeated.add(f.head);
    }
    term.args.forEach(visit);
  }
  visit(target);
  for (const name of blocked) repeated.delete(name);
  return repeated;
}

function sharedArgument(term: Term, names: Set<string>): string | undefined {
  if (term.head !== '@') return;
  for (const arg of term.args.slice(1)) {
    if (!arg.args.length && names.has(arg.head)) return arg.head;
    const nested = sharedArgument(arg, names);
    if (nested) return nested;
  }
}

export function rankLemmas(lemmas: Lemma[], locals: Binding[], diagnostic: string, scope?: GeneratedScope) {
  const claim = /^this hole needs `(.+)`$/m.exec(diagnostic)?.[1]
    .split(/  \((?:unfolded:|normal form not shown:|`.+` computes no further:)/)[0];
  const target = claim ? parse(claim) : undefined;
  const repeated = target && claim && !opaqueCalls.test(claim)
    ? repeatedFunctions(target, locals) : undefined;
  const facts = localTypes(scope?.alias?.diagnostic ?? diagnostic, locals);
  const equalities = scope && !scope.alias && target ? generatedEqualities(scope) : undefined;
  const mapped = mappedEquality(target, facts, equalities);
  const rows = lemmas.map(lemma => {
    const { args, conclusion } = lemma.shape;
    let captures = new Map<string, Term>();
    const head = key(conclusion) !== undefined && key(conclusion) === key(target);
    const shape = head && !!target && matches(conclusion, target, captures);
    if (!shape) captures.clear();
    // Later argument matches can extend captures, but only the goal may supply a projection.
    const goal = shape && claim && !/[λ→↦=]|\b(?:let|elim|where)\b/u.test(claim) ? captures : undefined;
    const support = new Set<string>();
    const reasons: string[] = [];
    if (shape) reasons.push('conclusion shape');
    else if (head) reasons.push('same head ' + key(conclusion));
    let tryArithmetic = false;
    const parameters = args.map(({ name, type }, i) => {
      const slot = { index: i + 1, name };
      const known = !!key(type) || captures.has(type.head);
      let uncertain = !known;
      let count = 0;
      let choice: { name: string; captures: Map<string, Term> } | undefined;
      if (known) {
        for (const fact of facts) {
          const next = new Map(captures);
          if (name && name !== '_' && !matches({ head: '?' + name, args: [] }, { head: fact.name, args: [] }, next))
            continue;
          if (!fact.term) {
            uncertain = true;
            continue;
          }
          if (!matches(type, fact.term, next)) continue;
          if (++count === 2) break;
          choice = { name: fact.name, captures: next };
        }
      }
      const paths = !count && !uncertain && goal && equalities && !name && i === args.length - 1 && type.head === '≡'
        ? equalityArgument(lemma, equalities, facts, goal) : undefined;
      const decision = argumentChoice(paths?.length ?? count, uncertain);
      if (decision === 'unique' && paths?.length) {
        return { ...slot, value: paths[0], reason: 'generated equality' };
      }
      if (decision === 'unique' && choice) {
        captures = choice.captures;
        support.add(choice.name);
        return { ...slot, value: choice.name, reason: 'local type' };
      }
      if (decision === 'missing' && name && goal) {
        const projection = goalProjection(goal.get('?' + name), facts);
        if (projection) {
          return { ...slot, value: projection, reason: 'goal projection' };
        }
      }
      if (goal && decision === 'missing' && i === args.length - 1 && arithmeticPremise(lemma) &&
          facts.every(f => f.reported && f.term && f.name !== 'omega' && f.name !== 'length')) tryArithmetic = true;
      const reason = decision === 'missing' ? 'no match' : decision;
      return { ...slot, value: '_', reason };
    });
    const projected = scope?.alias && goal && facts.every(f => f.reported && f.term) &&
        parameters.every(arg => arg.reason === 'no match')
      ? letArguments(lemma, goal, scope) : undefined;
    if (projected) {
      parameters[0] = { ...parameters[0], value: projected.witness, reason: 'let projection' };
      parameters[2] = { ...parameters[2], value: projected.branch, reason: 'generated equality' };
    }
    for (const { index, name, reason, value } of parameters) {
      if (reason === 'local type') continue;
      const label = name && name !== '_' ? ' (' + name + ')' : '';
      reasons.push('arg ' + index + label + ': ' + reason + (value === '_' ? '' : ' ' + value));
    }
    const filled = parameters.map(arg => arg.value);
    const missing = filled.filter(arg => arg === '_').length;
    const trials = missing === 2 ? compositions(lemma, mapped) : [];
    if (projected?.preview) trials.push({
      kind: 'compositionTrial', values: projected.preview,
      reason: 'trial: product equality ' + projected.preview[1] + ' and earlier selector ' + projected.preview[3],
    });
    if (tryArithmetic && missing === 1) trials.push({
      kind: 'arithmeticTrial', values: [...filled.slice(0, -1), 'omega'], reason: 'trial for final natural bound',
    });
    const supplied = trials[0]?.values.filter((value, i) => filled[i] === '_' && value !== '_').length ?? 0;
    const preview = trials.length && admitPreview(missing, supplied, trials.length) ? trials[0] : undefined;
    if (preview) reasons.push(preview.reason);
    if (support.size) reasons.push('argument type matches ' + [...support].join(', '));
    const shared = !head && !support.size && !lemma.origin && repeated?.size && !opaqueCalls.test(lemma.type)
      ? sharedArgument(conclusion, repeated) : undefined;
    if (shared) reasons.push('repeated function ' + shared);
    return {
      shape, head, argument: !!support.size, shared: !!shared,
      hint: {
        uri: lemma.uri, range: lemma.range, label: lemma.label, evidence: 'source' as const,
        application: [lemma.label, ...filled].join(' '), missing,
        signature: lemma.type, arguments: parameters,
        ...(preview?.kind === 'arithmeticTrial' ? { arithmeticTrial: [lemma.label, ...preview.values].join(' ') } : {}),
        ...(preview?.kind === 'compositionTrial' ? { compositionTrial: [lemma.label, ...preview.values].join(' ') } : {}),
        detail: (lemma.origin ? lemma.origin + ':' : 'Source line ') + (lemma.range.start.line + 1) +
          ' · ' + (reasons.join(' · ') || 'source helper') + ' · ' + lemma.type,
      },
    };
  });
  const ranks = lemmaRanks(rows);
  return rows.map(({ hint, shared }, i) => ({ hint, shared, rank: ranks[i] }))
    .sort((a, b) => b.rank - a.rank || Number(b.shared) - Number(a.shared))
    .slice(0, 24).map(({ hint, rank }) => ({ ...hint, rank }));
}

function catalog(graph: Graph) {
  const cached = declarations.get(graph);
  if (cached) return cached;
  const entries: Entry[] = [];
  for (const file of graph.files) {
    if (file.rt) continue;
    const lines = file.text.split(/\r\n|[\r\n]/);
    for (const symbol of file.symbols) {
      if (symbol.kind === SymbolKind.Module) continue;
      const range = symbol.selectionRange;
      const line = range.start.line;
      const indent = lines[line].search(/\S/);
      let detail = lines[line].trim();
      for (let i = line + 1; i < lines.length && detail.length < 2048; i++) {
        if (lines[i].search(/\S/) <= indent || detail.endsWith(' where')) break;
        detail += ' ' + lines[i].trim();
      }
      const annotation = detail.match(/:\s*(.+)$/)?.[1];
      const type = annotation && detail.length < 2048 ? parse(annotation) : undefined;
      if (detail.length > 512) detail = detail.slice(0, 511) + '…';
      const item = { label: symbol.name, uri: file.doc.uri, range, detail };
      entries.push({ item, type, conclusion: conclusion(type), words: words(detail) });
    }
  }
  declarations.set(graph, entries);
  return entries;
}

export function termDefinitions(graph: Graph, term: string): Candidate[] {
  const name = term.trim().split('.').at(-1);
  return catalog(graph)
    .filter(({ item }) => item.label === name)
    .map(({ item }) => item);
}

const noise = new Set(['where', 'self', 'now', 'args', 'result', 'known', 'let', 'in', 'value']);

function words(text: string) {
  return new Set(text.toLowerCase().match(/[\p{L}_][\p{L}\p{M}\p{N}_'-]*/gu));
}

export function proofSearch(graph: Graph, claim: string, query = ''): Candidate[] {
  const terms = [...words(claim)].filter((word) => !noise.has(word));
  const typed = /^(type|conclusion):\s*(.*)$/iu.exec(query.trim());
  const pattern = typed && parse(typed[2]);
  if (typed && !pattern) return [];
  const filter = typed ? [] : query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const target = conclusion(parse(claim.split(/\s+where\s+/)[0]));
  const ranked = [];
  for (const entry of catalog(graph)) {
    const { item } = entry;
    const detail = item.detail.toLowerCase();
    if (!filter.every((part) => detail.includes(part))) continue;
    if (typed && pattern) {
      const candidate = typed[1].toLowerCase() === 'type' ? entry.type : entry.conclusion;
      if (!candidate || !matches(pattern, candidate)) continue;
    }
    const name = item.label.toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (entry.words.has(term)) score++;
      if (name === term) score++;
    }
    const result = entry.conclusion;
    const exactType = target && result && JSON.stringify(target) === JSON.stringify(result);
    const sameRelation =
      target && result && precedence.has(target.head) && target.head === result.head;
    const shared = sameRelation && target.args.some((arg, i) => matches(arg, result.args[i]));
    if (!typed && !filter.length && !score && !exactType && !shared) continue;
    const exact = filter.length === 1 && name === filter[0];
    const nameMatch = filter.length > 0 && filter.every((part) => name.includes(part));
    const reason = typed
      ? typed[1].toLowerCase() + ' pattern'
      : exactType
        ? 'same conclusion'
        : shared
          ? 'shared operand'
          : 'text';
    ranked.push({
      item: { ...item, detail: item.detail + ' · Source ' + reason },
      score,
      priority: exact ? 5 : nameMatch ? 4 : exactType ? 3 : shared ? 2 : sameRelation ? 1 : 0,
    });
  }
  ranked.sort(
    (a, b) =>
      b.priority - a.priority || b.score - a.score || a.item.label.localeCompare(b.item.label),
  );
  return ranked.slice(0, 30).map(({ item }) => item);
}
