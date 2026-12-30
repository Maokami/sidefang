import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from './proofIdentity';

export const mainFile = 'engine/src/main.rt';
export const declarationFiles = ['engine/specs/Lib.antt', 'engine/proofs/Lib.antt'] as const;
type BodyFile = typeof mainFile | (typeof declarationFiles)[number];
const generated = ['dist/', 'node_modules/', 'editors/vscode/dist/', 'editors/vscode/node_modules/', 'doc/tags'];
const required = [mainFile, 'engine/BUILD.bazel', ...declarationFiles,
  'tools/parity.ts', 'tools/build-engine.sh', 'package-lock.json'];
const maxTree = 16 * 1024 * 1024;

function git(dir: string, args: string[], input = '') {
  return execFileSync('git', ['--no-replace-objects', '-C', dir, ...args], {
    input, maxBuffer: maxTree + 1024 * 1024, timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'],
  });
}

// The reviewer chooses a trusted local Git repository. Never check out a tree,
// invoke a diff driver or interpret paths supplied by the remote proposal.
export function frozenBase(root: string, entry: BodyFile) {
  const dir = path.dirname(root);
  if (!process.env.PROOFLINE_WORKSPACE || fs.realpathSync(process.env.PROOFLINE_WORKSPACE) !== dir ||
      root !== path.join(dir, 'engine') || git(dir, ['rev-parse', '--show-toplevel']).toString().trim() !== dir)
    throw Error('Select the engine crate in a trusted Sidefang repository at SIDEFANG_WORKSPACE');
  const commit = git(dir, ['rev-parse', '--verify', 'HEAD']).toString().trim();
  if (!/^[a-f0-9]{40}$/.test(commit)) throw Error('Expected a committed baseline');
  const tree = git(dir, ['ls-tree', '-rzl', '--full-tree', commit]).toString();
  const rows = tree.split('\0').filter(Boolean);
  let remaining = maxTree;
  if (rows.length > 2048) throw Error('Too many baseline files');
  const entries = rows.map(row => {
    const m = /^(100644|100755) blob ([a-f0-9]{40}) +([0-9]+)\t([\w./-]{1,512})$/.exec(row);
    if (!m || m[4].split('/').some(p => ['', '.', '..', '.git'].includes(p.toLowerCase())) ||
        (remaining -= Number(m[3])) < 0) throw Error('Unsupported Git tree entry or size');
    return { mode: m[1], oid: m[2], length: Number(m[3]), name: m[4] };
  });
  const blobs = git(dir, ['cat-file', '--batch'], entries.map(e => e.oid + '\n').join(''));
  const files = new Map<string, Buffer>();
  let i = 0;
  for (const { oid, length, name } of entries) {
    const header = oid + ' blob ' + length + '\n';
    if (blobs.toString('ascii', i, i + header.length) !== header) throw Error('Invalid baseline blob');
    i += header.length;
    files.set(name, blobs.subarray(i, i + length));
    i += length;
    if (blobs[i++] !== 10) throw Error('Incomplete baseline');
  }
  if (i !== blobs.length || !required.every(f => files.has(f)) || !entries.some(e => e.name.startsWith('test/')))
    throw Error('Missing engine or grading inputs');
  const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(files.get(entry)!);
  const index = entries.map(e => e.mode + ' ' + e.oid + ' 0\t' + e.name + '\0').join('');
  function matches(expected: string) {
    if (git(dir, ['rev-parse', '--verify', 'HEAD']).toString().trim() !== commit ||
        git(dir, ['ls-files', '--stage', '-z']).toString() !== index ||
        git(dir, ['ls-files', '--others', '-z', ...generated.map(p => '--exclude=/' + p)]).length) return false;
    for (const { name, mode } of entries) {
      const f = path.join(dir, name);
      const bytes = name === entry ? Buffer.from(expected) : files.get(name)!;
      const stat = fs.lstatSync(f, { throwIfNoEntry: false });
      if (!stat?.isFile() || stat.size !== bytes.length || fs.realpathSync(f) !== f ||
          !!(stat.mode & 0o111) !== (mode === '100755') || !fs.readFileSync(f).equals(bytes)) return false;
    }
    return true;
  }
  function rebuild(destination: string, bodyEdit: string) {
    for (const [name, bytes] of files) {
      const f = path.join(destination, name);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, name === entry ? bodyEdit : bytes, { flag: 'wx', mode: 0o600 });
    }
  }
  return { entry, commit, tree: sha256(tree), source, matches, rebuild };
}
