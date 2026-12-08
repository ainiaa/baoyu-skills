import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-ego-artifacts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runtime = path.join(root, 'ego-browser');
  const mock = path.join(root, 'mock.mjs');
  const trace = path.join(root, 'trace');
  fs.writeFileSync(runtime, '#!/bin/sh\n[ "$1" = nodejs ] || exit 5\nexec "$FIXTURE_NODE" "$FIXTURE_EGO"\n', { mode: 0o700 });
  fs.writeFileSync(mock, `import assert from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const log = message => appendFileSync(process.env.FIXTURE_TRACE, message + '\\n');
if (!process.env.FIXTURE_RECEIPT_STDOUT) console.log = (...args) => console.error(...args);
globalThis.taskSpace = async id => {
  assert.equal(id, 7);
  return { async newPage() {
    log('newPage');
    return {
      label: 'p2', async close() { log('close'); },
      async goto(url) {
        const html = readFileSync(fileURLToPath(url), 'utf8');
        assert.match(html, /Content-Security-Policy/);
        assert.doesNotMatch(html, /<iframe|<script|http-equiv="refresh"/i);
        if (process.env.FIXTURE_RASTER) assert.match(html, /data:image\\/png;base64/);
        if (process.env.FIXTURE_SERIES_IMAGE) {
          const image = html.match(/<img[^>]+>/)?.[0] ?? '';
          assert.match(image, /alt="版本图"/);
          assert.match(image, /border: 1px solid #e2e8f0/);
          assert.match(image, /border-radius: 8px/);
        }
        if (process.env.FIXTURE_EDITOR_FRAGMENT) {
          assert.ok(html.includes('<title>确认标题 &amp; &lt;版本&gt;</title>'), html);
          assert.ok(html.includes('<p style="font-size:17px">正文原有排版</p>'), html);
          assert.doesNotMatch(html, /网页原标题|网页导航|网页页脚|font-size:42px|id="output"/);
        }
        log('preview');
      },
      async cdp(method, args) {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'fixture-frame' } } };
        if (method === 'Page.setDocumentContent') {
          assert.equal(args.frameId, 'fixture-frame');
          assert.match(args.html, /nonce-wechat-mermaid/);
          log('mermaid');
          return {};
        }
        assert.equal(method, 'Page.captureScreenshot');
        assert.equal(args.format, 'png');
        return { data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jvosAAAAASUVORK5CYII=' };
      },
      async evaluate(fn, args) {
        assert.match(fn.toString(), /securityLevel/);
        assert.match(args.code, /graph TD/);
        if (process.env.FIXTURE_RENDER_FAILURE) throw new Error('fixture render failed');
        return { x: 0, y: 0, width: 10, height: 10 };
      },
    };
  } };
};
await import('data:text/javascript;base64,' + Buffer.from(readFileSync(0)).toString('base64'));
`);
  const config = path.join(root, '.baoyu-skills', 'wechat-post-editor');
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(path.join(config, 'EXTEND.md'), 'default_publish_method: ego\n');
  const run = (script: string, args: string[], extraEnv: NodeJS.ProcessEnv = {}) => spawnSync(process.execPath,
    ['--import', import.meta.resolve('tsx'), path.join(import.meta.dirname, script), ...args], {
      cwd: root, encoding: 'utf8', timeout: 20_000,
      env: { ...process.env, PATH: `${root}${path.delimiter}${process.env.PATH}`, FIXTURE_NODE: process.execPath,
        FIXTURE_EGO: mock, FIXTURE_TRACE: trace, ...extraEnv },
    });
  return { root, trace, run };
}

test('Markdown renders an uncached Mermaid image in the selected Ego space and previews it there', t => {
  const { root, run, trace } = fixture(t);
  fs.writeFileSync(path.join(root, 'post.md'), '# Diagram\n\n```mermaid\ngraph TD\nA --> B\n```\n');
  const failure = run('md-to-wechat.ts', ['post.md', '--ego-space', '7'], { FIXTURE_RENDER_FAILURE: '1' });
  assert.equal(failure.status, 1);
  assert.match(failure.stderr, /Mermaid.*Ego/);
  assert.equal(failure.stdout, '');
  assert.equal(fs.readFileSync(trace, 'utf8'), 'newPage\nmermaid\nclose\n');
  fs.unlinkSync(trace);
  const prepared = run('md-to-wechat.ts', ['post.md', '--ego-space', '7']);
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.equal(JSON.parse(prepared.stdout).contentImages.length, 1);
  assert.equal(fs.readFileSync(trace, 'utf8'), 'newPage\nmermaid\nclose\n');
  fs.unlinkSync(trace);
  const preview = run('md-to-wechat.ts', ['post.md', '--ego-space', '7', '--preview'], { FIXTURE_RASTER: '1' });
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).preview.pageLabel, 'p2');
  assert.equal(fs.readFileSync(trace, 'utf8'), 'newPage\npreview\n');
});

