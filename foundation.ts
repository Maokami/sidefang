import { originRanks } from './engine/host';
import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';

type Row = Record<string, unknown>;

function requireField(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error('Foundation report: ' + message);
}

function row(value: unknown): Row {
  requireField(value && typeof value === 'object' && !Array.isArray(value), 'expected an object');
  return value as Row;
}

function name(value: unknown): string {
  requireField(typeof value === 'string' && value.trim(), 'expected nonempty text');
  return value;
}

function integer(value: unknown, min = 0): number {
  requireField(typeof value === 'number' && Number.isSafeInteger(value) && value >= min, 'invalid integer');
  return value;
}

type Bytes = { start: number; end: number };
type Site = Bytes & { file: string };

export type FoundationObligation = {
  function: string;
  goal: string;
  answered: boolean;
  span?: Site;
  focus?: Bytes;
  precision?: 'operation' | 'statement' | 'macro' | 'function';
};

function bytes(value: unknown): Bytes {
  const r = row(value);
  const start = integer(r.start);
  return { start, end: integer(r.end, start + 1) };
}

function obligation(value: unknown): FoundationObligation {
  const r = row(value);
  const { answered, precision } = r;
  const base = { function: name(r.function), goal: name(r.goal), answered: flag(answered) };
  if (r.span == null) {
    requireField(r.focus == null, 'focus without span');
    return base;
  }
  requireField(precision === 'operation' || precision === 'statement' || precision === 'macro' || precision === 'function', 'unknown precision');
  const span = { file: name(row(r.span).file), ...bytes(r.span) };
  const focus = r.focus == null ? undefined : bytes(r.focus);
  requireField(!focus || (span.start <= focus.start && focus.end <= span.end), 'focus outside span');
  return { ...base, precision, span, focus };
}

export function parseFoundationObligations(json: string) {
  const r = row(JSON.parse(json));
  requireField(r.format === 1 && Array.isArray(r.obligations), 'unsupported obligations format');
  const crate = r.crate === undefined ? undefined : name(r.crate);
  const files = r.files === undefined ? undefined : new Map<string, string>();
  if (files) {
    requireField(Array.isArray(r.files), 'invalid file list');
    for (const value of r.files) {
      const item = row(value);
      const file = name(item.file);
      requireField(!files.has(file), 'duplicate file digest');
      const hash = name(item.sha256);
      requireField(/^[a-f0-9]{64}$/i.test(hash), 'invalid SHA-256');
      files.set(file, hash.toLowerCase());
    }
  }
  return { source: 'foundation/obligations-draft', format: 1, crate, files, obligations: r.obligations.map(obligation) } as const;
}

export type FoundationGoalKey = Pick<FoundationObligation, 'function' | 'goal'>;

type Selection = {
  status: 'focus' | 'span' | 'none' | 'missing-digest' | 'stale' | 'ambiguous';
  goals: FoundationObligation[];
};

// The legacy handwritten report used a separate digest. It cannot override a manifest.
export function selectFoundationGoals(
  report: ReturnType<typeof parseFoundationObligations>, file: string, source: Uint8Array,
  query: number | FoundationGoalKey, sha256?: string,
): Selection {
  if (sha256 !== undefined) requireField(typeof sha256 === 'string' && /^[a-f0-9]{64}$/i.test(sha256), 'invalid SHA-256');
  const digest = report.files ? report.files.get(file) : sha256?.toLowerCase();
  if (!digest) return { status: 'missing-digest', goals: [] };
  if ((sha256 && digest !== sha256.toLowerCase()) || createHash('sha256').update(source).digest('hex') !== digest)
    return { status: 'stale', goals: [] };

  const boundary = (i: number) => i === source.length || (i < source.length && (source[i] & 0xc0) !== 0x80);
  const valid = (r: Bytes) => boundary(r.start) && boundary(r.end);
  requireField(isUtf8(source), 'invalid UTF-8 source');
  if (typeof query !== 'number') {
    const owner = name(query.function), field = name(query.goal);
    const matches = report.obligations.filter(o => o.function === owner && o.goal === field);
    if (matches.length > 1) return { status: 'ambiguous', goals: [] };
    const [goal] = matches;
    if (goal?.span?.file !== file) return { status: 'none', goals: [] };
    requireField(valid(goal.span) && (!goal.focus || valid(goal.focus)), 'invalid UTF-8 range');
    return { status: goal.focus ? 'focus' : 'span', goals: matches };
  }
  const hit = (r: Bytes) => r.start <= query && query < r.end;
  requireField(boundary(integer(query)), 'invalid UTF-8 cursor');
  const enclosing: FoundationObligation[] = [];
  let start = 0, end = source.length;
  for (const o of report.obligations) {
    const { span, focus } = o;
    if (!span || span.file !== file) continue;
    requireField(valid(span) && (!focus || valid(focus)), 'invalid UTF-8 range');
    if (!hit(span)) continue;
    enclosing.push(o);
    start = Math.max(start, span.start);
    end = Math.min(end, span.end);
  }
  if (!enclosing.length) return { status: 'none', goals: [] };
  // A smallest enclosing span must be contained in every hit. Crossing ranges can have no such hit.
  const ranks = originRanks(query, start, end, enclosing);
  const focused = enclosing.filter((_, i) => ranks[i] === 2);
  if (focused.length) return { status: 'focus', goals: focused };
  const goals = enclosing.filter((_, i) => ranks[i] === 1);
  return { status: goals.length ? 'span' : 'ambiguous', goals };
}

