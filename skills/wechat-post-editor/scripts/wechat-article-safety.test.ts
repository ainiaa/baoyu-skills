import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';
import { prepareArticleImages } from './wechat-html-images.ts';
import { assertArticleHasContent, assertArticleFiles, assertSavedArticle, openArticleHome, readArticle, verifySavedArticle, saveIfRequested, insertArticleHtml, verifyArticleText } from './wechat-article-safety.ts';

function fakeEditor(truncate = false) {
  const { document, window } = parseHTML('<html><body><input id="title"><div class="rich_media_content"><div class="ProseMirror"></div></div></body></html>');
  const editor = document.querySelector('.ProseMirror')!;
  const selection = { removeAllRanges() {}, addRange() {} };
  (window as any).getSelection = () => selection;
  (document as any).createRange = () => ({ selectNodeContents() {}, deleteContents() {}, collapse() {} });
  (document as any).execCommand = (_command: string, _ui: boolean, html: string) => { editor.innerHTML = truncate ? '<p>first</p>' : html; return true; };
  const cdp = { async send(_method: string, params: { expression: string }) {
    try { return { result: { value: vm.runInNewContext(params.expression, { document, window, URL, Event: window.Event, getComputedStyle: (el: any) => el.style, InputEvent: window.Event }) } }; }
    catch (error) { return { exceptionDetails: { text: String(error) } }; }
  } };
  return { editor, session: { cdp, sessionId: 'fixture', targetId: 'fixture' } as any };
}

test('simulated editor rejects partial HTML insertion before draft saving', async () => {
  const source = '<div id="output"><p>first</p><p>second</p></div>';
  const good = fakeEditor();
  const expected = await insertArticleHtml(good.session, source, []);
  await verifyArticleText(good.session, expected.inserted);
  const broken = fakeEditor(true);
  const partial = await insertArticleHtml(broken.session, source, []);
  await assert.rejects(verifyArticleText(broken.session, partial.inserted), /content.*mismatch/i);
});

test('simulated editor compares image placeholders before and body text after replacement', async () => {
  const e = fakeEditor();
  const expected = await insertArticleHtml(e.session, '<div id="output"><p>中文 &amp; text</p><img src="PH1"><p>end</p></div>', [{ placeholder: 'PH1', localPath: '/tmp/a.png' }]);
  await verifyArticleText(e.session, expected.inserted, expected.insertedDetails);
  e.editor.innerHTML = '<p>中文 &amp; text</p><img src="uploaded"><p>end</p>';
  await verifyArticleText(e.session, expected.final, expected.finalDetails);
  e.editor.innerHTML = '<p>中文 &amp; text</p><img src="uploaded">';
  await assert.rejects(verifyArticleText(e.session, expected.final, expected.finalDetails), /content.*mismatch/i);
  e.editor.innerHTML = '<p>中文 &amp; text</p><p>end</p>';
  await assert.rejects(verifyArticleText(e.session, expected.final, expected.finalDetails), /image.*mismatch/i);
});

test('Markdown image placeholders are text before upload and images after upload', async () => {
  const e = fakeEditor();
  const expected = await insertArticleHtml(e.session, '<div id="output"><p>intro</p><p>WECHATIMGPH_10</p><p>middle</p><p>WECHATIMGPH_1</p></div>', [
    { placeholder: 'WECHATIMGPH_1', localPath: '/tmp/1.png' },
    { placeholder: 'WECHATIMGPH_10', localPath: '/tmp/10.png' },
  ]);
  await verifyArticleText(e.session, expected.inserted, expected.insertedDetails);
  e.editor.innerHTML = '<p>intro</p><p><img src="10"></p><p>middle</p><p><img src="1"></p>';
  await verifyArticleText(e.session, expected.final, expected.finalDetails);
  e.editor.innerHTML = '<p>intro</p><p><img src="10"></p><p>middle</p>';
  await assert.rejects(verifyArticleText(e.session, expected.final, expected.finalDetails), /image.*mismatch/i);
});

test('code indentation is preserved even when normalized prose would match', async () => {
  const e = fakeEditor();
  const expected = await insertArticleHtml(e.session, '<div id="output"><pre>if x:\n  run()</pre></div>', []);
  await verifyArticleText(e.session, expected.final, expected.finalDetails);
  e.editor.innerHTML = '<pre>if x:\nrun()</pre>';
  await assert.rejects(verifyArticleText(e.session, expected.final, expected.finalDetails), /code.*mismatch/i);
});

