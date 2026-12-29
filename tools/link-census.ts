// Pinned, source-only coverage. Compiler cursor accuracy is tested separately.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { crateIndex } from '../analysis';
import { snapshot } from '../compiler';
import { scan } from '../language';
import { index } from '../navigation';
import { answerFields, fieldAt, proofField } from '../proofRefs';
import { pinned } from '../test/operationCorpus';
import { project } from '../workspace';

const upstream = process.env.RATTLE_ROOT;
assert(upstream, 'Set RATTLE_ROOT to the pinned Rattle checkout');
const workspace = fs.realpathSync(path.join(upstream, 'rattle'));
process.env.PROOFLINE_WORKSPACE = workspace;
const home = path.join(workspace, 'tests/programs');
const git = (...args: string[]) => execFileSync('git', ['-C', home, ...args], { encoding: 'utf8' });
assert.equal(git('rev-parse', 'HEAD').trim(), pinned);
git('diff', '--quiet', 'HEAD', '--', '.', '../../library', '../defs.bzl', '../../bazel/rules.bzl', '../../bazel/proofs.bzl');
const extra = git('ls-files', '--others', '-z', '--', '.', '../../library').split('\0');
assert.deepEqual(extra.filter(name => /(?:\.(?:rt|antt|rs)|\/BUILD(?:\.bazel)?|\/antt-project\.json)$/.test(name)), [],
  'Use a clean checkout without additional project inputs');