test('API preview opens only when requested and never permits preview mode to submit', t => {
  const { root, run, trace } = fixture(t);
  fs.writeFileSync(path.join(root, 'post.html'), '<title>Fixture</title><meta http-equiv="refresh" content="0;url=https://example.test/"><p>Body</p>');
  const dryRun = run('wechat-api.ts', ['post.html', '--dry-run']);
  assert.equal(dryRun.status, 0, dryRun.stderr);
  assert.equal(fs.existsSync(trace), false);
  const rejected = run('wechat-api.ts', ['post.html', '--ego-space', '7', '--preview']);
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /--preview requires --dry-run/);
  assert.equal(fs.existsSync(trace), false);
  const preview = run('wechat-api.ts', ['post.html', '--ego-space', '7', '--dry-run', '--preview'], { FIXTURE_RECEIPT_STDOUT: '1' });
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).preview.pageLabel, 'p2');
  assert.equal(fs.readFileSync(trace, 'utf8'), 'newPage\npreview\n');
});

test('article previews can render with the account declaration defaults that block API saves', t => {
  const { root, run, trace } = fixture(t);
  fs.writeFileSync(path.join(root, '.baoyu-skills', 'wechat-post-editor', 'EXTEND.md'),
    'default_publish_method: ego\ndefault_original: true\ndefault_content_source: 个人观点，仅供参考\n');
  fs.writeFileSync(path.join(root, 'post.html'), '<title>Fixture</title><p>Body</p>');
  for (const route of ['--direct', '--remote']) {
    for (const args of [[], ['--dry-run']]) {
      const blocked = run('wechat-api.ts', ['post.html', route, ...args]);
      assert.equal(blocked.status, 1);
      assert.match(blocked.stderr, /require browser article mode/);
      assert.equal(fs.existsSync(trace), false);
    }
    const preview = run('wechat-api.ts', ['post.html', route, '--ego-space', '7', '--dry-run', '--preview']);
    assert.equal(preview.status, 0, preview.stderr);
    assert.equal(JSON.parse(preview.stdout).preview.pageLabel, 'p2');
    assert.equal(fs.readFileSync(trace, 'utf8'), 'newPage\npreview\n');
    fs.unlinkSync(trace);
  }
});

test('an HTML preview uses the resolved title and the same article fragment as the write', t => {
  const { root, run, trace } = fixture(t);
  const body = '<p style="font-size:17px">正文原有排版</p>';
  fs.writeFileSync(path.join(root, 'post.html'), `<!doctype html><html><head><title>网页原标题</title><style>p{font-size:42px}</style></head>
    <body><nav>网页导航</nav><div id="output">${body}</div><footer>网页页脚</footer></body></html>`);
  const title = '确认标题 & <版本>';
  const preview = run('wechat-api.ts', ['post.html', '--title', title, '--direct', '--ego-space', '7', '--dry-run', '--preview'],
    { FIXTURE_EDITOR_FRAGMENT: '1' });
  assert.equal(preview.status, 0, preview.stderr);
  const receipt = JSON.parse(preview.stdout);
  assert.equal(receipt.title, title);
  assert.equal(receipt.contentLength, body.length);
  assert.equal(fs.readFileSync(trace, 'utf8'), 'newPage\npreview\n');
});

test('API Markdown preview forwards the active Ego space to Mermaid and then opens one layout tab', t => {
  const { root, run, trace } = fixture(t);
  fs.writeFileSync(path.join(root, 'post.md'), '# Diagram\n\n```mermaid\ngraph TD\nA --> B\n```\n');
  const preview = run('wechat-api.ts', ['post.md', '--direct', '--ego-space', '7', '--dry-run', '--preview']);
  assert.equal(preview.status, 0, preview.stderr);
  const receipt = JSON.parse(preview.stdout);
  assert.equal(receipt.method, 'api');
  assert.equal(receipt.placeholderImageCount, 1);
  assert.equal(receipt.preview.pageLabel, 'p2');
  assert.equal(fs.readFileSync(trace, 'utf8'), 'newPage\nmermaid\nclose\nnewPage\npreview\n');
});

test('Ego renders Markdown image styles in both the converter and API preview', t => {
  const { root, run } = fixture(t);
  fs.writeFileSync(path.join(root, 'chart.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jvosAAAAASUVORK5CYII=', 'base64'));
  fs.writeFileSync(path.join(root, 'post.md'), '---\nseries: project-docs\n---\n\n# 发布说明\n\n![版本图](chart.png)\n\n正文。');
  for (const [script, ...flags] of [['md-to-wechat.ts'], ['wechat-api.ts', '--dry-run']]) {
    const preview = run(script!, ['post.md', '--ego-space', '7', '--preview', ...flags], { FIXTURE_RASTER: '1', FIXTURE_SERIES_IMAGE: '1' });
    assert.equal(preview.status, 0, preview.stderr);
    assert.equal(JSON.parse(preview.stdout).preview.pageLabel, 'p2');
  }
});
