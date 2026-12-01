import { spawnSync, type SpawnSyncOptionsWithBufferEncoding } from 'node:child_process';

export function runBunScript(args: string[], options: SpawnSyncOptionsWithBufferEncoding) {
  const runtime = process.versions.bun ? process.execPath : 'bun';
  let result = spawnSync(runtime, args, options);
  if (!process.versions.bun && (result.error as NodeJS.ErrnoException)?.code === 'ENOENT') {
    result = spawnSync('npx', ['-y', 'bun', ...args], options);
  }
  if (result.error) throw result.error;
  return result;
}
