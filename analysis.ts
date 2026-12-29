import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { URI } from 'vscode-uri';
import { TextDocument } from 'vscode-languageserver-textdocument';
import type { Diagnostic, Position, Range } from 'vscode-languageserver/node';
import { scan, type Source } from './language';
import { inputIdentity } from './installation';
import { project } from './workspace';
import { snapshot } from './compiler';
import * as navigation from './navigation';
import { toolchainIdentity } from './trialSession';
import { isHole } from './trialIssues';
import { evidence } from './engine/host';

export function configureEnvironment() {
  // Older driver and trial subprocesses still read the original environment keys.
  for (const option of ['DRIVER', 'STDLIB', 'WORKSPACE', 'TOOLCHAIN', 'LINUX_BINARY']) {
    const value = process.env['SIDEFANG_' + option];
    if (value !== undefined) process.env['PROOFLINE_' + option] = value;
  }
}

function trialPath(root: string, name: string) {
  const relative = path.relative(root, name);
  if (/[\r\n\t]/.test(relative)) return false;
  return /^src\/.+\.rt$/.test(relative) || /^(proofs|specs|lemmas)\/.+\.antt$/.test(relative);
}

// Bound disk reads to the current crate. Open buffers always win over disk.
function* sources(dir: string, depth = 0, strict = false): Generator<string> {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (strict) throw error;
    return;
  }
  for (const entry of entries) {
    const name = path.join(dir, entry.name);
    const inTree = depth > 0 || ['src', 'proofs', 'specs', 'lemmas'].includes(entry.name);
    if (strict && inTree && (entry.isSymbolicLink() || entry.name.endsWith('.rs') ||
        (entry.isDirectory() && (depth >= 12 || entry.name.startsWith('.')))))
      throw Error('Unsupported proof input path ' + name);
    if (entry.isDirectory() && depth < 12 && !entry.name.startsWith('.') && inTree) {
      if (['BUILD', 'BUILD.bazel', 'antt-project.json'].some((marker) => fs.existsSync(path.join(name, marker)))) {
        if (strict) throw Error('Nested package under active crate: ' + name);
        continue;
      }
      yield* sources(name, depth + 1, strict);
    } else if (entry.isFile() && /\.(rt|antt)$/.test(name)) yield name;
  }
}

