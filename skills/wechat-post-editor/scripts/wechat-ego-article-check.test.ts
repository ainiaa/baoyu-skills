import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseHTML } from 'linkedom';
import { assertSameApprovedArticle, runEgoArticleCheck } from './wechat-ego-article-check.ts';

const final = {
  draftId: '123', account: '测试号', title: '确认稿', originality: '文字原创', creationSource: '个人观点，仅供参考',
  html: '<p>最终正文</p><table><tr><td>100</td></tr></table><img src="https://mmbiz.qpic.cn/image/0?wx_fmt=png"><p><a href="https://example.test/ref">https://example.test/ref</a></p>',
};
const config = { spaceId: 7, pageLabel: 'p1', accountSelector: '#account', originalTitle: '原稿' };

function groupedBrowser({ wrongDraft = false, wrongEntry = false } = {}) {
  const actions: string[] = [];
  const article = { ...final, articleIndex: 1, title: '第二篇' };
  const groupConfig = { ...config, originalTitle: article.title, originalCardTitle: '第一篇', savedCardTitle: '第一篇', articleIndexSelector: '.active-item', articleEntrySelector: '#second-item' };
  let active = 0;
  let width = 0;
  const { document } = parseHTML(`<html><body><div class="title-editor__input"><div class="ProseMirror" contenteditable="true">第一篇</div></div>
    <div id="group"><div id="first-item" class="active-item" data-msgindex="0"><span>第一篇</span></div>
      <div id="second-item" data-msgindex="${wrongEntry ? '2' : '1'}"><span>第二篇</span></div></div>
    <div class="rich_media_content"><div class="ProseMirror"><p>编辑器</p></div></div></body></html>`);
  for (const node of document.querySelectorAll('*')) node.getBoundingClientRect = () => ({ width: 200, height: 20 }) as DOMRect;
  const evaluate = (code: string) => vm.runInNewContext(code, { document, getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) });
  const setCurrent = (index: number) => {
    active = index;
    document.querySelector('#first-item')!.classList.toggle('active-item', index === 0);
    document.querySelector('#second-item')!.classList.toggle('active-item', index === 1);
    document.querySelector('.title-editor__input .ProseMirror')!.textContent = index === 0 ? '第一篇' : '第二篇';
  };
  const editor = {
    label: 'p3', async waitForSelector() {}, async waitForFunction(code: string) { assert.equal(evaluate(code)(), true); },
    async evaluate(code: string) {
      if (code.includes('核对待切换的组内条目')) return evaluate(code);
      const snapshot = active === 1 ? article : { ...final, articleIndex: 0, title: '第一篇' };
      return wrongDraft ? { ...snapshot, draftId: '456' } : snapshot;
    },
    async click(selector: string) {
      assert.equal(selector, '#second-item');
      actions.push('select-second-article');
      setCurrent(1);
    },
  };
  const dashboard = {
    label: 'p2', async goto() {}, async waitForSelector() {}, async hover() {}, async evaluate() { return ['第一篇 第二篇']; },
    async click(selector: string) {
      if (selector.includes('草稿箱')) return;
      if (selector.includes('编辑')) { setCurrent(0); return { popups: [{ label: 'p3' }] }; }
      assert.match(selector, /第二篇/);
      assert.match(selector, /not\(/);
      actions.push('preview-second-article');
      return { popups: [{ label: 'p4' }] };
    },
  };
  const preview = {
    label: 'p4', async url() { return 'https://mp.weixin.qq.com/s/second'; }, async waitForSelector() {},
    async cdp(_method: string, params: { width?: number }) { width = params.width ?? 0; },
    async evaluate(source: string) {
      if (source.includes('previewStyleDifferences')) return [];
      return source.includes('naturalWidth') ? { width, images: [], overflow: [] } : article;
    },
  };
  const pages = { p1: editor, p3: editor, p4: preview };
  const task = { page: (label: string) => pages[label as keyof typeof pages], newPage: async () => dashboard } as unknown as Parameters<typeof runEgoArticleCheck>[0];
  return { task, article, groupConfig, actions };
}

