import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('legacy CLI accepts only confirmed saves and keeps tab data out of logs', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'wechat-legacy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const shim = path.join(dir, 'agent-browser');
  await writeFile(shim, `#!/bin/sh
shift 2
case "$1" in
  get) if [ -e "$STATE" ]; then echo 'https://mp.weixin.qq.com/cgi-bin/appmsg?action=edit&type=77&token=private-fixture'; else echo 'https://mp.weixin.qq.com/cgi-bin/home?token=private-fixture'; fi ;;
  click) /usr/bin/touch "$STATE" ;;
  tab) echo '[0] https://unrelated-private.test/record'; [ ! -e "$STATE" ] || echo '[1] https://mp.weixin.qq.com/cgi-bin/appmsg?action=edit&type=77&token=private-fixture' ;;
  snapshot) echo '- button "图文" [ref=e1]'; echo 'https://unrelated-private.test/record' ;;
  upload) /usr/bin/touch "$STATE.upload" ;;
  reload) /usr/bin/touch "$STATE.reload" ;;
  eval)
    if [ "$3" = '--json' ]; then
      case "$2" in
        *performance.timeOrigin*) clock=1; [ ! -e "$STATE.reload" ] || clock=2
          echo "{\\"success\\":true,\\"data\\":{\\"result\\":{\\"id\\":\\"123\\",\\"clock\\":$clock}}}"; exit ;;
        *window.opener*) echo "{\\"success\\":true,\\"data\\":{\\"result\\":$OWNED}}"; exit ;;
        *window.name*|*body.replaceChildren*|*readTitle*) echo '{"success":true,"data":{"result":true}}'; exit ;;
        *hasUploadedImage*) count=0; [ ! -e "$STATE.upload" ] || count=$UPLOADED; image=first; [ ! -e "$STATE.reload" ] || image=$PERSISTED
          echo "{\\"success\\":true,\\"data\\":{\\"result\\":{\\"images\\":[\\"$image\\"],\\"uploaded\\":$count,\\"loading\\":false,\\"failed\\":false}}}"; exit ;;
        *button.click*) value=$DISPATCH ;;
        *) value=$NOTICE ;;
      esac
      case "$value" in
        error) exit 1 ;;
        malformed) echo '{}' ;;
        *) echo "{\\"success\\":true,\\"data\\":{\\"result\\":\\"$value\\"}}" ;;
      esac
    fi ;;
esac
`, { mode: 0o700 });
  const clock = path.join(dir, 'clock.mjs');
  await writeFile(clock, 'const timer = setTimeout; globalThis.setTimeout = (fn, ms, ...args) => timer(fn, 0, ...args);');
  const cli = fileURLToPath(new URL('./wechat-agent-browser.ts', import.meta.url));
  for (const [dispatch, notice, success, owned = true, uploaded = 1, persisted = 'first'] of [
    ['clicked', 'saved', true], ['clicked', 'failed', false], ['stale', '', false],
    ['missing', '', false], ['clicked', 'waiting', false], ['error', '', false], ['malformed', '', false],
    ['clicked', 'saved', false, true, 1, 'changed'], ['clicked', 'saved', false, false], ['clicked', 'saved', false, true, 0],
  ] as const) {
    const state = path.join(dir, 'clicked');
    await rm(state + '.reload', { force: true }); await rm(state, { force: true }); await rm(state + '.upload', { force: true });
    const run = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), '--import', clock, cli,
      '--title', 'Test', '--content', 'Body', '--image', shim, '--submit'], {
      cwd: dir, env: { ...process.env, HOME: dir, XDG_CONFIG_HOME: dir, PATH: dir + path.delimiter + process.env.PATH, PERSISTED: persisted, DISPATCH: dispatch, NOTICE: notice, STATE: state, OWNED: String(owned), UPLOADED: String(uploaded) }, encoding: 'utf8',
    });
    const log = run.stdout + run.stderr;
    assert.doesNotMatch(log, /private-fixture|unrelated-private/);
    assert.equal(run.status, success ? 0 : 1, log);
    assert.equal(log.includes('Draft saved!'), success, log);
  }
});