const tracked = git('ls-files', '-z').split('\0').filter(Boolean);
const roots = [...new Set(tracked.flatMap(file => file.match(/^(.+)\/src\/.*\.rt$/)?.[1] ?? []))].sort();
const examples = new Set([
  'cancel/proofs/Callers.antt:49 is_all_or_nothing take_two-requires',
  'separate/b/proofs/Lib.antt:35 baseline drop-future-ends',
  'macros/proofs/Lib.antt:12 double_of_next check!abort-then-not-value-lt120-ends',
  'allocator/allocator/proofs/Generic.antt:36 impl-Allocator-for-A-deallocate returns*-requires',
  'by_hand/clauses/proofs/Lib.antt:25 keep returns*',
]);
// Guard refusal identity, not just the total. Accepting a processor-specific
// build and losing an ordinary project would otherwise cancel out in the count.
const exclusions = [
  { kind: 'processor variants', roots: ['assembly/avx512', 'assembly/avx512_copies', 'assembly/floats'],
    error: /^Unsupported additional BUILD target/ },
  { kind: 'processor', roots: ['assembly/avx512_instructions'], error: /^Unsupported proof BUILD setting processor / },
  { kind: 'foreign code', roots: ['assuming', 'assuming/numbers'], error: /^Unsupported or computed BUILD rule/ },
  { kind: 'dependency type depth', roots: ['bare', 'boxes', 'chosen'], error: /^Unsupported proof BUILD setting needs_type_depth / },
  { kind: 'computed test inputs', roots: ['cp', 'reports'], error: /^Unsupported or computed BUILD rule/ },
  { kind: 'disabled proofs', roots: ['destructors/chain', 'destructors/late', 'orders/scalars'],
    error: /^Unsupported (?:proof BUILD setting proved |BUILD load )/ },
  { kind: 'constant evaluation', roots: ['noting'], error: /^Unsupported proof BUILD setting const_eval / },
  { kind: 'generated data', roots: ['quadratic/solve'], error: /^Unsupported BUILD string/ },
  { kind: 'active symlink', roots: ['set/tree', 'vec/vec'], error: /^Unsupported proof input path/ },
];
const unsupported = [];
const gaps = [];
const counts = () => ({ declarations: 0, owners: 0, withFields: 0, fields: 0, roundTrips: 0 });
const summary = {
  projects: roots.length, supported: 0, rattle: 0, antt: 0, functions: 0, safe: 0,
  needs: counts(), goal: counts(),
};
for (const root of roots) {
  const dir = path.join(home, root);
  try {
    const files = [...crateIndex().files(dir, undefined, true)];
    assert(!project(dir, snapshot(dir, files)).detached);
    summary.supported++;
  } catch (error) {
    const exclusion = exclusions.find(entry => entry.roots.includes(root));
    if (!(error instanceof Error) || !exclusion || !exclusion.error.test(error.message)) throw error;
    unsupported.push({ root, kind: exclusion.kind, reason: error.message.replaceAll(workspace + '/', '') });
  }

  // Include navigable proofs even when a strict theorem request cannot be made.
  const files = tracked.filter(file => file.startsWith(root + '/') &&
    /^(src\/.*\.rt|(lemmas|specs|proofs)\/.*\.antt)$/.test(file.slice(root.length + 1)));
  const sources = files.map(file => {
    const src = path.join(home, file);
    const rt = file.endsWith('.rt');
    if (rt) summary.rattle++;
    else summary.antt++;
    return scan(TextDocument.create(URI.file(src).toString(), rt ? 'rattle' : 'antt', 1, fs.readFileSync(src, 'utf8')));
  });
  const graph = index(sources);
  summary.functions += graph.functions.length;
  for (const [i, src] of sources.entries()) {
    if (src.rt) {
      for (const m of src.text.matchAll(/\b(safe\s+)?fn\s+(\w+)\b/g)) {
        if (src.inProof(m.index)) continue;
        const at = m.index + m[0].length - m[2].length;
        const hits = src.functions.filter(fn => fn.name === m[2] && src.doc.offsetAt(fn.selectionRange.start) === at);
        assert.equal(hits.length, 1, files[i] + ' ' + m[0]);
        if (m[1]) summary.safe++;
      }
      continue;
    }
    if (!files[i].startsWith(root + '/proofs/')) continue;
    // Keep the denominator independent of declarations recognized by navigation.
    const declaration = /^[ \t]*pub[ \t]+([\w!*-]+)[^:\n]*:.*?\b\1-(needs|goal)(?![\w!*-])/gm;
    for (const match of src.doc.getText().matchAll(declaration)) {
      const [, name, kind] = match;
      const line = src.doc.positionAt(match.index).line;
      const stats = kind === 'needs' ? summary.needs : summary.goal;
      stats.declarations++;
      const answer = graph.items.find(item => item.file === src && item.symbol.name === name &&
        item.symbol.selectionRange.start.line === line && item.query === name + '-' + kind);
      const fields = answer ? answerFields(answer) : [];
      const owner = answer?.owner;
      if (owner) stats.owners++;
      if (!owner || !fields.length) {
        gaps.push({ file: files[i], line: line + 1, name, kind, missing: owner ? 'fields' : 'owner' });
        continue;
      }
      stats.withFields++;
      for (const field of fields) {
        stats.fields++;
        const forward = proofField(owner, field.name);
        const reverse = fieldAt(owner, src, field.start);
        const site = files[i] + ':' + (field.loc.range.start.line + 1);
        assert.equal(src.doc.getText(field.loc.range), kind === 'goal' ? name : field.name, site);
        assert(forward?.file === src && forward.start === field.start && reverse?.name === field.name, site);
        stats.roundTrips++;
        examples.delete([site, answer.ownerKey, field.name].join(' '));
      }
    }
  }
}
console.log(JSON.stringify({ pinned, summary, unsupported, gaps }, null, 2));
assert.deepEqual(unsupported.map(entry => entry.root), exclusions.flatMap(entry => entry.roots).sort());
assert.deepEqual([...examples], [], 'Missing reference links');
assert.deepEqual(summary, {
  projects: 168, supported: 150, rattle: 179, antt: 438, functions: 871, safe: 6,
  needs: { declarations: 209, owners: 192, withFields: 190, fields: 764, roundTrips: 764 },
  goal: { declarations: 44, owners: 43, withFields: 43, fields: 43, roundTrips: 43 },
});
// A new positive must not silently attach one of these cases to the enclosing function.
assert.equal(gaps.filter(g => g.name.includes('-closure-') && g.missing === 'owner').length, 15);
assert.equal(gaps.filter(g => g.name.endsWith('-impl-Drop-drop') && g.missing === 'owner').length, 2);
assert.deepEqual(gaps.filter(g => g.missing === 'fields').map(g => g.name), ['divide', 'impl-Scale-for-u8-shrink']);
