import type { Binding, Lemma } from './answerScope';
import type { Graph } from './navigation';
import { children, projectionDetail, splitFields } from './proofContext';
import { answerFields, type fieldAt } from './proofRefs';

type Field = NonNullable<ReturnType<typeof fieldAt>>;
const ident = /^[\p{L}_][\p{L}\p{M}\p{N}_'-]*$/u;
const safe = (name: string) => !!name && ident.test(name) && name !== '_' && !name.includes('--');

// Only the direct body of a single alias for a generated projection. Require
// the checker to print the same assignment, even if it wraps the type.
export function letContext(owner: Graph['functions'][number], field: Field, locals: Binding[], at: number, message: string) {
  const { binder, file, outer } = field;
  const [alias, root] = locals;
  if (!binder || !safe(binder) || alias?.kind !== 'let' || !safe(alias.name) || root?.name !== binder ||
      root.kind !== 'lambda' || locals.length !== outer.length + 2 || message.length > 16384 ||
      field.bound !== [...outer.map(o => o.name), binder].join(' ') ||
      !/^\?[^\s;]*\s*$/u.test(file.text.slice(at, field.end))) return;
  const value = /^\s*let\s+(\S+)\s+=\s+(\S+)\s+in\s+$/u.exec(file.text.slice(field.expression, at));
  if (!value || value[1] !== alias.name) return;
  const [base, ...path] = value[2].split('.');
  if (base !== binder || !path.length || path.length > 8 || !path.every(safe)) return;
  const marker = '\n' + alias.name + ' ≔ ';
  const start = message.indexOf(marker);
  const row = message.slice(start + 1).replaceAll('\n', ' ');
  if (start < 0 || start !== message.lastIndexOf(marker) || !row.startsWith(alias.name + ' ≔ ' + value[2] + ' : ') ||
      /\(not in scope\)|\n\S+ (?:≔|:)/u.test(message.slice(start + 1))) return;
  const answer = owner.answers.find(a => a.file === file && a.at <= at && at < a.until);
  if (!answer || answer.until - answer.at > 65536) return;
  const earlier = answerFields(answer).filter(f => f.end < field.start);
  return { name: alias.name, path: path.join('.'), earlier, diagnostic: message.slice(0, start + 1) + row };
}

type Alias = NonNullable<ReturnType<typeof letContext>>;
type Term = Lemma['shape']['conclusion'];

// A product can hide a record's fields behind an opaque type. Only reuse a
// nested selector from a unique earlier application within this same record.
function siblingSelector(fields: Field[], label: string) {
  let found;
  for (const field of fields) {
    const text = field.file.text.slice(field.expression, field.end).trim().replace(/\s+/g, ' ');
    const m = /^let (\S+) = (\S+) in (?:let \S+ = )?(\S+) (\S+) (\S+) (\S+) (\S+)(?: in .+)?$/u.exec(text);
    if (m?.[3] !== label) continue;
    const [, local, source, , first, second, third, last] = m;
    const [root, index, member, ...extra] = last.split('.');
    if (found || !field.binder || local === field.binder || !safe(local) || local === label ||
        field.bound !== [...field.outer.map(o => o.name), field.binder].join(' ') || field.bound.split(' ').includes(label) ||
        !source.startsWith(field.binder + '.') || first !== local + '.0' || !second.startsWith(local + '.') ||
        !/^[2-7]$/.test(second.slice(local.length + 1)) || !third.startsWith(field.binder + '.') ||
        root !== local || !/^[1-6]$/.test(index) || Number(index) >= Number(second.at(-1)) ||
        !safe(member) || extra.length || text.includes('?')) return;
    found = { index: Number(index), member };
  }
  return found;
}

function readProduct(contract?: string) {
  const spec = contract && /^⟦([^⟦⟧]+)⟧ where (.+)$/u.exec(contract);
  if (!spec || spec[1].trimEnd().endsWith('×') || spec[2].trimEnd().endsWith(',')) return;
  const parts = splitFields(spec[1], '×');
  const env = splitFields(spec[2], ',');
  if (!parts || parts.length < 3 || parts.length > 8 || parts.some(p => !p || /[?]|\b_\b/u.test(p)) || !env) return;
  const substitutions = new Map<string, string>();
  for (const entry of env) {
    const m = /^(\S+) = (.+)$/u.exec(entry);
    if (!m || !safe(m[1]) || substitutions.has(m[1])) return;
    substitutions.set(m[1], m[2]);
  }
  const first = /^\((\S+) : (\S+)\)$/u.exec(parts[0]);
  const last = /^\((\S+) ≡ ([^()]+)\)$/u.exec(parts.at(-1)!);
  if (first && last) return { first, last, parts, substitutions };
}

// Match a bare operand or the explicit unary spelling (λ x. F x).
function operand(term: Term) {
  if (!term.args.length) return term.head;
  const [lambda, name, fn, arg] = term.args;
  if (term.head === '@' && term.args.length === 4 && term.args.every(t => !t.args.length) &&
      lambda.head === 'λ' && safe(arg.head) && name.head === arg.head + '.' && fn.head !== arg.head) return fn.head;
}

// A witness, an equation about its result, a branch equality and a bound.
// Only the witness and branch equality are directly available. The two
// remaining arguments stay in an unchecked trial, never in the template.
export function letArguments(lemma: Lemma, goal: Map<string, Term>, scope: {
  alias?: Alias; binder: string; facts: string[]; imports: Map<string, string>;
}) {
  const { alias, binder, facts, imports } = scope;
  const { args, conclusion } = lemma.shape;
  if (!alias || lemma.origin || args.length !== 4 || /[?⦃⦄]|\b_\b/u.test(lemma.type) ||
      facts.length > 64 || facts.some(r => r.length > 4096)) return;
  const [{ name, type }, decode, variant, bound] = args;
  if (!name || type.args.length || args.slice(1).some(arg => arg.name) ||
      decode.type.head !== '≡' || variant.type.head !== '≡' ||
      !decode.type.args[0].head.startsWith('?') || decode.type.args[0].head !== variant.type.args[0].head ||
      !['<', '≤'].includes(conclusion.head) || bound.type.head !== conclusion.head ||
      bound.type.args[0].head !== '@' || bound.type.args[0].args.length !== 2 ||
      bound.type.args[0].args[1]?.head !== '?' + name || bound.type.args[1].head !== conclusion.args[1].head) return;
  const rhs = variant.type.args[1];
  if (rhs.head !== '@' || rhs.args.length !== 2 || rhs.args[1].head !== conclusion.args[0].head) return;
  const ctor = rhs.args[0].head;
  const count = goal.get(conclusion.args[0].head)?.head.split('.');
  if (!count || count.length !== 3 || count[0] !== binder || !count.every(safe)) return;
  const record = projectionDetail(facts, count[1]);
  const fields = record && children(record, true);
  if (!fields || !fields.has(count[2])) return;
  const product = readProduct(projectionDetail(facts, alias.path));
  if (!product) return;
  const { first, last, parts, substitutions } = product;
  if (first[2].split('.').at(-1) !== type.head || !first[2].split('.').every(safe) ||
      !safe(first[1]) || !safe(last[1]) || first[1] === last[1]) return;
  const decoder = decode.type.args[1].args;
  const words = last[2].split(' ');
  const prefix = first[2].slice(0, -type.head.length);
  if (decode.type.args[1].head !== '@' || decoder.length !== words.length || words.length < 2 ||
      words[0] !== prefix + decoder[0].head || !decoder.at(-1)!.head.startsWith(name + '.') ||
      words.at(-1) !== first[1] + decoder.at(-1)!.head.slice(name.length) ||
      words.slice(1, -1).some((w, i) => operand(decoder[i + 1]) !== w) ||
      [ctor, type.head, decoder[0].head, ...words.slice(1, -1), bound.type.args[0].args[0].head]
        .some(id => !safe(id) || imports.get(id) !== id)) return;
  const result = substitutions.get(last[1]);
  if (!result || !result.startsWith(alias.path.split('.')[0] + '.') || !result.split('.').every(safe) ||
      !alias.diagnostic.endsWith(' ' + binder + '.' + result)) return;
  const resultType = projectionDetail(facts, result);
  const tag = resultType && /^(\S+)-Value( .+)$/u.exec(resultType);
  if (!tag) return;
  const equality = result + ' ≡ ' + tag[1] + '-make-' + ctor + tag[2] + ' ' + count.slice(1).join('.');
  const matches = [...fields].filter(([, value]) => value === equality);
  if (matches.length !== 1 || !safe(matches[0][0])) return;
  const witness = alias.name + '.0', branch = binder + '.' + count[1] + '.' + matches[0][0];
  const prior = siblingSelector(alias.earlier, lemma.label);
  const size = goal.get(conclusion.args[1].head);
  const input = size?.head === '@' && size.args.length === 2 && !size.args[1].args.length && size.args[1].head;
  const field = prior && prior.index < parts.length - 1 && parts[prior.index].split(' ');
  // The earlier selector must project from a component that mentions
  // both this product's witness and the input used in the goal's bound.
  const linked = field && input && field.at(-1) === first[1] && field.some(word => {
    const [arg, ...suffix] = word.split('.');
    const source = substitutions.get(arg);
    return source && [binder, source, ...suffix].join('.') === input && !!projectionDetail(facts, source);
  });
  const preview = linked ? [witness, alias.name + '.' + (parts.length - 1), branch,
    alias.name + '.' + prior.index + '.' + prior.member] : undefined;
  return { witness, branch, preview };
}