function browser({ editor = final, rendered = final, initialReadback = editor, overflowAt = 0, unloaded = false, changeWidth = true, reordered = false, cardIds = ['123'], previewUrl = 'https://mp.weixin.qq.com/s/example' } = {}) {
  const actions: string[] = [];
  let width = 0;
  let popup: string | undefined;
  const open = (label: string) => ({ popups: [{ label }] });
  const editorPage = { label: 'p1', async evaluate() { actions.push('read-editor'); return editor; } };
  let reopenedReads = 0;
  const reopened = { ...editorPage, label: 'p3', async url() { return 'https://mp.weixin.qq.com/cgi-bin/appmsg?action=edit&appmsgid=123'; }, async waitForSelector() {}, async close() {}, async evaluate() {
    actions.push('read-editor');
    return reopenedReads++ === 0 ? initialReadback : editor;
  } };
  const other = { ...reopened, label: 'p5', async url() { return 'https://mp.weixin.qq.com/cgi-bin/appmsg?action=edit&appmsgid=456'; }, async close() { actions.push('close-other'); } };
  const dashboard = {
    label: 'p2', async goto() { actions.push('dashboard'); }, async waitForSelector() {}, async hover() {},
    async evaluate() {
      const entries = cardIds.map(id => '目标文章, 更新于 ' + id);
      return reordered && reopenedReads ? entries.reverse() : entries;
    },
    async click(selector: string) {
      if (selector.includes('草稿箱')) { actions.push('draft-box'); return; }
      const ordinal = Number(/\)\[(\d+)\]\/\//.exec(selector)?.[1] ?? '1');
      if (selector.includes('编辑')) { actions.push('open-edit-card'); popup = cardIds[ordinal - 1] === '123' ? 'p3' : 'p5'; }
      else {
        if (cardIds.length > 1) assert.equal(cardIds[ordinal - 1], '123');
        actions.push('open-preview-card'); popup = 'p4';
      }
      return open(popup);
    },
  };
  const preview = {
    label: 'p4', async url() { return previewUrl; }, async waitForSelector() {},
    async cdp(method: string, params: { width?: number }) {
      if (method === 'Emulation.clearDeviceMetricsOverride') { actions.push('restore'); return; }
      assert.equal(method, 'Emulation.setDeviceMetricsOverride');
      width = params.width!;
      actions.push(`width:${width}`);
    },
    async evaluate(code: string) {
      if (code.includes('previewStyleDifferences')) {
        const { document } = parseHTML('<html><body><div id="js_content">' + rendered.html + '</div></body></html>');
        try {
          return vm.runInNewContext(code, { document, getComputedStyle: (el: HTMLElement) => el.style });
        } catch (error) {
          throw new Error(String(error));
        }
      }
      if (code.includes('naturalWidth')) {
        return { width: changeWidth ? width : 1600, images: unloaded ? [0] : [], overflow: width === overflowAt ? ['table'] : [] };
      }
      return { title: rendered.title, html: rendered.html };
    },
    async waitForFunction() {},
  };
  const pages = { p1: editorPage, p2: dashboard, p3: reopened, p4: preview, p5: other };
  const task = { page: (label: string) => pages[label as keyof typeof pages], newPage: async () => dashboard } as unknown as Parameters<typeof runEgoArticleCheck>[0];
  return { task, actions };
}

test('the ordinary article route captures the original and checks the prepared editor against the approved issue', async () => {
  const original = browser({ editor: { ...final, title: '原稿' } });
  assert.equal((await runEgoArticleCheck(original.task, config, 'before-edit', final)).stage, 'before-edit');
  assert.deepEqual(original.actions, ['dashboard', 'draft-box', 'open-edit-card', 'read-editor']);
  const stale = browser({ editor: { ...final, html: final.html.replace('100', '90') } });
  await assert.rejects(runEgoArticleCheck(stale.task, config, 'before-save', final), /正文、表格/);
  const prepared = browser();
  assert.equal((await runEgoArticleCheck(prepared.task, config, 'before-save', final)).stage, 'before-save');
  assert.deepEqual(prepared.actions, ['read-editor']);
});

test('the ordinary article route checks a fresh draft-box editor and the actual WeChat card preview at three widths', async () => {
  const originalLink = '<a href="https://example.test/ref">https://example.test/ref</a>';
  const editor = { ...final, html: final.html.replace(originalLink, originalLink.replace('<a ', '<a style="color:#123947" ')) };
  const b = browser({ editor, rendered: { ...final, html: final.html.replace('?wx_fmt=png', '?wx_fmt=webp').replace(originalLink, 'https://example.test/ref') } });
  const result = await runEgoArticleCheck(b.task, config, 'after-save', editor);
  assert.equal(result.stage, 'after-save');
  assert.deepEqual(b.actions, ['dashboard', 'draft-box', 'open-edit-card', 'read-editor', 'open-preview-card', 'width:320', 'width:390', 'width:1024', 'restore']);
});

