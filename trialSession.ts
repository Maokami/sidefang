import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { preparedInputStamp } from './theoremInputs';
import { type BundleKey, reuseBundle } from './engine/host';

// The pinned installation is local and read-only in the container. Track the
// compiler and the actual inputs of its theorem step, not just the goal reader.
export function toolchainIdentity(toolchain: string) {
  const hash = createHash('sha256');
  function stamp(file: string) {
    const s = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
    hash.update(JSON.stringify([file, s && [s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs].map(String)]));
  }
  const args = path.join(toolchain, 'toolchain/steps/theorem.args');
  for (const file of ['bin/rattle', 'goal-reader', 'field-reader', 'UPSTREAM_COMMIT', 'SHA256SUMS'])
    stamp(path.join(toolchain, file));
  if (process.env.ANTT_BIN && path.isAbsolute(process.env.ANTT_BIN)) stamp(process.env.ANTT_BIN);
  for (const script of ['proof-trial.sh', 'run-proof-trial.sh', 'read-fields.sh'])
    stamp(path.join(__dirname, '../tools', script));
  // Replacing an opt-in checker retires completed answers as a new release does.
  for (const [build, manifest, script] of [
    [process.env.SIDEFANG_APPLICATION_BUILD, 'application.manifest', 'run-application.sh'],
    [process.env.SIDEFANG_WORKER_BUILD, 'worker.manifest', 'run-trial-worker.sh'],
  ] as const) {
    if (!build || !path.isAbsolute(build)) continue;
    for (const file of ['upstream/rattle/build/stage2/rattle', 'profile/compiler.sha256', 'profile/' + manifest])
      stamp(path.join(build, file));
    stamp(path.join(__dirname, '../tools', script));
  }
  stamp(args);
  if (fs.existsSync(args)) {
    for (const line of fs.readFileSync(args, 'utf8').split('\n')) {
      if (!line.startsWith('bazel-out/')) continue;
      const file = path.join(toolchain, 'toolchain/root', line);
      stamp(file);
      if (line.endsWith('.contracts')) stamp(file + '.below');
    }
  }
  return hash.digest('hex');
}

type Bundle = { key: BundleKey; files: Map<string, Buffer>; stamp?: string };
export type StagedBundle = Bundle & { stamp: string };
type Plan = {
  collect?: (stdout: string) => string;
  validate?: () => void;
  onStdout?: (chunk: string) => void;
  staged?: StagedBundle;
};

const exportLimit = 17 * 1024 * 1024;

function artifact(file: string, row: string) {
  const tag = 'artifact\t' + file + '\t';
  if (!row.startsWith(tag)) return;
  const text = row.slice(tag.length);
  const bytes = Buffer.from(text, 'base64');
  if (bytes.length && bytes.toString('base64') === text) return bytes;
}

// The adapter finishes exporting the dependencies before starting the theorem.
// Decode one row at a time. Never stage a partial export or any of the report.
function observeExport(
  plan: Plan, toolchain: string, key: BundleKey, names: string[], signal: AbortSignal, priorStamp?: string,
) {
  let stamp: string;
  try { stamp = priorStamp ?? preparedInputStamp(toolchain); } catch { return; }
  const files = new Map<string, Buffer>();
  let size = 0, decoded = 0;
  let parts: string[] = [];
  let done = false;
  plan.onStdout = chunk => {
    if (signal.aborted) return;
    if (done) { plan.staged = undefined; return; }
    size += Buffer.byteLength(chunk);
    if (size > exportLimit) { done = true; return; }
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf('\n', start);
      if (end < 0) { parts.push(chunk.slice(start)); return; }
      const name = names[files.size];
      const bytes = artifact(name, parts.join('') + chunk.slice(start, end));
      if (!bytes || (decoded += bytes.length) > 12 * 1024 * 1024) { done = true; return; }
      parts = [];
      files.set(name, bytes);
      start = end + 1;
      if (files.size === names.length) {
        done = true;
        if (start !== chunk.length) return;
        try {
          if (toolchainIdentity(toolchain) === key[0] && preparedInputStamp(toolchain) === stamp)
            plan.staged = { key, files, stamp };
        } catch { /* A changing installation cannot supply a staged export. */ }
        return;
      }
    }
  };
}

// One private in-memory bundle per server. The container can write only to
// tmpfs. On a hit the artifacts travel back inside the read-only snapshot.
export class TrialSession {
  private preparedToolchain?: string;
  private bundle?: Bundle;

  // A completed report or retained worker can bypass the bundle lookup entirely.
  checkerId(toolchain: string) {
    const id = toolchainIdentity(toolchain);
    return this.preparedToolchain === toolchain ? id + ':' + preparedInputStamp(toolchain) : id;
  }

  preload(toolchain: string, data: Map<string, string>, crate: string, deps: string[], staged?: StagedBundle) {
    const { collect } = this.plan(toolchain, data, crate, 'remaining', deps, { staged });
    // A panel waiting in the queue must capture the same identity as the completed bundle.
    this.preparedToolchain = toolchain;
    return collect;
  }

  prepare(toolchain: string, data: Map<string, string>, args: string[], dir: string, panel?: AbortSignal): Plan {
    const [crate, , mode, ...deps] = args;
    if (!deps.length || (mode !== 'generated' && mode !== 'remaining')) return {};
    return this.plan(toolchain, data, crate, mode, deps, { dir, panel });
  }

  private plan(toolchain: string, data: Map<string, string>, crate: string,
    mode: 'generated' | 'remaining', deps: string[], options: { dir?: string; panel?: AbortSignal; staged?: StagedBundle }): Plan {
    const { dir, staged, panel } = options;
    const hash = createHash('sha256');
    for (const [name, source] of data) {
      if (name.startsWith('deps/') || name.startsWith('graph/'))
        hash.update(JSON.stringify([name, source]));
    }
    const key: BundleKey = [
      toolchainIdentity(toolchain),
      createHash('sha256').update(JSON.stringify([crate, deps])).digest('hex'),
      hash.digest('hex'),
    ];
    const cached = [staged, this.bundle].find(item => item && reuseBundle(mode, item.key, key));
    const stamp = !dir || this.preparedToolchain === toolchain || cached?.stamp ? preparedInputStamp(toolchain) : undefined;
    const validate = stamp === undefined ? undefined : () => {
      if (preparedInputStamp(toolchain) !== stamp) throw Error('Prepared theorem inputs changed, retry');
    };
    if (cached && cached.stamp === stamp) {
      if (!dir) {
        this.bundle = cached;
        return {};
      }
      fs.mkdirSync(path.join(dir, 'artifacts'));
      for (const [name, bytes] of cached.files)
        fs.writeFileSync(path.join(dir, 'artifacts', name), bytes);
      return { validate };
    }

    if (!deps.every(name => /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name))) throw Error('Invalid dependency name');
    const names = deps.flatMap(name => [name + '.rti', name + '.contracts', name + '.contracts.below']);
    const collect = (stdout: string) => {
      const files = new Map<string, Buffer>();
      let offset = 0;
      for (const file of names) {
        const end = stdout.indexOf('\n', offset);
        if (end < 0 || end > exportLimit) return stdout;
        const bytes = artifact(file, stdout.slice(offset, end));
        if (!bytes) return stdout;
        files.set(file, bytes);
        offset = end + 1;
      }
      if (!dir && offset !== stdout.length) return stdout;
      validate?.();
      this.bundle = { key, files, stamp };
      return stdout.slice(offset);
    };
    const plan: Plan = { collect };
    if (panel && mode === 'remaining') observeExport(plan, toolchain, key, names, panel, stamp);
    return plan;
  }
}
