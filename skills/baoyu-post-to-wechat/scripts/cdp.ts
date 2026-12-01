import { execSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

import {
  CdpConnection,
  findChromeExecutable as findChromeExecutableBase,
  findExistingChromeDebugPort as findExistingChromeDebugPortBase,
  getFreePort as getFreePortBase,
  resolveSharedChromeProfileDir,
  sleep,
  waitForChromeDebugPort,
  type PlatformCandidates,
} from 'baoyu-chrome-cdp';

export { CdpConnection, sleep, waitForChromeDebugPort };

const CHROME_CANDIDATES_FULL: PlatformCandidates = {
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
    '/Applications/Google Chrome Beta.app/Contents/MacOS/Google Chrome Beta',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ],
  win32: [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ],
  default: [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
    '/usr/bin/microsoft-edge',
  ],
};

let wslHome: string | null | undefined;
function getWslWindowsHome(): string | null {
  if (wslHome !== undefined) return wslHome;
  if (!process.env.WSL_DISTRO_NAME) {
    wslHome = null;
    return null;
  }
  try {
    const raw = execSync('cmd.exe /C "echo %USERPROFILE%"', {
      encoding: 'utf-8',
      timeout: 5_000,
    }).trim().replace(/\r/g, '');
    wslHome = execSync(`wslpath -u "${raw}"`, {
      encoding: 'utf-8',
      timeout: 5_000,
    }).trim() || null;
  } catch {
    wslHome = null;
  }
  return wslHome;
}

export async function getFreePort(): Promise<number> {
  return await getFreePortBase('WECHAT_BROWSER_DEBUG_PORT');
}

export function findChromeExecutable(chromePathOverride?: string): string | undefined {
  if (chromePathOverride?.trim()) return chromePathOverride.trim();
  return findChromeExecutableBase({
    candidates: CHROME_CANDIDATES_FULL,
    envNames: ['WECHAT_BROWSER_CHROME_PATH'],
  });
}

export function getDefaultProfileDir(): string {
  return resolveSharedChromeProfileDir({
    envNames: ['BAOYU_CHROME_PROFILE_DIR', 'WECHAT_BROWSER_PROFILE_DIR'],
    wslWindowsHome: getWslWindowsHome(),
  });
}

export function getAccountProfileDir(alias: string): string {
  const base = getDefaultProfileDir();
  return path.join(path.dirname(base), `wechat-${alias}`);
}

export function resolveBrowserProfile(account: { alias?: string; chrome_profile_path?: string }, override?: string): string {
  return override || account.chrome_profile_path || (account.alias ? getAccountProfileDir(account.alias) : getDefaultProfileDir());
}

export interface ChromeSession {
  cdp: CdpConnection;
  sessionId: string;
  targetId: string;
}