test('an incidental inline wrapper does not shift the style comparison onto another paragraph', async () => {
  const expected = { ...final, html: '<p>开头</p><p>正文 <span style="font-weight:700">重点</span></p>' };
  const wrapped = { ...expected, html: expected.html.replace('开头', '<span hidden>隐藏备注</span><span>开头</span>') };
  const changed = { ...wrapped, html: wrapped.html.replace('font-weight:700', 'font-weight:400') };
  await runEgoArticleCheck(browser({ editor: expected, rendered: wrapped }).task, config, 'after-save', expected);
  await assert.rejects(runEgoArticleCheck(browser({ editor: expected, rendered: changed }).task, config, 'after-save', expected), /font-weight/);
});

test('the saved preview rejects changes to approved typography, table colors and reference display', async () => {
  const html = '<h2 style="text-align:left;color:rgb(18, 57, 71);border-left-width:4px;border-left-style:solid;border-left-color:#0d9488">小标题</h2>'
    + '<p style="font-size:16px">正文</p><table><tr><th style="background-color:rgb(238, 244, 243)">表头</th></tr></table>'
    + '<p>引用 <i style="display:block">https://example.test/ref</i></p>';
  const article = { ...final, html };
  const matching = browser({ editor: article, rendered: article });
  assert.equal((await runEgoArticleCheck(matching.task, config, 'after-save', article)).stage, 'after-save');
  for (const [from, to, property] of [
    ['text-align:left', 'text-align:center', 'text-align'],
    ['border-left-width:4px', 'border-left-width:0px', 'border-left-width'],
    ['border-left-style:solid', 'border-left-style:dotted', 'border-left-style'],
    ['border-left-color:#0d9488', 'border-left-color:#0f4c81', 'border-left-color'],
    ['font-size:16px', 'font-size:14px', 'font-size'],
    ['rgb(238, 244, 243)', 'rgb(250, 220, 225)', 'background-color'],
    ['display:block', 'display:inline', 'display'],
  ]) {
    const drift = browser({ editor: article, rendered: { ...article, html: html.replace(from!, to!) } });
    await assert.rejects(runEgoArticleCheck(drift.task, config, 'after-save', article), new RegExp('样式.*' + property));
  }
});

test('a one-line body edit still checks layout outside the edited paragraph', async t => {
  const img = 'https://mmbiz.qpic.cn/mmbiz_png/layout/0';
  const html = '<section style="font-size:16px">'
    + '<h2 style="display:table;font-size:1.25em;margin-top:2em">第一章</h2><p>新正文，只改这一句。</p>'
    + '<blockquote style="padding-left:14px">保留引用</blockquote>'
    + '<figure><img style="width:100%;border-top-left-radius:8px" src="' + img + '"><figcaption>保留图注</figcaption></figure>'
    + '<table style="border-collapse:collapse"><tr><td style="border-top-width:1px;border-top-style:solid;padding-left:6px">表格数据</td></tr></table>'
    + '<pre><code style="white-space:pre-wrap">bun run verify</code></pre>'
    + '<p>参考 <i style="overflow-wrap:anywhere">https://example.test/reference</i></p></section>';
  const editor = { ...final, html };
  const old = { ...editor, html: html.replace('新正文，只改这一句。', '原来的正文。') };
  const rendered = { ...editor, html: html.replace('1.25em', '20px').replace('2em', '40px') };
  assert.equal((await runEgoArticleCheck(browser({ editor, rendered }).task, config, 'after-save', editor, old)).stage, 'after-save');
  for (const [from, to, property] of [
    ['display:table', 'display:block', 'display'],
    ['font-size:20px', 'font-size:24px', 'font-size'],
    ['40px', '0px', 'margin-top'],
    ['padding-left:14px', 'padding-left:0px', 'padding-left'],
    ['width:100%', 'width:60%', 'width'],
    ['border-top-left-radius:8px', 'border-top-left-radius:0px', 'border-top-left-radius'],
    ['border-collapse:collapse', 'border-collapse:separate', 'border-collapse'],
    ['border-top-width:1px', 'border-top-width:0px', 'border-top-width'],
    ['white-space:pre-wrap', 'white-space:nowrap', 'white-space'],
    ['overflow-wrap:anywhere', 'overflow-wrap:normal', 'overflow-wrap'],
  ] as const) {
    await t.test(property, async () => {
      const shifted = { ...rendered, html: rendered.html.replace(from, to) };
      const { task, actions } = browser({ editor, rendered: shifted });
      await assert.rejects(runEgoArticleCheck(task, config, 'after-save', editor, old), new RegExp('样式.*' + property));
      assert.equal(actions.at(-1), 'restore');
    });
  }
});

