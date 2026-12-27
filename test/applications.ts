// Compare structural search with the checker's answer for the same term and hole.
// Usage: applications.js --standalone OBSERVER | --rattle BUILD FIXTURE CRATE OWNER [DEPENDENCIES...]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { application, observeApplication, readApplication, type ApplicationEvidence } from '../application';
import { scan } from '../language';
import { index } from '../navigation';
import { proofSearch } from '../proofSearch';

const corpus = readFileSync('research/application/Corpus.antt', 'utf8');
type Kind = ApplicationEvidence['kind'];
// Hole, term, verdict, and the kind and last component of the name that heads it.
const cases: [string, string, Kind, string?][] = [
  ['target', 'direct', 'fits', 'item direct'],
  ['target', 'converted', 'fits', 'item converted'],
  ['target', 'opaque', 'refused', 'item opaque'],
  ['opened', 'opaque', 'fits', 'item opaque'],
  ['target', 'implicit on', 'fits', 'item implicit'],
  ['target', 'implicit {x = off} on', 'refused', 'item implicit'],
  ['target', 'different', 'refused', 'item different'],
  ['target', 'Left.shared', 'fits', 'item shared'],
  ['target', 'Right.shared', 'refused', 'item shared'],
  ['target', 'shared', 'refused', 'refused'],
  ['target', 'Left.hidden', 'refused', 'refused'],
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

const graph = index([scan(TextDocument.create('file:///corpus/proofs/Corpus.antt', 'antt', 1, corpus))]);
// Search the hole's exact conclusion, then the same head with a repeated and with free arguments.
function structural(name: string, claim: string) {
  const path = name.split('.');
  const rows = corpus.split('\n');
  const block = path.length > 1 ? rows.indexOf('mod ' + path[0] + ' where') : 0;
  const line = rows.findIndex((row, i) => i >= block && row.trim().replace(/^pub /, '').startsWith(path.at(-1)! + ' :'));
  const [head, ...args] = claim.split(' ');
  const queries = head === 'Box' && args.length === 2 ? [claim, 'Box ?x ?x', 'Box _ _'] : [claim];
  return queries.filter((query) => proofSearch(graph, claim, 'conclusion: ' + query)
    .some((it) => it.label === path.at(-1) && it.range.start.line === line));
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
      execFileSync('mkdir', [join(dir, 'src')]);
      ask = async (asked) => {
        writeFileSync(join(dir, 'src/Lib.antt'), asked.text);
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
      ask = async (asked) => {
        writeFileSync(join(dir, 'app', asked.file), asked.text);
        return observeApplication(resolve(tool), PROOFLINE_TOOLCHAIN, dir, [crate, ...deps], owner, asked,
          new AbortController().signal);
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
      const ok = found.kind === expected && (!head || names.some((it) => {
        const [kind, last] = head.split(' ');
        return it.kind === kind && (!last || it.items.length === 1 && it.items[0].split('.').at(-1) === last);
      }));
      if (!ok) wrong++;
      console.log(JSON.stringify({
        ok, hole, term, kind: found.kind, reason: found.reason, claim, after: found.after.map((it) => it.claim),
        identity, structural: claim === undefined ? null : structural(name, claim),
        ...(ok ? {} : { expected, head, found }),
      }));
    }
    console.log(JSON.stringify({ cases: cases.length, wrong }));
    assert.equal(wrong, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

void main().catch((error) => { console.error(error); process.exitCode = 1; });
