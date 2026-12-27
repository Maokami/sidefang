import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { Range } from 'vscode-languageserver/node';
import { anttBoundary } from './language';
import { replacementRange } from './trialIssues';

const integer = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0 && Number(n) < 2 ** 32;
const text = (s: unknown): s is string => typeof s === 'string' && s.length <= 65536;
const list = (v: unknown, limit = 4096): v is unknown[] => Array.isArray(v) && v.length <= limit;
type Span = [number, number];
type Json = Record<string, unknown>;

// One term, wrapped so that the checker itself judges it against the hole.
export type Application = { file: string; text: string; from: number; to: number; term: string };
export type State = { id: string; name?: string; claim: string; context: string[] };
export type Named = { text: string; kind: string; items: string[] };
export type ApplicationEvidence = {
  // `fits` is the checker's answer for a finished term at this hole. It is not a theorem.
  // `goals` lists what is still open inside an unfinished one, and says nothing about its fit.
  kind: 'fits' | 'goals' | 'refused' | 'undecided';
  reason?: string;
  before: State[];
  after: State[];
  names: Named[];
  expected?: string;
  actual?: string;
  message?: string;
};

export function application(file: string, original: string, range: Range, term: string): Application | undefined {
  // The delimiters must keep enclosing exactly the term that was typed.
  if (!term.trim() || /[\r\n\0]|\{!|!\}|--|\{-|-\}/.test(term)) return;
  const lines = original.split('\n');
  const line = lines[range.start.line];
  if (line === undefined) return;
  const probe = '{! ' + term.trim() + ' !}';
  lines[range.start.line] = line.slice(0, range.start.character) + probe + line.slice(range.end.character);
  const overlay = lines.join('\n');
  replacementRange(original, overlay, range);
  const from = Buffer.byteLength(lines.slice(0, range.start.line).map((l) => l + '\n').join('') +
    line.slice(0, range.start.character));
  return { file, text: overlay, from, to: from + Buffer.byteLength(probe), term: term.trim() };
}

function fail(what: string): never {
  throw Error('Unusable application report · ' + what);
}

function object(value: unknown, what: string): Json {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(what);
  return value as Json;
}

function span(value: unknown): Span | undefined {
  if (value === null) return;
  if (!list(value, 2) || value.length !== 2 || !value.every(integer) || value[0] > value[1]) fail('span');
  return value as Span;
}

function shown(value: unknown): string | undefined {
  if (value === null || value === undefined) return;
  const { glued } = object(value, 'term');
  if (!text(glued)) fail('term');
  return glued;
}

function state(goal: Json): State | undefined {
  const { id, name, context } = goal;
  if (!text(id) || !(name === null || text(name)) || !list(context)) fail('goal');
  const claim = shown(goal.goal);
  const entries = context.map((value) => {
    const entry = object(value, 'context');
    if (!text(entry.name) || typeof entry.in_scope !== 'boolean') fail('context');
    const type = shown(entry.type);
    return entry.in_scope ? entry.name + (type ? ' : ' + type : '') : undefined;
  });
  if (claim === undefined) return;
  return {
    id, ...(name === null ? {} : { name }), claim,
    context: entries.filter((entry) => entry !== undefined),
  };
}

// `antt_elab::artifact::sha256` hashes a little-endian 64-bit length before the bytes.
export function sourceDigest(source: Buffer) {
  const length = Buffer.alloc(8);
  length.writeBigUInt64LE(BigInt(source.length));
  return 'sha256:' + createHash('sha256').update(length).update(source).digest('hex');
}

