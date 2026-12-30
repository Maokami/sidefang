import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { digest, HeldTrial, readFrame, target, type Limits, type Trial } from '../heldTrial';
import { trialIssues } from '../trialIssues';
import { observeStartup } from './savedStartup';

const file = 'proofs/Lib.antt';
const text = 'pub f : T\nf = λ known. ?goal\n\ng : T\ng = h\n';
const pair = text.replace('?goal', '?goal;').replace('g = h', 'g = λ next. ?second');
const message = (hole: string) => 'this hole needs `T of ' + hole + '`\nknown : ℕ\n  deeper : A';

function frame(source: Buffer, sequence = 1, change: Partial<Record<'digest' | 'start' | 'end' | 'size' | 'rss' | 'body', string>> = {}) {
  const whole = source.toString();
  const at = whole.indexOf('?');
  const hole = /^\?\S+/.exec(whole.slice(at))![0];
  const start = Buffer.byteLength(whole.slice(0, at));
  const body = change.body ?? message(hole);
  const row = ['hole', sequence, change.digest ?? digest(source), change.start ?? start,
    change.end ?? start + Buffer.byteLength(hole), change.size ?? Buffer.byteLength(body), change.rss ?? 10, 12];
  return Buffer.from(row.join('\t') + '\n' + body);
}

