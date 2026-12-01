import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connectChrome, isChromeProfileInUse, resolveBrowserProfile, launchChrome, type CdpConnection } from './cdp.ts';

function runtime(overrides = {}) {
  const calls: string[] = [];
  const cdp = { close() {}, async send() { return {}; } } as unknown as CdpConnection;
  const deps = {
    async findPort(profile: string) { calls.push(`find:${profile}`); return 9222; },
    async connect(port: number) { calls.push(`connect:${port}`); return cdp; },
    async launch(_url: string, profile: string) { calls.push(`launch:${profile}`); return { cdp, chrome: null }; },
    isProfileInUse() { return false; },
    async sleep() {},
    ...overrides,
  };
  return { calls, cdp, deps };
}

test('connection reuses the selected profile without launching Chrome', async () => {
  const { calls, cdp, deps } = runtime();
  assert.deepEqual(await connectChrome('https://mp.weixin.qq.com/', { profileDir: '/wechat/account' }, deps), { cdp, chrome: null });
  assert.deepEqual(calls, ['find:/wechat/account', 'connect:9222']);
});

test('transient connection failure retries before launching another browser', async () => {
  let attempts = 0;
  const r = runtime();
  r.deps.connect = async () => ++attempts < 3 ? null : r.cdp;
  assert.equal((await connectChrome('https://mp.weixin.qq.com/', { profileDir: '/wechat/account' }, r.deps)).cdp, r.cdp);
  assert.equal(attempts, 3);
  assert.equal(r.calls.some(c => c.startsWith('launch:')), false);
});

test('an unavailable explicit port never falls back to a different Chrome', async () => {
  const r = runtime({ async connect() { return null; } });
  await assert.rejects(connectChrome('https://mp.weixin.qq.com/', { cdpPort: 9223 }, r.deps), /9223.*unavailable/i);
  assert.equal(r.calls.length, 0);
});

test('stale port permits launch only when the selected profile is not running', async () => {
  const r = runtime({ async connect() { return null; } });
  await connectChrome('https://mp.weixin.qq.com/', { profileDir: '/wechat/account' }, r.deps);
  assert.equal(r.calls.filter(c => c.startsWith('launch:')).length, 1);
  const busy = runtime({ async findPort() { return null; }, isProfileInUse() { return true; } });
  await assert.rejects(connectChrome('https://mp.weixin.qq.com/', { profileDir: '/wechat/account' }, busy.deps), /profile.*already in use/i);
  assert.equal(busy.calls.length, 0);
});

test('invalid explicit ports fail before discovery or launching', async () => {
  for (const cdpPort of [0, -1, 65536, NaN, 1.5]) {
    const r = runtime();
    await assert.rejects(connectChrome('https://mp.weixin.qq.com/', { cdpPort }, r.deps), /port/i);
    assert.deepEqual(r.calls, []);
  }
});

test('profile process detection matches an exact Chrome profile, including spaces', () => {
  const command = '/Applications/Google Chrome --user-data-dir=/tmp/wechat profile --remote-debugging-port=9222';
  assert.equal(isChromeProfileInUse('/tmp/wechat profile', command), true);
  assert.equal(isChromeProfileInUse('/tmp/wechat', command), false);
  assert.equal(isChromeProfileInUse('/tmp/wechat profile', 'node /tmp/wechat profile'), false);
  assert.equal(isChromeProfileInUse('/tmp/wechat-profile', '/Applications/Google Chrome --user-data-dir=/tmp/wechat-profile https://mp.weixin.qq.com/'), true);
  assert.equal(isChromeProfileInUse('/tmp/wechat profile', '/Applications/Google Chrome --user-data-dir "/tmp/wechat profile" https://mp.weixin.qq.com/'), true);
  assert.equal(isChromeProfileInUse('/tmp/wechat profile', '/Applications/Google Chrome --user-data-dir=/tmp/wechat profile https://mp.weixin.qq.com/'), true);
  assert.equal(isChromeProfileInUse('/tmp/wechat', '/Applications/Google Chrome --user-data-dir=/tmp/wechat profile https://mp.weixin.qq.com/'), false);
});

test('single-account profile configuration is honored and CLI profile overrides it', () => {
  assert.equal(resolveBrowserProfile({ chrome_profile_path: '/wechat/configured' }), '/wechat/configured');
  assert.equal(resolveBrowserProfile({ alias: 'work', chrome_profile_path: '/wechat/configured' }, '/wechat/cli'), '/wechat/cli');
  assert.match(resolveBrowserProfile({ alias: 'work' }), /wechat-work$/);
});

test('startup isolates the fake Chrome process group and reuses its local CDP connection', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-fake-chrome-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const executable = path.join(root, 'fake-chrome');
  fs.writeFileSync(executable, `#!/usr/bin/env bun
const port = Number(process.argv.find(arg => arg.startsWith('--remote-debugging-port=')).split('=')[1]);
Bun.serve({ hostname: '127.0.0.1', port,
  fetch(req, server) {
    if (new URL(req.url).pathname === '/json/version') return Response.json({ webSocketDebuggerUrl: 'ws://127.0.0.1:' + port + '/devtools/browser/fake' });
    if (server.upgrade(req)) return;
    return new Response('Not found', { status: 404 });
  },
  websocket: { message(ws, text) { const msg = JSON.parse(String(text)); ws.send(JSON.stringify({ id: msg.id, result: { targetInfos: [] } })); } }
});
`, { mode: 0o755 });
  const previous = process.env.WECHAT_BROWSER_DEBUG_PORT;
  delete process.env.WECHAT_BROWSER_DEBUG_PORT;
  t.after(() => { if (previous === undefined) delete process.env.WECHAT_BROWSER_DEBUG_PORT; else process.env.WECHAT_BROWSER_DEBUG_PORT = previous; });
  const profile = path.join(root, 'profile');
  const launched = await launchChrome('https://mp.weixin.qq.com/', profile, executable);
  t.after(async () => {
    launched.cdp.close();
    if (launched.chrome && launched.chrome.exitCode === null && launched.chrome.signalCode === null) {
      launched.chrome.ref(); // Keep the test alive until the detached fixture exits.
      const exited = new Promise(resolve => launched.chrome!.once('exit', resolve));
      launched.chrome.kill('SIGTERM');
      await exited;
    }
  });
  assert.ok(launched.chrome?.pid);
  if (process.platform !== 'win32') {
    const group = execFileSync('ps', ['-p', String(launched.chrome.pid), '-o', 'pgid='], { encoding: 'utf8' });
    assert.equal(Number(group.trim()), launched.chrome.pid, 'Chrome must survive cleanup of the command process group');
  }
  assert.deepEqual(await launched.cdp.send('Target.getTargets'), { targetInfos: [] });
  const reused = await launchChrome('https://mp.weixin.qq.com/', profile, executable);
  t.after(() => reused.cdp.close());
  assert.equal(reused.chrome, null);
});

test('startup reports early exit from its fake child without starting another executable', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-exit-chrome-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const executable = path.join(root, 'fake-chrome');
  fs.writeFileSync(executable, '#!/usr/bin/env bun\nprocess.exit(7);\n', { mode: 0o755 });
  await assert.rejects(launchChrome('https://mp.weixin.qq.com/', path.join(root, 'profile'), executable), /Chrome exited.*exit=7/);
});
