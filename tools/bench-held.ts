// Explicit benchmark of the opt-in held trial, through the production LSP over stdio.
// bench-held.js [EDITS] times warm edits. bench-held.js --changes runs the invalidation controls.
// bench-held.js --multi [PROJECT] [EDITS] compares edits to two open answers with fresh controls.
// bench-held.js --live checks real edit feedback during startup and on an unsupported edit.
// bench-held.js --burst supersedes edits already sent to the worker.
// bench-held.js --controls runs only the ordinary half and needs no worker build.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createMessageConnection, StreamMessageReader, StreamMessageWriter, type PublishDiagnosticsParams,
} from 'vscode-languageserver/node';
import { URI } from 'vscode-uri';
import { digest, type Held } from '../heldTrial';
import { examples, fixtures, pin, reinstall } from './bench-incremental';

type Reply = { status: string; revision: number; reused?: boolean; held?: Held; worker?: string; issues?: unknown[] };
type Fixture = { holes: number; project: string; root: string; uri: string; original: string; dependency: string; texts: Map<string, string> };

function load(workspace: string, [project, file, field, helper, dep]: string[]): Fixture {
  const root = path.join(workspace, 'tests/programs', project);
  const proof = path.join(root, 'proofs', file);
  const original = fs.readFileSync(proof, 'utf8');
  const answer = new RegExp('(' + field + ' = λ )known\\.[^;]+;');
  assert.match(original, answer);
  const put = (body: string, source = original) => source.replace(answer, '$1' + body + ';');
  const moved = original.replaceAll(helper, helper + '_edited').replace(helper + '_edited', '\n' + helper + '_edited');
  return {
    holes: 1, project, root, uri: URI.file(proof).toString(), original,
    dependency: path.resolve(root, '..', dep, 'src/lib.rt'),
    // The second text keeps the hole's byte range and changes only the binder in the message.
    texts: new Map([
      ['known', put('known. ?short')], ['prior', put('prior. ?short')],
      ['utf8', put('π. ?wide')], ['longer', put('known. ?a_longer_hole')],
      ['earlier', put('known. ?short', moved)], ['grouped', put('known. (?grouped)')],
    ]),
  };
}

function secondHole(fixture: Fixture) {
  const field = fixture.project === 'vec/app' ? 'overflow_add-index' : 'returns';
  const next = new RegExp('(\\?\\w+;\\n +' + field + ' = λ )known\\.[^;]+;');
  for (const name of ['known', 'prior', 'utf8', 'longer']) {
    const source = fixture.texts.get(name)!;
    assert.match(source, next);
    const other = name === 'utf8' ? 'κ. ?second' : 'known. ?other';
    fixture.texts.set(name, source.replace(next, '$1' + other + ';'));
  }
  fixture.holes = 2;
}

