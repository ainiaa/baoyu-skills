import { htmlMetadata } from "./wechat-html-images.ts";
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runWechatApi } from './wechat-api.ts';

test('new API drafts require every body image and gallery material', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wechat-images-'));
  const cwd = process.cwd();
  process.chdir(root);
  t.after(async () => { process.chdir(cwd); await fs.rm(root, { recursive: true, force: true }); });
  await fs.mkdir('.baoyu-skills/wechat-post-editor', { recursive: true });
  await fs.writeFile('.baoyu-skills/wechat-post-editor/EXTEND.md',
    'accounts:\n  - name: Fixture\n    alias: fixture\n    app_id: fixture\n    app_secret: fixture\n');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jvosAAAAASUVORK5CYII=', 'base64');
  await fs.writeFile('good.png', png);
  const drafts: Array<{ content: string; image_info?: { image_list: unknown[] } }> = [];
  const materials: string[] = [];
  let body = { url: 'https://mmbiz.qpic.cn/good' };
  let material: { media_id?: string } = { media_id: 'fixture-material' };
  let httpStatus = 200;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit = {}) => {
    switch (new URL(url).pathname) {
      case '/cgi-bin/token': return Response.json({ access_token: 'fixture' });
      case '/cgi-bin/media/uploadimg': return Response.json(body, { status: httpStatus });
      case '/cgi-bin/material/add_material':
        materials.push(Buffer.from(init.body as Uint8Array).toString('latin1').match(/filename="([^"]+)"/)?.[1] ?? '');
        return Response.json(material.media_id === 'use-filename' ? { media_id: materials.at(-1) } : material);
      case '/already-uploaded': return new Response(png);
      case '/cgi-bin/draft/get': return Response.json({news_item:[drafts.at(-1)]});
      case '/cgi-bin/draft/add':
        drafts.push(JSON.parse(String(init.body)).articles[0]);
        return Response.json({ media_id: 'draft' });
      default: throw new Error('Unexpected mock request');
    }
  });
  const run = async (images: string[], type = 'news') => {
    await fs.writeFile('post.html', '<body>Body' + images.map(src => '<img src="' + src + '">').join('') + '</body>');
    await runWechatApi(['post.html', '--title', 'Fixture', '--account', 'fixture', '--type', type, ...(type === 'news' ? ['--cover', 'good.png'] : [])]);
  };
  // A malformed command must stop in argument parsing, before even requesting a token.
  await fs.writeFile('post.html', '<title>Fixture</title><body>Body</body>');
  const fetchMock = globalThis.fetch as unknown as { mock: { callCount(): number } };
  for (const args of [['--summary', '--dry-run'], ['--dry-run=true'], ['--dry-rnu'], ['--cover'], ['--type','invalid'], ['extra.html']]) {
    await assert.rejects(runWechatApi(['post.html', '--account', 'fixture', ...args]), /requires|unknown|invalid|unexpected/i);
    assert.equal(fetchMock.mock.callCount(), 0);
  }
  await runWechatApi(['post.html', '--account', 'fixture', '--dry-run']);
  assert.equal(fetchMock.mock.callCount(), 0);

  const cdn = 'https://mmbiz.qpic.cn/already-uploaded';
  await run(['good.png', cdn]);
  assert.match(drafts[0]!.content, /qpic.cn\/good/);
  await assert.rejects(run(['good.png', 'missing.png']), /missing.png/);
  await fs.writeFile('post.html', '<body><img alt="fixture" SRC = missing.png></body>');
  await assert.rejects(runWechatApi(['post.html', '--title', 'Fixture', '--cover', 'good.png']), /missing.png/);
  httpStatus = 500;
  await assert.rejects(run(['good.png']), /good.png/);
  httpStatus = 200;
  body = { url: '' };
  await assert.rejects(run(['good.png']), /good.png/);
  body = { url: 'invalid upload URL' };
  await assert.rejects(run(['good.png']), /good.png/);
  body = { url: 'https://mmbiz.qpic.cn/good' };
  material = {};
  await assert.rejects(run(['good.png'], 'newspic'), /good.png/);
  assert.equal(drafts.length, 1);
  material = { media_id: 'fixture-material' };
  httpStatus = 500; // Gallery photos only require permanent material IDs.
  await run([cdn, 'good.png', cdn], 'newspic');
  httpStatus = 200;
  assert.equal(drafts[1]!.image_info!.image_list.length, 3);

  const htmlArgs = ['post.html', '--title', 'Fixture', '--cover', 'good.png'];
  await fs.writeFile('extra.png', png);
  await fs.writeFile('post.html', '<body><!-- retired </body> <img src="retired.png"> --><picture><source srcset="extra.png 2x"><img src="good.png" srcset="good.png 1x, extra.png 2x"></picture></body>');
  await runWechatApi(htmlArgs);
  const responsive = drafts.at(-1)!.content;
  assert.match(responsive, /<!-- retired <\/body> <img src="retired.png"> -->/);
  assert.match(responsive, /srcset="https:\/\/mmbiz.qpic.cn\/good 1x, https:\/\/mmbiz.qpic.cn\/good 2x"/);
  assert.doesNotMatch(responsive, /extra\.png/);
  for (const markup of ['<img src="good.png" srcset="missing-2x.png 2x">', '<picture><source srcset="missing-2x.png 2x"><img src="good.png"></picture>']) {
    await fs.writeFile('post.html', '<body>' + markup + '</body>');
    await assert.rejects(runWechatApi(htmlArgs), /missing-2x.png/);
  }
  assert.equal(drafts.length, 3);

  await fs.mkdir('sub/imgs', { recursive: true });
  await fs.writeFile('sub/post.html', '<title>Fixture</title><body><img src="inline.png"></body>');
  await fs.writeFile('sub/inline.png', png);
  const publish = (...args: string[]) => runWechatApi(['sub/post.html', '--account', 'fixture', ...args]);
  await publish();
  assert.equal(materials.at(-1), 'inline.png');
  await fs.writeFile('sub/imgs/cover.png', png);
  await publish();
  assert.equal(materials.at(-1), 'cover.png');
  await fs.writeFile('sub/meta.png', png);
  await fs.writeFile('sub/post.md', '---\ncover: meta.png\n---');
  await publish();
  assert.equal(materials.at(-1), 'meta.png');
  await publish('--cover', 'good.png');
  assert.equal(materials.at(-1), 'good.png');

  // Isolate the child renderer as well as fetch. Exercise the real Markdown CLI branch.
  await fs.writeFile('post.md', '# Fixture');
  await fs.writeFile('rendered.html', '<body><p>WECHATIMGPH_1</p></body>');
  await fs.writeFile('bun', '#!/bin/sh\ncat render-result.json\n', { mode: 0o700 });
  const previousPath = process.env.PATH;
  process.env.PATH = root + path.delimiter + previousPath;
  t.after(() => { process.env.PATH = previousPath; });
  async function runMarkdown(imagePath: string) {
    await fs.writeFile('render-result.json', JSON.stringify({
      htmlPath: path.join(root, 'rendered.html'), contentImages: [
        { placeholder: 'WECHATIMGPH_1', localPath: imagePath, originalPath: imagePath, alt: '版本图', style: 'border-radius: 8px' },
      ],
    }));
    await runWechatApi(['post.md', '--cover', 'good.png', '--account', 'fixture']);
  }
  await assert.rejects(runMarkdown('missing.png'), /missing.png/);
  assert.equal(drafts.length, 7);
  await runMarkdown('good.png');
  assert.match(drafts.at(-1)!.content, /<img src="https:\/\/mmbiz\.qpic\.cn\/good"/);
  assert.match(drafts.at(-1)!.content, /alt="版本图" style="border-radius: 8px"/);
  assert.doesNotMatch(drafts.at(-1)!.content, /WECHATIMGPH/);
  material = { media_id: 'use-filename' };
  await fs.writeFile('rendered.html', '<body>WECHATIMGPH_1<img src="extra.png">WECHATIMGPH_10</body>');
  await fs.writeFile('render-result.json', JSON.stringify({
    htmlPath: path.join(root, 'rendered.html'), contentImages: [
      { placeholder: 'WECHATIMGPH_10', localPath: 'good.png', originalPath: 'good.png' },
      { placeholder: 'WECHATIMGPH_1', localPath: 'good.png', originalPath: 'good.png' },
    ],
  }));
  await runWechatApi(['post.md', '--type', 'newspic', '--account', 'fixture']);
  assert.deepEqual(drafts.at(-1)!.image_info!.image_list,
    ['good.png', 'extra.png', 'good.png'].map(image_media_id => ({ image_media_id })));

});


test("an HTML fallback summary only reads the article fragment", () => {
  const body = "这才是正文第一段，介绍我们的公众号写作和发布流程。";
  const html = '<title>文章标题</title><aside><p>这是网页导航公告，与公众号文章内容没有关系。</p></aside><div id="output"><p>' + body + '</p></div>';
  assert.equal(htmlMetadata(html).fallbackSummary, body);
  assert.equal(htmlMetadata('<h1>网页横幅</h1><div id="output"><h1>正文标题</h1><p>正文</p></div>').title, '正文标题');
});