// The report covers one module check. Everything the checker leaves open stays
// undecided here, and a report about another text is an error.
export function readApplication(json: string, asked: Application, module: string): ApplicationEvidence {
  const bytes = Buffer.from(asked.text);
  const report = object(JSON.parse(json), 'report');
  const same = (at: Span | undefined, from: number, to: number) => at?.[0] === from && at[1] === to;
  if (report.schema !== 'sidefang.application.v1' || report.module !== module) fail('schema or module');
  if (report.source !== sourceDigest(bytes)) fail('another source');
  if (!same(span(report.asked), asked.from, asked.to) || !same(span(report.placed), asked.from, asked.to))
    fail('another place');
  if (typeof report.stopped !== 'boolean' || !integer(report.faults) || !integer(report.unusable) || !integer(report.strays) ||
      !list(report.decls) || !list(report.names)) fail('module');
  const inner: Span = [asked.from + 3, asked.to - 3];
  const names = report.names.map((value): Named | undefined => {
    const row = object(value, 'name');
    const at = span(row.span);
    if (!text(row.kind) || !list(row.items, 256) || !row.items.every(text)) fail('name');
    if (!at || at[0] < inner[0] || at[1] > inner[1]) return;
    return { text: bytes.subarray(...at).toString(), kind: row.kind, items: row.items };
  }).filter((name) => name !== undefined);
  const none = { before: [], after: [], names };
  const undecided = (reason: string, found: Partial<ApplicationEvidence> = {}): ApplicationEvidence =>
    ({ ...none, ...found, kind: 'undecided', reason });
  if (report.stopped) return undecided('the checker stopped before the end of the module');
  if (report.faults || report.unusable) return undecided('the checker reported a fault of its own');
  if (report.decls.length !== 1 || report.strays) return undecided('the term is not inside one declaration');

  const decl = object(report.decls[0], 'declaration');
  if (!list(decl.goals) || !list(decl.unjudged) || !list(decl.errors) || !integer(decl.obligations) ||
      !text(decl.name) || !text(decl.status)) fail('declaration');
  const branches: Json[] = [];
  const nested: Json[] = [];
  let strays = 0;
  for (const value of decl.goals) {
    const goal = object(value, 'goal');
    const at = span(goal.span);
    if (same(at, asked.from, asked.to)) branches.push(goal);
    else if (at && at[0] >= inner[0] && at[1] <= inner[1]) nested.push(goal);
    else strays++;
  }
  const all = [...branches, ...nested];
  if (new Set(all.map((goal) => goal.id)).size !== all.length) fail('repeated goal');
  if (all.some((goal) => typeof goal.counted !== 'boolean' || typeof goal.cut !== 'boolean')) fail('goal');
  const before = branches.map(state);
  const after = nested.map(state);
  const seen = {
    before: before.filter((it) => it !== undefined), after: after.filter((it) => it !== undefined),
  };
  // Later goals belong to a step only once the checker has taken that step.
  const only = { before: seen.before };
  if (!branches.length || strays) return undecided('the checker reported no goal for this term');
  if (all.some((goal) => goal.counted || goal.cut) || before.includes(undefined))
    return undecided('the checker left a goal out or stopped at a limit', only);
  if (decl.unjudged.length || branches.some((goal) => goal.probe === null))
    return undecided('the checker did not judge this term', only);

  const probes = branches.map((goal) => object(goal.probe, 'probe'));
  if (probes.some(({ fits }) => typeof fits !== 'boolean')) fail('probe');
  const refused = probes.find(({ fits }) => !fits);
  if (refused) {
    const { kind, expected, actual } = object(refused.refusal, 'refusal');
    if (!text(kind) || !(refused.error === null || text(refused.error))) fail('refusal');
    return {
      // Goals inside a refused term belong to no accepted step.
      ...none, before: seen.before, kind: 'refused', reason: kind,
      ...(text(expected) ? { expected } : {}), ...(text(actual) ? { actual } : {}),
      ...(refused.error ? { message: refused.error as string } : {}),
    };
  }
  for (const probe of probes) {
    if (probe.error !== null || probe.refusal !== undefined)
      return undecided('the checker returned inconsistent evidence', only);
    if (probe.unchecked !== undefined)
      return undecided(text(probe.unchecked) ? probe.unchecked : 'part of the term was not checked', only);
    if (probe.owed !== undefined) return undecided('a comparison waits for another hole', only);
    if (probe.abridged !== undefined) return undecided('the checker shortened its answer', only);
  }
  if (all.some((goal) => goal.unreachable !== null))
    return undecided('a branch of this hole is unreachable', only);
  // A judged hole leaves its declaration open. Any other state contradicts the probe.
  if (decl.status !== 'has-holes' || decl.errors.length || decl.obligations)
    return undecided('the declaration around this term has another problem', only);
  // A probe can fit a type while an argument is still a hole. Require the
  // checker to account for every written hole before displaying its effect.
  for (const { index } of asked.term.matchAll(/\?/g)) {
    if (!anttBoundary(asked.term[index - 1])) continue;
    let end = index + 1;
    while (!anttBoundary(asked.term[end])) end++;
    const start = inner[0] + Buffer.byteLength(asked.term.slice(0, index));
    const stop = start + Buffer.byteLength(asked.term.slice(index, end));
    if (!nested.some((goal) => same(span(goal.span), start, stop)))
      return undecided('the checker omitted an inner hole', only);
  }
  if (!nested.length) return { ...none, ...only, kind: 'fits' };
  if (after.includes(undefined)) return undecided('the checker left a goal out or stopped at a limit', only);
  // The report has no link from a later goal back to one of several branches.
  if (branches.length > 1) return undecided('the checker does not say which branch left which goal', only);
  return { ...none, ...seen, kind: 'goals' };
}