async function connect(fixture: Fixture, workspace: string, toolchain: string, build: string, minutes: number, observe = false) {
  const { uri } = fixture;
  const server = childProcess.fork(__filename, observe ? ['--server', '--burst'] : ['--server'], {
    silent: true, env: { ...process.env, SIDEFANG_WORKSPACE: workspace, SIDEFANG_DRIVER: '',
      SIDEFANG_TOOLCHAIN: toolchain, SIDEFANG_WORKER_BUILD: build },
  });
  const watchdog = setTimeout(() => server.kill(), minutes * 60000);
  server.stderr!.pipe(process.stderr);
  const rpc = createMessageConnection(new StreamMessageReader(server.stdout!), new StreamMessageWriter(server.stdin!));
  let version = 1, elapsed = 0, start = 0;
  let published: PublishDiagnosticsParams | undefined;
  const seen: PublishDiagnosticsParams[] = [];
  rpc.onNotification('textDocument/publishDiagnostics', (params: PublishDiagnosticsParams) => {
    if (params.uri !== uri || !params.diagnostics.some((d) => d.code === 'hole')) return;
    elapsed = performance.now() - start;
    published = params;
    seen.push(params);
  });
  rpc.listen();
  await rpc.sendRequest('initialize', { processId: process.pid, rootUri: URI.file(fixture.root).toString(), capabilities: {} });
  await rpc.sendNotification('initialized', {});
  await rpc.sendNotification('textDocument/didOpen', { textDocument: { uri, languageId: 'antt', version, text: fixture.original } });
  const change = (text: string) => rpc.sendNotification('textDocument/didChange', {
    textDocument: { uri, version: ++version }, contentChanges: [{ text }],
  });
  const request = (text: string, options: { live?: boolean; cachedOnly?: boolean } = {}) => {
    const before = text.slice(0, text.indexOf('?')).split('\n');
    const position = { line: before.length - 1, character: before.at(-1)!.length };
    return rpc.sendRequest<Reply>('proofline/goals', { textDocument: { uri }, position, remaining: true, ...options });
  };
  return {
    seen, change, request, version: () => version,
    sent: () => once(server, 'message', { signal: AbortSignal.timeout(30000) }),
    // Time from sending the edit to receiving its versioned diagnostic.
    async ask(text: string, edit = true, live = false) {
      published = undefined;
      const count = seen.length;
      start = performance.now();
      if (edit) await change(text);
      const reply = await request(text, { live });
      const current = published as PublishDiagnosticsParams | undefined;
      assert(current && current.version === version, reply.status);
      assert.equal(seen.length - count, 1, 'expected just one publication for this edit');
      assert.equal(current.diagnostics.length, fixture.holes);
      assert.equal(reply.issues?.length, fixture.holes);
      assert(current.diagnostics.every((d) => d.code === 'hole'));
      return { reply, ms: elapsed, evidence: JSON.stringify([current.diagnostics, reply.issues]) };
    },
    async serverPeak() {
      const result = once(server, 'message');
      server.send('peak');
      const [peak] = await result;
      assert(Number.isSafeInteger(peak) && peak > 0);
      return peak as number;
    },
    async close() {
      if (server.exitCode !== null || server.signalCode !== null) return;
      const exit = once(server, 'exit');
      await rpc.sendRequest('shutdown');
      await rpc.sendNotification('exit');
      assert.equal((await exit)[0], 0);
      rpc.dispose();
    },
    kill() {
      clearTimeout(watchdog);
      if (server.exitCode === null) server.kill();
    },
  };
}

type Client = Awaited<ReturnType<typeof connect>>;
async function using<T>(client: Client, body: (client: Client) => Promise<T>) {
  try {
    return await body(client);
  } finally {
    try {
      await client.close();
    } finally {
      client.kill();
    }
  }
}

const extra = '\npub fn extra() {}\n';

// Every expected diagnostic comes from its own theorem process on the ordinary path.
async function controls(fixture: Fixture, workspace: string, toolchain: string, names: string[]) {
  const library = fs.readFileSync(fixture.dependency, 'utf8');
  const rows = new Map<string, string>();
  await using(await connect(fixture, workspace, toolchain, '', Math.max(15, 2 * names.length)), async (client) => {
    for (const name of names) {
      if (name === 'dependency') fs.writeFileSync(fixture.dependency, library + extra);
      const source = fixture.texts.get(name === 'dependency' ? 'known' : name)!;
      const { reply, evidence, ms } = await client.ask(source);
      assert.equal(reply.held, undefined);
      assert.equal(reply.reused, false);
      rows.set(name, evidence);
      console.log(JSON.stringify({ project: fixture.project, control: name, source: digest(Buffer.from(source)), ms: +ms.toFixed(1) }));
    }
  }).finally(() => fs.writeFileSync(fixture.dependency, library));
  assert.notEqual(rows.get('known'), rows.get('prior'), 'the binder must change the message');
  return rows;
}

