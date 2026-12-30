import {
  CompletionItemKind,
  SymbolKind,
  type CompletionItem,
  type Location,
} from 'vscode-languageserver/node';
import { anttBoundary, type Source } from './language';
import { focus, type Graph } from './navigation';
import { fieldAt } from './proofRefs';
import { lemmaTemplate } from './proofSearch';
import { proofImports } from './proofTree';

export type Binding = { name: string; kind: 'parameter' | 'lambda' | 'let'; type?: string };
export type Lemma = Location & { label: string; type: string; origin?: string } & NonNullable<ReturnType<typeof lemmaTemplate>>;
type Scope = { locals: Binding[]; prefix: string };

const reserved = new Set(
  (
    'data record deriving module where use mod pub package open as unfoldable abbrev axiom unfold ' +
    'unfolding ruleset mutual infix infixl infixr elim let in do λ Type 𝕀 𝔽 coe fcoe tcoe hcom com'
  ).split(' '),
);
const isName = (s: string) => /^[\p{L}_][\p{L}\p{M}\p{N}_'?-]*$/u.test(s) && !reserved.has(s);
const compact = (s: string) => s.trim().replace(/\s+/g, ' ');

// The outer equation and only the groups enclosing the cursor can contribute
// names. A closed argument, sibling tuple component or record field cannot.
function enclosing(file: Source, start: number, end: number) {
  const frames: string[][] = [[]];
  let needsField = false;
  const tokens = /[^\s(){}⦃⦄.,;]+|[(){}⦃⦄.,;]/gu;
  const text = file.text.slice(start, end);
  let m;
  while ((m = tokens.exec(text))) {
    const token = m[0];
    const frame = frames.at(-1)!;
    if ('({⦃'.includes(token)) {
      const close = file.pairs.get(start + m.index);
      if (close === undefined) return;
      if (close < end) {
        tokens.lastIndex = close - start + 1;
        frame.push(text.slice(m.index, tokens.lastIndex));
      } else {
        if (frames.length >= 64) return;
        if (needsField) return;
        needsField = token === '{';
        frames.push([]);
      }
    } else if (token === ',' || token === ';') {
      if (frames.length === 1) return;
      needsField = token === ';';
      frame.length = 0;
    } else if (token === '=' && needsField && frame.length === 1 && isName(frame[0])) {
      needsField = false;
      frame.length = 0;
    } else if ([')', '}', '⦄', '[', ']', '|', '↦', 'where', 'do', 'unfold', '→'].includes(token)) {
      return;
    } else frame.push(token);
  }
  if (!needsField) return frames;
}

function bind(tokens: string[], locals: Binding[]) {
  const pending: { binding: Binding; mark: number; start: number }[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === 'λ') {
      const start = i + 1;
      while (++i < tokens.length && tokens[i] !== '.') {
        const typed = /^\(([^:]+):\s+(\S.*)\)$/su.exec(tokens[i]);
        const names = typed ? typed[1].trim().split(/\s+/) : [tokens[i]];
        for (const name of names) {
          if (!isName(name)) return false;
          if (name !== '_')
            locals.push({ name, kind: 'lambda', type: typed ? compact(typed[2]) : undefined });
        }
      }
      if (i === start || i === tokens.length) return false;
    } else if (token === 'let') {
      const name = tokens[++i];
      if (!name || !isName(name)) return false;
      let type;
      if (tokens[++i] === ':') {
        const start = ++i;
        while (i < tokens.length && tokens[i] !== '=') {
          if (['in', 'let', 'λ'].includes(tokens[i])) return false;
          i++;
        }
        if (start === i) return false;
        type = compact(tokens.slice(start, i).join(' ').replaceAll(' . ', '.'));
      }
      if (tokens[i] !== '=') return false;
      pending.push({ binding: { name, kind: 'let', type }, mark: locals.length, start: i + 1 });
    } else if (token === 'in') {
      const next = pending.pop();
      if (!next || i === next.start || ['.', 'in'].includes(tokens[i - 1])) return false;
      locals.length = next.mark;
      if (next.binding.name !== '_') locals.push(next.binding);
    } else if (token === '=' || token === ':') return false;
  }
  return true;
}

