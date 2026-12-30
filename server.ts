import { dashboard } from './dashboard';
import type { Source, Token, Hit } from './language';
import type {
  Diagnostic,
  Position,
  Range,
  ReferenceParams,
  TextDocumentPositionParams,
  TextDocumentIdentifier,
} from 'vscode-languageserver/node';

import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { URI } from 'vscode-uri';
import { CompletionItemKind, createConnection, TextDocuments, TextDocumentSyncKind } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { Compiler, byteOffset, byteRange, compilerDiagnostics, driverProject, sameProject, schema, snapshot } from './compiler';
import * as names from './references';
import * as navigation from './navigation';
import { revisit } from './revisit';
import { scan, complete, docs } from './language';

import { compareReview, reviewTarget, verifyReview } from './reviewState';
import { savedTerm } from './savedTerm';
import { authorizeCandidate, candidateOutcome, compareTerms, evidence } from './engine/host';
import type { Observation } from './observations';
import { Workbench } from './workbench';
import { answerScope, answerCompletions } from './answerScope';
import { proofChildren, proofSummary, proofTrace, proofTree } from './proofTree';
import { fieldAt, proofField, proofRefs } from './proofRefs';
import { proofSearch, termDefinitions } from './proofSearch';
import { suggestionsAt } from './suggestions';
import { ProofGoals } from './goals';
import { dependencyRoots } from './installation';
import { describeApplication, observerBuild, type ApplicationEvidence } from './application';
import { configureEnvironment, crateIndex, holeAt, substitute, validTerm, theoremVerdict } from './analysis';
import { parseFoundationObligations, type FoundationGoalKey } from './foundation';
import { checkReportCrate } from './workspace';
import { foundationOrigins } from './foundationOrigins';

configureEnvironment();

// Custom methods return different records for success, stale input and failure.
type ProofReply = Record<string, unknown>;
const connection = createConnection(process.stdin, process.stdout);
const trials = new ProofGoals();
const documents = new TextDocuments(TextDocument);
let revision = 0, edit = 0;
let crateId = 0, candidateAttempt = 0;
let activeCandidate: AbortController | undefined;
let activeReview: AbortController | undefined;
const index = crateIndex((next) => {
  revision = next;
  if (proofRevision !== undefined || checked.size || crate) clearChecks();
});
const { opened } = index;
let root: string | null | undefined,
  companion = false;

connection.onInitialize((params) => {
  crateId++;
  root = params.rootUri && URI.parse(params.rootUri).fsPath;
  companion = params.initializationOptions?.companion === true;
  return {
    capabilities: {
      experimental: { prooflineRelated: !companion },
      textDocumentSync: TextDocumentSyncKind.Incremental,
      completionProvider: { triggerCharacters: ['.', '\\', ':'] },
      documentSymbolProvider: true,
      workspaceSymbolProvider: true,
      referencesProvider: true,
      hoverProvider: !companion,
      definitionProvider: !companion,
    },
  };
});

type CheckedCrate = {
  graph: navigation.Graph;
  target: ReturnType<typeof driverProject>;
  rows: string[];
  input: Map<string, string>;
  // Absent with a driver that can't resolve names, or when it left a module out.
  names?: names.Evidence;
};
let crate: CheckedCrate | undefined;
const checked = new Map<string, Diagnostic[]>();
const proofDiagnostics = new Map<string, Diagnostic[]>();
type Reported = { uri: string; diagnostic: Diagnostic };
const ownerReports = new Map<number, Reported[]>();
let proofRevision: number | undefined;

function publish(uri: string) {
  const source = opened.get(uri);
  if (!source || companion) return;
  connection.sendDiagnostics({
    uri,
    version: source.doc.version,
    diagnostics: [...source.diagnostics, ...(checked.get(uri) ?? []), ...(proofDiagnostics.get(uri) ?? [])],
  });
}

function clearChecks(includeProof = true) {
  crate = undefined;
  const dirty = new Set([...checked.keys(), ...(includeProof ? proofDiagnostics.keys() : [])]);
  checked.clear();
  if (includeProof) {
    proofDiagnostics.clear();
    ownerReports.clear();
    proofRevision = undefined;
  }
  dirty.forEach(publish);
}

function publishTrial(owner: number, issues: Reported[]) {
  // A selected trial uses --only. It cannot clear another function's reports.
  // Ordinals are local to a strict graph revision. Bound their lifetime and count.
  if (proofRevision !== revision) ownerReports.clear();
  proofRevision = revision;
  ownerReports.delete(owner);
  if (issues.length) ownerReports.set(owner, issues);
  if (ownerReports.size > 8) ownerReports.delete(ownerReports.keys().next().value!);
  const next = new Map<string, Diagnostic[]>();
  const seen = new Set<string>();
  for (const report of ownerReports.values()) {
    const within = new Set<string>();
    for (const { uri, diagnostic } of report) {
      // Coalesce shared context only across owners. Duplicate holes inside one
      // report and conflicting messages remain ambiguous for holeAt.
      const key = JSON.stringify([uri, diagnostic]);
      if (!seen.has(key) || within.has(key)) {
        if (!next.has(uri)) next.set(uri, []);
        next.get(uri)!.push(diagnostic);
      }
      seen.add(key);
      within.add(key);
    }
  }
  // A jump to a reported hole may be the first time its file is opened.
  for (const uri of new Set([...proofDiagnostics.keys(), ...next.keys()])) {
    const messages = next.get(uri);
    if (isDeepStrictEqual(proofDiagnostics.get(uri), messages)) continue;
    if (messages) proofDiagnostics.set(uri, messages);
    else proofDiagnostics.delete(uri);
    publish(uri);
  }
}

documents.onDidChangeContent(({ document }) => {
  edit++;
  const changed = opened.has(document.uri);
  if (changed) {
    activeReview?.abort();
    trials.invalidate(true, 'edit');
  }
  clearChecks(changed);
  const file = scan(document);
  opened.set(document.uri, file);
  if (!changed && proofDiagnostics.size) {
    // The strict graph invalidates evidence if the overlay differs from disk
    // or any other trial input has changed since the report.
    try { graph(file, true); } catch { clearChecks(); }
  }
  publish(document.uri);
});
documents.onDidClose(({ document }) => {
  edit++;
  trials.invalidate(true);
  opened.delete(document.uri);
  clearChecks();
  if (!companion) connection.sendDiagnostics({ uri: document.uri, diagnostics: [] });
});

