import { isDeepStrictEqual } from 'node:util';
import type { Location } from 'vscode-languageserver/node';
import { imports } from './anttImports';
import { answerScope, visibleLemmas, type Binding } from './answerScope';
import type { Source } from './language';
import { focus, type Graph } from './navigation';
import { shadowed } from './proofContext';
import { fieldAt } from './proofRefs';
import { letContext } from './letProjection';
import { rankLemmas } from './proofSearch';

type Generated = { name: string; proof?: Location; facts?: string[] };

// Facts belong to the outer answer. The goal to be solved always comes from the
// reported hole, even inside a larger expression such as sym (?answer).
function generatedScope(graph: Graph, file: Source, at: number, locals: Binding[], diagnostic: string, goal?: Generated) {
  if (!goal?.facts || !locals.length) return;
  const owner = focus(graph, file, at);
  const field = owner && fieldAt(owner, file, at);
  if (!owner || !field?.binder || field.name !== goal.name || !isDeepStrictEqual(field.loc, goal.proof) ||
      field.expression > at ||
      shadowed(file.text.slice(field.expression, at), field.binder)) return;

  const alias = locals.length > 1 ? letContext(owner, field, locals, at, diagnostic) : undefined;
  if (!alias && (locals.length !== 1 || locals[0].kind !== 'lambda' ||
      field.binder !== locals[0].name || field.bound !== field.binder || field.outer.length)) return;
  const names = new Map<string, string>();
  const blocked = new Set([...locals.map(l => l.name), ...file.symbols.map(s => s.name)]);
  let ap = false;
  for (const entry of imports(file.text.slice(0, at))) {
    if (entry.name === '*' || entry.original === '..') return;
    if (names.has(entry.name) || !('topLevel' in entry && entry.topLevel)) blocked.add(entry.name);
    names.set(entry.name, entry.original);
    if (entry.module === 'std.Path' && entry.original === 'ap' && entry.name === 'ap') ap = true;
  }
  for (const name of blocked) names.delete(name);
  if (!ap) names.delete('ap');
  return { binder: field.binder, imports: names, facts: goal.facts, alias };
}

export function suggestionsAt(
  graph: Graph, file: Source, at: number, crate: string | undefined, diagnostic: string, generatedGoal?: Generated,
) {
  const scope = answerScope(graph, file, at);
  if (!scope) return;
  const locals = scope.locals.map(({ name, kind, type }) => ({
    application: name, detail: 'Local ' + kind + (type ? ' · ' + type : ''),
  }));
  const { eligible, inspect } = visibleLemmas(graph, file, at, scope, crate);
  const context = crate ? generatedScope(graph, file, at, scope.locals, diagnostic, generatedGoal) : undefined;
  const helpers = rankLemmas(eligible, scope.locals, diagnostic, context);
  return { items: [...locals, ...helpers], inspect, helpers };
}
