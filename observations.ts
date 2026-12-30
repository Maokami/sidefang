import { isDeepStrictEqual } from 'node:util';
import { admitOccurrences } from './engine/host';
import type { Range } from 'vscode-languageserver/node';

type Context = {
  revision: number;
  crate: string;
  owner: string;
  file: string;
  mode: 'generated' | 'remaining';
};

type Row = { name: string; line: number; missingSource?: boolean };
export type Observation = Context & {
  schema: 'proofline.goal-link.v1';
  occurrence: number;
  name: string;
  line: number;
};

export function uniqueRows(scope: Range, rows: Row[]) {
  const unique = new Map<string, { line: number; occurrence: number }>();
  // Count the complete timeline before filtering. Even an unlocated duplicate
  // prevents the located row from identifying a unique source occurrence.
  const counts = new Map<string, number>();
  for (const { name } of rows) counts.set(name, (counts.get(name) ?? 0) + 1);
  const decisions = admitOccurrences(scope.start.line, scope.end.line + 1, rows.map(row => ({
    count: counts.get(row.name)!, sourced: !row.missingSource, line: row.line,
  })));
  rows.forEach(({ name, line }, i) => {
    if (name && decisions[i]) unique.set(name, { line, occurrence: i + 1 });
  });
  return unique;
}

// The ordinal is local to this complete, source-ordered trial. It identifies
// a displayed occurrence, never a compiler point or an identity across edits.
export class Observations {
  private revision = -1;
  private issued = new Map<string, Map<string, Observation>>();

  record(context: Context, scope: Range, rows: Row[]) {
    const unique = new Map<string, Observation>();
    if (context.revision < this.revision) return unique;
    if (context.revision !== this.revision) {
      this.issued.clear();
      this.revision = context.revision;
    }
    if (context.crate) {
      for (const [name, row] of uniqueRows(scope, rows))
        unique.set(name, { schema: 'proofline.goal-link.v1', ...context, name, ...row });
    }
    this.issued.set(JSON.stringify([context.owner, context.mode]), unique);
    return unique;
  }

  matches(revision: number, owner: string, name: string, value?: Observation) {
    if (!value || this.revision !== revision) return false;
    const issued = this.issued.get(JSON.stringify([owner, value.mode]))?.get(name);
    return !!issued && isDeepStrictEqual(issued, value);
  }
}
