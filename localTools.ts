import fs from 'node:fs';
import path from 'node:path';

function readable(file: string | undefined, execute = true) {
  if (!file || !path.isAbsolute(file)) return false;
  try {
    fs.accessSync(file, execute ? fs.constants.X_OK : fs.constants.R_OK);
    return fs.statSync(file).isFile();
  } catch { return false; }
}

export function localTools() {
  const base = process.env.PROOFLINE_TOOLCHAIN ?? '';
  const checks = {
    goalReader: readable(path.join(base, 'goal-reader')),
    compiler: readable(path.join(base, 'bin/rattle')),
    theoremInputs: readable(path.join(base, 'toolchain/steps/theorem.args'), false),
    driver: readable(process.env.PROOFLINE_DRIVER),
    linuxBinary: readable(process.env.PROOFLINE_LINUX_BINARY),
    dockerCli: (process.env.PATH ?? '').split(path.delimiter).some(dir => readable(path.join(dir, 'docker'))),
  };
  function extension(dir: string | undefined, manifest: string) {
    if (!dir) return 'disabled';
    return readable(path.join(dir, 'profile', manifest), false) ? 'manifest-present' : 'incomplete';
  }
  const optional = {
    heldTrial: extension(process.env.SIDEFANG_WORKER_BUILD, 'worker.manifest'),
    application: extension(process.env.SIDEFANG_APPLICATION_BUILD, 'application.manifest'),
  };
  const configured = checks.goalReader && checks.compiler && checks.theoremInputs && checks.dockerCli;
  return { checks, optional, configured, scope: 'local-files' as const };
}
