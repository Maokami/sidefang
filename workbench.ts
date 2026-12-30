import path from 'node:path';
import { URI } from 'vscode-uri';
import type { Location, Position } from 'vscode-languageserver/node';
import { Compiler, driverProject, sameProject, snapshot } from './compiler';
import { sameSnapshot } from './workspace';
import { focus, operationAt, type Graph } from './navigation';
import { containsCursor, operations, operationAtCursor, stepAnchor, stepIndex, stepsFor, type Operation } from './operations';
import { Observations, uniqueRows } from './observations';
import { scaffold } from './scaffold';
import { answerFields, fieldAt } from './proofRefs';
import { projectionCompletions } from './proofContext';
import type { ProofGoals } from './goals';
import type { Source } from './language';

function target(root: string, graph: Graph, file: Source, position: Position) {
  const at = file.doc.offsetAt(position);
  const owner = focus(graph, file, at);
  if (!owner) return;
  const prefix = graph.keys[graph.functions.indexOf(owner)];
  if (!prefix || graph.keys.indexOf(prefix) !== graph.keys.lastIndexOf(prefix)) return;
  const name = path.relative(root, URI.parse(owner.file.doc.uri).fsPath);
  const field = file.rt ? undefined : fieldAt(owner, file, at);
  if (!file.rt && !field) return;
  return { at, owner, prefix, name, field };
}

// Reuse typed bodies across cursor moves and proof edits. Dependency changes
// restart the driver. A failed driver never prevents a separate theorem trial.
export class Workbench {
  readonly observations = new Observations();
  private checked?: {
    src: Map<string, string>;
    project: ReturnType<typeof driverProject>;
    rows: Promise<string[]>;
  };

  constructor(private trials: ProofGoals, private compiler?: Compiler,
    // Only sessions whose current() revalidates the strict graph can supply this.
    private strictTarget?: () => Parameters<typeof driverProject>[2]) {}

  private async steps(root: string, graph: Graph, cachedOnly = false) {
    if (!this.compiler) return { rows: [], driver: 'disabled' };
    if (!process.env.PROOFLINE_TOOLCHAIN) return { rows: [], driver: 'configured' };
    const src = snapshot(root, graph.files);
    const project = driverProject(root, src, this.strictTarget?.());
    const old = this.checked;
    if (old && sameSnapshot(old.src, src) && sameProject(old.project, project)) {
      const rows = await old.rows;
      return { rows, driver: rows.at(-1) === 'ok' ? 'reused' : 'failed' };
    }
    if (cachedOnly) return { rows: [], driver: 'unavailable' };
    const rows = this.compiler.check(src, project);
    this.checked = { src, project, rows };
    try {
      const result = await rows;
      if (result.at(-1) !== 'ok' && this.checked?.rows === rows) this.checked = undefined;
      return { rows: result, driver: result.at(-1) === 'ok' ? 'responded' : 'failed' };
    } catch (error) {
      if (this.checked?.rows === rows) this.checked = undefined;
      throw error;
    }
  }

