// Compare structural search with the checker's answer for the same term and hole.
// Usage: applications.js --standalone OBSERVER | --rattle BUILD FIXTURE CRATE OWNER [DEPENDENCIES...]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { application, observeApplication, readApplication, type ApplicationEvidence } from '../application';
import { scan } from '../language';
import { index } from '../navigation';
import { proofSearch } from '../proofSearch';

// Rattle refuses a named module written inside another file, so the homonyms have files of their own.
const files = ['Corpus.antt', 'Corpus/Left.antt', 'Corpus/Right.antt'].map((name) =>
  ({ name, text: readFileSync(join('research/application', name), 'utf8') }));
const corpus = files[0].text;
type Kind = ApplicationEvidence['kind'];
// Hole, term, verdict, and the kind and last components of the name that heads it.
const cases: [string, string, Kind, string?][] = [
  ['target', 'direct', 'fits', 'item direct'],
  ['target', 'converted', 'fits', 'item converted'],
  ['target', 'opaque', 'refused', 'item opaque'],
  ['opened', 'opaque', 'fits', 'item opaque'],
  ['target', 'implicit on', 'fits', 'item implicit'],
  ['target', 'implicit {x = off} on', 'refused', 'item implicit'],
  ['target', 'different', 'refused', 'item different'],
  ['counted', 'Left.shared', 'fits', 'item Left.shared'],
  ['counted', 'Right.shared', 'refused', 'item Right.shared'],
  ['flagged', 'Left.shared', 'refused', 'item Left.shared'],
  ['flagged', 'Right.shared', 'fits', 'item Right.shared'],
  ['counted', 'shared', 'refused', 'refused'],
  ['counted', 'Left.hidden', 'refused', 'refused'],
  ['shadowed', 'direct', 'refused', 'local'],
  ['shadowed', 'implicit direct', 'fits', 'item implicit'],
  ['beside', 'direct', 'fits', 'item direct'],
  ['beside', 'different', 'refused', 'item different'],
  ['broken', 'direct', 'undecided', 'item direct'],
  ['overloaded', 'on', 'fits', 'constructor'],
  ['overloaded', 'held', 'refused', 'constructor held'],
  ['target', 'implicit ?rest', 'goals', 'item implicit'],
  ['double', 'rw p refl', 'fits', 'tactic rw'],
  ['double', 'rw p ?rest', 'goals', 'tactic rw'],
  ['double', 'omega', 'fits', 'tactic omega'],
  ['apart', 'omega', 'refused', 'tactic omega'],
  ['inside', 'direct', 'fits', 'item direct'],
  ['double', 'ap (λ n. n + n) p', 'fits', 'item ap'],
  ['double', 'ap _ p', 'undecided', 'item ap'],
];

const graph = index(files.map(({ name, text }) =>
  scan(TextDocument.create('file:///corpus/proofs/' + name, 'antt', 1, text))));

const claims = new Map([
  ['counted', 'ℕ'], ['flagged', 'Bool'], ['overloaded', 'Bit'],
  ['double', 'a + a ≡ b + b'], ['apart', 'a ≡ b'],
]);
const subgoals = new Map([['implicit ?rest', 'Bit'], ['rw p ?rest', 'b + b ≡ b + b']]);

// Search the hole's exact conclusion, then the same head with a repeated and with free arguments.
// A qualified name must lead to its own file. A bare one stands for its first declaration anywhere.
function structural(name: string, claim: string) {
  const path = name.split('.');
  const at = files.filter((it) => path.length === 1 || it.name === 'Corpus/' + path[0] + '.antt').map((it) => ({
    uri: 'file:///corpus/proofs/' + it.name,
    line: it.text.split('\n').findIndex((row) => row.trim().replace(/^pub /, '').startsWith(path.at(-1)! + ' :')),
  })).find((it) => it.line >= 0);
  const [head, ...args] = claim.split(' ');
  const queries = head === 'Box' && args.length === 2 ? [claim, 'Box ?x ?x', 'Box _ _'] : [claim];
  return queries.filter((query) => proofSearch(graph, claim, 'conclusion: ' + query)
    .some((it) => it.label === path.at(-1) && it.uri === at?.uri && it.range.start.line === at.line));
}

function write(file: string, text: string) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

