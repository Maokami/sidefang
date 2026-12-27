import { byteOffset } from './compiler';
import type { Source, Token } from './language';

// Rows the driver resolved on one checked snapshot. Offsets are UTF-8 bytes in the driver's text.
export type Kind = 'function' | 'type' | 'trait' | 'alias' | 'const' | 'static' | 'variant' |
  'associated' | 'method' | 'local' | 'member' | 'parameter' | 'keyword' | 'impl';
export type Mark = { module: string; start: number; length: number };
export type Named = Mark & { kind: Kind; path: string };
export type Evidence = {
  items: Named[];
  refs: Named[];
  // A macro wrote these. The mark is its invocation, so no byte there spells the name.
  made: Named[];
  gaps: (Mark & { reason: string })[];
  // Like `made`, but without an identity.
  lost: (Mark & { reason: string })[];
  indirect: Mark[];
  // Typed calls from the checked bodies, found apart from the names above.
  sites: (Mark & { path: string })[];
  // Each module that was asked about, and what the crate's names mean in it.
  scopes: Mark[];
  visible: (Mark & { name: string; kind: Kind; path: string })[];
  // The report ended with the number of rows that it has, and each of them was well formed.
  complete: boolean;
};

const kinds = new Set<string>(['function', 'type', 'trait', 'alias', 'const', 'static', 'variant',
  'associated', 'method', 'local', 'member', 'parameter', 'keyword', 'impl'] satisfies Kind[]);
const width: Record<string, number> = { item: 6, ref: 6, made: 6, gap: 5, lost: 5, scope: 4, name: 7 };

export function evidence(rows: string[]): Evidence {
  const found: Evidence = {
    items: [], refs: [], made: [], gaps: [], lost: [], indirect: [], sites: [], scopes: [], visible: [], complete: false,
  };
  const seen = new Set<string>();
  let count = 0, broken = false, sealed: string | undefined;
  for (const row of rows) {
    const cells = row.split('\t');
    const [tag, module, a, b, c, d, e] = cells;
    if (tag === 'unresolved') broken = true;
    if (tag === 'resolved') {
      broken ||= sealed !== undefined || cells.length !== 2;
      sealed = module;
    }
    const named = Object.hasOwn(width, tag);
    if (!named && tag !== 'indirect' && tag !== 'site') continue;
    const mark = { module, start: Number(a), length: Number(b) };
    const kind = tag === 'name' ? d : c;
    const sound = /^\d+$/.test(a) && /^\d+$/.test(b) && Number.isSafeInteger(mark.start + mark.length) && !!module;
    if (!named) {
      // Expansion sites may repeat at one invocation. Preserve multiplicity for the recheck.
      if (!sound || sealed !== undefined || (tag === 'site' ? cells.length !== 5 || !c : cells.length !== 4))
        broken = true;
      else if (tag === 'indirect') found.indirect.push(mark);
      else found.sites.push({ ...mark, path: c });
      continue;
    }
    count++;
    if (sealed !== undefined || !sound || cells.length !== width[tag] ||
      (['item', 'ref', 'made', 'name'].includes(tag) && !kinds.has(kind))) {
      broken = true;
      continue;
    }
    if (seen.has(row)) continue;
    seen.add(row);
    if (tag === 'gap') found.gaps.push({ ...mark, reason: c });
    else if (tag === 'lost') found.lost.push({ ...mark, reason: c });
    else if (tag === 'scope') found.scopes.push(mark);
    else if (tag === 'name') found.visible.push({ ...mark, name: c, kind: d as Kind, path: e });
    else found[tag === 'item' ? 'items' : tag === 'ref' ? 'refs' : 'made'].push({ ...mark, kind: c as Kind, path: d });
  }
  found.complete = !broken && sealed === String(count);
  return found;
}

const last = (path: string) => path.split('::').at(-1)!;