export function proofModule(crate: string, file: string) {
  const name = /^proofs\/((?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+)\.antt$/.exec(file)?.[1];
  if (!name || /^(Impls|Invariants)(\/|$)/.test(name)) return;
  return ('Rattle-' + crate + '-crate-proofs.' + name.replaceAll('/', '.')).replace(/\.Lib$/, '');
}

export function observerBuild() {
  const build = process.env.SIDEFANG_APPLICATION_BUILD;
  return build && path.isAbsolute(build) ? build : undefined;
}

export async function observeApplication(
  build: string, toolchain: string, dir: string, args: string[], prefix: string,
  asked: Application, signal: AbortSignal,
) {
  const [crate, ...deps] = args;
  const module = proofModule(crate, asked.file);
  if (!module) return;
  return await new Promise<ApplicationEvidence>((resolve, reject) => {
    const stop = () => child.kill();
    const child = execFile(path.join(__dirname, '../tools/run-application.sh'),
      [build, toolchain, dir, asked.file, String(asked.from), String(asked.to), crate, prefix, ...deps],
      { timeout: 120000, maxBuffer: 2 * 1024 * 1024 },
      (error, stdout, stderr) => {
        signal.removeEventListener('abort', stop);
        if (signal.aborted) return reject(Error('Trial superseded'));
        if (error) return reject(Error((stderr.trim() || error.message).slice(-800)));
        try {
          resolve(readApplication(stdout, asked, module));
        } catch (cause) {
          reject(cause);
        }
      });
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
  });
}

const clip = (s: string) => (s.length > 400 ? s.slice(0, 399) + '…' : s);

// Say which program answered and what it did not decide.
export function describeApplication(found: ApplicationEvidence): string[] {
  const { kind, reason, before, after, names, expected, actual } = found;
  const goals = (title: string, states: State[]) => states.flatMap((it) =>
    [title + (it.name ? ' ?' + it.name : '') + ' · ' + clip(it.claim)]);
  const rows = [{
    fits: 'Checker · this term fits its hole · no theorem verdict',
    goals: 'Checker · unfinished term · ' + after.length + (after.length === 1 ? ' goal' : ' goals') + ' observed inside it',
    refused: 'Checker · this term is refused · ' + reason,
    undecided: 'Checker · undecided · ' + clip(reason ?? 'no evidence'),
  }[kind]];
  rows.push(...goals('Before', before));
  if (kind === 'goals') rows.push(...goals('After', after));
  if (expected) rows.push('Expected · ' + clip(expected));
  if (actual) rows.push('Found · ' + clip(actual));
  const global = names.filter((it) => it.items.length);
  if (global.length) rows.push('Names · ' + clip(global.map((it) =>
    it.text + ' = ' + it.items.join(' or ')).join(', ')));
  return rows;
}
