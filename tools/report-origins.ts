import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Position, Range } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { parseFoundationObligations, type FoundationGoalKey } from '../foundation';
import { foundationOrigins } from '../foundationOrigins';
import { checkReportCrate } from '../workspace';
import { corpus as v1, pinned } from '../test/operationCorpus';
import { expected } from '../test/operationLinks';
import { corpus as v2, loadCorpus, pinned as secondPin } from '../test/operationLinksV2';

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const programs = [...v1, ...v2];
type Fixture = (typeof programs)[number];
type Report = ReturnType<typeof parseFoundationObligations>;
type Site = { cursor: Position; key: FoundationGoalKey; range: Range; token: string;
  reference: 'expression' | 'macro' | 'line-allowed' | 'declined' };

function readJSON(file: string, hash?: string) {
  const stat = fs.lstatSync(file);
  assert(stat.isFile() && stat.size <= 16 * 1024 * 1024, 'Expected a bounded regular file');
  const bytes = fs.readFileSync(file);
  if (hash) assert.equal(digest(bytes), hash, 'Report does not match the pinned digest');
  return new TextDecoder('utf8', { fatal: true }).decode(bytes);
}

function sites(fixture: Fixture, root: string, doc: TextDocument): Site[] {
  if ('owner' in fixture) return fixture.sites.map(site => {
    const { cursor, start, end } = expected(doc, site);
    return { cursor, token: site.cursor.replace(/[()]$/, ''), range: { start, end },
      key: { function: fixture.owner, goal: site.name }, reference: site.generated ? 'macro' : 'expression' };
  });
  const graph = loadCorpus(root, fixture);
  assert.equal(graph.files.find(f => f.doc.uri === doc.uri)?.doc.getText(), doc.getText(), 'Changed v2 corpus source');
  return fixture.sites.map(({ cursor: [line, character, token], link }) => {
    const cursor = { line: line - 1, character };
    assert(doc.getText().startsWith(token, doc.offsetAt(cursor)));
    if (!link) {
      // The standard client abstains here. The handwritten nested-owner case
      // comes from test/foundationOrigins.test.ts, not an enclosing call.
      assert(fixture.program === 'blocks' && line === 32 && character === 13);
      return { cursor, token, reference: 'declined',
        key: { function: 'main-closure-1-async-block', goal: 'overflow_add-result' },
        range: { start: { line: 31, character: 8 }, end: { line: 31, character: 19 } } };
    }
    const [start, end, endLine = line] = link.span;
    return { cursor, token, key: { function: link.owner, goal: link.goal },
      reference: link.lineOnly ? 'line-allowed' : 'expression',
      range: { start: { line: line - 1, character: start }, end: { line: endLine - 1, character: end } } };
  });
}

function compare(report: Report, root: string, doc: TextDocument, changed: TextDocument, site: Site, sites: Site[]) {
  const { cursor, key, range, token } = site;
  const pick = foundationOrigins(report, root, doc, cursor);
  const reverse = foundationOrigins(report, root, doc, key);
  for (const query of [{ line: cursor.line + 1, character: cursor.character }, key]) {
    const stale = foundationOrigins(report, root, changed, query);
    assert(stale.status === 'stale' && !stale.goals.length, 'Changed buffer retained an origin');
  }
  const goal = reverse.goals[0];
  const expectedKeys = sites.filter(s => isDeepStrictEqual(s.cursor, cursor)).map(s => s.key);
  const selected = pick.goals.map(({ function: owner, goal }) => ({ function: owner, goal }));
  const includes = (k: FoundationGoalKey) => selected.some(s => isDeepStrictEqual(k, s));
  const score = () => {
    if (reverse.status === 'ambiguous' || pick.status === 'ambiguous') return 'ambiguous';
    if (!goal) return 'unknown';
    if (site.reference === 'macro' || goal.precision !== 'operation') return 'coarse';
    if (!isDeepStrictEqual(goal.source.range, range)) return 'different-span';
    if (!includes(key)) return 'not-selected';
    if (selected.length !== expectedKeys.length || !expectedKeys.every(includes)) return 'different-selection';
    if (pick.status !== 'focus' || !goal.focus) return 'span-only';
    if (!isDeepStrictEqual(goal.focus.start, cursor) || doc.getText(goal.focus) !== token)
      return 'different-focus';
    return 'matched';
  };
  return { ...site, score: score(), changedBuffer: 'stale', cursorStatus: pick.status, reverseStatus: reverse.status,
    expectedKeys, selected,
    reported: goal && { answered: goal.answered, precision: goal.precision, range: goal.source.range, focus: goal.focus } };
}