// Whether the rows can be about these very sources. A declaration has to spell its own name.
export function fits(found: Evidence, input: Map<string, string>) {
  const texts = new Map([...input].map(([name, text]) => [name, Buffer.from(text)]));
  const inside = (it: Mark) => it.start + it.length <= (texts.get(it.module)?.length ?? -1);
  const text = (it: Mark) => texts.get(it.module)!.toString('utf8', it.start, it.start + it.length);
  const { items, refs, made, gaps, lost, scopes, visible } = found;
  // `delta` ends each text with one more line break, which a whole file's scope then includes.
  const scoped = (it: Mark) => inside({ ...it, length: Math.max(it.length - 1, 0) });
  return [items, refs, made, gaps, lost, found.sites, found.indirect].every((list) => list.every(inside)) &&
    [scopes, visible].every((list) => (list as Mark[]).every(scoped)) &&
    items.every((it) => it.path !== '' && (it.kind === 'variant' ? /#\d+$/.test(it.path) : text(it) === last(it.path))) &&
    refs.every((it) => /^[\p{L}_][\p{L}\p{N}_]*$/u.test(text(it)));
}

// A method and the function it calls are one declaration, seen from two kinds of use.
const same = (a: Named, b: { path: string }) => a.path !== '' && a.path === b.path;
const at = (mark: Mark, module: string, byte: number) =>
  mark.module === module && mark.start <= byte && byte < mark.start + mark.length;

export type Lookup =
  | { state: 'exact'; target: Named; declaration?: Named }
  // The driver saw the name but no single identity, or it left the name out.
  | { state: 'unsettled'; reason: string }
  | { state: 'unseen' };

export function lookup(found: Evidence, module: string, byte: number): Lookup {
  const hits = [...found.items, ...found.refs].filter((it) => at(it, module, byte));
  const targets = new Set(hits.map((it) => it.path));
  if (targets.size > 1) return { state: 'unsettled', reason: 'several targets' };
  const gap = found.gaps.find((it) => at(it, module, byte) );
  if (gap) return { state: 'unsettled', reason: gap.reason };
  const [target] = hits;
  if (!target) return { state: 'unseen' };
  if (!target.path) return { state: 'unsettled', reason: target.kind };
  const declarations = found.items.filter((it) => same(it, target));
  return { state: 'exact', target, declaration: declarations.length === 1 ? declarations[0] : undefined };
}

export const uses = (found: Evidence, path: string) => found.refs.filter((it) => it.path === path);

// `undefined` where the driver didn't ask, so that a caller can fall back.
export function visible(found: Evidence, module: string, byte: number, prefix: string) {
  // An inline module is inside its file's, so the shortest one that holds the cursor is its own.
  const [scope] = found.scopes.filter((it) => it.module === module && it.start <= byte && byte <= it.start + it.length)
    .sort((a, b) => a.length - b.length);
  if (!scope) return;
  const names = new Map<string, Evidence['visible']>();
  for (const it of found.visible) {
    if (it.module !== module || it.start !== scope.start || it.length !== scope.length || !it.name.startsWith(prefix)) continue;
    // `a::b` completes one segment at a time.
    if (it.name.slice(prefix.length).includes('::')) continue;
    names.set(it.name, [...(names.get(it.name) ?? []), it]);
  }
  return [...names].filter(([, hits]) => new Set(hits.map((it) => it.path)).size === 1)
    .map(([, [hit]]) => hit);
}

export type Edit = Mark & { text: string };
export type Block = { file: string; start: number; reason: string };
export type Plan = {
  target: Named; name: string; text: string; edits: Edit[]; kept: number; blocks: Block[];
};

const renamed = new Set<Kind>(['function', 'type', 'const', 'static']);
const reserved = new Set(('abstract alias as async await become box break const continue crate do dyn else enum ' +
  'extern false final finally fn for ghost if impl in let level loop macro match mod move mut override pin priv ' +
  'pub ref return Self self static struct super trait true try type typeof union unsafe unsized use virtual ' +
  'where while yield').split(' '));

// The usual ways to say that a tool writes the file.
const generated = /@generated\b|\bDO NOT EDIT\b/;

// Every token that spells the old name must have an identity. One without any refuses the preview.
export function plan(
  found: Evidence, files: { name: string; file: Source }[], target: Named, text: string,
): Plan | string {
  if (!found.complete) return 'The compiler report is incomplete';
  const declarations = found.items.filter((it) => same(it, target));
  if (declarations.length !== 1) return 'The declaration is outside this crate or was generated';
  const [declared] = declarations;
  if (!renamed.has(declared.kind)) return 'Preview supports functions, types, constants and statics, not a ' + declared.kind;
  const name = last(declared.path);
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(text) || text === '_' || reserved.has(text)) return 'Enter a valid name';
  if (text === name) return 'The name is unchanged';
  const owner = declared.path.slice(0, -name.length - 2);
  if (found.items.some((it) => it.kind === 'trait' && it.path === owner) || /-for-/.test(last(owner)))
    return 'A trait member needs matching changes in every implementation';
  if (declared.kind === 'function' && /^src\/(main|lib)\.rt$/.test(declared.module) &&
    name === 'main' && !owner.includes('::'))
    return 'main is the entry point';

  const result: Plan = { target: declared, name, text, edits: [], kept: 0, blocks: [] };
  const marks = new Map<string, Named[]>();
  const key = (module: string, start: number) => module + '\t' + start;
  for (const it of [...found.items, ...found.refs]) {
    if (it.length !== Buffer.byteLength(name)) continue;
    const list = marks.get(key(it.module, it.start)) ?? [];
    list.push(it);
    marks.set(key(it.module, it.start), list);
  }
  // The smallest typed call that covers a name and spells it. It comes from the checked body.
  const disagrees = (module: string, start: number) => {
    const [first, ...rest] = found.sites.filter((it) => at(it, module, start) && last(it.path) === name)
      .sort((a, b) => a.length - b.length);
    return first && (first.path !== declared.path ||
      rest.some((it) => it.length === first.length && it.path !== declared.path));
  };
  const gaps = new Map(found.gaps.map((it) => [key(it.module, it.start), it.reason]));
  for (const { name: path, file } of files) {
    const block = (token: Token, reason: string) =>
      result.blocks.push({ file: path, start: byteOffset(file, token.at), reason });
    const head = file.doc.getText().slice(0, 2000).split('\n').slice(0, 10).join('\n');
    const isGenerated = generated.test(head);
    for (const token of file.tokens()) {
      const proof = !file.rt || file.inProof(token.at);
      if (proof) {
        // Generated proof names join a path with dashes, as in `impl-Node-sum-needs`.
        const parts = token.name.split(/[^\p{L}\p{N}_]+/u);
        if (parts.includes(name)) block(token, 'proof text');
        if (parts.includes(text)) block(token, 'new name in use');
        continue;
      }
      if (token.name === text) block(token, 'new name in use');
      if (token.name !== name) continue;
      const start = byteOffset(file, token.at);
      const hits = marks.get(key(path, start)) ?? [];
      const reason = gaps.get(key(path, start));
      const ours = hits.filter((it) => same(it, declared)).length;
      if (reason) block(token, 'unresolved ' + reason);
      else if (!hits.length) block(token, 'no compiler identity');
      else if (ours && ours !== hits.length) block(token, 'several targets');
      else if (ours && /^\s*(?:\(|::\s*<)/.test(file.text.slice(token.at + name.length)) &&
        disagrees(path, start)) block(token, 'disagrees with the typed call');
      else if (ours && isGenerated) block(token, 'generated file');
      else if (ours) result.edits.push({ module: path, start, length: hits[0].length, text });
      else result.kept++;
    }
  }
  if (!result.edits.some((it) => it.module === declared.module && it.start === declared.start))
    result.blocks.push({ file: declared.module, start: declared.start, reason: 'declaration not found in source' });
  return result;
}

export function apply(input: Map<string, string>, edits: Edit[]) {
  const next = new Map(input);
  for (const [module, source] of input) {
    const own = edits.filter((it) => it.module === module).sort((a, b) => a.start - b.start);
    if (!own.length) continue;
    const bytes = Buffer.from(source), parts = [];
    let from = 0;
    for (const { start, length, text } of own) {
      if (start < from) throw Error('Overlapping edits');
      parts.push(bytes.subarray(from, start), Buffer.from(text));
      from = start + length;
    }
    next.set(module, Buffer.concat([...parts, bytes.subarray(from)]).toString());
  }
  return next;
}

// Compare the clean recheck with the first report, name by name. An edit may only move bytes and
// rename the one declaration, so any use that now means something else shows up here.
export function changedMeaning(before: Evidence, after: Evidence, { edits }: Pick<Plan, 'edits'>) {
  if (!after.complete) return 'incomplete recheck';
  const sorted = [...edits].sort((a, b) => a.start - b.start);
  const move = (mark: Mark) => {
    let { start, length } = mark;
    for (const it of sorted) {
      if (it.module !== mark.module) continue;
      const grown = Buffer.byteLength(it.text) - it.length;
      if (it.start < mark.start) start += grown;
      else if (it.start < mark.start + mark.length) length += grown;
    }
    return [mark.module, start, length].join('\t');
  };
  const place = (mark: Mark) => [mark.module, mark.start, mark.length].join('\t');
  const declared = new Map(after.items.map((it) => [place(it) + '\t' + it.kind, it.path]));
  if (after.items.length !== before.items.length) return 'declarations changed';
  const paths = new Map<string, string>();
  for (const it of before.items) {
    const path = declared.get(move(it) + '\t' + it.kind);
    if (path === undefined) return 'declaration moved: ' + it.path;
    if (paths.has(it.path) && paths.get(it.path) !== path) return 'declarations merged: ' + it.path;
    paths.set(it.path, path);
  }
  if (new Set(paths.values()).size !== paths.size) return 'declarations merged';
  const calls = (report: Evidence, where: (mark: Mark) => string, renamed: (path: string) => string) =>
    [...report.sites.map((it) => [where(it), renamed(it.path)].join('\t')),
      ...report.indirect.map((it) => where(it))].sort().join('\n');
  if (calls(before, move, (path) => paths.get(path) ?? path) !== calls(after, place, (path) => path))
    return 'a typed call changed target or position';
  const rows = (list: Named[], where: (mark: Mark) => string, path: (path: string) => string) =>
    list.map((it) => [where(it), it.kind, path(it.path)].join('\t')).sort();
  for (const list of ['refs', 'made'] as const) {
    const old = rows(before[list], move, (path) => paths.get(path) ?? path);
    const next = rows(after[list], place, (path) => path);
    const wrong = old.find((row, i) => row !== next[i]);
    if (old.length !== next.length || wrong) return 'a name changed meaning: ' + (wrong ?? 'new use').replaceAll('\t', ' ');
  }
  const gaps = (list: Evidence['gaps'], where: (mark: Mark) => string) =>
    list.map((it) => where(it) + '\t' + it.reason).sort().join('\n');
  if (gaps(before.gaps, move) !== gaps(after.gaps, place) || gaps(before.lost, move) !== gaps(after.lost, place)) return 'unresolved names changed';
}
