import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { URI } from 'vscode-uri';
import { crateIndex } from './analysis';
import type { Source } from './language';
import { dependencies, type TrialMeta } from './workspace';

// Receipt input digest for the distribution pinned by tools/fetch-toolchain.sh.
// This includes the theorem step and logic, not the locally built readers.
export const pinnedTheoremInputs = {
  upstream: '3237c1496bb7566637d2bacf51c67d8c984d4e56',
  expected: 'e851f7ca3af9e83e69aa691bb9bfe503764a7104e6f8560c9bd4fee0de8385de',
};

export const sha256 = (input: string | Buffer) => createHash('sha256').update(input).digest('hex');

function manifestDigest(files: Map<string, string>) {
  return sha256(JSON.stringify([...files.keys()].sort().map(name => [name, files.get(name)])));
}

// Hash the installed bytes once per unchanged file. Only content and relative
// names enter the portable identity. Local stamps are for cache eviction.
const cache = new Map<string, { stamp: string; digest: string }>();
function stamp(s: fs.BigIntStats) {
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');
}

export function toolchainDigest(dir: string): string {
  if (!path.isAbsolute(dir)) throw Error('Expected an absolute compiler directory');
  const root = fs.realpathSync(dir);
  const files = new Map<string, string>();
  const chunk = Buffer.allocUnsafe(1 << 20);
  let count = 0, remaining = 4 * 1024 ** 3;
  function add(name: string, tree = false) {
    if (++count > 20000 || name.length > 4096 || !/^[\w.+-]+(?:\/[\w.+-]+)*$/.test(name) ||
        name.split('/').some(part => part === '..' || part === '.'))
      throw Error('Unsupported theorem input');
    const file = path.join(root, name);
    const stat = fs.lstatSync(file, { bigint: true });
    if (tree && stat.isDirectory()) {
      for (const entry of fs.readdirSync(file)) add(name + '/' + entry, true);
      return;
    }
    if (!stat.isFile() || (name === 'toolchain/steps/theorem.args' && stat.size > 65536n) ||
        (remaining -= Number(stat.size)) < 0) throw Error('Invalid theorem input');
    const key = stamp(stat);
    let result = cache.get(file);
    if (!result || result.stamp !== key) {
      const hash = createHash('sha256');
      const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        for (let bytes; (bytes = fs.readSync(fd, chunk)) > 0;) hash.update(chunk.subarray(0, bytes));
        if (key !== stamp(fs.fstatSync(fd, { bigint: true }))) throw Error('Theorem input changed');
      } finally { fs.closeSync(fd); }
      result = { stamp: key, digest: hash.digest('hex') };
      if (cache.size >= 20000) cache.clear();
      cache.set(file, result);
    }
    files.set(name, result.digest);
  }
  const step = 'toolchain/steps/theorem.args';
  for (const name of ['bin/rattle', 'SHA256SUMS', 'UPSTREAM_COMMIT', step]) add(name);
  const args = fs.readFileSync(path.join(root, step), 'utf8');
  if (args.length > 65536 || sha256(args) !== files.get(step)) throw Error('Invalid theorem arguments');
  const lines = args.split('\n');
  const flags = ['--logic', '--checked-logic', '--logic-hashes', '--interface', '--contracts'];
  const required = new Set(flags);
  for (const [i, flag] of lines.entries()) {
    if (!flags.includes(flag)) continue;
    const value = lines[i + 1];
    const input = flag === '--logic' ? value?.match(/^\w+=(.+)$/)?.[1] : value;
    if (!input) throw Error('Missing theorem input');
    const name = 'toolchain/root/' + input;
    add(name, flag === '--logic' || flag === '--checked-logic');
    if (flag === '--contracts') add(name + '.below');
    required.delete(flag);
  }
  if (required.size) throw Error('Incomplete theorem arguments');
  return manifestDigest(files);
}

function environmentInputs(root: string, workspace: string | undefined) {
  const meta: TrialMeta = { crate: '' };
  const locations = new Map<string, string>();
  const deps = dependencies(root, workspace, locations, meta);
  if (!workspace || meta.detached || !meta.root) throw Error('Missing workspace for saved crate');
  const base = fs.realpathSync(workspace);
  const files = new Map<string, string>();
  const read = (file: string) => {
    const target = fs.realpathSync(file);
    const s = fs.statSync(target);
    if (!target.startsWith(base + path.sep) || !s.isFile() || s.size > 1024 * 1024)
      throw Error('Unsupported saved input');
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(target));
  };
  function build(dir: string, prefix: string) {
    const name = fs.existsSync(path.join(dir, 'BUILD.bazel')) ? 'BUILD.bazel' : 'BUILD';
    files.set(prefix + name, sha256(read(path.join(dir, name))));
  }
  build(root, 'app/');
  for (const [name, value] of deps) {
    const location = locations.get(name)!;
    const text = read(location);
    if (text.replaceAll('\r\n', '\n') !== value) throw Error('Dependency changed during read');
    files.set(name, sha256(text));
    if (/^deps\/[^/]+\/src\/lib\.rt$/.test(name))
      build(path.dirname(path.dirname(location)), name.slice(0, -'src/lib.rt'.length));
  }
  return { files, meta, read, environment: manifestDigest(files) };
}

// Predict the receipt inputs for an editor change without issuing a receipt.
export function projectedSources(root: string, sources: Source[], file: Source, text: string) {
  const { files, meta } = environmentInputs(root, process.env.PROOFLINE_WORKSPACE);
  if (!sources.includes(file)) throw Error('Proof outside the reviewed crate');
  for (const source of sources) {
    const name = path.relative(root, URI.parse(source.doc.uri).fsPath);
    files.set('app/' + name, sha256(source === file ? text : source.doc.getText()));
  }
  if (!files.has('app/' + meta.root)) throw Error('Missing crate entry');
  return { crate: meta.crate, sources: manifestDigest(files) };
}

export function crateInputs(root: string, workspace: string | undefined, sources: Source[]) {
  const { files, meta, read, environment } = environmentInputs(root, workspace);
  for (const file of sources) {
    const name = URI.parse(file.doc.uri).fsPath;
    const text = read(name);
    if (file.doc.getText() !== text) throw Error('Source changed during read');
    files.set('app/' + path.relative(root, name), sha256(text));
  }
  if (!files.has('app/' + meta.root)) throw Error('Missing crate entry');
  return { crate: meta.crate, files, revision: manifestDigest(files), environment };
}

export function crateDigest(root: string, workspace = process.env.PROOFLINE_WORKSPACE): string {
  const dir = fs.realpathSync(root);
  return crateInputs(dir, workspace, [...crateIndex().files(dir, undefined, true)]).revision;
}