export async function tryConnectExisting(port: number): Promise<CdpConnection | null> {
  let cdp: CdpConnection | undefined;
  try {
    const wsUrl = await waitForChromeDebugPort(port, 5_000, { includeLastError: true });
    cdp = await CdpConnection.connect(wsUrl, 5_000);
    await cdp.send('Target.getTargets', {}, { timeoutMs: 5_000 });
    return cdp;
  } catch (error) {
    cdp?.close();
    console.warn(`[cdp] Cannot connect to port ${port}: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

export async function findExistingChromeDebugPort(profileDir = getDefaultProfileDir()): Promise<number | null> {
  return await findExistingChromeDebugPortBase({ profileDir });
}

async function startChrome(
  url: string,
  profileDir?: string,
  chromePathOverride?: string,
): Promise<{ cdp: CdpConnection; chrome: ChildProcess }> {
  const chromePath = findChromeExecutable(chromePathOverride);
  if (!chromePath) throw new Error('Chrome not found. Set WECHAT_BROWSER_CHROME_PATH env var.');

  const profile = profileDir ?? getDefaultProfileDir();
  const port = await getFreePort();
  console.log(`[cdp] Launching Chrome (profile: ${profile})`);

  await mkdir(profile, { recursive: true });
  // The editor must survive cleanup of the command's process group.
  const chrome = spawn(chromePath, [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
    '--start-maximized',
    url,
  ], { detached: true, stdio: 'ignore', windowsHide: true });

  let spawnError: Error | undefined;
  const onError = (error: Error) => { spawnError = error; };
  chrome.on('error', onError);
  try {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (spawnError) throw spawnError;
      if (chrome.exitCode !== null || chrome.signalCode !== null) {
        throw new Error(`Chrome exited before opening its debug port (exit=${chrome.exitCode}, signal=${chrome.signalCode}). Check that profile "${profile}" is not already open without remote debugging.`);
      }
      const cdp = await tryConnectExisting(port);
      if (cdp) {
        chrome.unref();
        return { cdp, chrome };
      }
      await sleep(200);
    }
    throw new Error(`Chrome debug port ${port} did not become ready. Profile: ${profile}`);
  } catch (error) {
    if (chrome.exitCode === null && chrome.signalCode === null) chrome.kill('SIGTERM');
    throw error;
  } finally {
    chrome.off('error', onError);
  }
}

export function isChromeProfileInUse(profileDir: string, commands?: string): boolean {
  if (commands === undefined) {
    if (process.platform === 'win32') return false;
    const result = spawnSync('ps', ['-axo', 'command='], { encoding: 'utf8', timeout: 5_000 });
    if (result.status !== 0) throw new Error('Cannot check running Chrome profiles; refusing to launch a competing instance.');
    commands = result.stdout;
  }
  const profile = path.resolve(profileDir).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const flag = new RegExp(`(?:^|\\s)--user-data-dir(?:=|\\s+)(?:"${profile}"|'${profile}'|${profile}(?=\\s+(?:--|https?:\\/\\/|file:\\/\\/|about:|chrome:)|$))(?=\\s|$)`);
  return commands.split('\n').some(line => {
    if (!/chrome|chromium|msedge|microsoft edge/i.test(line)) return false;
    return flag.test(line);
  });
}

interface ChromeOptions {
  profileDir?: string;
  cdpPort?: number;
  chromePath?: string;
}

export async function connectChrome(
  url: string,
  options: ChromeOptions = {},
  runtime = {
    findPort: findExistingChromeDebugPort,
    connect: tryConnectExisting,
    launch: startChrome as (url: string, profileDir: string, chromePath?: string) => Promise<{ cdp: CdpConnection; chrome: ChildProcess | null }>,
    isProfileInUse: isChromeProfileInUse,
    sleep,
  },
): Promise<{ cdp: CdpConnection; chrome: ChildProcess | null }> {
  if (options.cdpPort !== undefined && (!Number.isInteger(options.cdpPort) || options.cdpPort < 1 || options.cdpPort > 65535)) {
    throw new Error('CDP port must be an integer from 1 to 65535.');
  }
  const profile = path.resolve(options.profileDir ?? getDefaultProfileDir());
  for (let attempt = 0; attempt < 3; attempt++) {
    const port = options.cdpPort ?? await runtime.findPort(profile);
    if (port) {
      const cdp = await runtime.connect(port);
      if (cdp) return { cdp, chrome: null };
    }
    if (attempt < 2) await runtime.sleep(300 * (attempt + 1));
  }
  if (options.cdpPort !== undefined) throw new Error(`CDP port ${options.cdpPort} is unavailable after 3 attempts. No new browser was launched.`);
  if (runtime.isProfileInUse(profile)) throw new Error(`Chrome profile is already in use: ${profile}. Close only that automation instance or provide its working --cdp-port; your browser was left untouched.`);
  return await runtime.launch(url, profile, options.chromePath);
}

export async function launchChrome(url: string, profileDir?: string, chromePath?: string) {
  return await connectChrome(url, { profileDir, chromePath });
}

export async function getPageSession(cdp: CdpConnection, urlPattern: string): Promise<ChromeSession> {
  const targets = await cdp.send<{ targetInfos: Array<{ targetId: string; url: string; type: string }> }>('Target.getTargets');
  const pageTarget = targets.targetInfos.find((target) => target.type === 'page' && target.url.includes(urlPattern));

  if (!pageTarget) throw new Error(`Page not found: ${urlPattern}`);

  const { sessionId } = await cdp.send<{ sessionId: string }>('Target.attachToTarget', {
    targetId: pageTarget.targetId,
    flatten: true,
  });

  await cdp.send('Page.enable', {}, { sessionId });
  await cdp.send('Runtime.enable', {}, { sessionId });
  await cdp.send('DOM.enable', {}, { sessionId });

  return { cdp, sessionId, targetId: pageTarget.targetId };
}

export async function waitForNewTab(
  cdp: CdpConnection,
  initialIds: Set<string>,
  urlPattern: string,
  timeoutMs = 30_000,
): Promise<string> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const targets = await cdp.send<{ targetInfos: Array<{ targetId: string; url: string; type: string }> }>('Target.getTargets');
    const newTab = targets.targetInfos.find((target) => (
      target.type === 'page' &&
      !initialIds.has(target.targetId) &&
      target.url.includes(urlPattern)
    ));
    if (newTab) return newTab.targetId;
    await sleep(500);
  }
  throw new Error(`New tab not found: ${urlPattern}`);
}

export async function clickElement(session: ChromeSession, selector: string): Promise<void> {
  const position = await session.cdp.send<{ result: { value: string } }>('Runtime.evaluate', {
    expression: `
      (function() {
        const el = document.querySelector('${selector}');
        if (!el) return 'null';
        el.scrollIntoView({ block: 'center' });
        const rect = el.getBoundingClientRect();
        return JSON.stringify({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
      })()
    `,
    returnByValue: true,
  }, { sessionId: session.sessionId });

  if (position.result.value === 'null') throw new Error(`Element not found: ${selector}`);
  const pos = JSON.parse(position.result.value);

  await session.cdp.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: pos.x,
    y: pos.y,
    button: 'left',
    clickCount: 1,
  }, { sessionId: session.sessionId });
  await sleep(50);
  await session.cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: pos.x,
    y: pos.y,
    button: 'left',
    clickCount: 1,
  }, { sessionId: session.sessionId });
}

export async function typeText(session: ChromeSession, text: string): Promise<void> {
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.length > 0) {
      await session.cdp.send('Input.insertText', { text: line }, { sessionId: session.sessionId });
    }
    if (index < lines.length - 1) {
      await session.cdp.send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
      }, { sessionId: session.sessionId });
      await session.cdp.send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
      }, { sessionId: session.sessionId });
    }
    await sleep(30);
  }
}

export async function pasteFromClipboard(session: ChromeSession): Promise<void> {
  const modifiers = process.platform === 'darwin' ? 4 : 2;
  await session.cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'v',
    code: 'KeyV',
    modifiers,
    windowsVirtualKeyCode: 86,
  }, { sessionId: session.sessionId });
  await session.cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'v',
    code: 'KeyV',
    modifiers,
    windowsVirtualKeyCode: 86,
  }, { sessionId: session.sessionId });
}

export async function evaluate<T = unknown>(session: ChromeSession, expression: string): Promise<T> {
  const result = await session.cdp.send<{ result: { value: T } }>('Runtime.evaluate', {
    expression,
    returnByValue: true,
  }, { sessionId: session.sessionId });
  return result.result.value;
}
