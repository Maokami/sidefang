// Replay already available driver and goal rows. No subprocess or theorem check runs here.
import assert from 'node:assert/strict';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { Compiler } from '../compiler';
import { ProofGoals } from '../goals';
import { scan } from '../language';
import { index } from '../navigation';
import { Workbench } from '../workbench';

async function measure(lines: number, calls: number, chain = false) {
  const header = '// 한글 𝓁\r\n'.repeat(lines) + 'fn f() {\r\n';
  const body = chain ? '  x' + '.child()'.repeat(calls) + ';\r\n' : '  child(x);\r\n'.repeat(calls);
  const source = scan(TextDocument.create('file:///crate/src/main.rt', 'rattle', 1,
    header + body + '}'));
  const names = Array.from({ length: calls }, (_, i) => i === 0 ? 'child' : 'child-' + (i + 1));
  const fields = names.map((name) => name + '-requires');
  const proof = scan(TextDocument.create('file:///crate/proofs/Lib.antt', 'antt', 1,
    'pub f : f-needs\nf = record {\n' + fields.map((name) => '  ' + name + ' = λ known. known.requires;').join('\n') + '\n}'));
  const graph = index([source, proof]);
  const bytes = Buffer.from(source.doc.getText().replaceAll('\r\n', '\n'));
  let at = 0;
  const fn = bytes.indexOf('f()');
  const driver = names.map((name, i) => {
    at = chain ? bytes.indexOf('x.child') : bytes.indexOf('child(x)', at + 1);
    const size = chain ? 1 + (i + 1) * '.child()'.length : 'child(x)'.length;
    return ['step', 'src/main.rt', fn, at, size, 'call', name].join('\t');
  }).concat('ok');
  const compiler = new Compiler('/mock');
  compiler.check = async () => driver;
  const trials = new ProofGoals();
  const timeline = fields.map((name, i) => ({
    name, line: lines + 2 + (chain ? 0 : i), facts: 0, given: 0, added: [], removed: [],
  }));
  trials.query = async (_root, _files, _file, _prefix, _remaining, selection) => {
    const line = await selection;
    return {
      status: 'trial', crate: 'app', timeline,
      goals: timeline.filter((row) => row.line === line).map((row) => ({
        ...row, claim: 'test', facts: [], given: [], hints: [],
      })),
    };
  };
  const bench = new Workbench(trials, compiler);
  const samples: number[] = [];
  for (let turn = -5; turn < 40; turn++) {
    const i = (turn + 5) * 17 % calls;
    const position = chain
      ? { line: lines + 1, character: 4 + i * '.child()'.length }
      : { line: lines + i + 1, character: 2 };
    const start = performance.now();
    const result = await bench.query('/crate', graph, source, position, false);
    const elapsed = performance.now() - start;
    if (turn >= 0) samples.push(elapsed);
    assert('timeline' in result && result.timeline);
    if (turn >= 0) assert.equal(result.driver, 'reused');
    assert.equal(result.timeline.length, calls);
    assert.deepEqual(result.focus, [fields[i]]);
    assert.deepEqual(result.timeline[i].source?.anchor, position);
    assert.equal(result.goals[chain ? i : 0].proof?.range.start.line, i + 2);
  }
  samples.sort((a, b) => a - b);
  const middle = samples.length / 2;
  return {
    lines, calls, ...(chain && { chain }), queries: samples.length,
    medianMs: Number(((samples[middle - 1] + samples[middle]) / 2).toFixed(3)),
    p95Ms: Number(samples[Math.ceil(0.95 * samples.length) - 1].toFixed(3)),
  };
}

async function run() {
  delete process.env.PROOFLINE_WORKSPACE;
  process.env.PROOFLINE_TOOLCHAIN = '/mock';
  for (const [lines, calls] of [[0, 8], [2000, 20], [2000, 100], [2000, 250]])
    console.log(JSON.stringify(await measure(lines, calls)));
  if (process.argv.includes('--scale')) {
    console.log(JSON.stringify(await measure(2000, 1000)));
    console.log(JSON.stringify(await measure(0, 100, true)));
  }
}
void run();