test('the layout check rejects a hidden untouched section when the preview HTML still contains its text', async () => {
  const html = '<p>修订后的开头</p><section><h2>另一章</h2><p>这段必须可见。</p></section><p style="display:none">隐藏备注</p>';
  const editor = { ...final, html };
  const original = { ...editor, html: html.replace('修订后的开头', '旧开头') };
  const valid = browser({ editor, rendered: editor });
  assert.equal((await runEgoArticleCheck(valid.task, config, 'after-save', editor, original)).stage, 'after-save');
  for (const style of ['display:none', 'visibility:hidden', 'opacity:0', 'content-visibility:hidden']) {
    const rendered = { ...editor, html: html.replace('<section>', `<section style="${style}">`) };
    const invalid = browser({ editor, rendered });
    await assert.rejects(runEgoArticleCheck(invalid.task, config, 'after-save', editor, original), /预览样式.*not visible/);
  }
});

test('the preview follows the card verified by ID and stops if same-title cards reorder', async () => {
  const cards = ['456', '123'];
  const matched = browser({ cardIds: cards });
  assert.equal((await runEgoArticleCheck(matched.task, config, 'after-save', final)).stage, 'after-save');
  assert.ok(matched.actions.includes('close-other'));
  assert.ok(matched.actions.includes('open-preview-card'));
  const reordered = browser({ cardIds: cards, reordered: true });
  await assert.rejects(runEgoArticleCheck(reordered.task, config, 'after-save', final), /draft cards changed/i);
  assert.ok(!reordered.actions.includes('open-preview-card'));
});

test('an existing grouped draft selects the approved child on open and previews that child after saving', async () => {
  const b = groupedBrowser();
  const first = await runEgoArticleCheck(b.task, b.groupConfig, 'before-edit', b.article);
  assert.equal(first.original?.articleIndex, 1);
  const after = await runEgoArticleCheck(b.task, b.groupConfig, 'after-save', b.article);
  assert.equal(after.previewPage, 'p4');
  assert.deepEqual(b.actions, ['select-second-article', 'select-second-article', 'preview-second-article']);
});

test('a wrong grouped draft, unverified child selector or wrong prepared child stops without switching', async () => {
  for (const [options, error] of [[{ wrongDraft: true }, /草稿 ID/], [{ wrongEntry: true }, /组内条目/]] as const) {
    const b = groupedBrowser(options);
    await assert.rejects(runEgoArticleCheck(b.task, b.groupConfig, 'before-edit', b.article), error);
    assert.deepEqual(b.actions, []);
  }
  const wrong = groupedBrowser();
  await assert.rejects(runEgoArticleCheck(wrong.task, wrong.groupConfig, 'before-save', wrong.article), /组内文章|标题/);
  assert.deepEqual(wrong.actions, []);
});

test('grouped article verification preserves the other entries and permits renaming the approved child', async () => {
  const oldName = '第二篇原稿';
  const expected = { ...final, articleIndex: 1 };
  const original = { ...expected, title: oldName, group: [
    { index: 0, title: '首篇对照' }, { index: 1, title: oldName }, { index: 2, title: '第三篇' },
  ] };
  const good = [{ index: 0, title: '首篇对照' }, { index: 1, title: expected.title }, { index: 2, title: '第三篇' }];
  for (const stage of ['before-save', 'after-save'] as const) {
    const normalized = browser({ editor: { ...expected, group: good }, rendered: expected });
    assert.equal((await runEgoArticleCheck(normalized.task, config, stage, expected, original)).stage, stage);
    const changedGroups = [good.slice(0, 2), [{ index: 0, title: '首篇改了' }, ...good.slice(1)], [good[2]!, good[1]!, good[0]!]];
    for (const group of changedGroups) {
      const bad = browser({ editor: { ...expected, group }, rendered: expected });
      await assert.rejects(runEgoArticleCheck(bad.task, config, stage, expected, original), /其他组内文章/);
      assert.ok(!bad.actions.includes('open-preview-card'));
    }
  }
});

