import fs from 'node:fs';
import path from 'node:path';

// Use the crate directory, not the target of a possibly symlinked lib.rt.
export function dependencyRoots(locations?: Map<string, string>): string[] {
  const roots = new Set<string>();
  for (const [name, file] of locations ?? []) {
    if (!/^deps\/[^/]+\/src\/lib\.rt$/.test(name)) continue;
    const dir = path.dirname(path.dirname(file));
    roots.add(dir);
    roots.add(fs.realpathSync(dir));
  }
  return [...roots];
}

function stamp(paths: string[]) {
  return JSON.stringify(paths.map(file => {
    const s = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
    return [file, s && [s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs].map(String)];
  }));
}

export function driverIdentity() {
  const paths: string[] = [];
  // The Docker adapter runs a separate binary with the adjacent stdlib.
  const binary = process.env.SIDEFANG_LINUX_BINARY ?? process.env.PROOFLINE_LINUX_BINARY;
  for (const file of [process.env.PROOFLINE_DRIVER, binary])
    if (file && path.isAbsolute(file)) paths.push(file);
  for (const dir of [process.env.PROOFLINE_STDLIB, binary && path.join(path.dirname(binary), 'stdlib')]) {
    if (!dir || !path.isAbsolute(dir)) continue;
    for (const name of ['core', 'access', 'alloc', 'os', 'std'])
      paths.push(path.join(dir, name + '.rti'), path.join(dir, name + '.rtc'));
  }
  return stamp(paths);
}

export function inputIdentity(root: string, locations?: Map<string, string>) {
  const builds = [root, ...dependencyRoots(locations)].flatMap(dir =>
    [path.join(dir, 'BUILD.bazel'), path.join(dir, 'BUILD')]);
  return [stamp(builds), driverIdentity()];
}