function files(current?: Source) {
  return index.files(companion ? undefined : root, current);
}

function* symbols(current?: Source) {
  for (const file of files(current)) for (const symbol of file.symbols) yield { file, symbol };
}
const location = ({ file, symbol }: Hit) => ({ uri: file.doc.uri, range: symbol.selectionRange });
function active(p: { textDocument: TextDocumentIdentifier }) {
  const file = opened.get(p.textDocument.uri);
  if (!file) throw new Error('Document is not open');
  return file;
}
function word(file: Source, position: Position) {
  const i = file.doc.offsetAt(position);
  for (const t of file.tokens()) {
    if (t.at > i) return;
    if (i < t.at + t.name.length) return t;
  }
}

function graph(file?: Source, strict = false) {
  return index.graph(companion ? undefined : root, file, strict);
}

const executable = process.env.PROOFLINE_DRIVER;
const compiler = executable && path.isAbsolute(executable) ? new Compiler(executable) : undefined;
const bench = new Workbench(trials, compiler);
connection.onShutdown(async () => {
  activeCandidate?.abort();
  activeReview?.abort();
  const running = trials.stop();
  compiler?.stop();
  if (running) await Promise.race([running, delay(3000, undefined, { ref: false })]);
});
// Let the exit handler retire private checkers on supervisor termination too.
process.once('SIGTERM', () => process.exit(143));
process.on('exit', () => {
  activeReview?.abort();
  trials.stop();
  compiler?.stop();
});

connection.onRequest<ProofReply, never>('sidefang/origins', (p: TextDocumentPositionParams & {
  report: string; sha256?: string; key?: FoundationGoalKey;
}) => {
  const file = active(p);
  if (!root || companion || !file.rt) return { error: 'Open a Rattle source in its crate' };
  if (typeof p.report !== 'string' || Buffer.byteLength(p.report) > 16 * 1024 * 1024 ||
      Buffer.byteLength(file.doc.getText()) > 512 * 1024)
    return { error: 'Invalid report or input exceeds the size limit' };
  if (p.key !== undefined && (!p.key || typeof p.key.function !== 'string' || typeof p.key.goal !== 'string'))
    return { error: 'Invalid function and goal' };
  try {
    const report = parseFoundationObligations(p.report);
    checkReportCrate(root, report.crate);
    const query = p.key ? { function: p.key.function, goal: p.key.goal } : p.position;
    return foundationOrigins(report, root, file.doc, query, p.sha256);
  } catch {
    return { error: 'Invalid draft report, crate, digest or source position' };
  }
});

connection.onRequest(
  'proofline/inspect',
  async (p: TextDocumentPositionParams & { action: string }) => {
    const file = active(p);
    const status = compiler
      ? 'Linux compiler configured · ' + (compiler.running ? 'driver process running' : 'starts on request')
      : 'portable only · set SIDEFANG_DRIVER to an absolute executable path for compiler checks';
    if (p.action === 'status' || !root || companion || !compiler) return status;
    const before = graph(file, true);
    const input = snapshot(root, before.files);
    const name = path.relative(root, URI.parse(file.doc.uri).fsPath);
    const source = input.get(name);
    if (source === undefined) return 'Open a Rattle file under src/';
    try {
      const target = driverProject(root, input);
      const known = freshCrate()?.names;
      const rows = await (p.action === 'check' && !known
        ? compiler.references(input, target) : compiler.check(input, target));
      if (
        opened.get(file.doc.uri) !== file ||
        graph(file, true) !== before ||
        !sameProject(target, driverProject(root, input))
      )
        return 'Source changed · retry';
      const outcome = rows.pop();
      clearChecks(false);
      if (outcome === 'failed') {
        for (const uri of opened.keys()) {
          const pathName = path.relative(root, URI.parse(uri).fsPath);
          const text = input.get(pathName);
          if (text === undefined) continue;
          const messages = compilerDiagnostics(rows, pathName, text);
          if (!messages.length) continue;
          checked.set(uri, messages);
          publish(uri);
        }
      }
      if (outcome !== 'ok') return [outcome, ...rows.filter((row) => !row.startsWith('schema\t'))].join('\n');
      const found = known ?? names.evidence(rows);
      crate = { graph: before, target, rows, input, names: schema(rows) === 2 && found.complete && names.fits(found, input) ? found : undefined };
      if (p.action === 'check')
        return (
          'Compiler check passed · ' +
          rows.filter((r) => r.startsWith('fn\t')).length +
          ' functions' +
          (crate.names ? ' · ' + (found.items.length + found.refs.filter((it) => it.path).length) + ' names' :
            schema(rows) < 2 ? ' · driver has no name evidence' : ' · names unresolved')
        );
      const byte = byteOffset(file, file.doc.offsetAt(p.position));
      if (p.action === 'calls') {
        const targets = new Set<string>();
        for (const row of rows) {
          const [kind, path, start, len, value] = row.split('\t');
          if (
            kind === 'call' &&
            path === name &&
            byte >= Number(start) &&
            byte < Number(start) + Number(len)
          )
            targets.add(value);
        }
        // An indirect call has no static target, so its place is all there is to say.
        const indirect = found.indirect.some((it) =>
          it.module === name && it.start <= byte && byte < it.start + it.length);
        return (
          [...targets, ...(indirect ? ['indirect call · no static target'] : [])].join('\n') ||
          'No direct or trait calls · place the cursor on a function name'
        );
      }
      const bodies = rows
        .filter((r) => r.startsWith('body\t' + name + '\t'))
        .map((r) => r.split('\t'));
      for (const row of rows) {
        const [kind, path, start, len, value] = row.split('\t');
        if (path !== name || byte < Number(start) || byte >= Number(start) + Number(len)) continue;
        const expansion =
          kind === 'expand'
            ? value
            : kind === 'fn'
              ? bodies.find((b) => b[2] === start)?.[3]
              : undefined;
        if (expansion) {
          try {
            return JSON.parse(expansion);
          } catch {
            return expansion;
          }
        }
      }
      return 'No expansion at cursor · try the function name or macro invocation';
    } catch (err) {
      return 'Compiler unavailable · ' + String(err);
    }
  },
);

