import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { defaultTreeAdapter, parse, parseFragment, serialize, type DefaultTreeAdapterTypes } from 'parse5';
import { restoreMarkdownImages, srcsetCandidates, type ArticleImage } from './wechat-html-images.ts';

type RenderOptions = { theme?: string; background?: string; scale?: number; minWidth?: number };
type Diagram = { output: string; code: string; options: RenderOptions };
type EgoRequest = { spaceId: number; input: string; diagram?: Diagram };
type Preview = { spaceId: number; pageLabel: string };

const receiptPrefix = 'WECHAT_EGO_ARTIFACT ';
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const previewPolicy = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'">`;
const activePreviewTags = new Set(['base', 'script', 'iframe', 'frame', 'object', 'embed']);

export function parseEgoSpaceId(value: string | undefined): number {
  const number = Number(value);
  if (!value || !/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < 1) {
    throw new Error('--ego-space requires the positive numeric ID of the active Ego space');
  }
  return number;
}

function runEgo(request: EgoRequest): Preview {
  const script = `const request = ${JSON.stringify(request)};
const fs = await import('node:fs/promises');
const task = await taskSpace(request.spaceId);
const page = await task.newPage();
let keep = false;
try {
  if (request.diagram) {
    const { frameTree } = await page.cdp('Page.getFrameTree', {});
    const html = await fs.readFile(request.input, 'utf8');
    await page.cdp('Page.setDocumentContent', { frameId: frameTree.frame.id, html });
    const { code, options, output } = request.diagram;
    const rect = await page.evaluate(async ({ code, theme, background }) => {
      const host = document.querySelector('main');
      document.body.style.backgroundColor = background;
      globalThis.mermaid.initialize({ startOnLoad: false, theme, securityLevel: 'strict' });
      const { svg } = await globalThis.mermaid.render('wechat-diagram', code);
      host.innerHTML = svg;
      await document.fonts.ready;
      const { x, y, width, height } = host.getBoundingClientRect();
      return { x, y, width: Math.ceil(width), height: Math.ceil(height) };
    }, { code, theme: options.theme ?? 'default', background: options.background ?? 'white' });
    if (!rect || !Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
      throw new Error('Ego did not render a measurable diagram');
    }
    const scale = (options.scale ?? 2) * Math.max(1, (options.minWidth ?? rect.width) / rect.width);
    const { data } = await page.cdp('Page.captureScreenshot', {
      format: 'png', clip: { ...rect, scale }, captureBeyondViewport: true,
    });
    await fs.writeFile(output, Buffer.from(data, 'base64'), { flag: 'wx', mode: 0o600 });
  } else {
    const { pathToFileURL } = await import('node:url');
    await page.goto(pathToFileURL(request.input).href, { waitUntil: 'load', timeout: 15_000 });
  }
  keep = !request.diagram;
  console.log(${JSON.stringify(receiptPrefix)} + JSON.stringify({ spaceId: request.spaceId, pageLabel: page.label }));
} finally {
  if (!keep) await page.close();
}`;
  const result = spawnSync('ego-browser', ['nodejs'], { input: script, encoding: 'utf8', timeout: 45_000 });
  if (result.error) throw new Error(`Ego ${request.diagram ? 'rendering' : 'preview'} failed: ${result.error.message}`);
  const lines = [result.stdout, result.stderr].flatMap(stream => stream.split(/\r?\n/));
  if (result.status !== 0) {
    const detail = lines.find(line => line.includes('Error:'));
    throw new Error(`Ego ${request.diagram ? 'rendering' : 'preview'} failed${detail ? `: ${detail}` : '; check the active Ego space'}`);
  }
  // Ego forwards the script console to stderr in non-interactive runs.
  const receipts = lines.filter(line => line.startsWith(receiptPrefix));
  if (receipts.length !== 1) throw new Error('Ego did not report the artifact page');
  const receipt = JSON.parse(receipts[0]!.slice(receiptPrefix.length)) as Preview;
  if (receipt.spaceId !== request.spaceId || !/^p[1-9]\d*$/.test(receipt.pageLabel)) throw new Error('Invalid Ego artifact page');
  return receipt;
}