test('actual previews remove the editor-only image separator and can use a smaller rendition', async () => {
  const url = 'https://mmbiz.qpic.cn/mmbiz_png/live-sample/0?wx_fmt=png&from=appmsg';
  const editor = { ...final, html: `<p>图说明</p><img src="${url}"><img class="ProseMirror-separator" alt="">` };
  const rendered = { ...final, html: `<p>图说明</p><img data-src="${url.replace('/0?', '/640?')}">` };
  const b = browser({ editor, rendered });
  assert.equal((await runEgoArticleCheck(b.task, config, 'after-save', editor)).stage, 'after-save');
});

test('a watermarked preview image can use another CDN path only with the same WeChat file ID', async () => {
  const editor = { ...final, html: '<p>图说明</p><img src="https://mmbiz.qpic.cn/mmbiz_png/editor-image/0" data-imgfileid="252">' };
  const actual = { ...final, html: '<p>图说明</p><img data-src="https://mmbiz.qpic.cn/sz_mmbiz_png/watermarked-image/640?watermark=1#imgIndex=0" data-imgfileid="252">' };
  assert.equal((await runEgoArticleCheck(browser({ editor, rendered: actual }).task, config, 'after-save', editor)).stage, 'after-save');
  const changed = { ...actual, html: actual.html.replace('"252"', '"305"') };
  await assert.rejects(runEgoArticleCheck(browser({ editor, rendered: changed }).task, config, 'after-save', editor), /预览.*配图/);
});

test('the actual preview checks each image and link against its position in the article', async t => {
  const url = 'https://mmbiz.qpic.cn/mmbiz_png/step-screenshot/0';
  const image = `<img src="${url}">`;
  const figure = `<figure>${image}</figure>`;
  const text = '<p>第一步</p>';
  const second = '<p>第二步</p>';
  const caption = '<p>第一步配图</p>';
  const editor = { ...final, html: `${text}${figure}${caption}${second}` };
  const wrapped = { ...editor, html: `${text}\n<p><img data-src="${url.replace('/0', '/640')}"></p>\n${caption}${second}` };
  const moved = { ...editor, html: `${text}${caption}${second}${figure}` };
  const link = '<a href="https://mp.weixin.qq.com/s/article">往期文章</a>';
  const references = { ...final, html: `<p>第一条 ${link}</p><p>第二条 往期文章</p>` };
  const movedLink = { ...references, html: `<p>第一条 往期文章</p><p>第二条 ${link}</p>` };

  for (const [kind, approved, valid, invalid] of [['image', editor, wrapped, moved], ['link', references, references, movedLink]] as const) {
    await t.test(kind, async () => {
      const good = browser({ editor: approved, rendered: valid });
      assert.equal((await runEgoArticleCheck(good.task, config, 'after-save', approved)).stage, 'after-save');
      const bad = browser({ editor: approved, rendered: invalid });
      await assert.rejects(runEgoArticleCheck(bad.task, config, 'after-save', approved), /预览.*配图或引用链接/);
    });
  }
});

test('the ordinary article route refuses the wrong draft, similarly titled old preview, wrong site, and broken layout', async () => {
  const wrongDraft = browser({ editor: { ...final, draftId: '456' } });
  await assert.rejects(runEgoArticleCheck(wrongDraft.task, config, 'after-save', final), /草稿 ID/);
  assert.ok(!wrongDraft.actions.includes('open-preview-card'));
  const stalePreview = browser({ rendered: { ...final, html: final.html.replace('100', '90') } });
  await assert.rejects(runEgoArticleCheck(stalePreview.task, config, 'after-save', final), /预览.*内容/);
  const foreign = browser({ previewUrl: 'file:///tmp/preview.html' });
  await assert.rejects(runEgoArticleCheck(foreign.task, config, 'after-save', final), /微信实际预览/);
  for (const [kind, options, error] of [
    ['overflow', { overflowAt: 320 }, /320.*table/],
    ['unloaded', { unloaded: true }, /320.*配图/],
    ['viewport', { changeWidth: false }, /320.*视口/],
  ] as const) {
    const b = browser(options);
    await assert.rejects(runEgoArticleCheck(b.task, config, 'after-save', final), error, kind);
    assert.equal(b.actions.at(-1), 'restore');
  }
});