// A preview only. It returns edits and never sends one to the editor.
connection.onRequest<ProofReply, never>('proofline/rename', async (p: TextDocumentPositionParams & { name: string }) => {
  const file = active(p), token = word(file, p.position);
  const refuse = (status: string, blocks: object[] = []) => ({ status, edits: [], blocks });
  if (!root || companion || !compiler) return refuse('Rename preview needs a configured compiler driver');
  if (!token || !file.rt || file.inProof(token.at)) return refuse('Place the cursor on a Rattle name');
  const base = root;
  const uri = (name: string) => URI.file(path.join(base, name)).toString();
  let trial: Compiler | undefined;
  try {
    const before = graph(file, true);
    const input = snapshot(base, before.files);
    const target = driverProject(base, input);
    const fresh = () => opened.get(file.doc.uri) === file && graph(file, true) === before &&
      sameProject(target, driverProject(base, input));
    const rows = await compiler.references(input, target);
    if (!fresh()) return refuse('Source changed · retry');
    if (schema(rows) !== 2) return refuse('This compiler driver has no name evidence · update it to preview a rename');
    if (rows.at(-1) !== 'ok') return refuse('The crate must pass a compiler check first');
    const found = names.evidence(rows);
    if (!names.fits(found, input)) return refuse('The compiler report does not match the sources');
    const module = path.relative(base, URI.parse(file.doc.uri).fsPath);
    const hit = names.lookup(found, module, byteOffset(file, token.at));
    if (hit.state !== 'exact')
      return refuse('No exact compiler identity here' + (hit.state === 'unsettled' ? ' · ' + hit.reason : ''));
    const own = before.files.map((it) => ({ name: path.relative(base, URI.parse(it.doc.uri).fsPath), file: it }))
      .filter((it) => !it.name.startsWith('..'));
    const plan = names.plan(found, own, hit.target, p.name);
    if (typeof plan === 'string') return refuse(plan);
    if (plan.blocks.length) return refuse('Not every use of ' + plan.name + ' has an identity', plan.blocks.map((it) => {
      const source = own.find((f) => f.name === it.file)!.file.doc.getText().replaceAll('\r\n', '\n');
      const range = byteRange(source, it.start, it.start);
      return { uri: uri(it.file), range, reason: it.reason, lineText: source.split('\n')[range.start.line] };
    }));
    // A process of its own, so nothing that the live session retained can vouch for the edited copy.
    trial = new Compiler(executable!);
    const copy = names.apply(input, plan.edits);
    const after = await trial.references(copy, target);
    if (schema(after) !== 2) return refuse('The driver changed during the recheck');
    if (after.at(-1) !== 'ok') return refuse('The edited copy does not compile');
    const again = names.evidence(after);
    const changed = names.fits(again, copy) ? names.changedMeaning(found, again, plan) : 'invalid recheck report';
    if (changed) return refuse('The edited copy differs · ' + changed);
    if (!fresh()) return refuse('Source changed · retry');
    // Send the checked lines once. The client must not open a file, or read a later version, to draw a diff.
    const lines = new Map<string, { uri: string; row: number; before: string; after: string }>();
    const edits = plan.edits.map((it) => {
      const source = input.get(it.module)!;
      const range = byteRange(source, it.start, it.start + it.length);
      const row = range.start.line;
      const key = it.module + '\t' + row;
      if (!lines.has(key)) lines.set(key, {
        uri: uri(it.module), row, before: source.split('\n')[row], after: copy.get(it.module)!.split('\n')[row],
      });
      return { uri: uri(it.module), range, newText: it.text };
    });
    return {
      status: 'Rechecked ' + plan.edits.length + ' edits in a separate copy · nothing was applied',
      target: plan.target.path,
      edits, lines: [...lines.values()],
      blocks: [],
      notes: ['Proofs were not checked again', 'Crates that depend on this one were not checked'],
    };
  } catch (err) {
    return refuse('Rename preview unavailable · ' + String(err));
  } finally {
    trial?.stop();
  }
});

function origin(file: Source, t?: Token) {
  if (!t || file.rt || !file.doc.uri.includes('/proofs/')) return [];
  if (
    !/^(invariant|loop-|overflow_|[\w-]+-(needs|given|goal|requires|size|by_hand)$)/.test(t.name) &&
    !navigation.loopObligation.test(t.name)
  )
    return [];
  return navigation.origin(graph(file), file, t);
}

connection.onRequest('proofline/dashboard', (p: { textDocument: TextDocumentIdentifier }) => {
  if (!root || companion) return null;
  const current = graph(active(p), true);
  return { revision, dependencyRoots: dependencyUris(), ...dashboard(root, current, proofRevision === revision ? proofDiagnostics : undefined) };
});

connection.onRequest('proofline/scope', (p: TextDocumentPositionParams) => {
  const file = active(p);
  const owner = navigation.focus(graph(file), file, file.doc.offsetAt(p.position));
  if (!owner || !file.rt) return null;
  return {
    first: file.doc.positionAt(owner.fn.at).line + 1,
    last: file.doc.positionAt(owner.fn.until).line + 1,
  };
});

function dependencyUris() {
  const target = index.target;
  if (!target || target.detached) return;
  try {
    // An individual source link may point outside its crate. Keep workspace-wide
    // invalidation when the editor cannot track all inputs by directory.
    for (const file of target.locations.values()) if (fs.lstatSync(file).isSymbolicLink()) return;
    const dirs = dependencyRoots(target.locations);
    for (const dir of root ? [root, ...dirs] : dirs) {
      if (['BUILD.bazel', 'BUILD'].some(name =>
        fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false })?.isSymbolicLink())) return;
    }
    return dirs.map(dir => URI.file(dir).toString());
  } catch { return; }
}

connection.onRequest<ProofReply, never>('proofline/prepare', async (
  p: { textDocument: TextDocumentIdentifier }, token,
) => {
  if (!root || companion || token.isCancellationRequested)
    return { prepared: false, status: 'Open a Rattle crate' };
  const before = graph(active(p), true);
  const request = new AbortController();
  const cancel = token.onCancellationRequested(() => request.abort());
  try {
    return await trials.prepare(root, before.files, request.signal);
  } finally { cancel.dispose(); }
});