async function gone(build: string) {
  for (let i = 0; i < 40; i++) {
    const ids = childProcess.execFileSync('docker', ['ps', '-q', '--filter', 'volume=' + path.join(build, 'profile')]);
    if (!ids.length) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  assert.fail('a worker container outlived its session');
}

async function timing(fixture: Fixture, workspace: string, toolchain: string, build: string, n: number) {
  const names = ['known', 'prior'];
  const choices = ['utf8', 'longer', 'known', 'prior'];
  for (let i = 0; i < n; i++) {
    const base = choices[i % choices.length];
    const name = base + i;
    fixture.texts.set(name, fixture.texts.get(base)!.replace(/\?\w+/g, (hole) => hole + Math.floor(i / 4)));
    names.push(name);
  }
  assert.equal(new Set(names.map((name) => fixture.texts.get(name))).size, n + 2);
  const expected = await controls(fixture, workspace, toolchain, names);
  const ms: number[] = [];
  let ordinaryMs = 0, first = 0, peak = 0, retained = 0, serverPeakKiB = 0;
  await using(await connect(fixture, workspace, toolchain, build, 10 + n / 4), async (client) => {
    const cold = await client.ask(fixture.texts.get('known')!);
    assert.equal(cold.reply.held, undefined);
    assert.equal(cold.evidence, expected.get('known'));
    ordinaryMs = cold.ms;
    let revision = cold.reply.revision;
    // The first edit also waits for the worker to start. Report it, and keep it out of the warm samples.
    for (let i = 0; i <= n; i++) {
      const name = names[i + 1];
      const source = fixture.texts.get(name)!;
      const { reply, evidence, ms: elapsed } = await client.ask(source);
      assert.equal(evidence, expected.get(name), name);
      assert.equal(reply.held?.check, i + 2, 'the same worker must answer edit ' + i);
      assert.equal(reply.reused, false);
      assert(reply.revision > revision);
      revision = reply.revision;
      peak = Math.max(peak, reply.held.peak);
      retained = reply.held.rss;
      if (i) ms.push(elapsed);
      else first = elapsed;
      console.log(JSON.stringify({ project: fixture.project, edit: i, name, version: client.version(), revision,
        source: digest(Buffer.from(source)), ms: +elapsed.toFixed(2), ...reply.held }));
    }
    serverPeakKiB = await client.serverPeak();
  });
  await gone(build);
  ms.sort((a, b) => a - b);
  const median = (ms[Math.floor((n - 1) / 2)] + ms[Math.floor(n / 2)]) / 2;
  console.log(JSON.stringify({
    project: fixture.project, holes: fixture.holes, n, ordinaryMs, first, throughFirstEditMs: ordinaryMs + first, median, p95: ms[Math.ceil(0.95 * n) - 1], max: ms[n - 1],
    serverPeakKiB, workerPeakKiB: peak, workerLastKiB: retained,
  }));
}

// The worker must bootstrap in parallel with a real ordinary diagnostic. Wait
// for readiness via non-launching reads, then exercise both sides of the gate.
async function live(fixture: Fixture, workspace: string, toolchain: string, build: string) {
  const expected = await controls(fixture, workspace, toolchain, ['known', 'prior', 'utf8', 'grouped', 'longer']);
  const { texts, project } = fixture;
  await using(await connect(fixture, workspace, toolchain, build, 10), async (client) => {
    let previous = 0;
    const ask = async (name: string, check?: number) => {
      const source = texts.get(name)!;
      const { reply, evidence, ms } = await client.ask(source, true, true);
      assert.equal(evidence, expected.get(name), name);
      assert.equal(reply.held?.check, check, name);
      assert.equal(reply.reused, false);
      assert(reply.revision > previous);
      previous = reply.revision;
      console.log(JSON.stringify({ project, edit: name, version: client.version(), revision: reply.revision,
        source: digest(Buffer.from(source)), ms: +ms.toFixed(2), worker: reply.worker, ...reply.held }));
      return reply;
    };
    assert.equal((await ask('known')).worker, 'starting');
    const started = performance.now();
    const edit = await ask('prior');
    const publications = client.seen.length;
    let state = edit.worker;
    while (state === 'starting' && performance.now() - started < 125000) {
      await new Promise(resolve => setTimeout(resolve, 250));
      const read = await client.request(texts.get('prior')!, { cachedOnly: true });
      assert.equal(read.revision, edit.revision);
      assert.equal(read.reused, true);
      assert.deepEqual(read.issues, edit.issues);
      assert.equal(client.seen.length, publications);
      state = read.worker;
    }
    assert.equal(state, 'ready');
    console.log(JSON.stringify({ project, readyObservedMs: +(performance.now() - started).toFixed(2) }));
    assert.equal((await ask('utf8', 2)).worker, 'ready');
    assert.equal((await ask('grouped')).worker, 'unsupported');
    assert.equal((await ask('longer', 3)).worker, 'ready');
  });
  await gone(build);
}

// Observe only the discarded edit, after the production adapter wrote it to the
// worker. Two back-to-back LSP messages could otherwise cancel before dispatch.
function observeBurst() {
  childProcess.spawn = new Proxy(childProcess.spawn, {
    apply(target, receiver, args) {
      const child = Reflect.apply(target, receiver, args) as childProcess.ChildProcessWithoutNullStreams;
      if (path.basename(args[0]) !== 'run-trial-worker.sh') return child;
      child.stdin.write = new Proxy(child.stdin.write, {
        apply(write, stream, data) {
          const result = Reflect.apply(write, stream, data);
          if (Buffer.isBuffer(data[0]) && data[0].includes('?a_longer_hole')) process.send!('sent');
          return result;
        },
      });
      return child;
    },
  });
}

async function burst(fixture: Fixture, workspace: string, toolchain: string, build: string) {
  const expected = await controls(fixture, workspace, toolchain, ['known', 'prior']);
  const text = (name: string) => fixture.texts.get(name)!;
  await using(await connect(fixture, workspace, toolchain, build, 10, true), async (client) => {
    const cold = await client.ask(text('known'));
    assert.equal(cold.evidence, expected.get('known'));
    assert.equal(cold.reply.held, undefined);
    const warm = await client.ask(text('prior'));
    assert.equal(warm.evidence, expected.get('prior'));
    assert.equal(warm.reply.held?.check, 2);
    console.log(JSON.stringify({ project: fixture.project, coldMs: cold.ms, firstEditMs: warm.ms }));
    for (let i = 0; i < 30; i++) {
      const count = client.seen.length;
      await client.change(text('longer'));
      const sent = client.sent();
      const stale = client.request(text('longer'));
      assert.equal((await sent)[0], 'sent');
      const name = i % 2 ? 'prior' : 'known';
      const { reply, evidence, ms } = await client.ask(text(name));
      assert.match((await stale).status, /Sources changed|superseded/);
      assert.equal(client.seen.length, count + 1);
      assert.equal(reply.held?.check, 4 + 2 * i);
      assert.equal(reply.reused, false);
      assert.equal(evidence, expected.get(name));
      console.log(JSON.stringify({ project: fixture.project, burst: i, name, version: client.version(),
        ms: +ms.toFixed(2), ...reply.held }));
    }
  });
  await gone(build);
}

function replace(file: string) {
  fs.copyFileSync(file, file + '.next', fs.constants.COPYFILE_FICLONE | fs.constants.COPYFILE_EXCL);
  fs.renameSync(file + '.next', file);
}

async function changes(fixture: Fixture, workspace: string, toolchain: string, build: string) {
  const expected = await controls(fixture, workspace, toolchain, ['known', 'prior', 'earlier', 'dependency']);
  const library = fs.readFileSync(fixture.dependency, 'utf8');
  const text = (name: string) => fixture.texts.get(name)!;
  await using(await connect(fixture, workspace, toolchain, build, 30), async (client) => {
    const step = async (label: string, name: string, held: boolean, edit = true, control = name) => {
      const version = client.version();
      const { reply, evidence, ms } = await client.ask(text(name), edit);
      assert.equal(evidence, expected.get(control), label);
      assert.equal(!!reply.held, held, label);
      assert.equal(reply.reused, false, label);
      if (!edit) assert.equal(client.version(), version);
      console.log(JSON.stringify({ project: fixture.project, step: label, held: reply.held ?? null, revision: reply.revision, ms: +ms.toFixed(1) }));
      return reply.revision;
    };
    await step('cold', 'known', false);
    let revision = await step('same range, new binder', 'prior', true);
    // Identical bytes in place of the installed ones. The document keeps its version.
    for (const [label, install] of [
      ['worker binary', () => replace(path.join(build, 'upstream/rattle/build/stage2/rattle'))],
      ['worker manifest', () => replace(path.join(build, 'profile/worker.manifest'))],
      ['release compiler', () => reinstall(toolchain, 'bin/rattle')],
      ['release logic', () => reinstall(toolchain, 'toolchain/root/bazel-out/k8-fastbuild/bin/bazel/logic.hashes')],
    ] as const) {
      install();
      const next = await step(label + ' replaced', 'prior', false, false);
      assert(next > revision, 'stale revision after ' + label);
      await step('after ' + label, 'known', true);
      revision = await step('back after ' + label, 'prior', true);
    }
    await step('earlier declaration', 'earlier', false);
    await step('restored declaration', 'known', false);
    await step('held again', 'prior', true);
    fs.writeFileSync(fixture.dependency, library + extra);
    await step('dependency', 'known', false, true, 'dependency');
    fs.writeFileSync(fixture.dependency, library);
    await step('restored dependency', 'known', false, false);
    await step('held after dependency', 'prior', true);
    // Supersede a request on the held session before its answer can be used.
    client.seen.length = 0;
    await client.change(text('longer'));
    const stale = client.request(text('longer'));
    await client.change(text('known'));
    assert.match((await stale).status, /Sources changed|superseded/);
    assert.deepEqual(client.seen, []);
    const { evidence } = await client.ask(text('prior'));
    assert.equal(evidence, expected.get('prior'));
    console.log(JSON.stringify({ project: fixture.project, step: 'superseded request withheld' }));
  }).finally(() => fs.writeFileSync(fixture.dependency, library));
  await gone(build);
}

async function main() {
  const { RATTLE_ROOT, PROOFLINE_TOOLCHAIN, SIDEFANG_WORKER_BUILD } = process.env;
  const [mode = '30', only] = process.argv.slice(2);
  assert(RATTLE_ROOT && PROOFLINE_TOOLCHAIN);
  assert(mode === '--controls' || SIDEFANG_WORKER_BUILD && path.isAbsolute(SIDEFANG_WORKER_BUILD));
  assert.equal(fs.readFileSync(path.join(PROOFLINE_TOOLCHAIN, 'UPSTREAM_COMMIT'), 'utf8').trim(), pin);
  const n = mode === '--multi' ? Number(process.argv[4] ?? 4) : mode.startsWith('--') ? 0 : Number(mode);
  // One worker answers at most 64 texts, including the control and the first edit.
  assert(mode === '--controls' || mode === '--changes' || mode === '--burst' || mode === '--live' || (Number.isSafeInteger(n) && n > 0 && n <= 60));
  const chosen = examples.filter(([project]) => !only || project === only);
  assert(chosen.length);
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-held-bench-')));
  try {
    const workspace = fixtures(dir, RATTLE_ROOT);
    const copy = (from: string, to: string) => {
      fs.cpSync(fs.realpathSync(from), path.join(dir, to), {
        recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE,
      });
      return path.join(dir, to);
    };
    for (const row of chosen) {
      const fixture = load(workspace, row);
      if (mode === '--multi') secondHole(fixture);
      if (mode === '--controls')
        await controls(fixture, workspace, PROOFLINE_TOOLCHAIN, ['known', 'prior', 'utf8', 'longer', 'earlier', 'dependency']);
      else if (mode === '--live') await live(fixture, workspace, PROOFLINE_TOOLCHAIN, SIDEFANG_WORKER_BUILD!);
      else if (mode === '--burst') await burst(fixture, workspace, PROOFLINE_TOOLCHAIN, SIDEFANG_WORKER_BUILD!);
      else if (n) await timing(fixture, workspace, PROOFLINE_TOOLCHAIN, SIDEFANG_WORKER_BUILD!, n);
      else {
        const suffix = row[0].replace('/', '-');
        const compiler = 'upstream/rattle/build/stage2/rattle';
        const build = path.join(dir, 'build-' + suffix);
        fs.mkdirSync(path.dirname(path.join(build, compiler)), { recursive: true });
        fs.copyFileSync(path.join(SIDEFANG_WORKER_BUILD!, compiler), path.join(build, compiler), fs.constants.COPYFILE_FICLONE);
        copy(path.join(SIDEFANG_WORKER_BUILD!, 'profile'), 'build-' + suffix + '/profile');
        await changes(fixture, workspace, copy(PROOFLINE_TOOLCHAIN, 'toolchain-' + suffix), build);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
if (process.argv[2] === '--server') {
  if (process.argv[3] === '--burst') observeBurst();
  process.once('message', () => process.send!(process.resourceUsage().maxRSS));
  require('../server');
} else {
  void main().catch((error) => { console.error(error); process.exitCode = 1; });
}