test('a preview with the same text but collapsed reference paragraphs fails', async () => {
  const expected = { ...final, html: `${final.html}<p>[2] https://example.test/other</p>` };
  const collapsed = { ...expected, html: expected.html.replace('</a></p><p>[2]', '</a> [2]') };
  const b = browser({ editor: expected, rendered: collapsed });
  await assert.rejects(runEgoArticleCheck(b.task, config, 'after-save', expected), /预览.*内容/);
});

test('preview link labels cannot hide a changed destination or a lost native link', async () => {
  const source = 'https://mp.weixin.qq.com/s?__biz=example&amp;mid=1&amp;idx=1&amp;sn=signed';
  const editor = { ...final, html: `<p>[1] <a href="${source}">往期文章</a></p>` };
  const native = { ...editor, html: editor.html.replace('&amp;sn=signed', '&amp;sn=signed&amp;from=appmsg') };
  assert.equal((await runEgoArticleCheck(browser({ editor, rendered: native }).task, config, 'after-save', editor)).stage, 'after-save');
  for (const html of [editor.html.replace('&amp;mid=1', '&amp;mid=2'), '<p>[1] 往期文章</p>']) {
    const rendered = { ...editor, html };
    await assert.rejects(runEgoArticleCheck(browser({ editor, rendered }).task, config, 'after-save', editor), /预览.*链接/);
  }
});

test('preview text preserves word boundaries and ordinary paragraph breaks', async () => {
  const editor = { ...final, html: '<p>New York</p><p>第二段文字。</p>' };
  for (const html of ['<p>NewYork</p><p>第二段文字。</p>', '<p>New York第二段文字。</p>']) {
    const rendered = { ...editor, html };
    await assert.rejects(runEgoArticleCheck(browser({ editor, rendered }).task, config, 'after-save', editor), /预览.*内容/);
  }
  const rendered = { ...editor, html: '<p>New York</p>\n<p>第二段文字。</p>' };
  assert.equal((await runEgoArticleCheck(browser({ editor, rendered }).task, config, 'after-save', editor)).stage, 'after-save');
});

test('a delayed write retries only the old snapshot from the draft box before opening the preview', async () => {
  const old = { ...final, html: final.html.replace('100', '90') };
  const b = browser({ initialReadback: old });
  assert.equal((await runEgoArticleCheck(b.task, config, 'after-save', final, old)).stage, 'after-save');
  assert.equal(b.actions.filter(action => action === 'open-edit-card').length, 2);
  assert.equal(b.actions.filter(action => action === 'open-preview-card').length, 1);
});

test('native upload URL changes are auditable and never permit a different approved article', () => {
  const approved = { ...final, html: final.html.replace('https://mmbiz.qpic.cn/image/0?wx_fmt=png', 'file:///private/image.png') };
  const modifications = [{ from: 'file:///private/image.png', to: 'https://mmbiz.qpic.cn/image/0?wx_fmt=png' }];
  assert.doesNotThrow(() => assertSameApprovedArticle(approved, final, modifications));
  assert.throws(() => assertSameApprovedArticle(approved, { ...final, html: final.html.replace('100', '999') }, modifications), /正文、表格/);
  assert.throws(() => assertSameApprovedArticle(approved, final, [{ from: 'file:///private/no-image.png', to: modifications[0]!.to }]), /未找到/);
});

test('a newly uploaded figure may record the verified file ID without accepting a different image', () => {
  const from = 'file:///private/image.png';
  const to = 'https://mmbiz.qpic.cn/mmbiz_png/approved-image/640';
  const approved = { ...final, html: `<p>图示</p><img src="${from}">` };
  const actual = { ...final, html: `<p>图示</p><img src="${to}" data-src="${to}" data-imgfileid="252">` };
  assert.doesNotThrow(() => assertSameApprovedArticle(approved, actual, [{ from, to, imageFileId: '252' }]));
  assert.throws(() => assertSameApprovedArticle(approved, actual, [{ from, to, imageFileId: '305' }]), /配图/);
  assert.throws(() => assertSameApprovedArticle(approved, actual, [{ from, to, imageFileId: '0252' }]), /图片编号/);
});