connection.onRequest<ProofReply, never>('proofline/verify', async (p: { textDocument: TextDocumentIdentifier; revision?: number }) => {
  const file = active(p);
  if (!root || companion || !file.rt) return { verified: false, status: 'Open a Rattle crate' };
  const name = path.relative(root, URI.parse(file.doc.uri).fsPath);
  if (!/^src\/(main|lib)\.rt$/.test(name))
    return { verified: false, status: 'Run :RattleVerify from src/main.rt or src/lib.rt' };
  const before = graph(file, true);
  if (p.revision !== undefined && p.revision !== revision)
    return { verified: false, stale: true, status: 'Sources changed, refresh goals' };
  const issued = revision;
  const result = await trials.verify(root, before.files, name);
  const current = opened.get(file.doc.uri) === file && graph(file, true) === before;
  const { verified, proofState } = theoremVerdict(revision, issued, current, result);
  if (proofState === 'invalidated')
    return { verified: false, stale: true, proofState, revision, status: 'Sources changed, retry' };
  return { status: result.status, detached: result.detached, rejected: proofState === 'failed', verified, revision, proofState,
    dependencyRoots: dependencyUris() };
});

function reportedHole(file: Source, position: Position) {
  if (proofRevision === revision) return holeAt(file, position, proofDiagnostics.get(file.doc.uri) ?? []);
}

connection.onRequest<ProofReply, never>('proofline/suggestions', async (p: TextDocumentPositionParams) => {
  const file = active(p);
  if (!root || companion || file.rt) return { status: 'Open a Rattle proof answer' };
  const current = graph(file, true);
  const hole = reportedHole(file, p.position);
  if (!hole) return { status: 'Run :RattleGoals! and place the cursor on a reported hole' };
  const diagnostic = proofDiagnostics.get(file.doc.uri)?.find(d => isDeepStrictEqual(d.range, hole));
  const crate = index.target?.detached ? undefined : index.target?.crate;
  const issued = revision;
  const goal = crate ? await bench.cachedAnswer(root, current, file, hole.start, crate) : undefined;
  if (opened.get(file.doc.uri) !== file || graph(file, true) !== current || issued !== revision ||
      !proofDiagnostics.get(file.doc.uri)?.some(d => isDeepStrictEqual(d, diagnostic)))
    return { status: 'Sources changed, refresh goals' };
  const message = typeof diagnostic?.message === 'string' ? diagnostic.message : '';
  const result = suggestionsAt(current, file, file.doc.offsetAt(hole.start), crate, message, goal);
  if (!result) return { status: 'No unambiguous written scope for this hole' };
  return { revision, inspect: result.inspect, items: result.items };
});

// Ask the private checker about this one term when the theorem run answered
// without accepting it. A failed observation only says so.
async function applicationAt(
  before: navigation.Graph, file: Source, position: Position, proof: string, range: Range, term: string,
  result: { passed: boolean; detached?: boolean; evidence?: unknown }, signal: AbortSignal,
): Promise<{ lines: string[]; application?: ApplicationEvidence }> {
  if (!observerBuild() || result.passed || !result.evidence || result.detached !== false) return { lines: [] };
  const owner = navigation.focus(before, file, file.doc.offsetAt(position));
  const prefix = owner && before.keys[before.functions.indexOf(owner)];
  if (!prefix || before.keys.indexOf(prefix) !== before.keys.lastIndexOf(prefix)) return { lines: [] };
  try {
    const application = await trials.application(root!, before.files, proof, prefix, range, term, signal);
    return application ? { application, lines: describeApplication(application) } : { lines: [] };
  } catch (error) {
    return { lines: ['Checker observation unavailable · ' + String(error).slice(0, 400)] };
  }
}

connection.onRequest<ProofReply, never>('sidefang/review', async (p: {
  textDocument: TextDocumentIdentifier; action: 'compare' | 'verify' | 'replay';
  base?: string; expected?: unknown; previous?: unknown;
}, token) => {
  const file = active(p);
  if (!root || companion || file.rt || token.isCancellationRequested)
    return { status: 'Open a proof in a Rattle crate' };
  if (p.action === 'compare' && typeof p.base === 'string') return compareReview(p.base, root);
  if (p.action !== 'verify' && p.action !== 'replay') return { status: 'Unknown review action' };
  const before = graph(file, true);
  const current = () => opened.get(file.doc.uri) === file && graph(file, true) === before;
  activeReview?.abort();
  const check = activeReview = new AbortController();
  const cancel = token.onCancellationRequested(() => check.abort());
  try {
    return await verifyReview(root, before.files, p.action, p.expected, p.previous, current, check.signal);
  } finally {
    cancel.dispose();
    if (activeReview === check) activeReview = undefined;
  }
});

