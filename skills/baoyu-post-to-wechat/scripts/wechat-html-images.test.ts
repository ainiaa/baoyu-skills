import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import { prepareArticleImages } from './wechat-html-images.ts';
import { assertArticleFiles } from './wechat-article-safety.ts';

test('browser HTML uses distinct upload placeholders for each local image in the article', () => {
  const file = '/fixture/article/post.html';
  const html = '<img src="outside.png"><div id="output"><!-- <img src="retired.png"> --><p>./figure.png</p><img SRC=./figure.png><img src="figure.png"><img data-local-path="assets/a b.png" src="OLD"><img src="//mmbiz.qpic.cn/existing"></div>';
  const prepared = prepareArticleImages(html, file);
  assert.deepEqual(prepared.images.map(image => image.localPath),
    ['figure.png', 'figure.png', 'assets/a b.png'].map(name => path.resolve(path.dirname(file), name)));
  assert.equal(new Set(prepared.images.map(image => image.placeholder)).size, 3);
  for (const image of prepared.images) assert.ok(prepared.html.includes(image.placeholder));
  assert.match(prepared.html, /<p>\.\/figure.png<\/p>/);
  assert.match(prepared.html, /<!-- <img src="retired.png"> -->/);
  assert.match(prepared.html, /src="\/\/mmbiz.qpic.cn\/existing"/);
  assert.throws(() => assertArticleFiles(undefined, prepared.images.map(image => image.localPath)), /missing.*figure.png/i);
});

test('HTML input preserves supplied image mappings and already hosted images', () => {
  const body = '<img src="PH1"><img src="https://mmbiz.qpic.cn/hosted" data-local-path="retired.png"><p>PH2</p>';
  const mapped = [
    { placeholder: 'PH1', localPath: '/fixture/one.png', originalPath: 'one.png' },
    { placeholder: 'PH2', localPath: '/fixture/two.png', originalPath: 'two.png' },
  ];
  const result = prepareArticleImages(body, '/elsewhere/post.html', mapped);
  assert.deepEqual(result.images.map(image => image.localPath), mapped.map(image => image.localPath));
  assert.ok(result.html.includes('src="https://mmbiz.qpic.cn/hosted"'));
  assert.ok(result.images.some(image => image.placeholder === 'PH2'));
});

test('the article CLI identifies a missing local file before CDP setup', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wechat-local-html-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dir, '.baoyu-skills', 'baoyu-post-to-wechat'), { recursive: true });
  await fs.writeFile(path.join(dir, '.baoyu-skills', 'baoyu-post-to-wechat', 'EXTEND.md'), 'default_publish_method: browser');
  await fs.writeFile(path.join(dir, 'post.html'), '<title>Fixture</title><p>Figure</p><img src="./missing.png">');
  // Invalid CDP port prevents discovery or desktop launch even if preflight regresses.
  const result = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), path.join(import.meta.dirname, 'wechat-article.ts'),
    '--html', 'post.html', '--cdp-port', '0', '--submit'], { cwd: dir, encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Image file is missing.*missing\.png/);
});

test('restoring Markdown image tokens preserves attributes and refuses ambiguous body tokens', async () => {
  const { restoreMarkdownImages } = await import('./wechat-html-images.ts');
  const images = [{ placeholder: 'WECHATIMGPH_1', originalPath: 'a.png', localPath: 'a&b.png' }];
  const original = '<!-- WECHATIMGPH_1 --><p title="WECHATIMGPH_1">WECHATIMGPH_1</p>';
  const restored = restoreMarkdownImages(original, images);
  assert.match(restored, /<!-- WECHATIMGPH_1 --><p title="WECHATIMGPH_1"><img src="a&amp;b.png"/);
  assert.throws(() => restoreMarkdownImages('<p>WECHATIMGPH_1 WECHATIMGPH_1</p>', images), /ambiguous/i);
  assert.throws(() => restoreMarkdownImages('<p title="WECHATIMGPH_1">No picture</p>', images), /missing/i);
});
