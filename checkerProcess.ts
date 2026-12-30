import { execFile, type ExecFileException } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

type Output = { error: ExecFileException | null; stdout: string; stderr: string };

// Killing a Docker client can leave its container running. Only use the full
// ID written by Docker into this private, read-only-mounted trial directory.
async function stopContainer(dir: string) {
  let id: string;
  try { id = fs.readFileSync(path.join(dir, '.sidefang-cid'), 'utf8').trim(); }
  catch { return; }
  if (!/^[0-9a-f]{64}$/.test(id)) return;
  await new Promise<void>(resolve => {
    execFile('docker', ['container', 'kill', id], { timeout: 1500, killSignal: 'SIGKILL' }, () => resolve());
  });
}

export function runChecker(
  file: string, args: string[], dir: string, signal: AbortSignal,
  options: { timeout: number; maxBuffer: number; env?: NodeJS.ProcessEnv; onStdout?: (chunk: string) => void },
) {
  return new Promise<Output>((resolve, reject) => {
    if (signal.aborted) return reject(Error('Trial superseded'));
    let force: NodeJS.Timeout | undefined;
    const stop = () => {
      if (force) return;
      child.kill('SIGTERM');
      force = setTimeout(() => {
        child.kill('SIGKILL');
        // A surviving subprocess must not keep the callback waiting on a pipe.
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, 1000).unref();
    };
    const child = execFile(file, args, {
      maxBuffer: options.maxBuffer,
      env: { ...process.env, ...options.env, SIDEFANG_CHECKER_CID: '1' },
    }, (error, stdout, stderr) => {
      signal.removeEventListener('abort', stop);
      clearTimeout(deadline);
      clearTimeout(force);
      if (!force) {
        // execFile can stop the adapter before its own cleanup trap runs.
        if (error?.signal || error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
          return void stopContainer(dir).then(() => resolve({ error, stdout, stderr }), reject);
        return resolve({ error, stdout, stderr });
      }
      void stopContainer(dir).then(() => reject(Error(signal.aborted ? 'Trial superseded' : 'Checker timed out')), reject);
    });
    const { onStdout } = options;
    if (onStdout) child.stdout?.on('data', chunk => {
      if (!force && !signal.aborted && !child.killed) onStdout(chunk);
    });
    const deadline = setTimeout(stop, options.timeout).unref();
    signal.addEventListener('abort', stop, { once: true });
  });
}