connection.onRequest<ProofReply, never>(
  'proofline/try',
  async (p: TextDocumentPositionParams & { term: string; revision?: number; apply?: boolean; review?: boolean; proposal?: string }, token) => {
    const file = active(p);
    const { doc } = file;
    if (!root || companion || file.rt) return { status: 'Open an AnTT proof in a Rattle crate' };
    if (typeof p.term !== 'string') return { status: 'Expected a proof expression' };
    let term = p.term;
    if (p.review === true) {
      try { term = savedTerm(term); }
      catch (error) { return { status: String(error) }; }
    } else if (!validTerm(term)) return { status: 'Enter one proof expression on a single line' };
    const before = graph(file, true);
    if (p.revision !== undefined && p.revision !== revision) return { status: 'Sources changed, refresh holes' };
    const range = reportedHole(file, p.position);
    if (!range) return { status: 'Run :RattleGoals! and place the cursor on a reported hole' };
    const proof = path.relative(root, URI.parse(doc.uri).fsPath);
    const input = substitute(doc, range, term);
    const original = doc.getText(range);
    const hole = proofDiagnostics.get(doc.uri)?.find(d => d.code === 'hole' && d.range === range);
    const claim = typeof hole?.message === 'string' ? hole.message.match(/^this hole needs `(.+)`(?:\n|$)/)?.[1] : undefined;
    const describe = () => p.review && typeof hole?.message === 'string' ? reviewTarget(root!, before, file, range, revision,
      hole.message, p.proposal ?? 'local', term, input) : undefined;
    const review = describe();
    const started = performance.now();
    // The proof file ordinal is local to this strict graph. One attempt binds
    // its specific hole and replacement across both asynchronous checks.
    if (token.isCancellationRequested) return { stale: true, status: 'Candidate cancelled' };
    activeCandidate?.abort();
    const attempt = new AbortController();
    activeCandidate = attempt;
    const subscription = token.onCancellationRequested(() => attempt.abort());
    try {
      const issued = { crate: crateId, revision, owner: before.files.indexOf(file) + 1, attempt: ++candidateAttempt };
      const current = () => !attempt.signal.aborted && !token.isCancellationRequested && issued.attempt === candidateAttempt &&
        opened.get(doc.uri) === file && graph(file, true) === before &&
        isDeepStrictEqual(reportedHole(file, p.position), range) && doc.getText(range) === original &&
        proofDiagnostics.get(doc.uri)?.some(d => isDeepStrictEqual(d, hole));
      const result = await trials.verify(root, before.files, proof, { file: proof, text: input, range, signal: attempt.signal });
      if (!current()) return { stale: true, status: 'Candidate superseded or inputs changed, retry' };
      const seen = await applicationAt(before, file, p.position, proof, range, term, result, attempt.signal);
      if (!current()) return { stale: true, status: 'Candidate superseded or inputs changed, retry' };
      if (review && !isDeepStrictEqual(review, describe())) return { stale: true, status: 'Review changed' };
      const live = { crate: crateId, revision, owner: before.files.indexOf(file) + 1, attempt: candidateAttempt };
      const attached = result.detached === false;
      const outcome = candidateOutcome(attached, result.passed, result.evidence?.kind === 'atCandidate');
      const passed = outcome === 'passed';
      const allowed = authorizeCandidate(live, issued, attached, passed, p.apply === true);
      return {
        status: ['Temporary proof candidate · ' + result.status, ...seen.lines].join('\n'),
        revision, range, original, claim, detached: result.detached, outcome, passed,
        review: review && { ...review, claim, elapsedMs: Math.round(performance.now() - started), outcome },
        application: seen.application,
        proofState: evidence({ revision, owner: 0 }, { revision: issued.revision, owner: 0 }, 'preview', attached, Number(passed)),
        evidence: result.evidence,
        edit: allowed ? { range, newText: term } : undefined,
      };
    } finally {
      subscription.dispose();
      if (activeCandidate === attempt) activeCandidate = undefined;
    }
  },
);

connection.onRequest<ProofReply, never>(
  'proofline/goals',
  async (p: TextDocumentPositionParams & {
    remaining?: boolean; panel?: number; revision?: number; cachedOnly?: boolean; live?: boolean;
  }) => {
    const file = active(p);
    if (!root || companion) return { status: 'Open a Rattle crate', goals: [] };
    const before = graph(file, true);
    if (p.revision !== undefined && p.revision !== revision)
      return { status: 'Sources changed, refresh goals', goals: [], revision };
    const issued = revision, issuedEdit = edit;
    const result = await bench.query(root, before, file, p.position, p.remaining === true,
      Number.isSafeInteger(p.panel) ? p.panel : undefined,
      () => issuedEdit === edit && issued === revision, issued,
      { cachedOnly: p.cachedOnly === true, live: p.remaining === true && p.live === true });
    if (opened.get(file.doc.uri) !== file || graph(file, true) !== before)
      return { status: 'Sources changed, retry', goals: [], revision };
    const dependencyRoots = dependencyUris();
    if (!('ownerOrdinal' in result) || !result.timeline) return { ...result, revision, dependencyRoots };
    const focus = navigation.focus(before, file, file.doc.offsetAt(p.position));
    const owner = focus ? before.functions.indexOf(focus) + 1 : 0;
    const proofState = evidence({ revision, owner }, { revision: issued, owner: result.ownerOrdinal },
      p.remaining ? 'remaining' : 'generated', result.detached === false, result.goals.length);
    if (proofState === 'invalidated') return { status: 'Scope changed, refresh goals', goals: [], proofState, revision };
    if (p.remaining && result.issues) publishTrial(owner, result.issues);
    return { ...result, revision, proofState, dependencyRoots };
  },
);

connection.onRequest<ProofReply, never>('proofline/revisit', (p: TextDocumentPositionParams) => {
  if (!root || companion) return { status: 'Open a Rattle crate' };
  const file = active(p);
  const current = graph(file, true);
  const crate = index.target?.detached ? undefined : index.target?.crate;
  const paths = revisit(current, file, file.doc.offsetAt(p.position), crate);
  if (!paths) return { revision, status: 'Select a requires clause or a loop invariant field' };
  return { revision, ...paths };
});

connection.onRequest<ProofReply, never>('proofline/pair', async (p: TextDocumentPositionParams) => {
  const file = active(p);
  if (!root || companion) return { status: 'Open a Rattle crate' };
  const before = graph(file, true);
  const issued = revision, issuedEdit = edit;
  const result = await bench.pair(root, before, file, p.position,
    () => issuedEdit === edit && issued === revision, issued);
  if (opened.get(file.doc.uri) !== file || graph(file, true) !== before)
    return { status: 'Sources changed, retry' };
  return result;
});

type Terms = { owner: string; facts: string[]; given: string[] };
connection.onRequest('proofline/compare', (p: { base: Terms; selected: Terms }) => ({
  facts: compareTerms(p.base.facts, p.selected.facts, p.base.owner, p.selected.owner),
  given: compareTerms(p.base.given, p.selected.given, p.base.owner, p.selected.owner),
}));