  async query(
    root: string, graph: Graph, file: Source, position: Position, remaining: boolean,
    panel?: number, current = () => true, revision = 0,
    options: { cachedOnly?: boolean; live?: boolean } = {},
  ) {
    const selected = target(root, graph, file, position);
    if (!selected) return {
      status: file.rt ? 'Place the cursor inside a unique function' : 'Place the cursor inside a unique proof answer',
      goals: [],
    };
    const { owner, name, prefix, at, field } = selected;
    const doc = owner.file.doc;
    const lookup = () => this.steps(root, graph, options.cachedOnly)
      .then(({ rows, driver }) => {
        const steps = rows.at(-1) === 'ok' ? stepsFor(rows, name, owner) : [];
        const hit = file.rt && !file.inProof(at) && /\S/.test(file.text[at] ?? '')
          ? operationAtCursor(steps, position) : undefined;
        return { rows, driver, steps, hit };
      })
      .catch(() => ({ rows: [], driver: 'unavailable', steps: [], hit: undefined }));
    // An AnTT answer already names its field. With no outstanding goals the
    // typed driver cannot add operation links to the remaining-mode diagnostic.
    let typed: ReturnType<typeof lookup> | undefined;
    const check = () => typed ??= lookup();
    const line = field && remaining ? async (hasGoals: boolean) => {
      if (hasGoals && current()) await check();
      return field.name;
    } : check().then(({ hit }) => field?.name ?? (hit?.range.start.line ?? position.line) + 1);
    // Recheck before dispatch so superseded requests never start a second process.
    await Promise.resolve();
    if (!current()) return { status: 'Sources changed, retry', goals: [] };
    const result = await this.trials.query(root, graph.files, name, prefix, remaining, line, panel,
      options.cachedOnly, options.live);
    const { rows, driver, steps, hit } = typed ? await typed : {
      rows: [], driver: this.compiler ? 'configured' : 'disabled', steps: [], hit: undefined,
    };
    if (!current()) return { status: 'Sources changed, retry', goals: [] };
    if (rows.at(-1) === 'ok') {
      const checked = this.checked;
      if (!checked || await checked.rows !== rows ||
          !sameProject(checked.project, driverProject(root, checked.src, this.strictTarget?.())))
        return { status: 'Compiler inputs changed, retry', goals: [] };
    }
    if (result.cachedMiss) return { status: result.status, goals: [], cachedMiss: true };
    const issues = result.issues?.map((issue) => {
      const uri = URI.file(path.join(root, issue.file)).toString();
      const { range, code } = issue.diagnostic;
      const doc = code === 'hole' ? graph.files.find((f) => f.doc.uri === uri)?.doc : undefined;
      const line = range.start.line;
      const excerpt = doc?.getText({
        start: { line, character: 0 }, end: { line: line + 1, character: 0 },
      }).replace(/\r?\n$/, '');
      return { ...issue, uri, range, excerpt };
    });
    const scope = { start: doc.positionAt(owner.fn.at), end: doc.positionAt(owner.fn.until + 1) };
    const unique = this.observations.record({
      revision, crate: result.crate ?? '', owner: prefix, file: name, mode: remaining ? 'remaining' : 'generated',
    }, scope, result.timeline ?? []);
    const ops = operations(steps, [...unique.values()]);
    const focused = hit ? ops.find((op) => op.range === hit.range)
      : ops.find((op) => field && op.goals.includes(field.name));
    const names = result.goals.filter((g) => unique.get(g.name)?.line === g.line).map((g) => g.name);
    const covered = !field && steps.some((step) => containsCursor(step, position));
    const suggested = !field && !covered ? operationAt(owner, at, names) : undefined;
    const preferred = field?.name ?? focused?.goals[0] ?? suggested;
    const step = hit ?? focused;
    const selectedStep = step && result.timeline ? {
      kind: step.kind, label: step.label, range: step.range, count: focused?.goals.length ?? 0,
      state: result.issues?.length ? 'diagnostics' : remaining ? 'remaining' : 'generated',
    } : undefined;
    // The trial can be reused across proof edits. Link its rows against this
    // query's graph, keeping duplicate fields ambiguous even after a third hit.
    const proofs = new Map<string, Location | undefined>();
    if (unique.size) {
      for (const answer of owner.answers) {
        for (const { name, loc } of answerFields(answer))
          proofs.set(name, proofs.has(name) ? undefined : loc);
      }
    }
    const byGoal = new Map<string, Operation>();
    for (const op of ops) for (const name of op.goals) byGoal.set(name, op);
    const anchors = new Map<Operation, Position | undefined>();
    if (ops.length) {
      const lookup = stepIndex(steps);
      for (const op of ops) anchors.set(op, stepAnchor(owner, op, lookup));
    }
    const source = (line: number, op?: Operation): (Location & { anchor?: Position }) | undefined => {
      if (line <= scope.start.line || line > scope.end.line + 1) return;
      const start = { line: line - 1, character: 0 };
      return { uri: doc.uri, range: op?.range ?? { start, end: start }, anchor: op && anchors.get(op) };
    };
    const links = (goal: { name: string; line: number; missingSource?: boolean }) => {
      const observation = unique.get(goal.name);
      if (goal.missingSource || !observation || observation.line !== goal.line)
        return { source: goal.missingSource ? undefined : source(goal.line) };
      const op = byGoal.get(goal.name);
      return { observation, source: source(goal.line, op), proof: proofs.get(goal.name), step: op?.label };
    };
    const goals = result.goals.map((g) => ({ ...g, ...links(g) }));
    const missing = !remaining && focused?.goals.filter((name) => !proofs.get(name));
    const status = missing && missing.length
      ? result.status + ' · No unique proof field for ' + missing.join(', ') : result.status;
    return {
      ...result, driver, status, issues, goals, preferred, scope, operations: ops,
      selectedStep,
      focus: field ? (unique.has(field.name) ? [field.name] : []) : focused?.goals ?? [],
      timeline: result.timeline?.map((g) => ({ ...g, ...links(g) })),
      answer: field?.name, owner: owner.path, ownerOrdinal: graph.functions.indexOf(owner) + 1,
    };
  }

