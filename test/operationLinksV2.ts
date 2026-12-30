import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { Compiler } from '../compiler';
import { ProofGoals } from '../goals';
import { scan } from '../language';
import { focus, index } from '../navigation';
import { Workbench } from '../workbench';

const pinned = '3237c1496bb7566637d2bacf51c67d8c984d4e56';
type Link = {
  owner: string;
  goal: string;
  span: [start: number, end: number, endLine?: number];
  answer: [file: string, line: number];
  lineOnly?: 'hint' | 'abstain';
};
type Site = { cursor: [line: number, column: number, token: string]; link: Link | null };
type Fixture = { program: string; digest: string; sites: Site[] };

// One-based lines, zero-based UTF-16 columns. A null link requires abstention.
const corpus: Fixture[] = [
  {
    program: 'local', digest: '045877a23026729c15eacbb375e743379c3a5f7c221d798aecd5ad66181e2bda',
    sites: [
      { cursor: [42, 11, '*'], link: { owner: 'main', goal: 'overflow_mul-result', span: [9, 18], answer: ['Lib', 28] } },
      { cursor: [42, 7, '+'], link: { owner: 'main', goal: 'overflow_add-result', span: [4, 18], answer: ['Lib', 29] } },
      { cursor: [42, 23, '*'], link: { owner: 'main', goal: 'overflow_mul-result-2', span: [21, 30], answer: ['Lib', 30] } },
      { cursor: [42, 19, '+'], link: { owner: 'main', goal: 'overflow_add-result-2', span: [4, 30], answer: ['Lib', 32] } },
      { cursor: [42, 31, '+'], link: { owner: 'main', goal: 'overflow_add-result-3', span: [4, 42], answer: ['Lib', 34] } },
    ],
  },
  {
    program: 'blocks', digest: 'e97a4327a346702689f67c6db68dd23f7159b603b910e168a15364c8ad1606fb',
    sites: [
      { cursor: [27, 4, 'run'], link: { owner: 'main', goal: 'run-requires', span: [4, 6, 33], answer: ['Lib', 33] } },
      { cursor: [32, 13, '+'], link: null },
    ],
  },
  {
    program: 'cancel', digest: 'b8ec8ec3bcfde11a8b6c2b6e11c2645ee6eb3a424ef504fed7ef0cce742a352c',
    sites: [
      { cursor: [39, 10, '+='], link: { owner: 'take_ticket', goal: 'overflow_add-next',
        span: [4, 14], answer: ['Tickets', 13], lineOnly: 'hint' } },
      { cursor: [40, 10, '-'], link: { owner: 'take_ticket', goal: 'overflow_sub-result',
        span: [4, 13], answer: ['Tickets', 14], lineOnly: 'abstain' } },
      { cursor: [70, 14, '-='], link: { owner: 'run_for', goal: 'overflow_sub-polls',
        span: [8, 18], answer: ['Callers', 36] } },
      { cursor: [80, 25, 'take_two'], link: { owner: 'is_all_or_nothing', goal: 'take_two-requires',
        span: [25, 44], answer: ['Callers', 49] } },
    ],
  },
];

function load(root: string, fixture: Fixture) {
  const hash = createHash('sha256');
  const files = fs.readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter(name => /^(src|proofs|specs|lemmas)\/.*\.(rt|antt)$/.test(name)).sort()
    .map(name => {
      const file = path.join(root, name);
      const bytes = fs.readFileSync(file);
      hash.update(name).update('\0').update(bytes).update('\0');
      return scan(TextDocument.create(URI.file(file).toString(), name.endsWith('.rt') ? 'rattle' : 'antt',
        1, bytes.toString('utf8')));
    });
  assert.equal(hash.digest('hex'), fixture.digest, fixture.program + ' source or proofs changed');
  return index(files);
}