connection.onRequest<ProofReply, never>(
  'proofline/explore',
  async (p: TextDocumentPositionParams & {
    revision: number;
    observation?: Observation;
    action: 'references' | 'search' | 'definition' | 'tree' | 'summary' | 'children' | 'trace' | 'origin';
    path?: number[];
    name: string;
    claim: string;
    query?: string;
  }) => {
    const file = active(p);
    if (!root || companion) return { items: [] };
    const current = graph(file, true);
    if (revision !== p.revision) return { items: [], status: 'Sources changed, refresh goals' };
    const owner = navigation.focus(current, file, file.doc.offsetAt(p.position));
    if (!owner) return { items: [] };
    if (p.action !== 'search' && p.action !== 'definition') {
      const key = current.keys[current.functions.indexOf(owner)];
      if (!bench.observations.matches(revision, key, p.name, p.observation) ||
          p.observation?.crate !== index.target?.crate ||
          (!file.rt && fieldAt(owner, file, file.doc.offsetAt(p.position))?.name !== p.name))
        return { items: [], status: 'Goal changed or ambiguous, refresh goals' };
    }
    switch (p.action) {
      case 'origin': {
        const key = current.keys[current.functions.indexOf(owner)];
        if (!process.env.SIDEFANG_ORIGIN_BUILD || !process.env.SIDEFANG_CHECKER_BUILD)
          return { note: 'No origin producer configured · D to leave' };
        if (!p.observation || !key || current.keys.indexOf(key) !== current.keys.lastIndexOf(key) ||
            index.target?.detached || path.relative(root, URI.parse(owner.file.doc.uri).fsPath) !== p.observation.file)
          return { note: 'Needs one owner in an attached crate' };
        const report = await trials.origin(root, current.files, p.observation,
          byteOffset(owner.file, owner.fn.body), byteOffset(owner.file, owner.fn.until + 1)).catch(() => undefined);
        if (opened.get(file.doc.uri) !== file || graph(file, true) !== current ||
            revision !== p.revision || !bench.observations.matches(revision, key, p.name, p.observation))
          return { status: 'Sources changed, refresh goals' };
        return report ? { report } : { note: 'No matching ordinary compiler record · source links retained' };
      }
      case 'trace': {
        const crate = index.target?.detached ? undefined : index.target?.crate;
        const key = current.keys[current.functions.indexOf(owner)];
        const field = proofField(owner, p.name);
        const record = owner.answers.filter(a => a.kind === 2 && a.symbol.name === key);
        let terms;
        let note = 'Printed counts require one attached record answer';
        if (field && crate && record.length === 1 && record[0].file === field.file &&
            record[0].at <= field.start && field.end < record[0].until &&
            key && current.keys.indexOf(key) === current.keys.lastIndexOf(key)) {
          const proof = path.relative(root, URI.parse(field.file.doc.uri).fsPath);
          try {
            terms = await trials.trace(root, current.files, proof, key, p.name);
            note = terms
              ? 'Selected trial · explicit definitions in the printed field and local helpers'
              : 'Needs a supported proof module, ANTT_BIN and tools/install-goals.sh';
          } catch {
            note = 'No complete term from this trial · inspect :RattleGoals! for diagnostics';
          }
        }
        if (opened.get(file.doc.uri) !== file || graph(file, true) !== current ||
            revision !== p.revision || !bench.observations.matches(revision, key, p.name, p.observation))
          return { items: [], status: 'Sources changed, refresh goals' };
        return {
          ...proofTrace(root, current, owner, p.name, crate, terms),
          evidence: terms ? 'printed' : 'source', note,
        };
      }
      case 'summary':
      case 'children':
      case 'tree': {
        const crate = index.target?.detached ? undefined : index.target?.crate;
        if (p.action === 'summary') return { summary: proofSummary(current, owner, p.name, crate) };
        if (p.action === 'children') return proofChildren(current, owner, p.name, crate, p.path);
        return { items: proofTree(current, owner, p.name, crate) };
      }
      case 'references':
        return { items: proofRefs(current, owner, p.name) };
      case 'search':
        return { items: proofSearch(current, p.claim, p.query) };
      case 'definition':
        return { items: termDefinitions(current, p.query ?? '') };
    }
  },
);

connection.onRequest('proofline/info', (p: TextDocumentPositionParams) => {
  const file = active(p);
  return companion ? [] : navigation.info(graph(file), file, file.doc.offsetAt(p.position));
});

connection.onRequest('proofline/related', (p: TextDocumentPositionParams) => {
  const file = active(p);
  if (!file || companion) return [];
  return navigation.related(graph(file), file, file.doc.offsetAt(p.position));
});