  async pair(root: string, graph: Graph, file: Source, position: Position, current?: () => boolean, revision = 0) {
    const result = await this.query(root, graph, file, position, false, undefined, current, revision);
    if (!('focus' in result) || !result.goals.length) return { status: result.status };
    const choices = result.goals.filter((g) => result.focus?.includes(g.name));
    if (!choices.length && result.preferred && !result.selectedStep)
      choices.push(...result.goals.filter((g) => !g.step && g.name === result.preferred));
    const owner = file.rt && focus(graph, file, file.doc.offsetAt(position));
    const pairs = [];
    for (const goal of choices) {
      if (!goal.observation || !goal.source || (goal.step && !goal.source.anchor)) continue;
      const link = { observation: goal.observation, label: goal.name, source: goal.source };
      if (goal.proof) pairs.push({ ...link, proof: goal.proof });
      else if (owner && goal.step && result.selectedStep) {
        const proposal = result.detached === false && scaffold(root, graph, owner, goal.name, result.crate);
        pairs.push(proposal
          ? { ...link, ...proposal, missing: true }
          : { ...link, missing: true, status: 'No unique answer field · review proofs/ or run :RattleGoals! to check existing tactics' });
      }
    }
    if (pairs.length === 1) return pairs[0];
    if (!pairs.length && file.rt) return {
      goalsOnly: true, status: 'No unique source-to-proof link · showing generated goals only',
    };
    return { status: pairs.length ? 'Choose a proof obligation' : 'No matching proof field at the cursor', pairs };
  }

  // Only explicit goal requests start trials. Ordinary LSP completion and
  // hover can consume a completed, still matching generation.
  async cachedAnswer(root: string, graph: Graph, file: Source, position: Position, crate: string) {
    const selected = target(root, graph, file, position);
    if (!selected?.field?.binder || selected.at < selected.field.expression) return;
    const { name, prefix, field, owner } = selected;
    const reply = await this.trials.query(root, graph.files, name, prefix, false, field.name, undefined, true);
    if (reply.detached !== false || reply.crate !== crate || reply.goals.length !== 1 || !reply.timeline) return;
    const doc = owner.file.doc;
    const scope = { start: doc.positionAt(owner.fn.at), end: doc.positionAt(owner.fn.until + 1) };
    const [goal] = reply.goals;
    if (goal.name === field.name && !goal.missingSource && uniqueRows(scope, reply.timeline).get(field.name)?.line === goal.line)
      return { name: field.name, proof: field.loc, facts: goal.facts };
  }

  async projections(root: string, graph: Graph, file: Source, position: Position) {
    if (file.rt || !file.doc.uri.includes('/proofs/')) return;
    const selected = target(root, graph, file, position);
    if (!selected) return;
    const { name, prefix, at, field } = selected;
    if (!field?.binder || at < field.expression) return;
    const text = file.text.slice(field.expression, at);
    const path = /([\p{L}\p{N}\p{M}_'.-]+)$/u.exec(text)?.[1];
    if (!path?.startsWith(field.binder + '.')) return;
    const partial = path.slice(path.lastIndexOf('.') + 1);
    const range = file.range(at - partial.length, partial.length);
    const reply = await this.trials.query(root, graph.files, name, prefix, false, field.name, undefined, true);
    const [goal] = reply.goals;
    if (!goal) return [];
    return projectionCompletions(goal.facts, text, field.binder).map((item) => ({
      ...item, textEdit: { range, newText: item.label },
    }));
  }
}
