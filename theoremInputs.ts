import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const sha256 = (input: string | Buffer) => createHash('sha256').update(input).digest('hex');

export function manifestDigest(files: Map<string, string>) {
  return sha256(JSON.stringify([...files.keys()].sort().map(name => [name, files.get(name)])));
}

// Hash the installed bytes once per unchanged file. Only content and relative
// names enter the portable identity. Local stamps are for cache eviction.
const cache = new Map<string, { stamp: string; digest: string }>();
function stamp(s: fs.BigIntStats) {
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');
}

export function toolchainDigest(dir: string) {
  return identify(dir, 'contents');
}

// Only for local prepared artifacts. Receipts always use the full content digest.
export function preparedInputStamp(dir: string) {
  return identify(dir, 'stamps');
}

function identify(dir: string, mode: 'contents' | 'stamps'): string {
  if (!path.isAbsolute(dir)) throw Error('Expected an absolute compiler directory');
  const root = fs.realpathSync(dir);
  const files = new Map<string, string>();
  const chunk = mode === 'contents' ? Buffer.allocUnsafe(1 << 20) : undefined;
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
    if (!chunk) {
      files.set(name, key);
      return;
    }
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
  const identity = mode === 'contents' ? sha256(args) : stamp(fs.lstatSync(path.join(root, step), { bigint: true }));
  if (args.length > 65536 || identity !== files.get(step)) throw Error('Invalid theorem arguments');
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
