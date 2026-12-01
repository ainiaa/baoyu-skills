import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('macOS preflight uses only a private pasteboard and reports untested keys', { skip: process.platform !== 'darwin' }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'wechat-probe-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  await mkdir(bin);
  const capture = path.join(dir, 'swift-input');
  for (const [name, command] of Object.entries({
    swift: 'if [ -f "$1" ]; then /bin/cat "$1" >> "$CAPTURE"; else echo "$*" >> "$CAPTURE"; fi\nexit 0',
    osascript: 'echo "$*" >> "$CAPTURE"\nexit 0',
    bun: 'echo 1', pgrep: 'exit 1', chrome: 'exit 1',
  })) await writeFile(path.join(bin, name), '#!/bin/sh\n' + command, { mode: 0o700 });
  const cli = fileURLToPath(new URL('./check-permissions.ts', import.meta.url));
  const env = { ...process.env, PATH: bin, HOME: dir, CAPTURE: capture, BAOYU_CHROME_PROFILE_DIR: path.join(dir, 'profile'), WECHAT_BROWSER_CHROME_PATH: path.join(bin, 'chrome') };
  await mkdir(path.join(dir,'.baoyu-skills'), {recursive:true});
  await writeFile(path.join(dir,'.baoyu-skills','.env'),'# WECHAT_APP_ID is required');
  const isolated = { ...env, XDG_CONFIG_HOME: dir, WECHAT_APP_ID:'', WECHAT_APP_SECRET:'' };
  const args = ['--import',import.meta.resolve('tsx'),cli];
  const run = spawnSync(process.execPath, args, { cwd:dir, env:isolated, encoding:'utf8' });
  assert.match(run.stdout,/⚠️  API credentials/);
  const paired = spawnSync(process.execPath,args,{cwd:dir,env:{...isolated,WECHAT_APP_ID:'fixture',WECHAT_APP_SECRET:'private-fixture-value'},encoding:'utf8'});
  assert.match(paired.stdout,/✅ API credentials/);
  assert.doesNotMatch(paired.stdout,/private-fixture-value/);
  assert.equal(run.status, 0, run.stderr);
  const scripts = await readFile(capture, 'utf8');
  assert.doesNotMatch(scripts, /NSPasteboard\.general|set canSend|keystroke|frontmost/i);
  assert.match(scripts, /NSPasteboard\.withUniqueName/);
  assert.match(scripts, /readObjects|data\(forType:/);
  assert.match(scripts, /releaseGlobally/);
  assert.match(run.stdout, /keystroke.*untested/i);
  assert.doesNotMatch(run.stdout, /Ready to post|can send keystrokes/);
});
