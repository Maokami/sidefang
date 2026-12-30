import fs from 'node:fs';
import { join } from 'node:path';
import * as portable from './portable';

export function load(path: string) {
  return portable.instantiate(new WebAssembly.Module(fs.readFileSync(path)));
}

let runner: ReturnType<typeof load> | undefined;
function run(input: string) {
  return (runner ??= load(join(__dirname, '../../engine/sidefang.wasm')))(input);
}
const batch = (records: string[][]) => portable.batch(run, records);

export const paths = (paths: string[]) => batch(paths.map((path) => ['@path', path]));
export const match = (queries: string[], candidates: string[]) => {
  const buckets = new Map<string, string[]>();
  for (const name of candidates) {
    const key = name.split(/[-.]/)[0];
    const bucket = buckets.get(key);
    if (bucket) bucket.push(name);
    else buckets.set(key, [name]);
  }
  const rows = queries.map((q) => {
    const bucket = buckets.get(q.split(/[-.]/)[0]) || [];
    return [q, ...bucket.filter((name) => q.startsWith(name)), ''];
  });
  return batch(rows).map((line, i) => {
    const [code, name] = line.split('\t');
    const kind = Number(code);
    if (kind === 0 || kind === 255) return { kind, name: undefined };
    if (!Number.isInteger(kind) || kind < 1 || kind > 12 || !name || !rows[i].includes(name, 1))
      throw new Error('Invalid Sidefang match');
    return { kind, name };
  });
};

export const step = (name: string) => batch([['@step', name]])[0].split('\t');

export function dependents(root: number, edges: Set<number>[]) {
  const [raw] = batch([['@impact', String(root), ...edges.map((row) => [...row].join(','))]]);
  const parents = new Map<number, number>();
  for (const pair of raw.split(',').filter(Boolean)) {
    const [id, parent] = pair.split(':').map(Number);
    if (
      parents.has(id) ||
      (id === root ? parent !== root : !parents.has(parent) || !edges[parent].has(id))
    )
      throw Error('Invalid impact path');
    parents.set(id, parent);
  }
  if (!parents.has(root)) throw Error('Missing impact root');
  return parents;
}

export type BundleKey = readonly [toolchain: string, plan: string, inputs: string];

export function reuseBundle(mode: string, stored: BundleKey, requested: BundleKey) {
  const [decision] = batch([['@bundle', mode, ...stored, ...requested]]);
  return decision === 'reuse';
}

const events = { invalidate: 0, generated: 1, remaining: 2, theorem: 3, preview: 4 } as const;
const states = ['invalidated', 'generated', 'remaining', 'empty', 'detached', 'crate', 'failed', 'preview'] as const;
type Scope = { revision: number; owner: number };

// Owner zero is the crate. Positive ordinals identify functions in this graph.
export function evidence(
  live: Scope, issued: Scope, event: keyof typeof events, attached: boolean, count: number,
) {
  const inputs = [live.revision, live.owner, issued.revision, issued.owner, events[event], Number(attached), count];
  if (!inputs.every((n) => Number.isSafeInteger(n) && n >= 0)) throw Error('Invalid evidence scope');
  const [raw] = batch([['@evidence', ...inputs.map(String)]]);
  if (!/^[0-7]$/.test(raw)) throw Error('Invalid evidence decision');
  return states[Number(raw)];
}

const receiptStates = ['new', 'checking', 'recorded', 'retired'] as const;
export function receiptState(
  prior: typeof receiptStates[number], event: 'begin' | 'complete', same: boolean, verdict?: unknown,
) {
  const verdictCode = states.findIndex(state => state === verdict);
  const [raw] = batch([['@receipt', String(receiptStates.indexOf(prior)), event === 'begin' ? '1' : '2',
    same === true ? '1' : '0', String(Math.max(0, verdictCode))]]);
  if (!/^[1-3]$/.test(raw)) throw Error('Invalid receipt decision');
  return receiptStates[Number(raw)];
}

// Preserve the order established by the ordinary trial. Sorting could hide
// a worker that returned diagnostics for a different sequence of answers.
export function admitTrial(
  expected: number, received: number, lines: number[], actual: number[], sameSource: boolean,
): boolean {
  if (![expected, received].every(n => Number.isSafeInteger(n) && n >= 0)) return false;
  const exact = lines.length === actual.length && new Set(lines).size === lines.length &&
    Array.from(lines).every((line, i) => Number.isSafeInteger(line) && line >= 0 && actual[i] === line);
  const [decision] = batch([['@trial', String(expected), String(received), String(lines.length),
    exact ? '1' : '0', sameSource === true ? '1' : '0']]);
  return decision === 'allow';
}

export function reviewMatches(sameRevision: boolean, sameScope: boolean, sameTool: boolean) {
  const flags = [sameRevision, sameScope, sameTool].map(value => value === true ? '1' : '0');
  return batch([['@review', ...flags]])[0] === 'allow';
}

const argumentStates = ['missing', 'unique', 'ambiguous', 'incomplete'] as const;