test('the capture reads the active grouped position and exact native declarations from the editor DOM', async () => {
  const { document } = parseHTML(`<html><body><span id="account">测试号</span><input id="title" value="确认稿"><div id="group"><div id="first" data-msgindex="0">首篇对照</div><div id="post" data-index="1">确认稿</div></div>
    <div id="js_original"><span class="js_type_explicit">文字原创</span></div><div id="js_claim_source_area"><span class="js_claim_source_selected">个人观点，仅供参考</span></div>
    <div class="rich_media_content"><div class="ProseMirror">${final.html}</div></div></body></html>`);
  for (const node of document.querySelectorAll('*')) node.getBoundingClientRect = () => ({ width: 200, height: 20 }) as DOMRect;
  const task = { page: () => ({ label: 'p1', async evaluate(expression: string) {
    return vm.runInNewContext(expression, { document, URL, location: { href: 'https://mp.weixin.qq.com/cgi-bin/appmsg?action=edit&appmsgid=123' }, getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) });
  } }) } as unknown as Parameters<typeof runEgoArticleCheck>[0];
  const expected = { ...final, articleIndex: 1 };
  const original = { ...expected, group: [{ index: 0, title: '首篇对照' }, { index: 1, title: '确认稿' }] };
  await runEgoArticleCheck(task, { ...config, articleIndexSelector: '#post' }, 'before-save', expected, original);
  document.querySelector('#first')!.textContent = '首篇改名';
  await assert.rejects(runEgoArticleCheck(task, { ...config, articleIndexSelector: '#post' }, 'before-save', expected, original), /其他组内文章/);
  document.querySelector('#first')!.textContent = '首篇对照';
  document.querySelector('.js_type_explicit')!.textContent = '图片原创';
  await assert.rejects(runEgoArticleCheck(task, { ...config, articleIndexSelector: '#post' }, 'before-save', expected), /原创类型/);
  document.querySelector('#js_original')!.innerHTML = '<div id="js_original_open">已声明原创</div><div class="js_unset_original_title">未声明</div>';
  for (const node of document.querySelectorAll('#js_original *')) node.getBoundingClientRect = () => ({ width: 200, height: 20 }) as DOMRect;
  await assert.rejects(runEgoArticleCheck(task, { ...config, articleIndexSelector: '#post' }, 'before-save', { ...expected, originality: '未声明' }), /原创类型/);
});

