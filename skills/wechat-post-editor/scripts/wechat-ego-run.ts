import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function runEgoProgram<T>(entry: URL, binding: string, request: unknown, prefix: string): T {
  const build = spawnSync('bun', ['build', fileURLToPath(entry), '--target=node', '--format=esm'], { encoding: 'utf8', timeout: 10_000 });
  if (build.status !== 0 || !build.stdout) throw new Error('Could not build the local Ego command with Bun');
  const input = `const ${binding} = JSON.parse(${JSON.stringify(JSON.stringify(request))});\n${build.stdout}`;
  const directory = mkdtempSync(join(tmpdir(), 'wechat-ego-'));
  const runtime = (() => {
    try {
      const program = join(directory, 'program.mjs');
      writeFileSync(program, input, { mode: 0o600, flag: 'wx' });
      // A regular file lets Ego read a large bundle to EOF without waiting for a pipe to close.
      const descriptor = openSync(program, 'r');
      try {
        return spawnSync('ego-browser', ['nodejs'], { stdio: [descriptor, 'pipe', 'pipe'], encoding: 'utf8', timeout: 90_000, maxBuffer: 16 * 1024 * 1024 });
      } finally { closeSync(descriptor); }
    } finally { rmSync(directory, { recursive: true, force: true }); }
  })();
  const error = runtime.error as NodeJS.ErrnoException | undefined;
  if (error?.code === 'ENOENT') throw new Error('ego-browser is unavailable on PATH');
  if (error?.code === 'ETIMEDOUT') throw new Error('Ego command timed out; inspect the original draft before retrying');
  const lines = [runtime.stdout ?? '', runtime.stderr ?? ''].flatMap(stream => stream.split(/\r?\n/)).filter(line => line.startsWith(prefix));
  if (lines.length !== 1) throw new Error('Ego did not return one result; check the runtime and task Space');
  const result = JSON.parse(lines[0]!.slice(prefix.length));
  if (result?.status === 'stopped' && typeof result.message === 'string') throw new Error(result.message);
  if (runtime.status !== 0) throw new Error('Ego did not finish the requested operation');
  return result as T;
}
