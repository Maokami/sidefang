import fs from 'node:fs';
import path from 'node:path';
import { crateIndex } from './analysis';
import { checkSnapshotPath } from './goals';
import { localTools } from './localTools';
import { crateInputs, toolchainDigest } from './proofIdentity';
import { localCheckerIdentity } from './receipt';
import { pinnedLibrary } from './workspace';

// Receipt input digest for the distribution pinned by tools/fetch-toolchain.sh.
// This includes the theorem step and logic, not the locally built readers.
const pin = {
  upstream: '3237c1496bb7566637d2bacf51c67d8c984d4e56',
  expected: 'e851f7ca3af9e83e69aa691bb9bfe503764a7104e6f8560c9bd4fee0de8385de',
};

function directory(name: string | undefined) {
  if (!name) return;
  try {
    const dir = fs.realpathSync(name);
    if (fs.statSync(dir).isDirectory()) return dir;
  } catch { return; }
}

function savedTarget(crate: string, block: (code: string, action: string) => void) {
  const root = directory(crate);
  if (!root) return block('crate', 'Choose an existing crate directory with --crate.');
  const workspace = process.env.PROOFLINE_WORKSPACE;
  const base = workspace && path.isAbsolute(workspace) && directory(workspace);
  if (!base) return block('workspace', 'Set SIDEFANG_WORKSPACE to the absolute root of your trusted workspace.');
  if (root !== base && !root.startsWith(base + path.sep))
    return block('detached', 'Choose a crate inside SIDEFANG_WORKSPACE or switch to its trusted workspace.');
  if (!['BUILD', 'BUILD.bazel'].some(name => fs.existsSync(path.join(root, name))))
    return block('build', 'Select the directory containing the crate BUILD or BUILD.bazel file.');
  try {
    const files = [...crateIndex().files(root, undefined, true)];
    const inputs = crateInputs(root, base, files);
    const names = new Set([inputs.crate]);
    for (const name of inputs.files.keys()) {
      checkSnapshotPath(name);
      if (name.startsWith('deps/')) names.add(name.split('/')[1]);
    }
    for (const name of names) {
      if (pinnedLibrary(name))
        return block('reserved', 'Rename local crate "' + name + '". This name is reserved by a pinned library.');
    }
    return { crate: inputs.crate, sources: inputs.revision };
  } catch (error) {
    const reason = String(error).slice(0, 240);
    return block('inputs', 'Check the crate entry, literal BUILD rules and dependencies. ' + reason);
  }
}

export function preflight(crate: string) {
  const { checks, optional } = localTools();
  const blockers: { code: string; action: string }[] = [];
  const block = (code: string, action: string) => { blockers.push({ code, action }); };
  const target = savedTarget(crate, block);
  let adapter: ReturnType<typeof localCheckerIdentity> | undefined;
  try {
    fs.accessSync(path.join(__dirname, '../tools/run-proof-trial.sh'), fs.constants.X_OK);
    adapter = localCheckerIdentity();
  } catch {
    block('adapter', 'Restore engine/sidefang.wasm and both proof trial scripts from the same checkout. Check that tools/run-proof-trial.sh is executable.');
  }
  const dir = process.env.PROOFLINE_TOOLCHAIN;
  let observed: string | undefined;
  if (!dir || !path.isAbsolute(dir) || !checks.compiler || !checks.theoremInputs) {
    block('toolchain', 'Set SIDEFANG_TOOLCHAIN to the absolute directory of the pinned Linux distribution.');
  } else {
    try {
      observed = toolchainDigest(dir);
      if (observed !== pin.expected)
        block('mismatch', 'Select the pinned distribution in a separate directory. Do not mix compiler and logic builds.');
    } catch {
      block('theorem-inputs', 'Check the distribution manifest and theorem inputs. Reinstall into a fresh directory if needed.');
    }
    if (!checks.goalReader)
      block('reader', 'Build the matching goal reader with tools/install-goals.sh in a trusted checkout.');
  }
  if (!checks.dockerCli)
    block('docker', 'Install a trusted Docker CLI on PATH and check the daemon and linux/amd64 image separately.');
  return {
    scope: 'saved-inputs', checks, optional, target, adapter, toolchain: { ...pin, observed }, blockers,
    message: blockers.length
      ? 'Run doctor again after addressing the blockers. See docs/first-check.md.'
      : 'Static inputs match. Check Docker and the local image, then run verify --receipt on this crate.',
  };
}