export async function renderMermaidInEgo(spaceId: number | undefined, code: string, outputPath: string, options: RenderOptions): Promise<void> {
  if (!spaceId) throw new Error('An uncached Mermaid diagram needs --ego-space <id> or an existing local PNG');
  const asset = fileURLToPath(import.meta.resolve('baoyu-chrome-cdp/assets/mermaid.min.js'));
  const library = (await fs.readFile(asset, 'utf8')).replace(/<\/script/gi, '<\\/script');
  const dir = await fs.mkdtemp(path.join(path.dirname(path.resolve(outputPath)), '.ego-mermaid-'));
  const input = path.join(dir, 'render.html');
  const output = path.join(dir, 'render.png');
  try {
    const html = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-wechat-mermaid'; style-src 'unsafe-inline'; img-src data:; font-src data:">
<style>body{margin:0;font-family:system-ui,sans-serif}main{display:inline-block;padding:16px}main svg{max-width:none!important}</style>
<main></main><script nonce="wechat-mermaid">${library}</script>`;
    await fs.writeFile(input, html, { mode: 0o600 });
    runEgo({ spaceId, input, diagram: { output, code, options } });
    const png = await fs.readFile(output);
    if (png.length <= pngSignature.length || !png.subarray(0, pngSignature.length).equals(pngSignature)) {
      throw new Error('Ego did not generate a PNG diagram');
    }
    await fs.rename(output, outputPath);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function inlineImage(candidate: string, base: URL): Promise<string> {
  const url = new URL(candidate, base);
  if (url.protocol !== 'file:' || url.host || candidate.startsWith('//')) return candidate;
  const bytes = await fs.readFile(fileURLToPath(url));
  const { detectImageFormatFromBuffer } = await import('./wechat-image-processor.ts');
  const format = detectImageFormatFromBuffer(bytes);
  if (!format || format.contentType === 'image/svg+xml') throw new Error('Ego preview requires a supported local raster image');
  return `data:${format.contentType};base64,${bytes.toString('base64')}`;
}

async function preparePreview(html: string, base: URL): Promise<string> {
  const doc = parse(html);
  async function visit(node: DefaultTreeAdapterTypes.ParentNode) {
    for (const child of [...node.childNodes]) {
      if (!('tagName' in child)) continue;
      if (activePreviewTags.has(child.tagName) ||
          (child.tagName === 'meta' && child.attrs.some(attr => attr.name === 'http-equiv'))) {
        defaultTreeAdapter.detachNode(child);
        continue;
      }
      child.attrs = child.attrs.filter(attr => !attr.name.startsWith('on'));
      if (child.tagName === 'a') {
        const href = child.attrs.find(attr => attr.name === 'href');
        if (href && !href.value.startsWith('#')) href.value = '#';
      }
      if (child.tagName === 'img' || (child.tagName === 'source' && node.nodeName === 'picture')) {
        for (const attr of child.attrs) {
          if (attr.name === 'src' && attr.value) attr.value = await inlineImage(attr.value, base);
          if (attr.name === 'srcset') {
            const candidates = await Promise.all(srcsetCandidates(attr.value).map(async ({ url, descriptor }) =>
              [await inlineImage(url, base), descriptor].filter(Boolean).join(' ')));
            attr.value = candidates.join(', ');
          }
        }
      }
      await visit(child);
      if (child.tagName === 'head') {
        const first = child.childNodes[0];
        for (const policy of parseFragment(previewPolicy).childNodes) {
          if (first) defaultTreeAdapter.insertBefore(child, policy, first);
          else defaultTreeAdapter.appendChild(child, policy);
        }
      }
    }
  }
  await visit(doc);
  return serialize(doc);
}

export async function openEgoPreview(
  spaceId: number | undefined,
  article: { bodyHtml: string; title: string; images: ArticleImage[]; sourcePath: string },
): Promise<Preview> {
  if (!spaceId) throw new Error('--preview requires --ego-space <id>');
  const base = pathToFileURL(path.resolve(article.sourcePath));
  const mapped = await Promise.all(article.images.map(async image => ({ ...image, localPath: await inlineImage(image.localPath, base) })));
  const title = article.title.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const body = restoreMarkdownImages(article.bodyHtml, mapped);
  const html = await preparePreview(`<!doctype html><html><head><title>${title}</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head><body>${body}</body></html>`, base);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wechat-ego-preview-'));
  const input = path.join(dir, 'preview.html');
  try {
    await fs.writeFile(input, html, { mode: 0o600 });
    return runEgo({ spaceId, input });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
