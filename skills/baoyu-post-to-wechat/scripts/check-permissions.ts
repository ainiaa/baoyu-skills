import { spawnSync } from 'node:child_process';
import { runBunScript } from './wechat-bun.ts';
import { loadCredentials, loadWechatExtendConfig, resolveAccount } from './wechat-extend-config.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { findChromeExecutable, getDefaultProfileDir } from './cdp.ts';

interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

const results: CheckResult[] = [];

function log(label: string, ok: boolean, detail: string): void {
  results.push({ name: label, ok, detail });
  const icon = ok ? '✅' : '❌';
  console.log(`${icon} ${label}: ${detail}`);
}

function warn(label: string, detail: string): void {
  results.push({ name: label, ok: true, detail });
  console.log(`⚠️  ${label}: ${detail}`);
}

async function checkChrome(): Promise<void> {
  const chromePath = findChromeExecutable();
  if (chromePath) {
    log('Chrome', true, chromePath);
  } else {
    log('Chrome', false, 'Not found. Set WECHAT_BROWSER_CHROME_PATH env var or install Chrome.');
  }
}

async function checkProfileIsolation(): Promise<void> {
  const profileDir = getDefaultProfileDir();
  const userChromeDir = process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome')
    : process.platform === 'win32'
      ? path.join(os.homedir(), 'AppData', 'Local', 'Google', 'Chrome', 'User Data')
      : path.join(os.homedir(), '.config', 'google-chrome');

  const isIsolated = !profileDir.startsWith(userChromeDir);
  log('Profile isolation', isIsolated, `Skill profile: ${profileDir}`);

  if (isIsolated) {
    const exists = fs.existsSync(profileDir);
    if (exists) {
      log('Profile dir', true, 'Exists and accessible');
    } else {
      try {
        fs.mkdirSync(profileDir, { recursive: true });
        log('Profile dir', true, 'Created successfully');
      } catch (e) {
        log('Profile dir', false, `Cannot create: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
}

async function checkAccessibility(): Promise<void> {
  if (process.platform !== 'darwin') {
    log('Accessibility', true, `Skipped (not macOS, platform: ${process.platform})`);
    return;
  }

  const result = spawnSync('swift', ['-e', 'import ApplicationServices; exit(AXIsProcessTrusted() ? 0 : 1)'], { stdio: 'pipe', timeout: 30_000 });
  log('Accessibility (AX trust probe)', result.status === 0,
    result.status === 0 ? 'Process is trusted' : 'Trust could not be confirmed for the probe process');
}

async function checkClipboardCopy(): Promise<void> {
  if (process.platform !== 'darwin') return;
  const script = `import AppKit
let png = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP49f//fwAJ5wP42v7HjwAAAABJRU5ErkJggg==")!
func verify() -> Bool {
  let pb = NSPasteboard.withUniqueName()
  defer { pb.releaseGlobally() }
  guard let image = NSImage(data: png), pb.writeObjects([image]) else { return false }
  return pb.readObjects(forClasses: [NSImage.self], options: nil)?.count == 1
}
exit(verify() ? 0 : 1)`;
  const check = spawnSync('swift', ['-e', script], { stdio: 'pipe', timeout: 30_000 });
  log('Clipboard copy (private image pasteboard)', check.status === 0,
    check.status === 0 ? 'Image copied and read back' : 'Private pasteboard round-trip failed');
}

async function checkPasteKeystroke(): Promise<void> {
  if (process.platform === 'darwin') {
    warn('Paste keystroke', 'Untested. No keyboard event was sent.');
  } else if (process.platform === 'linux') {
    const xdotool = spawnSync('which', ['xdotool'], { stdio: 'pipe' });
    const ydotool = spawnSync('which', ['ydotool'], { stdio: 'pipe' });
    if (xdotool.status === 0) {
      log('Paste keystroke', true, 'xdotool available (X11)');
    } else if (ydotool.status === 0) {
      log('Paste keystroke', true, 'ydotool available (Wayland)');
    } else {
      log('Paste keystroke', false, 'No tool found. Install xdotool (X11) or ydotool (Wayland).');
    }
  } else if (process.platform === 'win32') {
    log('Paste keystroke', true, 'Windows uses PowerShell SendKeys (built-in)');
  }
}

async function checkBun(): Promise<void> {
  try {
    const result = runBunScript(['--version'], { stdio: 'pipe', timeout: 30_000 });
    if (result.status === 0) {
      log('Bun runtime', true, `v${result.stdout.toString().trim()}`);
      return;
    }
  } catch { /* Report the failed probe together with the other checks. */ }
  log('Bun runtime', false, 'Cannot run bun. Install Bun or enable the npx fallback.');
}

async function checkApiCredentials(): Promise<void> {
  try {
    const account = resolveAccount(loadWechatExtendConfig());
    const { source } = loadCredentials(account);
    log('API credentials', true, `Configured in ${source} (not authenticated)`);
  } catch {
    warn('API credentials', 'Could not resolve a complete credential pair for the default account. Check account selection and configuration before API use.');
  }
}

async function checkRunningChromeConflict(): Promise<void> {
  if (process.platform !== 'darwin') return;

  const result = spawnSync('pgrep', ['-f', 'Google Chrome'], { stdio: 'pipe' });
  const pids = result.stdout?.toString().trim().split('\n').filter(Boolean) || [];

  if (pids.length > 0) {
    warn('Running Chrome instances', `${pids.length} Chrome process(es) detected. The skill uses --user-data-dir for isolation, so this is safe.`);
  } else {
    log('Running Chrome instances', true, 'No existing Chrome processes');
  }
}

async function main(): Promise<void> {
  console.log('=== baoyu-post-to-wechat: Permission & Environment Check ===\n');

  await checkChrome();
  await checkProfileIsolation();
  await checkBun();
  await checkAccessibility();
  await checkClipboardCopy();
  await checkPasteKeystroke();
  await checkApiCredentials();
  await checkRunningChromeConflict();

  console.log('\n--- Summary ---');
  const failed = results.filter((r) => !r.ok);
  if (failed.length === 0) {
    console.log('Completed checks passed. See warnings for unverified capabilities.');
  } else {
    console.log(`${failed.length} issue(s) found:`);
    for (const f of failed) {
      console.log(`  ❌ ${f.name}: ${f.detail}`);
    }
    process.exit(1);
  }
}

await main().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