async function main() {
  const [mode, tool, ...rest] = process.argv.slice(2);
  assert.ok((mode === '--standalone' || mode === '--rattle') && tool);
  const dir = mkdtempSync(join(tmpdir(), 'sidefang-applications-'));
  try {
    let ask: (asked: NonNullable<ReturnType<typeof application>>) => Promise<ApplicationEvidence | undefined>;
    if (mode === '--standalone') {
      const { ANTT_ROOT } = process.env;
      assert.ok(ANTT_ROOT);
      const lib = resolve(ANTT_ROOT, 'lib');
      writeFileSync(join(dir, 'antt-project.json'), JSON.stringify({
        name: 'corpus', mounts: { std: lib, native: join(lib, 'native') }, 'native-extensions': ['nat'],
      }));
      for (const { name, text } of files.slice(1)) write(join(dir, 'src', name.replace('Corpus/', '')), text);
      ask = async (asked) => {
        write(join(dir, 'src/Lib.antt'), asked.text);
        const json = execFileSync(resolve(tool),
          [join(dir, 'antt-project.json'), 'corpus', String(asked.from), String(asked.to)],
          { encoding: 'utf8', timeout: 60000, maxBuffer: 2 ** 21 });
        return readApplication(json, asked, 'corpus');
      };
    } else {
      const [fixture, crate, owner, ...deps] = rest;
      const { PROOFLINE_TOOLCHAIN } = process.env;
      assert.ok(fixture && crate && owner && PROOFLINE_TOOLCHAIN);
      cpSync(fixture, dir, { recursive: true });
      for (const { name, text } of files) write(join(dir, 'app/proofs', name), text);
      // Mount the corpus beside the crate's own proof modules.
      const lib = join(dir, 'app/proofs/Lib.antt');
      const root = readFileSync(lib, 'utf8');
      const mounted = root.replace(/^(?:pub )?mod [A-Z]\w*$/m, 'mod Corpus\n$&');
      assert.notEqual(mounted, root);
      writeFileSync(lib, mounted);
      ask = async (asked) => {
        // Each observation owns its Docker container ID, just like ProofGoals.inspect.
        const snapshot = mkdtempSync(join(tmpdir(), 'sidefang-observe-'));
        try {
          cpSync(dir, snapshot, { recursive: true });
          writeFileSync(join(snapshot, 'app', asked.file), asked.text);
          return await observeApplication(resolve(tool), PROOFLINE_TOOLCHAIN, snapshot, [crate, ...deps], owner,
            asked, new AbortController().signal);
        } finally {
          rmSync(snapshot, { recursive: true, force: true });
        }
      };
    }
    let wrong = 0;
    for (const [hole, term, expected, head] of cases) {
      const lines = corpus.split('\n');
      const line = lines.findIndex((it) => it.includes('?' + hole));
      const start = lines[line].indexOf('?' + hole);
      const range = { start: { line, character: start }, end: { line, character: start + hole.length + 1 } };
      const found = await ask(application('proofs/Corpus.antt', corpus, range, term)!);
      assert.ok(found);
      const [name] = term.split(' ');
      const names = found.names.filter((it) => it.text === name || it.kind === 'refused');
      const identity = names.map((it) => it.kind + ' ' + it.items.join('|'));
      const claim = found.before[0]?.claim;
      const before = claims.get(hole) ?? 'Box on on';
      const after = subgoals.get(term);
      const hits = claim === undefined ? [] : structural(name, claim);
      const qualified = name === 'Left.shared' || name === 'Right.shared';
      const resolved = !head || names.some((it) => {
        const [kind, last] = head.split(' ');
        return it.kind === kind && (!last || it.items.length === 1 && it.items[0].endsWith('.' + last));
      });
      const overloaded = name !== 'on' || names.some((it) => it.items.length === 2 &&
        ['Bit', 'Switch'].every((type) => it.items.some((item) => item.includes('.' + type + ' '))));
      const ok = found.kind === expected && found.before.length === 1 && claim === before &&
        found.after.length === (after === undefined ? 0 : 1) && found.after[0]?.claim === after &&
        (!qualified || hits.includes(before) === (expected === 'fits')) && resolved && overloaded;
      if (!ok) wrong++;
      console.log(JSON.stringify({
        ok, hole, term, kind: found.kind, reason: found.reason, claim, after: found.after.map((it) => it.claim),
        identity, structural: claim === undefined ? null : hits,
        ...(ok ? {} : { expected, before, expectedAfter: after, head, found }),
      }));
    }
    console.log(JSON.stringify({ cases: cases.length, wrong }));
    assert.equal(wrong, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

void main().catch((error) => { console.error(error); process.exitCode = 1; });