test('the CLI binds all stages to the same approved version and reads Ego stderr receipts', t => {
  if (spawnSync('bun', ['--version']).error) return t.skip('Bun is unavailable');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'wechat-article-check-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const prefs = path.join(dir, '.baoyu-skills/wechat-post-editor');
  mkdirSync(prefs, { recursive: true });
  writeFileSync(path.join(prefs, 'EXTEND.md'), 'default_original: true\ndefault_content_source: 个人观点，仅供参考\naccounts:\n  - name: 测试号\n    alias: test\n');
  const configPath = path.join(dir, 'config.json');
  const expected = path.join(dir, 'expected.json');
  const original = path.join(dir, 'original.json');
  writeFileSync(configPath, JSON.stringify(config));
  writeFileSync(expected, JSON.stringify(final));
  const mock = path.join(dir, 'runtime.mjs');
  writeFileSync(mock, `import { fstatSync, readFileSync } from 'node:fs';
if (!fstatSync(0).isFile()) throw new Error('The complete Ego bundle should be available on a finite input file');
const input = readFileSync(0, 'utf8');
const line = input.split('\\n')[0];
const prefix = 'const egoArticleCheckRequest = JSON.parse(';
if (!line.startsWith(prefix)) process.exit(2);
const { stage, expected, options } = JSON.parse(JSON.parse(line.slice(prefix.length, -2)));
let width = 0;
const pages = {
  p3: { label: 'p3', async waitForSelector() {}, async evaluate() { return stage === 'before-edit' ? { ...expected, title: options.originalTitle } : expected; } },
  p4: { label: 'p4', async waitForSelector() {}, async evaluate() { return expected; } },
  p5: { label: 'p5', async url() { return 'https://mp.weixin.qq.com/s/test'; }, async waitForSelector() {},
    async cdp(_method, params) { width = params.width; },
    async evaluate(code) {
      if (code.includes('previewStyleDifferences')) return [];
      return code.includes('naturalWidth') ? { width, images: [], overflow: [] } : expected;
    } },
};
globalThis.taskSpace = async () => ({ page: label => pages[label], async newPage() {
  return { label: 'p2', async goto() {}, async waitForSelector() {}, async hover() {}, async evaluate() { return ['目标文章']; }, async click(selector) {
    if (selector.includes('草稿箱')) return;
    return { popups: [{ label: selector.includes('编辑') ? stage === 'before-edit' ? 'p3' : 'p4' : 'p5' }] };
  } };
} });
console.log = (...fields) => console.error(...fields);
await import('data:text/javascript;base64,' + Buffer.from(input).toString('base64'));
`);
  writeFileSync(path.join(dir, 'ego-browser'), '#!/bin/sh\n[ "$1" = nodejs ] || exit 3\nexec "$WECHAT_CHECK_NODE" "$WECHAT_CHECK_MOCK"\n', { mode: 0o700 });
  const cli = fileURLToPath(new URL('./wechat-ego-article-check.ts', import.meta.url));
  const run = (stage: string) => spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), cli, stage, configPath, expected, ...(stage === 'after-create' ? [] : [original])], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: dir + path.delimiter + process.env.PATH, WECHAT_CHECK_NODE: process.execPath, WECHAT_CHECK_MOCK: mock },
  });
  writeFileSync(configPath, JSON.stringify({ ...config, originalTitle: undefined }));
  const created = run('after-create');
  assert.equal(created.status, 0, created.stderr);
  assert.deepEqual(JSON.parse(created.stdout), { stage: 'after-create', pageLabel: 'p4', previewPage: 'p5', widths: [320, 390, 1024] });
  assert.throws(() => statSync(original), { code: 'ENOENT' });
  writeFileSync(configPath, JSON.stringify(config));
  const start = run('before-edit');
  assert.equal(start.status, 0, start.stderr);
  assert.deepEqual(JSON.parse(start.stdout), { stage: 'before-edit', pageLabel: 'p3' });
  assert.equal(statSync(original).mode & 0o777, 0o600);
  assert.match(run('before-save').stderr, /原稿快照中的编辑页/);
  writeFileSync(configPath, JSON.stringify({ ...config, pageLabel: 'p3' }));
  writeFileSync(expected, JSON.stringify({ ...final, creationSource: '内容由AI生成' }));
  assert.match(run('before-save').stderr, /创作来源与该账号/);
  writeFileSync(expected, JSON.stringify({ ...final, html: final.html.replace('100', '99') }));
  assert.match(run('before-save').stderr, /正文、表格/);
  writeFileSync(expected, JSON.stringify(final));
  const beforeSave = run('before-save');
  assert.equal(beforeSave.status, 0, beforeSave.stderr);
  assert.equal(statSync(`${original}.prepared`).mode & 0o777, 0o600);
  writeFileSync(expected, JSON.stringify({ html: final.html, ...final }));
  const again = run('before-save');
  assert.equal(again.status, 0, again.stderr);
  const done = run('after-save');
  assert.equal(done.status, 0, done.stderr);
  assert.deepEqual(JSON.parse(done.stdout), { stage: 'after-save', pageLabel: 'p4', previewPage: 'p5', widths: [320, 390, 1024] });
  const from = 'https://mmbiz.qpic.cn/image/0?wx_fmt=png';
  const to = 'https://mmbiz.qpic.cn/new-image/0?wx_fmt=png';
  writeFileSync(configPath, JSON.stringify({ ...config, pageLabel: 'p3', nativeUrls: [{ from, to }] }));
  writeFileSync(expected, JSON.stringify({ ...final, html: final.html.replace(from, to) }));
  assert.match(run('before-save').stderr, /已核对另一份成稿/);
  writeFileSync(configPath, JSON.stringify({ ...config, pageLabel: 'p3' }));
  writeFileSync(expected, JSON.stringify(final));
  const legacyDigest = createHash('sha256').update(JSON.stringify(final)).digest('hex');
  writeFileSync(`${original}.prepared`, JSON.stringify({ digest: legacyDigest }));
  const legacy = run('after-save');
  assert.equal(legacy.status, 0, legacy.stderr);
});