type ArgumentState = typeof argumentStates[number];
let argumentTable: ArgumentState[] | undefined;

// The search stops at the second match. Load all six decisions from the
// bundled engine in one call, including scans with incomplete evidence.
export function argumentChoice(count: number, uncertain: boolean): ArgumentState {
  if (!Number.isInteger(count) || count < 0 || count > 2 || typeof uncertain !== 'boolean')
    throw Error('Invalid argument evidence');
  argumentTable ??= batch(['0', '1', '2'].flatMap(n =>
    [['@argument', n, '0'], ['@argument', n, '1']])).map(raw => {
      if (!/^[0-3]$/.test(raw)) throw Error('Invalid argument choice');
      return argumentStates[Number(raw)];
    });
  return argumentTable[2 * count + Number(uncertain)];
}

export function admitPreview(missing: number, supplied: number, choices: number) {
  const counts = [missing, supplied, choices];
  if (!counts.every(n => Number.isSafeInteger(n) && n >= 0)) return false;
  return batch([['@preview', ...counts.map(String)]])[0] === 'allow';
}

// Cursor moves often ask about the same timeline. Remember just the last
// numeric input batch. No goal names, bindings or proof evidence cross requests.
let lastOccurrences: { key: string; allowed: readonly boolean[] } | undefined;

export function admitOccurrences(lower: number, upper: number,
    rows: { count: number; sourced: boolean; line: number }[]) {
  const valid = (n: number) => Number.isInteger(n) && n >= 0 && n <= 0xffffffff;
  if (!valid(lower) || !valid(upper)) return rows.map(() => false);
  const inputs = rows.map(({ count, sourced, line }) =>
    ['@occurrence', valid(count) ? String(count) : '0', sourced === true ? '1' : '0',
      valid(line) ? String(line) : '0', String(lower), String(upper)]);
  const key = inputs.length <= 1024 ? JSON.stringify(inputs) : undefined;
  if (key && lastOccurrences?.key === key) return lastOccurrences.allowed;
  const allowed = Object.freeze(batch(inputs).map(raw => raw === 'allow'));
  if (key) lastOccurrences = { key, allowed };
  return allowed;
}

export function lemmaRanks(rows: { shape: boolean; head: boolean; argument: boolean }[]) {
  return batch(rows.map(({ shape, head, argument }) =>
    ['@rank', ...[shape, head, argument].map(value => value === true ? '1' : '0')])).map(raw => {
    if (!/^[0-5]$/.test(raw)) throw Error('Invalid lemma rank');
    return Number(raw);
  });
}

const outcomes = ['inconclusive', 'passed', 'rejected'] as const;

export function candidateOutcome(attached: boolean, passed: boolean, atCandidate: boolean) {
  const signals = [attached, passed, atCandidate];
  if (!signals.every(value => typeof value === 'boolean')) throw Error('Invalid candidate signals');
  const [raw] = batch([['@outcome', ...signals.map(value => value ? '1' : '0')]]);
  if (!/^[0-2]$/.test(raw)) throw Error('Invalid candidate outcome');
  return outcomes[Number(raw)];
}

export type CandidateTicket = Scope & { crate: number; attempt: number };

export function authorizeCandidate(
  live: CandidateTicket, issued: CandidateTicket, attached: boolean, passed: boolean, apply: boolean,
): boolean {
  const fields = (t: CandidateTicket) => [t.crate, t.revision, t.owner, t.attempt];
  const ids = [...fields(live), ...fields(issued)];
  if (!ids.every(n => Number.isInteger(n) && n >= 0 && n <= 0xffffffff)) return false;
  const flags = [attached, passed, apply].map(value => value === true ? '1' : '0');
  const [decision] = batch([['@candidate', ...ids.map(String), ...flags]]);
  return decision === 'allow';
}

export const guide = (operation: string, fields: string[]) => portable.guide(run, operation, fields);
export const compareTerms = (base: string[], current: string[], owner = '', next = '') =>
  portable.compareTerms(run, base, current, owner, next);

export function cursorSite(point: bigint, sites: { start: bigint; end: bigint; macro: boolean }[]) {
  if (!sites.length) return;
  const [raw] = batch([['@cursor', String(point), ...sites.flatMap(({ start, end, macro }, i) =>
    [String(start), String(end), String(macro ? 0 : i + 1)])]]);
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || String(id) !== raw || id < 0 || id > sites.length || (id && sites[id - 1].macro))
    throw Error('Invalid cursor decision');
  return id ? id - 1 : undefined;
}

export function originRanks(point: number, lo: number, hi: number, entries: {
  span?: { start: number; end: number }; focus?: { start: number; end: number };
}[]) {
  return batch(entries.map(({ span, focus }) => {
    if (!span) throw Error('Missing origin span');
    return ['@origin', ...[point, lo, hi, span.start, span.end, focus?.start ?? 0, focus?.end ?? 0].map(String)];
  })).map(raw => {
    if (!/^[012]$/.test(raw)) throw Error('Invalid origin rank');
    return Number(raw);
  });
}