function resolve(file: Source, t?: Token): Hit[] {
  if (!t) return [];
  const qualifier = file.text.slice(0, t.at).match(/(\w+)\.$/)?.[1];
  const proof = file.inProof(t.at);
  if (!qualifier) {
    const local = file.binding(t);
    if (local) return [{ file, symbol: local }];
  }
  const imported = proof && !qualifier ? file.imports.get(t.name) : undefined;
  const spec = proof && ((qualifier && file.modules.get(qualifier)) || imported?.path);
  const name = imported?.name || t.name;
  const matches = [];
  for (const candidate of symbols(file)) {
    const other = candidate.file;
    if (spec && !other.doc.uri.endsWith(spec)) continue;
    if (other.rt === proof) continue;
    if (candidate.symbol.name === name) matches.push(candidate);
  }
  const local = matches.filter((x) => x.file === file);
  return local.length ? local : matches;
}
connection.onDocumentSymbol((p) => active(p).symbols);
connection.onWorkspaceSymbol(({ query }) => {
  const result = [];
  for (const item of symbols()) {
    const { name, kind } = item.symbol;
    if (name.toLowerCase().includes(query.toLowerCase()))
      result.push({ name, kind, location: location(item) });
    if (result.length >= 200) break;
  }
  return result;
});
async function projections(file: Source, position: Position) {
  if (!root || companion || file.rt || !file.doc.uri.includes('/proofs/')) return;
  try {
    const before = graph(file, true);
    const items = await bench.projections(root, before, file, position);
    return opened.get(file.doc.uri) === file && graph(file, true) === before ? items : [];
  } catch {
    return;
  }
}
connection.onCompletion(async (p) => {
  const file = active(p);
  const fields = await projections(file, p.position);
  if (fields) return fields;
  const at = file.doc.offsetAt(p.position);
  const local = !companion && !file.rt ? answerCompletions(graph(file), file, at) : [];
  const checked = root && file.rt && !companion && !file.inProof(at) ? freshCrate() : undefined;
  if (root && checked?.names) {
    // Only names that the resolver found in this very module, with keywords and locals.
    const prefix = file.text.slice(0, at).match(/(?:\w+::)*\w*$/)![0];
    const module = path.relative(root, URI.parse(file.doc.uri).fsPath);
    const seen = names.visible(checked.names, module, byteOffset(file, at), prefix);
    const exact = seen?.map((it) => ({
      label: it.name.split('::').at(-1)!,
      detail: 'Rattle compiler · ' + it.path.replace(/#\d+$/, ''),
      kind: it.kind === 'function' ? CompletionItemKind.Function : CompletionItemKind.Reference,
    }));
    if (exact) return [...exact, ...(prefix.includes('::') ? [] : complete(file, at, []))];
  }
  const generic = complete(file, at, symbols(file));
  if (!local.length) return generic;
  const used = new Set(local.map((item) => item.label));
  return [...local, ...generic.filter((item) => !used.has(item.label))
    .map((item) => ({ ...item, sortText: '1' + item.label }))];
});
function callToken(file: Source, token: Token) {
  if (!file.rt || file.inProof(token.at)) return;
  if (!/^\s*(?:\(|::\s*<)/.test(file.text.slice(token.at + token.name.length))) return;
  // The driver's span includes arguments, including indirect calls with no site of their own.
  if (file.binding(token) && !/(?:\.|::)\s*$/.test(file.text.slice(0, token.at))) return;
  return true;
}
function callSites(rows: string[], name: string) {
  return rows
    .filter((row) => row.startsWith('site\t' + name + '\t'))
    .map((row) => row.split('\t'));
}
function callTarget(file: Source, token: Token, rows: string[][]) {
  const offset = Buffer.byteLength(file.doc.getText().slice(0, token.at).replaceAll('\r\n', '\n'));
  const spellings = new Set([token.name]);
  for (const use of file.uses.get(token.name) ?? []) {
    if (use.start <= token.at && token.at < use.end) spellings.add(use.path.split('::').at(-1)!);
  }
  const sites = rows
    .filter(
      ([, , start, length, target]) =>
        offset >= Number(start) &&
        offset < Number(start) + Number(length) &&
        spellings.has(target.split('::').at(-1)!),
    )
    .sort((a, b) => Number(a[3]) - Number(b[3]));
  if (!sites.length) return;
  const target = sites[0][4];
  // A macro can map several calls to one span. Only conflicting targets are ambiguous.
  if (sites.some((row) => row[3] === sites[0][3] && row[4] !== target)) return null;
  return target;
}
// The checked crate, unless any input has changed since. `graph` itself clears a stale one.
function freshCrate() {
  if (!crate || !root) return;
  try {
    const current = graph(undefined, true);
    if (crate && current === crate.graph && sameProject(crate.target, driverProject(root, crate.input))) return crate;
  } catch {
    return;
  }
}
function declaration(checked: CheckedCrate, base: string, [, dest, start, length]: (string | number)[]) {
  const source = checked.input.get(String(dest)) ?? checked.target.deps.get(String(dest));
  if (source === undefined) return;
  const external = checked.target.locations.get(String(dest));
  return {
    uri: URI.file(external ?? path.join(base, String(dest))).toString(),
    range: byteRange(source, Number(start), Number(start) + Number(length)),
  };
}
// Once the compiler has resolved the crate, a spelling is no longer a reason to jump anywhere.
function named(file: Source, token: Token) {
  if (!root || !file.rt || file.inProof(token.at) || file.binding(token)) return;
  const checked = freshCrate();
  const module = path.relative(root, URI.parse(file.doc.uri).fsPath);
  if (!checked?.names || !checked.input.has(module)) return;
  const found = names.lookup(checked.names, module, byteOffset(file, token.at));
  if (found.state !== 'exact') return { note: found.state === 'unseen' ? 'no compiler identity' : 'unresolved · ' + found.reason };
  const { target, declaration: at } = found;
  // Another crate's declaration comes from the older rows, which cover functions only.
  const others = checked.rows.filter((row) => row.startsWith('decl\t') && row.endsWith('\t' + target.path));
  const row = at ? ['', at.module, at.start, at.length] : others.length === 1 ? others[0].split('\t') : undefined;
  return { target: target.path, checked, location: row && declaration(checked, root, row) };
}
function namedUses(checked: CheckedCrate, base: string, target: string) {
  return names.uses(checked.names!, target).flatMap((it) => declaration(checked, base, ['', it.module, it.start, it.length]) ?? []);
}
function typedCall(file: Source, token: Token) {
  if (!callToken(file, token) || !root || !freshCrate() || !crate) return;
  const name = path.relative(root, URI.parse(file.doc.uri).fsPath);
  if (!crate.input.has(name)) return;
  const target = callTarget(file, token, callSites(crate.rows, name));
  if (target === undefined) return;
  if (target === null) return { target };
  const matches = crate.rows.filter(
    (row) => row.startsWith('decl\t') && row.endsWith('\t' + target),
  );
  if (matches.length !== 1) return { target };
  return { target, location: declaration(crate, root, matches[0].split('\t')) };
}

// One checked snapshot for the whole request, including aliases in other modules.
function checkedCallers(checked: CheckedCrate, base: string, target: string) {
  const result = [];
  const member = target.split('::').at(-1)!;
  for (const file of checked.graph.files) {
    if (!file.rt) continue;
    const name = path.relative(base, URI.parse(file.doc.uri).fsPath);
    if (!checked.input.has(name)) continue;
    const sites = callSites(checked.rows, name);
    if (!sites.some(row => row[4] === target)) continue;
    for (const token of file.tokens()) {
      if (token.name !== member && !file.uses.has(token.name)) continue;
      if (callToken(file, token) && callTarget(file, token, sites) === target)
        result.push({ uri: file.doc.uri, range: token.range });
    }
  }
  return result;
}

connection.onDefinition((p) => {
  const file = active(p);
  const t = word(file, p.position);
  const call = t && typedCall(file, t);
  if (call) return call.location ? [call.location] : [];
  const name = t && named(file, t);
  if (name) return name.location ? [name.location] : [];
  const targets = origin(file, t);
  return targets.length ? targets : resolve(file, t).map(location);
});
connection.onHover(async (p) => {
  const file = active(p),
    t = word(file, p.position);
  if (!t) return null;
  const fields = await projections(file, t.range.end);
  if (fields) {
    const field = fields.find((item) => item.label === t.name);
    return field ? {
      contents: { kind: 'plaintext', value: 'Rattle generated assumption · ' + field.label + ' : ' + field.detail },
      range: t.range,
    } : null;
  }
  if (!companion && !file.rt) {
    const scope = answerScope(graph(file), file, file.doc.offsetAt(t.range.end));
    const binding = scope?.locals.find((local) => local.name === t.name);
    if (binding) return {
      contents: { kind: 'plaintext', value: 'AnTT source · local ' + binding.kind + ' · ' + binding.name +
        (binding.type ? ' : ' + binding.type : '') },
      range: t.range,
    };
  }
  const call = typedCall(file, t);
  if (call?.target === null) return null;
  if (call)
    return {
      contents: { kind: 'plaintext', value: 'Rattle compiler · ' + call.target },
      range: t.range,
    };
  const name = named(file, t);
  if (name) return {
    contents: { kind: 'plaintext', value: 'Rattle compiler · ' + (name.target ?? name.note) },
    range: t.range,
  };
  const targets = origin(file, t);
  if (targets.length) {
    const dest = targets[0];
    const target = graph(file).files.find((f) => f.doc.uri === dest.uri);
    if (!target) return null;
    const line = dest.range.start.line;
    const source = target.doc
      .getText({ start: { line, character: 0 }, end: { line: line + 1, character: 0 } })
      .trim();
    return {
      contents: { kind: 'plaintext', value: 'Sidefang · inferred from source names\n' + source },
      range: t.range,
    };
  }
  const [hit] = resolve(file, t);
  const value = hit ? hit.symbol.detail : Object.hasOwn(docs, t.name) && docs[t.name];
  return value ? { contents: { kind: 'plaintext', value }, range: t.range } : null;
});
connection.onReferences(references);
function references(p: ReferenceParams) {
  const file = active(p),
    t = word(file, p.position);
  if (!t) return [];
  const call = typedCall(file, t);
  const name = call?.target ? undefined : named(file, t);
  const exact = call?.target ? { target: call.target, checked: crate!, location: call.location } : name;
  if (root && exact?.target && exact.checked?.names) {
    if (!exact.location) return [];
    const uses = new Map<string, { uri: string; range: Diagnostic['range'] }>();
    for (const use of [
      ...(p.context.includeDeclaration ? [exact.location] : []),
      ...namedUses(exact.checked, root, exact.target), ...checkedCallers(exact.checked, root, exact.target),
    ]) uses.set(use.uri + JSON.stringify(use.range), use);
    // The declaration first, then the uses as they stand in the source.
    const [first, ...rest] = uses.values();
    const order = (x: { uri: string; range: Diagnostic['range'] }, y: typeof x) => x.uri.localeCompare(y.uri) ||
      x.range.start.line - y.range.start.line || x.range.start.character - y.range.start.character;
    return p.context.includeDeclaration && first ? [first, ...rest.sort(order)] : [...uses.values()].sort(order);
  }
  if (name) return [];
  if (call) {
    if (!call.location || !crate || !root) return [];
    const uses = checkedCallers(crate, root, call.target);
    if (p.context.includeDeclaration) uses.unshift(call.location);
    return uses;
  }
  const results = [];
  const local = file.binding(t);
  const definitions = local ? [] : resolve(file, t);
  const target = definitions.length === 1 && !definitions[0].file.rt ? definitions[0] : null;
  for (const f of local ? [file] : files(file)) {
    const names = new Set([t.name]);
    if (target) {
      names.clear();
      if (target.file === f) names.add(target.symbol.name);
      for (const [alias, imp] of f.imports) {
        if (target.file.doc.uri.endsWith(imp.path) && imp.name === target.symbol.name)
          names.add(alias);
      }
      if ([...f.modules.values()].some((path) => target.file.doc.uri.endsWith(path)))
        names.add(target.symbol.name);
      if (!names.size) continue;
    }
    for (const token of f.tokens()) {
      if (!names.has(token.name)) continue;
      if (target) {
        const qualifier = f.text.slice(0, token.at).match(/(\w+)\.$/)?.[1];
        if (qualifier) {
          const modulePath = f.modules.get(qualifier);
          if (
            !modulePath ||
            token.name !== target.symbol.name ||
            !target.file.doc.uri.endsWith(modulePath)
          )
            continue;
        } else if (target.file !== f) {
          const imported = f.imports.get(token.name);
          if (
            !imported ||
            imported.name !== target.symbol.name ||
            !target.file.doc.uri.endsWith(imported.path)
          )
            continue;
        }
      }
      if (f.binding(token) !== local) continue;
      if (local && !p.context.includeDeclaration && token.at === local.from) continue;
      if (f.rt !== file.rt && !(f.rt ? f.inProof(token.at) : file.inProof(t.at))) continue;
      if (
        !p.context.includeDeclaration &&
        f.symbols.some((s) => f.doc.offsetAt(s.selectionRange.start) === token.at)
      )
        continue;
      results.push({ uri: f.doc.uri, range: token.range });
    }
  }
  return results;
}

connection.onRequest(
  'proofline/impact',
  (p: TextDocumentPositionParams & { transitive?: boolean }) => {
    const file = active(p);
    if (!file || companion) return [];
    const g = graph(file);
    if (p.transitive) {
      const defs = resolve(file, word(file, p.position));
      if (defs.length !== 1) return [];
      const hit = defs[0];
      return navigation.transitive(
        g,
        hit.file,
        hit.file.doc.offsetAt(hit.symbol.selectionRange.start),
      );
    }
    const results = new Map<string, navigation.Destination>();
    function add(item: navigation.Destination) {
      results.set(item.uri + JSON.stringify(item.range.start), item);
    }
    const seen = new Set();
    for (const ref of references({ ...p, context: { includeDeclaration: false } })) {
      add({ ...ref, kind: 'use', label: 'reference' });
      const f = g.files.find((f) => f.doc.uri === ref.uri);
      if (!f?.rt) continue;
      const at = f.doc.offsetAt(ref.range.start);
      if (!f.inProof(at)) continue;
      const owner = navigation.focus(g, f, at);
      if (!owner || seen.has(owner)) continue;
      seen.add(owner);
      for (const item of navigation.related(g, f, at)) {
        if (['proof', 'helper', 'invariant'].includes(item.kind)) add(item);
      }
    }
    return [...results.values()];
  },
);
documents.listen(connection);
connection.listen();
