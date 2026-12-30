import fs from 'node:fs';
import path from 'node:path';
import { URI } from 'vscode-uri';
import { crateIndex } from './analysis';
import type { Source } from './language';
import { manifestDigest, sha256 } from './theoremInputs';
import { dependencies, type TrialMeta } from './workspace';

export { sha256, toolchainDigest } from './theoremInputs';

// Receipt input digest for the distribution pinned by tools/fetch-toolchain.sh.
// This includes the theorem step and logic, not the locally built readers.
export const pinnedTheoremInputs = {
  upstream: '3237c1496bb7566637d2bacf51c67d8c984d4e56',
  expected: 'e851f7ca3af9e83e69aa691bb9bfe503764a7104e6f8560c9bd4fee0de8385de',
};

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