export function answerScope(graph: Graph, file: Source, at: number): Scope | undefined {
  if (
    file.rt ||
    !file.doc.uri.includes('/proofs/') ||
    file.hidden.some(([a, b]) => a < at && at <= b)
  )
    return;
  // Named answers trim trailing whitespace, including a space just typed at EOF.
  let cursor = at;
  while (cursor > 0 && /[ \t]/.test(file.text[cursor - 1])) cursor--;
  const owner = focus(graph, file, cursor === file.text.length ? cursor - 1 : cursor);
  const field = owner && (fieldAt(owner, file, at) ?? fieldAt(owner, file, cursor));
  if (!field || at < field.offset || at - field.offset > 65536) return;
  const prefix = /(?:^|[\s({⦃,])([\p{L}\p{M}\p{N}_'?-]*)$/u.exec(
    file.text.slice(field.offset, at),
  )?.[1];
  if (prefix === undefined || prefix.startsWith('?')) return;
  const frames = enclosing(file, field.offset, at - prefix.length);
  if (!frames) return;
  const locals: Binding[] = [];
  for (const binding of field.outer) {
    if (!isName(binding.name)) return;
    if (binding.name !== '_') locals.push(binding);
  }
  for (const frame of frames) if (!bind(frame, locals)) return;
  const visible = new Map<string, Binding>();
  for (const local of locals.reverse())
    if (!visible.has(local.name)) visible.set(local.name, local);
  return { locals: [...visible.values()], prefix };
}

type IndexedLemma = Lemma & { until: number };
type HelperIndex = {
  local: IndexedLemma[];
  published: Map<string, IndexedLemma[]>;
  duplicates: Set<string>;
};
const helpers = new WeakMap<Source, HelperIndex>();

// Keep one token per literal at its original offset. A quote inside a
// comment never starts a hidden span and cannot supply a missing field.
function equationText(file: Source) {
  const raw = file.doc.getText();
  let from = 0, text = '';
  for (const [start, end] of file.hidden) {
    if (raw[start] !== '"' || end <= start + 1 || raw[end - 1] !== '"') continue;
    text += file.text.slice(from, start) + '"';
    from = start + 1;
  }
  return text + file.text.slice(from);
}

function completeEquations(file: Source, at: number, name: string, body: string) {
  if (/[=.]\s*[;})⦄\]]/u.test(body)) return false;
  // A closing delimiter can align with the equation name. It must close
  // a group in the same clause, never a group in the next declaration.
  for (const clause of body.split(/\n(?=\S)(?![)}⦄\]]+[ \t]*\r?$)/mu)) {
    if (!clause.startsWith(name + ' ') || !/^[^=\n]*=\s*\S/.test(clause)) return false;
    let depth = 0;
    for (const m of clause.matchAll(/[(){}⦃⦄\[\]]/gu)) {
      if ('({⦃['.includes(m[0])) {
        if (!file.pairs.has(at + m.index)) return false;
        depth++;
      } else if (--depth < 0) return false;
    }
    if (depth) return false;
    at += clause.length + 1;
  }
  return true;
}