export function crateIndex(onChange?: (revision: number) => void) {
  const opened = new Map<string, Source>(),
    disk = new Map<string, { file: Source; stamp: string }>();
  function* buffers(current?: Source) {
    if (current) yield current;
    for (const file of opened.values()) if (file !== current) yield file;
  }
  function* files(root: string | null | undefined, current?: Source, strict = false) {
    let budget = 4 * 1024 * 1024,
      count = 0;
    const overlays = new Set<string>();
    const scoped = strict || (current && root && trialPath(root, URI.parse(current.doc.uri).fsPath));
    for (const f of buffers(current)) {
      const uri = URI.parse(f.doc.uri);
      if (scoped && root && (uri.scheme !== 'file' || !trialPath(root, uri.fsPath))) {
        if (strict && f === current) throw Error('Document outside the active trial inputs');
        continue;
      }
      if (uri.scheme === 'file') {
        const key = URI.file(path.resolve(uri.fsPath)).toString();
        if (strict && f.rt !== uri.fsPath.endsWith('.rt')) throw Error('Unexpected language for ' + uri.fsPath);
        if (strict && overlays.has(key)) throw Error('Duplicate buffers for ' + uri.fsPath);
        overlays.add(key);
      }
      if (strict) {
        const size = Buffer.byteLength(f.doc.getText());
        if (++count > 300 || size > 512 * 1024 || (budget -= size) < 0)
          throw Error('Open inputs exceed the trial snapshot limit');
      }
      yield f;
    }
    if (!root || root === path.parse(root).root) return;
    for (const name of sources(root, 0, strict)) {
      if (scoped && !trialPath(root, name)) continue;
      const uri = URI.file(name).toString();
      if (overlays.has(uri)) continue;
      if (++count > 300) {
        if (strict) throw Error('Crate exceeds the 300 file limit');
        return;
      }
      try {
        const { mtimeMs, size } = fs.statSync(name);
        if (size > 512 * 1024 || size > budget) {
          if (strict) throw Error('Trial snapshot exceeds the file or crate size limit');
          continue;
        }
        budget -= size;
        const stamp = mtimeMs + ':' + size;
        const old = disk.get(uri);
        if (strict || old?.stamp !== stamp) {
          const text = fs.readFileSync(name, 'utf8');
          if (old && old.file.doc.getText() === text) old.stamp = stamp;
          else {
            const lang = name.endsWith('.rt') ? 'rattle' : 'antt';
            disk.set(uri, { stamp, file: scan(TextDocument.create(uri, lang, 0, text)) });
          }
        }
        yield disk.get(uri)!.file;
      } catch (error) {
        if (strict) throw error;
        /* A file can disappear between listing and reading. */
      }
    }
  }

  let revision = 0;
  let cached: navigation.Graph | undefined;
  let browsing: navigation.Graph | undefined;
  let checkedProject: ReturnType<typeof project> | undefined;
  let checkedToolchain: string | undefined;
  function graph(root: string | null | undefined, file?: Source, strict = false) {
    let all: Source[];
    try {
      all = [...files(root, file, strict)].sort((a, b) => a.doc.uri.localeCompare(b.doc.uri));
    } catch (error) {
      if (strict && cached) {
        cached = undefined;
        checkedProject = undefined;
        checkedToolchain = undefined;
        onChange?.(++revision);
      }
      throw error;
    }
    // Browsing a different set of files cannot retire or replace trial evidence.
    if (!strict) {
      for (const prior of [cached, browsing]) {
        if (prior?.files.length === all.length && all.every((f, i) => prior.files[i] === f)) return prior;
      }
      browsing = navigation.index(all);
      return browsing;
    }
    // Strict queries also observe changes outside the open buffers, including
    // BUILD, dependencies and the compiler inputs used by the trial cache.
    let target = checkedProject;
    let installation = checkedToolchain;
    if (root) {
      const toolchain = process.env.PROOFLINE_TOOLCHAIN;
      try {
        installation = toolchain && path.isAbsolute(toolchain) ? toolchainIdentity(toolchain) : undefined;
      } catch {
        installation = undefined;
      }
      try {
        target = project(root, snapshot(root, all));
      } catch {
        target = undefined; // The requested checker reports unsupported projects.
      }
      installation = JSON.stringify([installation, ...inputIdentity(root, target?.locations)]);
    }
    const prior = cached;
    const sameTarget = installation === checkedToolchain && isDeepStrictEqual(checkedProject, target);
    const sameFiles = prior && sameTarget && prior.files.length === all.length;
    if (sameFiles && all.every((f, i) => prior.files[i] === f)) return prior;

    // Opening a file during a cross-file jump replaces its disk Source.
    // Compare only that immutable snapshot. A live TextDocument mutates in place.
    const sameInputs = sameFiles && all.every((f, i) => {
      const old = prior.files[i];
      return old === f || (old === disk.get(f.doc.uri)?.file &&
        opened.get(f.doc.uri) === f && old.doc.getText() === f.doc.getText());
    });
    checkedProject = target;
    checkedToolchain = installation;
    cached = navigation.index(all);
    if (!sameInputs) {
      revision++;
      onChange?.(revision);
    }
    return cached;
  }

  return {
    opened, files, graph, revision: () => revision,
    get target() { return checkedProject; },
    get installation() { return checkedToolchain; },
  };
}

export function holeAt(file: Source, position: Position, diagnostics: Diagnostic[]) {
  const { doc } = file;
  const at = doc.offsetAt(position);
  const holes = diagnostics.filter(({ code, range }) =>
    code === 'hole' && doc.offsetAt(range.start) <= at && at < doc.offsetAt(range.end));
  if (holes.length !== 1) return;
  const { range } = holes[0];
  const from = doc.offsetAt(range.start), until = doc.offsetAt(range.end);
  if (diagnostics.some(issue => issue !== holes[0] &&
      doc.offsetAt(issue.range.start) < until && from < doc.offsetAt(issue.range.end))) return;
  const { start, end } = range;
  if (start.line !== end.line) return;
  const line = doc.getText({
    start: { line: start.line, character: 0 },
    end: { line: start.line + 1, character: 0 },
  });
  return isHole(line, start.character, end.character) ? range : undefined;
}

export function substitute(doc: TextDocument, range: Range, term: string) {
  const text = doc.getText();
  return text.slice(0, doc.offsetAt(range.start)) + term + text.slice(doc.offsetAt(range.end));
}

export function validTerm(term: string) {
  return !!term.trim() && term.length <= 8192 && !/[\r\n\0]/.test(term);
}

export function theoremVerdict(
  live: number, issued: number, current: boolean,
  result: { detached?: boolean; passed: boolean; rejected?: boolean },
) {
  const decision = evidence({ revision: live, owner: 0 }, { revision: issued, owner: 0 },
    current ? 'theorem' : 'invalidate', result.detached === false, Number(result.passed));
  // Only the checker can reject a proof. The engine's negative decision also
  // covers a missing result, including an unavailable toolchain.
  const proofState = decision === 'invalidated' || decision === 'crate' ? decision
    : result.detached ? 'detached'
    : result.detached === false && result.rejected ? 'failed'
    : 'unavailable';
  return { proofState, verified: proofState === 'crate' };
}