test('simulated editor detects missing words in plain text and handles normalized whitespace', async () => {
  const e = fakeEditor();
  e.editor.innerHTML = '<p>hello\u00a0world</p><p>second</p>';
  await verifyArticleText(e.session, 'hello worldsecond');
  await assert.rejects(verifyArticleText(e.session, 'hello worldsecond extra'), /content.*mismatch/i);
  await assert.rejects(verifyArticleText(e.session, 'helloworldsecond'), /content.*mismatch/i);
});

test('HTML insertion fails closed when source metadata is missing', async () => {
  const session = { sessionId: 'fixture', cdp: { async send() { return { result: { value: { ok: true, inserted: 'body', final: 'body' } } }; } } } as any;
  await assert.rejects(insertArticleHtml(session, '<p>body</p>', []), /insert HTML/i);
});

test('draft save only runs when submit is explicitly requested', async () => {
  let saves = 0;
  const save = async () => { saves++; return 'draft-id'; };
  assert.equal(await saveIfRequested(false, save), undefined);
  assert.equal(saves, 0);
  assert.equal(await saveIfRequested(true, save), 'draft-id');
  assert.equal(saves, 1);
  await assert.rejects(saveIfRequested(true, async () => { throw new Error('save failed'); }), /save failed/);
});

test('article input files must exist and be regular files before connecting', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-input-'));
  try {
    const html = path.join(dir, 'article.html');
    const image = path.join(dir, 'image.png');
    fs.writeFileSync(html, '<p>body</p>');
    fs.writeFileSync(image, 'image');
    assert.doesNotThrow(() => assertArticleFiles(html, [image]));
    assert.throws(() => assertArticleFiles(path.join(dir, 'missing.html'), []), /html/i);
    assert.throws(() => assertArticleFiles(html, [path.join(dir, 'missing.png')]), /image/i);
    assert.throws(() => assertArticleFiles(html, [dir]), /image/i);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('opening the article home creates a new target without navigating an existing editor', async () => {
  const calls: Array<[string, unknown]> = [];
  const cdp = { async send(method: string, params: unknown) {
    calls.push([method, params]);
    if (method === 'Target.createTarget') return { targetId: 'new' };
    if (method === 'Target.attachToTarget') return { sessionId: 'new-session' };
    return {};
  } };
  const session = await openArticleHome(cdp as never, 'https://mp.weixin.qq.com/');
  assert.equal(session.targetId, 'new');
  assert.deepEqual(calls[0], ['Target.createTarget', { url: 'https://mp.weixin.qq.com/' }]);
  assert.equal(calls.some(([method]) => method === 'Page.navigate' || method === 'Runtime.evaluate'), false);
});

test('saved verification waits for the reloaded editor and fails on persistent mismatch', async () => {
  const expected = { title: 'title', author: '', summary: '', text: 'body', images: [] as string[], links: [] };
  let attempts = 0;
  await verifySavedArticle(expected, async () => ++attempts < 2 ? { ...expected, text: '' } : expected, async () => {});
  assert.equal(attempts, 2);
  await assert.rejects(verifySavedArticle(expected, async () => ({ ...expected, images: ['one'] }), async () => {}), /saved article/i);
});

test('saved article must retain its text, images and metadata', () => {
  const before = { title: 'title', author: 'author', summary: 'summary', text: 'body', images: ['a', 'b'], links: [] };
  assert.doesNotThrow(() => assertSavedArticle(before, { ...before, images: [...before.images] }));
  for (const changed of [{ text: '' }, { images: ['a'] }, { images: ['b', 'a'] }, { images: ['a', 'c'] }, { title: 'other' }, { author: '' }, { summary: '' }]) {
    assert.throws(() => assertSavedArticle(before, { ...before, ...changed }), /saved article/i);
  }
});

test('missing or failed CDP article snapshots fail before a save can be attempted', async () => {
  for (const response of [{ result: { type: 'undefined' }, exceptionDetails: { text: 'editor missing' } }, { result: { value: undefined } }]) {
    const session = { cdp: { async send() { return response; } }, sessionId: 'session' };
    await assert.rejects(readArticle(session as never), /article|editor/i);
  }
});

test('article content can contain text or an image, but not an empty body', () => {
  assert.doesNotThrow(() => assertArticleHasContent({ text: 'body', images: [] }));
  assert.doesNotThrow(() => assertArticleHasContent({ text: '', images: ['image'] }));
  assert.throws(() => assertArticleHasContent({ text: '  ', images: [] }), /empty/i);
});

test('new article read-back preserves published article titles, URLs and order from input', async () => {
  const e = fakeEditor();
  const a = '//mp.weixin.qq.com/s/example-a';
  const b = 'https://mp.weixin.qq.com/s?__biz=B&amp;mid=2&amp;idx=1&amp;sn=S';
  const link = (url: string, title: string) => '<a href="' + url + '">' + title + '</a>';
  const source = '<p>往期文章</p>' + link(a, '甲') + link(b, '乙');
  const expected = await insertArticleHtml(e.session, source, []);
  const before = await readArticle(e.session);
  await verifySavedArticle(before, () => readArticle(e.session));
  await verifyArticleText(e.session, expected.final, expected.finalDetails);
  e.editor.querySelector('a')!.setAttribute('href', 'https:' + a);
  await verifyArticleText(e.session, expected.final, expected.finalDetails);
  await verifySavedArticle(before, () => readArticle(e.session), async () => {});
  assert.equal(expected.finalDetails.links[0]?.url, 'https:' + a);
  // Each edit keeps the same visible text, so plain-text checks alone pass.
  for (const body of [
    '甲' + link(b, '乙'),
    link(a, '甲乙') + link(b, ''),
    link(a, '甲') + link(a, '乙'),
    link(b, '甲') + link(a, '乙'),
  ]) {
    e.editor.innerHTML = '<p>往期文章</p>' + body;
    await assert.rejects(verifyArticleText(e.session, expected.final, expected.finalDetails), /link/i);
    await assert.rejects(verifySavedArticle(before, () => readArticle(e.session), async () => {}), /link/i);
  }
});

test('a relative file or local preview is not a saved article image', async () => {
  const e = fakeEditor();
  for (const src of ['./missing.png', 'file:///tmp/local.png', 'blob:pending']) {
    e.editor.innerHTML = '<img src="' + src + '">';
    await assert.rejects(readArticle(e.session), /image|editor/i);
  }
  e.editor.innerHTML = '<img src="https://mmbiz.qpic.cn/completed">';
  assert.equal((await readArticle(e.session)).images.length, 1);
});

test('browser local HTML images survive insertion and reload as uploaded images', async () => {
  const e = fakeEditor();
  const prepared = prepareArticleImages('<div id="output">图<img src="fig.png">2，另见<img src="fig.png"></div>', '/fixture/post.html');
  const expected = await insertArticleHtml(e.session, prepared.html, prepared.images);
  await verifyArticleText(e.session, expected.inserted, expected.insertedDetails);
  for (const image of prepared.images) {
    e.editor.innerHTML = e.editor.innerHTML.replace(image.placeholder, '<img src="https://mmbiz.qpic.cn/figure">');
  }
  await verifyArticleText(e.session, expected.final, expected.finalDetails);
  const before = await readArticle(e.session);
  assert.equal(before.images.length, 2);
  await verifySavedArticle(before, () => readArticle(e.session));
});

test('long-form title updates the visible field and reopens against the same field', async () => {
  const e = fakeEditor();
  const document = e.editor.ownerDocument;
  document.querySelector('#title')?.remove();
  document.body.insertAdjacentHTML('afterbegin', '<input id="title" hidden value="Mirror"><div class="title-editor__input"><div contenteditable="true" class="ProseMirror">Old</div></div>');
  assert.equal((await readArticle(e.session)).title, 'Old');
  const { articleTitleExpression } = await import('./wechat-editor-title.ts');
  const response = await e.session.cdp.send('Runtime.evaluate', { expression: articleTitleExpression('New') });
  assert.equal(response.result.value, 'New');
  assert.equal(document.querySelector('#title')!.getAttribute('value'), 'Mirror');
  const before = await readArticle(e.session);
  assert.equal(before.title, 'New');
  document.querySelector('.title-editor__input .ProseMirror')!.textContent = 'Changed';
  await assert.rejects(verifySavedArticle(before, () => readArticle(e.session), async () => {}), /title/);
});