function signatures(file: Source) {
  const cached = helpers.get(file);
  if (cached) return cached;
  const equations = equationText(file);
  const local: IndexedLemma[] = [];
  const published = new Map<string, IndexedLemma[]>();
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (let i = file.symbols.length - 1; i >= 0; i--) {
    const { name, kind, selectionRange: range, range: line } = file.symbols[i];
    if (seen.has(name)) duplicates.add(name);
    seen.add(name);
    if (
      kind !== SymbolKind.Function ||
      !isName(name) ||
      /\s/.test(file.text[file.doc.offsetAt(line.start)])
    )
      continue;
    const start = file.doc.offsetAt(range.start);
    const next = file.symbols[i + 1];
    const end = next ? file.doc.offsetAt({ line: next.selectionRange.start.line, character: 0 }) : file.text.length;
    const source = file.text.slice(start + name.length, end)
      .split(/\n(?=(?:(?:pub|unfoldable|instance|private)[ \t]+)*(?:from|use)\s)/, 1)[0];
    const signature = /^[ \t]*(?:\{[^}\n]*\}[ \t]*)?:[ \t]*(?:\r?\n[ \t]+)?([^\n]+(?:\n[ \t]+[^\n]+)*)/.exec(
      source,
    );
    if (!signature || /(?:^|[\s({⦃⟦\[.,;])\?|\{!/u.test(source)) continue;
    const type = compact(signature[1]);
    if (!type || type.length > 512 || /-(?:needs|given|goal)\b|→$|\bType\s+\S+$/.test(type)) continue;
    const rest = source.slice(signature[0].length).trimStart().replace(/^unfolding [^\n]+\n/, '');
    const offset = start + name.length + source.length - rest.length;
    if (!completeEquations(file, offset, name, equations.slice(offset, offset + rest.length))) continue;
    const template = lemmaTemplate(name, type);
    if (!template) continue;
    const item = { label: name, type, ...template, uri: file.doc.uri, range, until: end };
    local.push(item);
    if (/^(?:(?:abbrev|unfoldable|instance)\s+)*pub\s+/.test(file.symbols[i].detail)) {
      const entries = published.get(name) ?? [];
      entries.push(item);
      published.set(name, entries);
    }
  }
  const result = { local, published, duplicates };
  helpers.set(file, result);
  return result;
}

// Only an explicit import into this crate can add a name from a different file.
// Never convert a homonym found by workspace search into a callable term.
export function visibleLemmas(graph: Graph, file: Source, at: number, scope: Scope, crate?: string) {
  const { names, modules, incomplete, bindings } = proofImports(file, crate, at);
  const skipped = new Set(scope.locals.map(local => local.name));
  const { local, duplicates } = signatures(file);
  const visible = (name: string) => !skipped.has(name) && name.startsWith(scope.prefix);
  const eligible: Lemma[] = [];
  const inspect: (Location & { label: string; detail: string })[] = [];
  function ambiguous(item: Lemma, label: string, origin?: string) {
    if (inspect.length >= 24) return;
    inspect.push({
      uri: item.uri, range: item.range, label,
      detail: 'Ambiguous scope · ' + (origin ? origin + ':' : 'line ') + (item.range.start.line + 1),
    });
  }
  for (const item of local) {
    const name = item.label;
    if (item.until >= at || !visible(name)) continue;
    if (incomplete || duplicates.has(name) || names.has(name) || modules.has(name))
      ambiguous(item, name);
    else eligible.push(item);
  }
  if (!bindings.length) return { eligible, inspect };
  const root = file.doc.uri.slice(0, file.doc.uri.lastIndexOf('/proofs/'));
  const files = new Map(graph.files.map(f => [f.doc.uri, f]));
  const declared = new Set(file.symbols.map(s => s.name));
  for (const { alias, name, path } of bindings) {
    if (!isName(alias) || !visible(alias) || modules.has(alias)) continue;
    const source = files.get(root + path);
    if (!source || source === file) continue;
    const index = signatures(source);
    const entries = index.published.get(name);
    if (!entries) continue;
    if (incomplete || declared.has(alias) || !names.get(alias)?.path || index.duplicates.has(name)) {
      for (const item of entries) {
        if (inspect.length >= 24) break;
        ambiguous(item, alias, path.slice(1));
      }
      continue;
    }
    const item = entries[0];
    eligible.push({
      ...item, label: alias, origin: path.slice(1),
      application: alias + item.application.slice(name.length),
    });
  }
  return { eligible, inspect };
}

export function answerLemmas(graph: Graph, file: Source, at: number): Lemma[] {
  const scope = answerScope(graph, file, at);
  return scope ? visibleLemmas(graph, file, at, scope).eligible.slice(0, 24) : [];
}

export function answerCompletions(graph: Graph, file: Source, at: number): CompletionItem[] {
  const scope = answerScope(graph, file, at);
  if (!scope || !anttBoundary(file.text[at])) return [];
  const { locals, prefix } = scope;
  const range = file.range(at - prefix.length, prefix.length);
  const items: CompletionItem[] = [];
  function add(label: string, kind: CompletionItemKind, detail: string) {
    items.push({
      label,
      kind,
      detail,
      sortText: '0' + String(items.length).padStart(4, '0'),
      textEdit: { range, newText: label },
    });
  }
  for (const { name, kind, type } of locals) {
    if (name.startsWith(prefix))
      add(name, CompletionItemKind.Variable, 'Local ' + kind + (type ? ' : ' + type : ''));
  }
  if (prefix)
    for (const lemma of visibleLemmas(graph, file, at, scope).eligible.slice(0, 24))
      add(lemma.label, CompletionItemKind.Function, 'Source candidate · ' + lemma.type);
  return items;
}