// The ordinary command's rendering of the same diagnostic.
function cli(source: string, at: number, hole: string) {
  const [head, ...notes] = message(hole).split('\n');
  const rows = source.slice(0, at).split('\n');
  const line = rows.length, column = [...rows.at(-1)!].length;
  return `error: ${head}\n --> /input/app/${file}:${line}:${column + 1}\n  |\n${line} | ${source.split('\n')[line - 1]}\n` +
    `  | ${' '.repeat(column)}${'^'.repeat([...hole].length)}\n` + notes.map((it) => '    ' + it + '\n').join('') + '\n';
}
function ordinary(source: string, multi = false) {
  const matches = [...source.matchAll(/\?[\p{L}\p{N}_']*/gu)].slice(0, multi ? undefined : 1);
  const errors = matches.map((m) => cli(source, m.index, m[0])).join('');
  const report = errors + 'found ' + matches.length + (matches.length === 1 ? ' error\n' : ' errors\n');
  return { all: [], issues: trialIssues(report, new Map([['app/' + file, source]])) };
}

// This function also runs in the protocol child below.
function wire(source: string, hash: string, n: number, mode: string) {
  const matches = [...source.matchAll(/\?[\p{L}\p{N}_']*/gu)];
  const group = mode.startsWith('multi') && !(mode === 'multi-drop' && n > 1);
  const selected = group ? matches : [mode === 'other-hole' && n === 2 ? matches.at(-1)! : matches[0]];
  if (mode === 'multi-order' && n > 1) selected.reverse();
  const spans: number[][] = [], bodies: Buffer[] = [];
  for (const [index, m] of selected.entries()) {
    const at = Buffer.byteLength(source.slice(0, m.index));
    const wrong = mode === 'wrong' || mode === 'multi-wrong' && index === 1 && n === 1;
    const body = Buffer.from(message(wrong ? 'X' : m[0]));
    spans.push([at, at + Buffer.byteLength(m[0]), body.length]);
    bodies.push(body);
  }
  const fields = spans.length === 1 ? ['hole', n, hash, ...spans[0]] :
    ['holes', n, hash, spans.map((span) => span.join(':')).join(',')];
  const header = [...fields, 10 + n, 20].join('\t') + '\n';
  return Buffer.concat([Buffer.from(header), ...bodies]);
}

test('a frame becomes exactly the ordinary diagnostic', () => {
  for (const source of [text, text.replace('known', 'π'), text.replace('?goal', '?a_longer')]) {
    const bytes = Buffer.from(source);
    const reply = readFrame(frame(bytes), 1, file, bytes)!;
    assert.deepEqual(reply.issues, ordinary(source).issues);
    assert.deepEqual(reply.held, { check: 1, rss: 10, peak: 12 });
  }
  // SHA-256 over an 8-byte little-endian length and the bytes, written out here.
  const envelope = Buffer.concat([Buffer.from([3, 0, 0, 0, 0, 0, 0, 0]), Buffer.from('abc')]);
  assert.equal(digest(Buffer.from('abc')), createHash('sha256').update(envelope).digest('hex'));
});

test('a partial frame waits and any doubtful one is an error', () => {
  const bytes = Buffer.from(text);
  const whole = frame(bytes);
  for (const n of [0, 1, 40, whole.indexOf(10) + 1, whole.length - 1])
    assert.equal(readFrame(whole.subarray(0, n), 1, file, bytes), undefined);
  const wrong = [
    frame(bytes, 2), frame(Buffer.from(text + ' ')), frame(bytes, 1, { digest: '0'.repeat(64) }),
    frame(bytes, 1, { start: '0' }), frame(bytes, 1, { start: '030' }), frame(bytes, 1, { end: '9999' }),
    frame(bytes, 1, { size: '262145' }), frame(bytes, 1, { rss: '13' }), frame(bytes, 1, { body: 'a type error' }),
    Buffer.concat([whole, Buffer.from('x')]), Buffer.from('x'.repeat(300)), Buffer.from('ok\n'),
    frame(bytes, 1, { end: String(Buffer.byteLength(text.split('goal')[0])) }),
  ];
  for (const input of wrong) assert.throws(() => readFrame(input, 1, file, bytes));
  const broken = Buffer.from(whole);
  broken[broken.length - 1] = 0xff;
  assert.throws(() => readFrame(broken, 1, file, bytes));
});

test('grouped frames bind every UTF-8 range and message before releasing any diagnostics', () => {
  const source = pair.replace('known', 'π').replace('second', '다음');
  const bytes = Buffer.from(source);
  const whole = wire(source, digest(bytes), 1, 'multi');
  const decode = (input: Buffer) => readFrame(input, 1, file, bytes);
  for (let n = 0; n < whole.length; n++) assert.equal(decode(whole.subarray(0, n)), undefined);
  assert.deepEqual(decode(whole)?.issues, ordinary(source, true).issues);
  const header = whole.toString().split('\n')[0];
  const spans = header.split('\t')[3];
  const [first, second] = spans.split(',');
  const duplicate = first.slice(0, first.lastIndexOf(':')) + second.slice(second.lastIndexOf(':'));
  assert.throws(() => decode(Buffer.from(whole.toString().replace(spans, first + ',' + duplicate))), /set of holes/);
  for (const wrong of [first, first + ',0:1:2', first + ',' + second + ':1',
    first + ',' + second.replace(/:\d+$/, ':262144'), Array(9).fill(first).join(',')]) {
    assert.throws(() => decode(Buffer.from(whole.toString().replace(spans, wrong))));
  }
  const broken = Buffer.from(whole);
  broken[broken.length - 1] = 0xff;
  assert.throws(() => decode(broken));
  assert.throws(() => decode(Buffer.concat([whole, Buffer.from('x')])));
  const eight = Array.from({ length: 8 }, (_, i) => 'field' + i + ' = ?hole' + i).join('\n');
  const input = Buffer.from(eight);
  assert.deepEqual(readFrame(wire(eight, digest(input), 1, 'multi'), 1, file, input)?.issues, ordinary(eight, true).issues);
});

test('only complete, distinct hole lines in the same authored module can be held', () => {
  const data = new Map([['app/' + file, pair], ['app/proofs/Other.antt', pair]]);
  const report = ordinary(pair, true);
  assert.deepEqual(target(report, data), { file, lines: [1, 4], issues: report.issues });
  const [first, last] = report.issues;
  for (const issues of [
    [first, { ...last, file: 'proofs/Other.antt' }], [first, first],
    [first, { ...last, diagnostic: { ...last.diagnostic, code: 'trial' } }],
    Array(9).fill(last),
  ]) assert.equal(target({ all: [], issues }, data), undefined);
  assert.equal(target({ ...report, failure: 'interrupted' }, data), undefined);
});

test('a single hole must be located in an authored answer', () => {
  const data = new Map([['app/' + file, text]]);
  const report = ordinary(text);
  assert.deepEqual(target(report, data), { file, lines: [1], issues: report.issues });
  const [issue] = report.issues;
  const { start, end } = issue.diagnostic.range;
  const shortened = { start, end: { ...end, character: end.character - 1 } };
  assert.equal(target({ all: [], issues: [{ ...issue, diagnostic: { ...issue.diagnostic, range: shortened } }] }, data), undefined);
  assert.equal(target(report, new Map([['app/' + file, text.replace('?goal', '?goal a' + '?'.repeat(50000) + ' ?tail')]])), undefined);
  assert.equal(target({ ...report, all: [{}] }, data), undefined);
  assert.equal(target({ ...report, issues: [issue, issue] }, data), undefined);
  assert.equal(target({ ...report, issues: [{ ...issue, diagnostic: { ...issue.diagnostic, code: 'trial' } }] }, data), undefined);
  assert.equal(target(report, new Map([['app/' + file, text.replace('?goal', '?goal ?more')]])), undefined);
  for (const name of ['proofs/Impls.antt', 'proofs/Invariants/A.antt', 'specs/Lib.antt'])
    assert.equal(target({ all: [], issues: [{ ...issue, file: name }] }, new Map([['app/' + name, text]])), undefined);
});

// A real child process that speaks the worker's protocol.
const program = `
const { createHash } = require('node:crypto'), fs = require('node:fs');
const [log, mode] = process.argv.slice(1);
const message = ${message.toString()};
const wire = ${wire.toString()};
const say = (s) => fs.appendFileSync(log, s + '\\n');
say('start');
process.on('exit', () => say('gone'));
process.on('SIGTERM', () => process.exit(143));
process.stdin.on('end', () => process.exit(0));
let input = Buffer.alloc(0), n = 0;
process.stdin.on('data', (bytes) => {
  input = Buffer.concat([input, bytes]);
  const end = input.indexOf(10);
  if (end < 0) return;
  const size = Number(input.toString('latin1', 0, end).split('\\t')[2]);
  if (input.length < end + 1 + size) return;
  const source = input.subarray(end + 1, end + 1 + size);
  input = input.subarray(end + 1 + size);
  n++;
  say('edit ' + n);
  if (mode === 'silent' || mode === 'hang' && n > 1) return;
  if (mode === 'exit' && n > 1) process.exit(1);
  const length = Buffer.alloc(8); length.writeBigUInt64LE(BigInt(size));
  const hash = createHash('sha256').update(length).update(source).digest('hex');
  const row = wire(source.toString(), hash, n, mode);
  process.stdout.write(row.subarray(0, 9));
  function finish() {
    if (n === 1 && mode === 'starting' && !fs.existsSync(log + '.resume')) return setTimeout(finish, 2);
    if (n === 2 && ['slow', 'other-hole'].includes(mode) && !fs.existsSync(log + '.resume'))
      return setTimeout(finish, 2);
    process.stdout.write(row.subarray(9));
    if (mode === 'overlap') say('reply ' + n);
  }
  setTimeout(finish, 2);
});`;

function harness(t: TestContext, mode = '', limits: Partial<Limits> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-held-test-'));
  const log = path.join(dir, 'log');
  fs.writeFileSync(log, '');
  const state = { cold: 0, folders: [] as string[], args: [] as string[] };
  const held = new HeldTrial((at, data) => {
    state.folders.push(at);
    fs.writeFileSync(path.join(at, 'size'), String(data.size));
  }, limits, (args) => {
    state.args = args;
    return spawn(process.execPath, ['-e', program, log, mode], { stdio: 'pipe' });
  });
  const previous = process.env.SIDEFANG_WORKER_BUILD;
  const multi = mode.startsWith('multi');
  if (multi) {
    fs.mkdirSync(path.join(dir, 'profile'));
    fs.writeFileSync(path.join(dir, 'profile/worker.manifest'), JSON.stringify({
      protocol: mode === 'multi-v1' ? 'sidefang-trial-v1' : 'sidefang-trial-v2',
    }));
  }
  process.env.SIDEFANG_WORKER_BUILD = multi ? dir : '/private/build';
  t.after(async () => {
    held.stop();
    if (previous === undefined) delete process.env.SIDEFANG_WORKER_BUILD;
    else process.env.SIDEFANG_WORKER_BUILD = previous;
    await new Promise((resolve) => setTimeout(resolve, 20));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const run = (source = text, change: Partial<Trial> = {}, extra: [string, string][] = []) => {
    const data = new Map([['app/' + file, source], ['app/src/lib.rt', 'fn f() {}'], ...extra]);
    const trial = {
      root: '/project', toolchain: '/tool', toolchainId: 'release', data, args: ['app', 'f', 'remaining', 'dep'],
      signal: new AbortController().signal, ...change,
    };
    return held.run<never>(trial, async () => { state.cold++; return ordinary(source, multi); });
  };
  const said = () => fs.readFileSync(log, 'utf8').trim().split('\n');
  const until = async (word: string) => {
    for (let i = 0; i < 400 && !said().includes(word); i++) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.ok(said().includes(word), word + ' in ' + said());
  };
  return { held, state, run, said, until, resume: () => fs.writeFileSync(log + '.resume', '') };
}

test('the saved replay times startup independently of the first result and the next edit', async t => {
  for (const [mode, expected] of [
    ['starting', 'ready'], ['wrong', 'failed'], ['silent', 'timed-out'], ['disabled', 'not-started'],
  ]) await t.test(mode, { timeout: 5000 }, async t => {
    const { run, resume } = harness(t, mode, { boot: mode === 'silent' ? 150 : 3000 });
    if (mode === 'disabled') delete process.env.SIDEFANG_WORKER_BUILD;
    const events: string[] = [];
    const startup = observeStartup((state, ms) => {
      events.push(state);
      assert(ms >= 0 && Number.isFinite(ms));
    });
    t.after(() => startup.mock.restore());
    assert.equal((await run()).held, undefined);
    if (mode === 'starting') {
      assert.deepEqual(events, []);
      resume();
    }
    const edit = await run(text.replace('known', 'prior'));
    assert.equal(edit.held?.check, mode === 'starting' ? 2 : undefined);
    assert.deepEqual(events, [expected]);
  });
});

test('a startup hint overlaps the control but does not authorize a reply', { timeout: 15000 }, async t => {
  for (const mode of ['agrees', 'disagrees', 'superseded', 'failed', 'ambiguous']) {
    await t.test(mode, async t => {
      const { held, run, state, until } = harness(t, 'overlap');
      const data = new Map([['app/' + file, text], ['app/src/lib.rt', 'fn f() {}']]);
      if (mode === 'ambiguous') data.set('app/proofs/Other.antt', text);
      const controller = new AbortController();
      const trial = {
        root: '/project', toolchain: '/tool', toolchainId: 'release', data,
        args: ['app', 'f', 'remaining', 'dep'], signal: controller.signal,
      };
      let release!: () => void;
      const pending = new Promise<void>(resolve => { release = resolve; });
      const initial = held.run(trial, async () => {
        await pending;
        if (mode === 'failed') throw Error('control failed');
        if (mode === 'disagrees') return { all: [], failure: 'not a hole' };
        return ordinary(text);
      });
      if (mode === 'ambiguous') assert.equal(state.folders.length, 0);
      else {
        await until('reply 1');
        assert.equal(held.booting, true);
      }
      if (mode === 'superseded') controller.abort();
      release();
      if (mode === 'failed') await assert.rejects(initial, /control failed/);
      else assert.equal((await initial).held, undefined);
      if (mode === 'agrees') assert.equal((await run()).held?.check, 2);
      else if (mode === 'ambiguous') await until('edit 1');
      else {
        await until('gone');
        assert.equal(held.status(ordinary(text), data, 'f'), 'unavailable');
      }
    });
  }
});

test('foreground checks launch only after an ordinary control confirms a current hole', async t => {
  const { held, state, until, resume } = harness(t, 'starting');
  const data = new Map([['app/' + file, text], ['app/src/lib.rt', 'fn f() {}']]);
  const controller = new AbortController();
  const trial = {
    root: '/project', toolchain: '/tool', toolchainId: 'release', data, startup: 'foreground' as const,
    args: ['app', 'f', 'remaining', 'dep'], signal: controller.signal,
  };
  for (const report of [{ all: [] }, { all: [], failure: 'not a hole' }]) {
    assert.equal(await held.run(trial, async () => report), report);
    assert.equal(state.folders.length, 0);
  }
  const stale = held.run(trial, async () => ordinary(text));
  controller.abort();
  await stale;
  assert.equal(state.folders.length, 0);

  const first = held.run({ ...trial, signal: new AbortController().signal }, async () => ordinary(text));
  assert.equal(state.folders.length, 0, 'worker competed with the first diagnostic');
  assert.equal((await first).held, undefined);
  await until('edit 1');
  assert.equal(held.booting, true);
  resume();
});

for (const startup of ['foreground', 'overlap'] as const) {
  test(startup + ' checks use ordinary diagnostics during startup and retain the ready worker', { timeout: 3000 }, async t => {
    const { run, state, held, until, resume, said } = harness(t, 'starting');
    const first = await run(text, { startup });
    const status = () => held.status(first, new Map([['app/' + file, text]]), 'f');
    await until('edit 1');
    assert.equal(status(), 'starting');
    const source = text.replace('known', 'current');
    const next = await run(source, { startup });
    assert.deepEqual(next.issues, ordinary(source).issues);
    assert.equal(next.held, undefined);
    assert.equal(state.cold, 2);
    assert.deepEqual(said(), ['start', 'edit 1']);
    resume();
    for (let i = 0; i < 200 && held.booting; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(status(), 'ready');
    const warm = await run(text.replace('known', 'live'), { startup });
    assert.equal(warm.held?.check, 2);
    assert.equal(state.cold, 2);
    held.stop();
    assert.equal(status(), 'unavailable');
  });
}

test('a dependency edit during startup replaces the old worker before checking the new snapshot',
    { timeout: 5000 }, async t => {
  const { held, run, until, state, resume } = harness(t, 'starting');
  const dep = (value: string): [string, string][] => [['deps/dep/src/lib.rt', 'fn g() { ' + value + ' }']];
  await run(text, {}, dep('1'));
  await until('edit 1');
  const source = text.replace('known', 'earlier');
  const pending = await run(source, { startup: 'overlap' }, dep('1'));
  assert.equal(pending.held, undefined);
  assert.equal(state.folders.length, 1);
  const changed = await run(source, { startup: 'overlap' }, dep('2'));
  assert.equal(changed.held, undefined);
  assert.equal(state.cold, 3);
  assert.equal(state.folders.length, 2);
  assert.equal(fs.existsSync(state.folders[0]), false);
  resume();
  for (let i = 0; i < 200 && held.booting; i++) await new Promise(resolve => setTimeout(resolve, 5));
  const warm = await run(text, { startup: 'overlap' }, dep('2'));
  assert.equal(warm.held?.check, 2);
  assert.equal(state.cold, 3);
});

test('hold one worker across edits of the hole line', async (t) => {
  const { state, run, said } = harness(t);
  assert.equal((await run()).held, undefined);
  for (const [i, source] of [text.replace('known', 'prior'), text.replace('?goal', '?other'), text].entries()) {
    const reply = await run(source);
    assert.deepEqual(reply.issues, ordinary(source).issues);
    assert.deepEqual(reply.held, { check: i + 2, rss: 12 + i, peak: 20 });
  }
  assert.equal(state.cold, 1);
  assert.deepEqual(state.args.slice(0, 2), ['/private/build', '/tool']);
  assert.deepEqual(state.args.slice(3), [file, 'app', 'f', 'remaining', 'dep']);
  assert.equal(said().filter((it) => it === 'start').length, 1);
});

test('two answer lines can change independently, including the byte offsets of later holes', async (t) => {
  const { state, run, held } = harness(t, 'multi');
  assert.equal((await run(pair)).held, undefined);
  const first = pair.replace('known', 'π');
  const second = first.replace('next', 'longer').replace('?second', '?다음');
  for (const [i, source] of [first, second, pair].entries()) {
    const reply = await run(source);
    assert.equal(reply.held?.check, i + 2);
    assert.deepEqual(reply.issues, ordinary(source, true).issues);
    assert.equal(held.status(reply, new Map([['app/' + file, source]]), 'f'), 'ready');
  }
  assert.equal(state.cold, 1);
  for (const source of [pair.replace('?second', 'term'), pair.replace('g =', 'renamed ='), pair.replace('?goal;', '?goal')]) {
    const reply = await run(source);
    assert.equal(reply.held, undefined);
    assert.deepEqual(reply.issues, ordinary(source, true).issues);
  }
  assert.equal((await run(pair)).held?.check, 5);
  assert.equal(state.cold, 4);
});

test('an omitted, reordered or disputed diagnostic triggers a fresh trial for the whole edit', async (t) => {
  for (const mode of ['multi-wrong', 'multi-drop', 'multi-order', 'multi-v1']) await t.test(mode, async (t) => {
    const { run, state, held } = harness(t, mode);
    await run(pair);
    const edited = pair.replace('next', 'prior');
    const reply = await run(edited);
    assert.equal(reply.held, undefined);
    assert.deepEqual(reply.issues, ordinary(edited, true).issues);
    assert.equal(state.cold, 2);
    if (mode === 'multi-v1') {
      assert.equal(state.folders.length, 0);
      assert.equal(held.status(reply, new Map([['app/' + file, edited]]), 'f'), 'unsupported');
    } else {
      assert.equal(fs.existsSync(state.folders[0]), false);
    }
  });
});

test('any other difference starts again from an ordinary trial', async (t) => {
  const changes: [string, (run: ReturnType<typeof harness>['run']) => ReturnType<ReturnType<typeof harness>['run']>][] = [
    ['earlier declaration', (run) => run('-- note\n' + text)],
    ['later line', (run) => run(text.replace('g = h', 'g = k'))],
    ['another file', (run) => run(text, {}, [['deps/dep/src/lib.rt', 'fn g() {}']])],
    ['function', (run) => run(text, { args: ['app', 'g', 'remaining', 'dep'] })],
    ['release', (run) => run(text, { toolchainId: 'same release, installed again' })],
    ['project', (run) => run(text, { root: '/other' })],
  ];
  for (const [name, change] of changes) await t.test(name, async (t) => {
    const { state, run, until } = harness(t);
    await run();
    assert.ok((await run()).held);
    assert.equal((await change(run)).held, undefined);
    assert.equal(state.cold, 2);
    await until('gone');
    assert.equal(fs.existsSync(state.folders[0]), false);
  });
});

test('a filled hole is an ordinary trial and leaves the worker in place', async (t) => {
  const { state, run, said } = harness(t);
  await run();
  const data = new Map([['app/' + file, text.replace('?goal', 'h')], ['app/src/lib.rt', 'fn f() {}']]);
  assert.equal((await run(text, { data })).held, undefined);
  assert.equal((await run()).held?.check, 2);
  assert.equal(state.cold, 2);
  assert.equal(said().filter((it) => it === 'start').length, 1);
});

test('an edit that can change module exports or generated inputs needs a full trial', async (t) => {
  const { state, run, said } = harness(t);
  const initial = text + 'pub later : T\nlater = h\n-- end -}\n';
  await run(initial);
  assert.equal((await run(initial.replace('?goal', 'rw p ?next'))).held?.check, 2);
  const changes = [
    '?goal {-', '?goal -}', '?goal --', '?goal ; later = h', 'new-by_hand ?goal',
    'fresh-agrees-Hidden ?goal', 'new-needs ?goal', '«later» ?goal',
  ];
  for (const replacement of changes) {
    assert.equal((await run(initial.replace('?goal', replacement))).held, undefined, replacement);
  }
  assert.equal((await run(initial.replace('f =', 'renamed ='))).held, undefined);
  assert.equal(state.cold, changes.length + 2);
  assert.deepEqual(said().filter((item) => item.startsWith('edit ')), ['edit 1', 'edit 2']);
});

test('a worker that disagrees, exits, hangs or stays silent is replaced by an ordinary trial', async (t) => {
  for (const mode of ['wrong', 'silent', 'exit', 'hang']) await t.test(mode, async (t) => {
    const { state, run } = harness(t, mode, { boot: mode === 'silent' ? 150 : 5000, warm: 150 });
    await run();
    const edited = text.replace('known', 'prior');
    const reply = await run(edited);
    assert.equal(reply.held, undefined);
    assert.deepEqual(reply.issues, ordinary(edited).issues);
    assert.equal(state.cold, 2);
    assert.equal(state.folders.length, 1, 'a failed worker must not restart alongside the fallback');
    assert.equal(fs.existsSync(state.folders[0]), false);
  });
});

test('an edit can drain a superseded warm check without publishing it or restarting the worker', async (t) => {
  const { state, run, until, said, resume } = harness(t, 'slow');
  await run();
  const edit = new AbortController();
  const stale = run(text.replace('known', 'prior'), { signal: edit.signal });
  await until('edit 2');
  edit.abort('edit');
  resume();
  await assert.rejects(stale, /superseded/);
  const source = text.replace('?goal', '?longer');
  const fresh = await run(source);
  assert.equal(fresh.held?.check, 3);
  assert.deepEqual(fresh.issues, ordinary(source).issues);
  assert.equal(state.cold, 1);
  assert.deepEqual(said(), ['start', 'edit 1', 'edit 2', 'edit 3']);
});

test('a missing or misdirected reply to a superseded edit retires the worker', async (t) => {
  for (const mode of ['hang', 'other-hole']) await t.test(mode, async (t) => {
    const { run, until, state, resume } = harness(t, mode);
    const source = text.replace('g = h', 'g = ?elsewhere');
    await run(source);
    const edit = new AbortController();
    const stale = run(source.replace('known', 'prior'), { signal: edit.signal });
    await until('edit 2');
    edit.abort('edit');
    resume();
    await Promise.all([assert.rejects(stale, /superseded/), until('gone')]);
    const next = await run(source);
    assert.equal(next.held, undefined);
    assert.deepEqual(next.issues, ordinary(source).issues);
    assert.equal(state.cold, 2);
  });
});

test('a new edit stops waiting for startup and shutdown interrupts a pending drain', async (t) => {
  await t.test('startup', { timeout: 3000 }, async (t) => {
    const { held, run, until } = harness(t, 'silent');
    await run();
    const edit = new AbortController();
    const stale = run(text, { signal: edit.signal });
    await until('edit 1');
    edit.abort('edit');
    await assert.rejects(stale, /superseded/);
    assert.equal(held.booting, true);
  });
  await t.test('shutdown', async (t) => {
    const { held, run, until } = harness(t, 'hang');
    await run();
    const edit = new AbortController();
    const stale = run(text, { signal: edit.signal });
    await until('edit 2');
    edit.abort('edit');
    held.stop();
    await assert.rejects(stale, /superseded/);
    await until('gone');
  });
});

test('cancellation kills a running check but only leaves a starting worker', async (t) => {
  const { state, run, until } = harness(t, 'hang');
  await run();
  const early = new AbortController();
  const leaving = run(text, { signal: early.signal });
  early.abort();
  await assert.rejects(leaving, /superseded/);
  await until('edit 1');
  const late = new AbortController();
  const running = run(text, { signal: late.signal });
  await until('edit 2');
  late.abort();
  await assert.rejects(running, /superseded/);
  await until('gone');
  assert.equal(state.cold, 1);
  assert.equal(fs.existsSync(state.folders[0]), false);
});

test('expire when idle, after a bounded number of checks, for other trials and on exit', async (t) => {
  await t.test('idle', async (t) => {
    const { state, run, until } = harness(t, '', { idle: 40 });
    await run();
    await until('gone');
    assert.equal((await run()).held, undefined);
    assert.equal(state.cold, 2);
  });
  await t.test('count', async (t) => {
    const { state, run } = harness(t, '', { checks: 3 });
    await run();
    assert.deepEqual([(await run()).held?.check, (await run()).held?.check], [2, 3]);
    assert.equal((await run()).held, undefined);
    assert.equal(state.cold, 2);
  });
  await t.test('another trial', async (t) => {
    const { held, run, until } = harness(t, 'silent');
    await run();
    await until('edit 1');
    await held.yield();
    await until('gone');
  });
  await t.test('stop', async (t) => {
    const { held, state, run, until } = harness(t);
    await run();
    await run();
    held.stop();
    assert.equal(fs.existsSync(state.folders[0]), false);
    await until('gone');
  });
});

test('stay on the ordinary path without an absolute build or a usable one', async (t) => {
  const { state, run, said } = harness(t);
  for (const value of ['', 'relative/build', undefined]) {
    if (value === undefined) delete process.env.SIDEFANG_WORKER_BUILD;
    else process.env.SIDEFANG_WORKER_BUILD = value;
    assert.equal((await run()).held, undefined);
  }
  assert.deepEqual(said(), ['']);
  assert.equal(state.cold, 3);
});
