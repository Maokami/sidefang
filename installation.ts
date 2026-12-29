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