// Use only local fixture names for paths. The producer identity is an explicit
// caller assertion. A matching checksum cannot establish how a file was made.
export function compareReports(dir: string, producer: string, upstream = process.env.RATTLE_ROOT) {
  assert.equal(pinned, secondPin);
  assert(producer === 'handwritten' || /^[0-9a-f]{40}$/.test(producer), 'Expected a producer commit or handwritten');
  const bundle = JSON.parse(readJSON(path.join(dir, 'manifest.json')));
  assert(bundle?.version === 1 && bundle.producer === producer, 'Unpinned report producer');
  assert(Array.isArray(bundle.reports) && bundle.reports.length > 0 && bundle.reports.length <= programs.length);
  const hashes = new Map<string, string>();
  for (const { program, sha256 } of bundle.reports) {
    assert(programs.some(f => f.program === program) && !hashes.has(program), 'Unknown or repeated fixture');
    assert(typeof sha256 === 'string' && /^[0-9a-f]{64}$/.test(sha256), 'Missing report digest');
    hashes.set(program, sha256);
  }
  const results = programs.map(fixture => {
    const { program } = fixture;
    const corpus = 'hash' in fixture ? 'operation-links-v1' : 'operation-links-v2';
    const total = fixture.sites.length;
    const sha256 = hashes.get(program);
    if (!sha256) return { corpus, program, total, status: 'unreported' };
    assert(upstream || program === 'probe', 'Set RATTLE_ROOT for upstream fixtures');
    const root = program === 'probe' ? path.join(__dirname, '../../test/corpus/operation-links-v1')
      : path.resolve(upstream!, 'rattle/tests/programs', program);
    const file = 'file' in fixture ? fixture.file : 'src/main.rt';
    const report = parseFoundationObligations(readJSON(path.join(dir, program + '.json'), sha256));
    assert(report.crate && report.files?.size === 1 && report.files.has(file), 'Expected one named source digest and crate');
    checkReportCrate(root, report.crate);
    assert(report.obligations.every(row => !row.span || row.span.file === file), 'Unexpected obligation source');
    const bytes = fs.readFileSync(path.join(root, file));
    const source = digest(bytes);
    if ('hash' in fixture) assert.equal(source, fixture.hash, 'Wrong v1 corpus source');
    assert.equal(source, report.files.get(file), 'Stale producer source digest');
    const uri = URI.file(path.join(root, file)).toString();
    const doc = TextDocument.create(uri, 'rattle', 1, bytes.toString('utf8'));
    const changed = TextDocument.create(uri, 'rattle', 2, '// é\r\n' + doc.getText());
    const reference = sites(fixture, root, doc);
    const rows = reference.map(site => compare(report, root, doc, changed, site, reference));
    return { corpus, program, total, status: 'compared', sha256, source, file, rows };
  });
  function summary(fixtures: typeof results) {
    const rows = fixtures.flatMap(r => r.rows ?? []);
    return { total: fixtures.reduce((n, r) => n + r.total, 0), compared: rows.length,
      matched: rows.filter(row => row.score === 'matched').length };
  }
  return { schema: 'sidefang.origin-comparison.v1', producer, reference: pinned,
    ...summary(results), corpora: {
      v1: summary(results.filter(r => r.corpus === 'operation-links-v1')),
      v2: summary(results.filter(r => r.corpus === 'operation-links-v2')),
    }, results };
}

if (require.main === module) {
  try {
    const [dir, producer] = process.argv.slice(2);
    assert(process.argv.length === 4, 'Usage: node dist/tools/report-origins.js DIRECTORY PRODUCER');
    console.log(JSON.stringify(compareReports(dir, producer), null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Cannot compare reports');
    process.exitCode = 2;
  }
}
