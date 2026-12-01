import assert from "node:assert/strict";
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const clipboardScript = fs.readFileSync(path.join(__dirname, "copy-to-clipboard.ts"), "utf8");

test("macOS image clipboard copy avoids Swift AppKit JIT", () => {
  assert.match(clipboardScript, /copyImageMacWithOsascript/);
  assert.doesNotMatch(clipboardScript, /await runCommand\('swift', \[swiftPath, 'image', imagePath\]\)/);
});

test("macOS image clipboard copy converts WebP to PNG before AppleScript", () => {
  assert.match(clipboardScript, /convertWebpMacToPng/);
  assert.match(clipboardScript, /path\.extname\(imagePath\)\.toLowerCase\(\) === '\.webp'/);
  assert.match(clipboardScript, /await copyImageMacWithOsascript\(pngPath\)/);
});

test('macOS WebP conversion hands a PNG to the simulated clipboard command', { skip: process.platform !== 'darwin' }, t => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'wechat-copy-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'test.webp');
  fs.writeFileSync(input, Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ/+r3v/+BiOh/AAA=', 'base64'));
  const output = path.join(dir, 'received.png');
  fs.writeFileSync(path.join(dir, 'osascript'), '#!' + process.execPath + '\n' +
    'const fs = require("node:fs"); const file = process.argv.at(-1).match(/POSIX file "([^"]+)"/)[1]; fs.copyFileSync(file, process.env.OUTPUT);', { mode: 0o700 });
  const run = spawnSync(process.execPath, ['--import', 'tsx', path.join(__dirname, 'copy-to-clipboard.ts'), 'image', input], {
    env: { ...process.env, PATH: dir, OUTPUT: output }, encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(fs.readFileSync(output).subarray(1, 4).toString(), 'PNG');
});