async function measure(root: string, fixture: Fixture, bench: Workbench) {
  const graph = load(root, fixture);
  const file = graph.files.find(f => f.doc.uri.endsWith('/src/main.rt'))!;
  const rows = [];
  for (const { cursor: [line, character, token], link } of fixture.sites) {
    const site = { program: fixture.program, line, character, token };
    const label = JSON.stringify(site);
    const cursor = { line: line - 1, character };
    const at = file.doc.offsetAt(cursor);
    assert(file.text.startsWith(token, at), label);
    const owner = focus(graph, file, at)?.path;
    assert.equal(owner, link?.owner, label);
    const reply = await bench.query(root, graph, file, cursor, false);
    const pair = await bench.pair(root, graph, file, cursor);
    if (!link) {
      assert(!('owner' in reply) && !reply.goals.length, label);
      assert(!('label' in pair) && !('pairs' in pair), label);
      rows.push({ ...site, source: 'declined', paired: false, reverse: false });
      continue;
    }

    assert('timeline' in reply && reply.timeline, label + ' ' + reply.status);
    assert.equal(reply.owner, link.owner, label);
    assert(['responded', 'reused'].includes(reply.driver!), label + ' ' + reply.driver);
    const matches = reply.timeline.filter(g => g.name === link.goal);
    assert.equal(matches.length, 1, label);
    const [{ observation, source, proof }] = matches;
    assert(observation && source && proof, label);
    assert.equal(observation.name, link.goal, label);
    assert.equal(observation.owner, link.owner, label);
    assert.equal(observation.file, 'src/main.rt', label);
    assert.equal(observation.line, line, label);
    assert.equal(source.uri, file.doc.uri, label);
    const [name, answerLine] = link.answer;
    const answer = graph.files.find(f => f.doc.uri.endsWith('/proofs/' + name + '.antt'))!;
    assert.equal(proof.uri, answer.doc.uri, label);
    assert.equal(proof.range.start.line + 1, answerLine, label);
    assert.equal(answer.doc.getText(proof.range), link.goal, label);

    const exact = !!source.anchor;
    assert.deepEqual(reply.focus, exact ? [link.goal] : [], label);
    if (exact) {
      const [start, end, endLine = line] = link.span;
      assert.deepEqual(source.range, {
        start: { line: line - 1, character: start }, end: { line: endLine - 1, character: end },
      }, label);
      assert.deepEqual(source.anchor, cursor, label);
    } else {
      assert(link.lineOnly, label);
      const point = { line: line - 1, character: 0 };
      assert.deepEqual(source.range, { start: point, end: point }, label);
    }
    const paired = 'proof' in pair;
    assert.equal(paired, exact || link.lineOnly === 'hint', label);
    if (paired) {
      assert.equal(pair.label, link.goal, label);
      assert.deepEqual(pair.proof, proof, label);
      assert.deepEqual(pair.observation, observation, label);
      assert.deepEqual(pair.source, source, label);
    } else {
      assert(!exact && 'goalsOnly' in pair && pair.goalsOnly, label);
    }
    const reverse = await bench.pair(root, graph, answer, proof.range.start);
    assert('proof' in reverse, label);
    assert.equal(reverse.label, link.goal, label);
    assert.deepEqual(reverse.proof, proof, label);
    assert.deepEqual(reverse.source, source, label);
    assert.deepEqual(reverse.observation, observation, label);
    rows.push({ ...site, owner, goal: link.goal, focus: reply.focus, source: exact ? 'exact' : 'lineOnly',
      range: source.range, answer: name + '.antt:' + answerLine, paired, reverse: true });
  }
  return rows;
}

async function run() {
  const { RATTLE_ROOT: upstream, PROOFLINE_DRIVER: driver, PROOFLINE_TOOLCHAIN: tool } = process.env;
  assert(upstream && driver && tool, 'Set RATTLE_ROOT, PROOFLINE_DRIVER and PROOFLINE_TOOLCHAIN');
  assert.equal(fs.readFileSync(path.join(tool, 'UPSTREAM_COMMIT'), 'utf8').trim(), pinned);
  process.env.PROOFLINE_WORKSPACE = path.join(upstream, 'rattle');
  const rows: Awaited<ReturnType<typeof measure>> = [];
  for (const fixture of corpus) {
    const root = path.join(upstream, 'rattle/tests/programs', fixture.program);
    const compiler = new Compiler(driver);
    try {
      rows.push(...await measure(root, fixture, new Workbench(new ProofGoals(), compiler)));
    } finally {
      compiler.stop();
    }
  }
  const count = (source: string) => rows.filter(r => r.source === source).length;
  const summary = { total: rows.length, exact: count('exact'), lineOnly: count('lineOnly'),
    declined: count('declined'), paired: rows.filter(r => r.paired).length, reverse: rows.filter(r => r.reverse).length };
  console.log(JSON.stringify({ corpus: 'operation-links-v2', pinned, summary, rows }, null, 2));
}

export { corpus, load as loadCorpus, pinned };

if (require.main === module) void run();