function list<T>(value: unknown, read: (item: unknown) => T): T[] {
  requireField(Array.isArray(value), 'expected a list');
  return value.map(read);
}

function optional<T>(value: unknown, read: (item: unknown) => T) {
  return value === undefined ? undefined : read(value);
}

function flag(value: unknown): boolean {
  requireField(typeof value === 'boolean', 'expected a boolean');
  return value;
}

function place(r: Row) {
  if (r.file === null && r.line === null && r.column === null) {
    requireField(r.exact_to == null, 'precision without a location');
    return { file: null, line: null, column: null };
  }
  return { file: name(r.file), line: integer(r.line, 1), column: integer(r.column, 1) };
}

function proveGoal(r: Row) {
  const { status } = r;
  requireField(status === 'open' || status === 'refused' || status === 'timed_out', 'unknown goal status');
  const precision = r.exact_to ?? null;
  requireField(precision === 'line' || precision === 'function' || precision === null, 'invalid goal precision');
  const facts = list(r.facts, item => {
    const fact = row(item);
    return { name: name(fact.name), text: name(fact.text), given: flag(fact.given) };
  });
  return {
    ...place(r), id: integer(r.id), crate: name(r.crate), declaration: name(r.declaration),
    name: name(r.name), message: name(r.message), status, facts, exact_to: precision,
  } as const;
}

function diagnostic(r: Row) {
  const { severity } = r;
  requireField(severity === 'error' || severity === 'warning', 'invalid severity');
  const precision = r.exact_to ?? null;
  requireField(precision === 'column' || precision === null, 'invalid diagnostic precision');
  return {
    ...place(r), id: integer(r.id), crate: r.crate == null ? null : name(r.crate),
    severity, message: name(r.message), exact_to: precision,
  } as const;
}

function coveredFunction(item: unknown) {
  const r = row(item);
  const line = integer(r.line, 1), column = integer(r.column, 1);
  const end_line = integer(r.end_line, line);
  return {
    crate: name(r.crate), declaration: name(r.declaration), file: name(r.file),
    line, column, end_line, end_column: integer(r.end_column, end_line === line ? column + 1 : 1),
  };
}

function finished(r: Row, goals: number, errors: number) {
  const { verdict, message } = r;
  requireField(verdict === 'proved' || verdict === 'refused' || verdict === 'timed_out' || verdict === 'failed',
    'unknown verdict');
  requireField(message === null || typeof message === 'string', 'invalid final message');
  const exit_status = integer(r.exit_status);
  requireField(r.goals === goals && r.errors === errors, 'diagnostic count mismatch');
  requireField(verdict === 'proved' ? !exit_status && !errors && !goals
    : exit_status && r.checked === undefined && r.checked_may_lack === undefined, 'inconsistent verdict');
  if (r.errors_found !== undefined || r.errors_listed !== undefined) {
    requireField(integer(r.errors_found) > integer(r.errors_listed) && verdict !== 'proved', 'invalid error totals');
  }
  const names = (value: unknown) => list(value, name);
  const tests = (item: unknown) => {
    const t = row(item);
    return { package: name(t.package), tests: integer(t.tests),
      may_be_more: optional(t.may_be_more, flag) };
  };
  return {
    verdict, exit_status, message, goals, errors,
    checked: r.checked === undefined ? undefined : list(r.checked, coveredFunction),
    checked_may_lack: optional(r.checked_may_lack, flag),
    axioms: optional(r.axioms, names),
    assumed: optional(r.assumed, names),
    assumed_may_lack: optional(r.assumed_may_lack, flag),
    taken: optional(r.taken, names),
    alone: optional(r.alone, names),
    unconfined: optional(r.unconfined, integer),
    without_contract: optional(r.without_contract, integer),
    tests_not_run: optional(r.tests_not_run, integer),
    tests_not_run_may_be_more: optional(r.tests_not_run_may_be_more, flag),
    tests_not_proved: r.tests_not_proved === undefined ? undefined : list(r.tests_not_proved, tests),
    left_out: optional(r.left_out, integer),
    errors_found: optional(r.errors_found, integer),
    errors_listed: optional(r.errors_listed, integer),
    contract_warnings: optional(r.contract_warnings, integer),
    contract_lint_skipped: optional(r.contract_lint_skipped, flag),
  } as const;
}

export function parseFoundationProve(jsonl: string) {
  const goals: ReturnType<typeof proveGoal>[] = [];
  const diagnostics: ReturnType<typeof diagnostic>[] = [];
  let summary: ReturnType<typeof finished> | undefined;
  let errors = 0;
  let leftOut: number | undefined;
  for (const line of jsonl.split('\n')) {
    if (!line.trim()) continue;
    requireField(!summary, 'data after prove-finished');
    const r = row(JSON.parse(line));
    requireField(r.version === 1, 'unsupported prove version');
    switch (name(r.reason)) {
      case 'goal':
      case 'error':
        requireField(r.id === goals.length + diagnostics.length, 'unexpected diagnostic id');
        if (r.reason === 'goal') goals.push(proveGoal(r));
        else {
          diagnostics.push(diagnostic(r));
          if (r.severity === 'error') errors++;
        }
        break;
      case 'left-out':
        requireField(leftOut === undefined, 'duplicate left-out count');
        leftOut = integer(r.count, 1);
        break;
      case 'prove-finished':
        summary = finished(r, goals.length, errors);
        requireField(summary.left_out === leftOut, 'left-out count mismatch');
        break;
    }
  }
  requireField(summary, 'missing prove-finished');
  return { source: 'foundation/prove', version: 1, freshness: 'unknown', goals, diagnostics, summary } as const;
}
