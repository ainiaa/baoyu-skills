import { verifySavedGallery } from './wechat-new-editor.ts';
import { browserOptionValue, loadWechatExtendConfig } from './wechat-extend-config.ts';
import { randomUUID } from 'node:crypto';
import { emptyEditorExpression, assertNewEditorUrl, imageTextFields } from './wechat-new-editor.ts';
import { saveDraftWithToast } from './wechat-draft-save.ts';
import { checkGallerySize, waitForImageUploads, type ImageUploadStatus } from './wechat-image-upload.ts';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const WECHAT_URL = 'https://mp.weixin.qq.com/';
const SESSION = 'wechat-post';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runAgentBrowser(args: string[]): {
  success: boolean;
  output: string;
  spawnError?: string;
} {
  const result = spawnSync('agent-browser', ['--session', SESSION, ...args], {
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe']
  });
  const spawnError = result.error?.message?.trim();
  const output = result.stdout || result.stderr || '';
  return {
    success: result.status === 0,
    output: output || spawnError || '',
    spawnError
  };
}

function ab(args: string[]): string {
  const result = runAgentBrowser(args);
  if (!result.success) throw new Error('agent-browser command failed: ' + args[0]);
  return result.output.trim();
}

async function evaluate<T>(expression: string): Promise<T> {
  const reply = JSON.parse(ab(['eval', expression, '--json']));
  if (reply?.success !== true || reply.data?.result === undefined) throw new Error('Cannot read agent-browser result');
  return reply.data.result;
}

function findElementByText(snapshot: string, text: string): string | null {
  const lines = snapshot.split('\n');
  for (const line of lines) {
    if (line.includes(`"${text}"`) || line.includes(text)) {
      const match = line.match(/\[ref=([@\w]+)\]/);
      if (match) {
        return match[1].startsWith('@') ? match[1] : `@${match[1]}`;
      }
    }
  }
  return null;
}

interface WeChatOptions {
  title: string;
  content: string;
  images: string[];
  submit?: boolean;
  keepOpen?: boolean;
}

async function postToWeChat(options: WeChatOptions): Promise<void> {
  const { title, content, images, submit = false, keepOpen = true } = options;

  if (title.length > 20) throw new Error(`Title too long: ${title.length} chars (max 20)`);
  if (content.length > 1000) throw new Error(`Content too long: ${content.length} chars (max 1000)`);
  checkGallerySize(images.length);

  const absoluteImages = images.map(p => path.isAbsolute(p) ? p : path.resolve(process.cwd(), p));
  for (const img of absoluteImages) {
    if (!fs.existsSync(img)) throw new Error(`Image not found: ${img}`);
  }

  console.log('[wechat] Opening WeChat Official Account...');
  ab(['tab', 'new', WECHAT_URL, '--headed']);
  await sleep(5000);

  console.log('[wechat] Checking login status...');
  let url = ab(['get', 'url']);

  const waitForLogin = async (timeoutMs = 120_000): Promise<boolean> => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      url = ab(['get', 'url']);
      if (url.includes('/cgi-bin/home')) return true;
      console.log('[wechat] Waiting for login...');
      await sleep(3000);
    }
    return false;
  };

  if (!url.includes('/cgi-bin/home')) {
    console.log('[wechat] Not logged in. Please scan QR code...');
    const loggedIn = await waitForLogin();
    if (!loggedIn) throw new Error('Login timeout');
  }
  console.log('[wechat] Logged in.');
  await sleep(2000);

  const marker = JSON.stringify('wechat-' + randomUUID());
  await evaluate(`(window.name = ${marker}) === ${marker}`);
  const snapshot = ab(['snapshot']);
  const menu = findElementByText(snapshot, '贴图') || findElementByText(snapshot, '图文');
  if (!menu) throw new Error('Image-text menu not found');
  ab(['click', menu]);
  await sleep(4000);

  // Some versions leave the original home selected when a popup opens.
  const current = ab(['get', 'url']);
  if (new URL(current).pathname === '/cgi-bin/home') {
    const candidates = ab(['tab']).split('\n').flatMap(line => {
      const index = line.match(/\[(\d+)\]/)?.[1];
      const href = line.match(/https?:\/\/[^\s]+/)?.[0];
      if (!index || !href) return [];
      try { assertNewEditorUrl(href, 'image-text'); return [index]; } catch { return []; }
    });
    if (candidates.length !== 1) throw new Error('Cannot identify a unique image-text tab');
    ab(['tab', candidates[0]!]);
  }
  assertNewEditorUrl(ab(['get', 'url']), 'image-text');
  if (await evaluate(`window.name === ${marker} || window.opener?.name === ${marker}`) !== true)
    throw new Error('Cannot confirm editor ownership');

  if (await evaluate(emptyEditorExpression('image-text')) !== true) throw new Error('Expected an empty new image-text editor');

  const readUpload = (expression: string) => evaluate<ImageUploadStatus>(expression);
  await waitForImageUploads(0, readUpload);
  ab(['upload', '.js_upload_btn_container input[type=file]', ...absoluteImages]);
  const uploadedImages = await waitForImageUploads(absoluteImages.length, readUpload);
  await evaluate(imageTextFields(title, content, true));
  await sleep(500);
  await evaluate(imageTextFields(title, content, false));

  if (submit) {
    await saveDraftWithToast(evaluate, { allowUnscoped: true });
    await verifySavedGallery(evaluate, async () => ab(['reload']), uploadedImages, title, content);
    console.log('[wechat] Draft saved!');
  } else {
    console.log('[wechat] Article composed (preview mode). Add --submit to save as draft.');
  }

  if (!keepOpen) {
    console.log('[wechat] Closing browser...');
    ab(['close']);
  } else {
    console.log('[wechat] Done. Browser window left open.');
  }
}

function printUsage(): never {
  console.log(`Post to WeChat Official Account using agent-browser

Usage:
  npx -y bun wechat-agent-browser.ts [options]

Options:
  --title <text>   Article title (max 20 chars, required)
  --content <text> Article content (max 1000 chars, required)
  --image <path>   Add image (can be repeated, 1+ images, required)
  --submit         Save as draft (default: preview only)
  --close          Close browser after operation (default: keep open)
  --help           Show this help

Examples:
  npx -y bun wechat-agent-browser.ts --title "测试" --content "内容" --image ./photo.png
  npx -y bun wechat-agent-browser.ts --title "测试" --content "内容" --image a.png --image b.png --submit
`);
  process.exit(0);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) printUsage();

  const images: string[] = [];
  let submit = false;
  let keepOpen = true;
  let title: string | undefined;
  let content: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const value = () => browserOptionValue(arg, args[++i]);
    if (arg === '--image') {
      images.push(value());
    } else if (arg === '--title') {
      title = value();
    } else if (arg === '--content') {
      content = value();
    } else if (arg === '--submit') {
      submit = true;
    } else if (arg === '--close') {
      keepOpen = false;
    } else throw new Error("Unknown browser option: " + arg);
  }

  if (loadWechatExtendConfig().accounts?.length) throw new Error('Use wechat-browser.ts for configured accounts');
  if (!title) {
    console.error('Error: --title is required');
    process.exit(1);
  }
  if (!content) {
    console.error('Error: --content is required');
    process.exit(1);
  }
  if (images.length === 0) {
    console.error('Error: At least one --image is required');
    process.exit(1);
  }

  await postToWeChat({ title, content, images, submit, keepOpen });
}

await main().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
