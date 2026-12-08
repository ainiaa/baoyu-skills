import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseHTML } from 'linkedom';
import { applyDeclarations, verifyDeclarations, verifySavedDeclarations, resolveDeclarations, assertApiDeclarationsSupported } from './wechat-declarations.ts';
import type { ChromeSession } from './cdp.ts';

function editor(options: {
  original?: boolean;
  source?: string;
  sourceOnClick?: string;
  sourceOnOriginal?: string;
  author?: boolean;
  eagerOriginal?: boolean;
  collection?: string;
  duplicateCollection?: boolean;
} = {}) {
  const { document, window } = parseHTML(`<html><body>
    <input id="author" value="正文作者"><input id="title" value="标题不能改变">
    <div id="js_original"><div class="js_original_apply js_edit_ori"><input type="checkbox" class="js_ori_setting_checkbox"><div class="js_unset_original_title">未声明</div></div><span class="js_type_explicit">${options.original ? '文字原创' : ''}</span></div>
    <div id="js_article_tags_area"><div class="js_article_tags_label"><span id="collection">${options.collection || '未添加'}</span><i>icon</i></div></div>
    <div id="js_claim_source_area"><div class="js_claim_source_desc"><span class="js_claim_source_selected"></span><span class="lbl_content_desc_default">未添加</span></div></div>
    <div class="weui-desktop-dialog" hidden><div id="js_original_edit_box">
      <label><input type="radio" class="js_original_type_radio" value="0">文字原创</label>
      <label><input type="radio" value="-1">无需声明</label>
      ${options.author ? '<span class="js_customerauthor_container"><input class="js_author" value=""></span>' : '<div><label class="frm_label">作者</label><span>Jeff.Liu</span></div>'}
      <input id="whitelist" value="keep-whitelist"><input id="quick-reprint" type="checkbox">
      <label><input id="js_copyright_agree" type="checkbox">我已阅读并同意《微信公众平台原创声明及相关功能使用协议》</label>
      <button class="weui-desktop-btn_primary">确定</button><button class="cancel-original">取消</button>
    </div></div>
    <div class="weui-desktop-dialog" id="album-dialog" hidden><h3>合集</h3>
      <p>每篇文章最多添加1个合集</p><input placeholder="请选择合集" readonly value="${options.collection || ''}">
      <ul hidden><li class="select-opt-li">AI相关</li><li class="select-opt-li">其他合集</li>${options.duplicateCollection ? '<li class="select-opt-li">AI相关</li>' : ''}</ul>
      <a class="clear-album">清空</a><a>创建新合集</a><button>确认</button>
    </div>
    <div id="source-dialog" class="claim-source-dialog" hidden>
      <label><input type="radio" value="1"><span class="weui-desktop-form__check-content">内容由AI生成</span></label>
      <label><input type="radio" value="4"><span class="weui-desktop-form__check-content">个人观点，仅供参考</span></label>
      <label><input type="radio" value="0"><span class="weui-desktop-form__check-content">无需声明</span></label>
      <button class="weui-desktop-btn_primary">确认</button>
    </div>
  </body></html>`);
  const original = document.querySelector('.js_ori_setting_checkbox') as unknown as HTMLInputElement;
  Object.defineProperty(document, 'readyState', { value: 'complete', configurable: true });
  original.checked = options.original ?? false;
  const agreement = document.querySelector('#js_copyright_agree') as unknown as HTMLInputElement;
  (document.querySelector('#quick-reprint') as unknown as HTMLInputElement).checked = true;
  const source = document.querySelector('.js_claim_source_selected')!;
  source.textContent = options.source ?? '';
  let clicks = 0;
  let sourceClicks = 0;
  let confirmations = 0;
  document.addEventListener('click', () => clicks++);
  document.querySelector('.js_edit_ori')!.addEventListener('click', () => {
    if (options.eagerOriginal) original.checked = true;
    document.querySelector('#js_original_edit_box')!.parentElement!.removeAttribute('hidden');
  });
  document.querySelector('.js_claim_source_desc')!.addEventListener('click', () => {
    sourceClicks++;
    if (options.sourceOnClick !== undefined) {
      source.textContent = options.sourceOnClick;
      return;
    }
    document.querySelector('#source-dialog')!.removeAttribute('hidden');
  });
  for (const label of document.querySelectorAll('label')) label.addEventListener('click', () => {
    const selected = label.querySelector('input') as unknown as HTMLInputElement;
    if (selected?.type === 'radio') for (const input of label.parentElement!.querySelectorAll('input[type=radio]')) (input as unknown as HTMLInputElement).checked = input === selected;
    if (selected?.type === 'checkbox') selected.checked = !selected.checked;
  });
  document.querySelector('#js_original_edit_box button')!.addEventListener('click', () => {
    confirmations++;
    const radios = [...document.querySelectorAll('#js_original_edit_box input[type=radio]')] as unknown as HTMLInputElement[];
    if (radios.find(r => r.checked)?.value !== '-1' && !agreement.checked) throw new Error('Original agreement must be checked');
    original.checked = radios.find(r => r.checked)?.value !== '-1';
    const summary = document.querySelector('#js_original > .js_type_explicit');
    if (summary) summary.textContent = original.checked ? '文字原创' : '';
    if (options.sourceOnOriginal !== undefined) source.textContent = options.sourceOnOriginal;
    document.querySelector('#js_original_edit_box')!.parentElement!.setAttribute('hidden', '');
  });
  document.querySelector('.cancel-original')!.addEventListener('click', () => document.querySelector('#js_original_edit_box')!.parentElement!.setAttribute('hidden', ''));
  document.querySelector('#source-dialog button')!.addEventListener('click', () => {
    const label = [...document.querySelectorAll('#source-dialog label')].find(l => (l.querySelector('input') as unknown as HTMLInputElement).checked)!;
    source.textContent = label.querySelector('span')!.textContent;
    document.querySelector('#source-dialog')!.setAttribute('hidden', '');
  });
  const album = document.querySelector('#album-dialog')!;
  const albumInput = album.querySelector('input') as unknown as HTMLInputElement;
  document.querySelector('.js_article_tags_label')!.addEventListener('click', () => album.removeAttribute('hidden'));
  albumInput.addEventListener('click', () => album.querySelector('ul')!.removeAttribute('hidden'));
  for (const option of album.querySelectorAll('li')) option.addEventListener('click', () => { albumInput.value = option.textContent!; album.querySelector('ul')!.setAttribute('hidden', ''); });
  album.querySelector('.clear-album')!.addEventListener('click', () => { albumInput.value = ''; });
  album.querySelector('button')!.addEventListener('click', () => { document.querySelector('#collection')!.textContent = albumInput.value || '未添加'; album.setAttribute('hidden', ''); });
  for (const el of document.querySelectorAll('*')) (el as unknown as HTMLElement).getBoundingClientRect = () => {
    const visible = !el.closest('[hidden]');
    return { width: visible ? 100 : 0, height: visible ? 20 : 0 } as DOMRect;
  };
  let evaluations = 0;
  const cdp = {
    async send(_method: string, params: { expression: string }) {
      evaluations++;
      try {
        return { result: { value: vm.runInNewContext(params.expression, { document, Event: window.Event, getComputedStyle: (node: { nodeType: number }) => {
          if (node.nodeType !== 1) throw new TypeError('getComputedStyle requires an Element');
          return { display: 'block', visibility: 'visible' };
        } }) } };
      } catch (error) { return { exceptionDetails: { text: String(error) } }; }
    },
  };
  return { document, session: { cdp, sessionId: 'fixture', targetId: 'fixture' } as unknown as ChromeSession, clicks: () => clicks, sourceClicks: () => sourceClicks, evaluations: () => evaluations, confirmations: () => confirmations };
}

const noWait = async () => {};

test('saved original state uses the visible declared branch, not the first hidden checkbox', async () => {
  const e = editor();
  e.document.querySelector('#js_original')!.innerHTML = `
    <div hidden><input type="checkbox" class="js_ori_setting_checkbox"><div class="js_unset_original_title">未声明</div></div>
    <div id="js_original_open"><input type="checkbox" class="js_ori_setting_checkbox"><span class="js_type_explicit">文字原创</span><span class="js_author_explicit">· 作者: Jeff.Liu</span></div>`;
  for (const el of e.document.querySelectorAll('#js_original *')) (el as unknown as HTMLElement).getBoundingClientRect = () => ({ width: 100, height: 20 }) as DOMRect;
  await verifyDeclarations(e.session, { original: true, author: 'Jeff.Liu' }, noWait);
  await applyDeclarations(e.session, { original: true, author: 'Jeff.Liu' }, noWait);
  assert.equal(e.clicks(), 0);
  await assert.rejects(verifyDeclarations(e.session, { original: true, author: 'Other' }, noWait), /author/i);
  await assert.rejects(verifyDeclarations(e.session, { original: false }, noWait), /verification/i);
  e.document.querySelector('#js_original_open')!.setAttribute('hidden', '');
  await assert.rejects(verifyDeclarations(e.session, { original: false }, noWait), /verification/i);
  e.document.querySelector('.js_unset_original_title')!.parentElement!.removeAttribute('hidden');
  await verifyDeclarations(e.session, { original: false }, noWait);
});

test('a visible image originality declaration cannot satisfy the text and personal-opinion defaults', async () => {
  const e = editor({ original: true, source: '内容由AI生成' });
  const shown = e.document.createElement('div');
  shown.id = 'js_original_open';
  shown.innerHTML = '<span class="js_type_explicit">图片原创</span>';
  e.document.querySelector('#js_original')!.append(shown);
  for (const node of [shown, ...shown.querySelectorAll('*')]) node.getBoundingClientRect = () => ({ width: 100, height: 20 }) as DOMRect;
  const defaults = resolveDeclarations({}, {}, { default_original: true, default_content_source: '个人观点，仅供参考' });
  await assert.rejects(verifyDeclarations(e.session, { original: true }, noWait), /original.*text|text.*original/i);
  const type = shown.querySelector('.js_type_explicit')!;
  e.document.querySelector('#js_original_edit_box button')!.addEventListener('click', () => {
    const textOption = e.document.querySelector('#js_original_edit_box input[value="0"]') as unknown as HTMLInputElement;
    if (textOption.checked) type.textContent = '文字原创';
  });
  await applyDeclarations(e.session, defaults, noWait);
  assert.equal(type.textContent, '文字原创');
  assert.equal(e.document.querySelector('.js_claim_source_selected')!.textContent, '个人观点，仅供参考');
  assert.equal(e.confirmations(), 1);
});

test('an unspecified visible originality type is checked in the dialog without saving', async () => {
  const e = editor({ original: true });
  const shown = e.document.createElement('div');
  shown.id = 'js_original_open';
  shown.textContent = '已声明原创';
  e.document.querySelector('#js_original')!.append(shown);
  shown.getBoundingClientRect = () => ({ width: 100, height: 20 }) as DOMRect;
  await assert.rejects(verifyDeclarations(e.session, { original: true }, noWait), /original.*text|text.*original/i);
  (e.document.querySelector('#js_original_edit_box input[value="0"]') as unknown as HTMLInputElement).checked = true;
  await verifyDeclarations(e.session, { original: true }, noWait);
  assert.equal(e.confirmations(), 0);
  assert.ok(e.document.querySelector('#js_original_edit_box')!.parentElement!.hasAttribute('hidden'));
});

test('a legacy checked originality switch still requires evidence of the exact type', async () => {
  const e = editor({ original: true });
  e.document.querySelector('#js_original .js_type_explicit')?.remove();
  await assert.rejects(verifyDeclarations(e.session, { original: true }, noWait), /original.*text|text.*original/i);
  assert.equal(e.confirmations(), 0);
});

test('creation-source dialog accepts the current claim-source-con editor markup', async () => {
  const e = editor();
  const dialog = e.document.querySelector('.claim-source-dialog')!;
  dialog.className = 'weui-desktop-dialog';
  const body = e.document.createElement('div');
  body.className = 'claim-source-con';
  while (dialog.firstChild) body.appendChild(dialog.firstChild);
  dialog.appendChild(body);
  await applyDeclarations(e.session, { contentSource: '内容由AI生成' }, noWait);
  await verifyDeclarations(e.session, { contentSource: '内容由AI生成' }, noWait);
});

test('declarations resolve CLI over frontmatter over account defaults, preserving false', () => {
  assert.deepEqual(resolveDeclarations({}, {}, { default_original: true, default_content_source: '内容由AI生成' }), { original: true, contentSource: '内容由AI生成' });
  assert.deepEqual(resolveDeclarations({ original: false }, { original: 'true', content_source: '个人观点，仅供参考' }, { default_original: true }), { original: false, contentSource: '个人观点仅供参考' });
  assert.deepEqual(resolveDeclarations({}, { original: '0' }), { original: false, contentSource: undefined });
  assert.deepEqual(resolveDeclarations({ contentSource: 'none' }), { original: undefined, contentSource: '无需声明' });
  assert.throws(() => resolveDeclarations({}, { original: 'maybe' }), /original/i);
  assert.throws(() => resolveDeclarations({ contentSource: '随便选一个' }), /content.source/i);
});

test('unconfigured declarations perform no browser operations', async () => {
  const e = editor({ original: true, source: '个人观点，仅供参考' });
  await applyDeclarations(e.session, {}, noWait);
  await verifyDeclarations(e.session, {}, noWait);
  assert.equal(e.evaluations(), 0);
});

test('original and AI source are applied once without touching unrelated fields', async () => {
  const e = editor();
  const requested = { original: true, contentSource: '内容由AI生成' };
  await applyDeclarations(e.session, requested, noWait);
  const count = e.clicks();
  await applyDeclarations(e.session, requested, noWait);
  assert.equal(e.clicks(), count);
  await verifyDeclarations(e.session, requested, noWait);
  assert.equal((e.document.querySelector('#author') as unknown as HTMLInputElement).value, '正文作者');
  assert.equal((e.document.querySelector('#title') as unknown as HTMLInputElement).value, '标题不能改变');
  assert.equal(e.document.querySelector('#collection')!.textContent, '未添加');
});

test('explicit non-original and no declaration override existing selections', async () => {
  const e = editor({ original: true, source: '内容由AI生成' });
  await applyDeclarations(e.session, { original: false, contentSource: '无需声明' }, noWait);
  await verifyDeclarations(e.session, { original: false, contentSource: '无需声明' }, noWait);
});

test('inline source selection without a dialog still applies the requested collection', async () => {
  const e = editor({ sourceOnClick: '内容由AI生成' });
  const options = { contentSource: '内容由AI生成', collection: 'AI相关' };
  await applyDeclarations(e.session, options, noWait);
  assert.equal(e.sourceClicks(), 1);
  await verifyDeclarations(e.session, options, noWait);
});

test('source is read again after original is confirmed', async () => {
  const e = editor({ sourceOnOriginal: '内容由AI生成' });
  const options = { original: true, contentSource: '内容由AI生成' };
  await applyDeclarations(e.session, options, noWait);
  assert.equal(e.sourceClicks(), 0);
  await verifyDeclarations(e.session, options, noWait);
});

test('an already open source dialog is used without clicking the source control again', async () => {
  const e = editor();
  e.document.querySelector('.claim-source-dialog')!.removeAttribute('hidden');
  const options = { contentSource: '内容由AI生成' };
  await applyDeclarations(e.session, options, noWait);
  assert.equal(e.sourceClicks(), 0);
  await verifyDeclarations(e.session, options, noWait);
});

test('an unexpected inline value still fails when the source dialog does not open', async () => {
  const e = editor({ sourceOnClick: '个人观点，仅供参考' });
  await assert.rejects(applyDeclarations(e.session, { contentSource: '内容由AI生成' }, noWait), /sourceDialogOpen/);
});

test('editable original author is scoped to the dialog and needs an explicit author', async () => {
  const e = editor({ author: true });
  await assert.rejects(applyDeclarations(e.session, { original: true }, noWait), /author/i);
  const filled = editor({ author: true });
  await applyDeclarations(filled.session, { original: true, author: 'Jeff.Liu' }, noWait);
  assert.equal((filled.document.querySelector('#js_original_edit_box input.js_author') as unknown as HTMLInputElement).value, 'Jeff.Liu');
});

test('missing controls and unavailable source choices fail instead of claiming success', async () => {
  const e = editor();
  e.document.querySelector('#js_original')!.remove();
  await assert.rejects(applyDeclarations(e.session, { original: true }, noWait), /original/i);
  const missing = editor();
  await assert.rejects(applyDeclarations(missing.session, { contentSource: '健康医疗分享仅供参考' }, noWait), /source/i);
});

test('saved draft verification detects a lost original or source selection', async () => {
  const reloaded = editor({ original: false, source: '个人观点，仅供参考' });
  await assert.rejects(verifyDeclarations(reloaded.session, { original: true, contentSource: '内容由AI生成' }, noWait), /verification/i);
  assert.equal(reloaded.clicks(), 0);
});

test('API rejects unsupported declarations before uploading but permits an undeclared new draft', () => {
  assert.throws(() => assertApiDeclarationsSupported({ original: true }), /browser/i);
  assert.throws(() => assertApiDeclarationsSupported({ contentSource: '内容由AI生成' }), /browser/i);
  assert.doesNotThrow(() => assertApiDeclarationsSupported({ original: false, contentSource: '无需声明' }));
});

test('collection resolves CLI over frontmatter over defaults and supports explicitly clearing', () => {
  assert.equal(resolveDeclarations({}, {}, { default_collection: 'AI相关' }).collection, 'AI相关');
  assert.equal(resolveDeclarations({}, { collection: '其他合集' }, { default_collection: 'AI相关' }).collection, '其他合集');
  assert.equal(resolveDeclarations({ collection: null }, {}, { default_collection: 'AI相关' }).collection, null);
  assert.throws(() => resolveDeclarations({}, { collection: 42 }), /collection/i);
  assert.throws(() => assertApiDeclarationsSupported({ collection: 'AI相关' }), /browser/i);
});

test('screenshot settings select AI collection and preserve whitelist and reprint settings', async () => {
  const e = editor({ author: true });
  (e.document.querySelector('#js_original_edit_box input.js_author') as unknown as HTMLInputElement).value = '旧作者';
  const requested = { original: true, author: 'Jeff.Liu', contentSource: '内容由AI生成', collection: 'AI相关' };
  await applyDeclarations(e.session, requested, noWait);
  assert.equal((e.document.querySelector('#js_original_edit_box input.js_author') as unknown as HTMLInputElement).value, 'Jeff.Liu');
  assert.equal((e.document.querySelector('#js_copyright_agree') as unknown as HTMLInputElement).checked, true);
  assert.equal((e.document.querySelector('#whitelist') as unknown as HTMLInputElement).value, 'keep-whitelist');
  assert.equal((e.document.querySelector('#quick-reprint') as unknown as HTMLInputElement).checked, true);
  assert.equal(e.document.querySelector('#collection')!.textContent, 'AI相关');
  const confirmations = e.confirmations();
  await applyDeclarations(e.session, requested, noWait);
  assert.equal(e.confirmations(), confirmations);
  await verifyDeclarations(e.session, requested, noWait);
});

test('an already-original article still updates its explicitly requested original author', async () => {
  const e = editor({ original: true, author: true });
  const input = e.document.querySelector('#js_original_edit_box input.js_author') as unknown as HTMLInputElement;
  input.value = '旧作者';
  await applyDeclarations(e.session, { original: true, author: 'Jeff.Liu' }, noWait);
  assert.equal(input.value, 'Jeff.Liu');
  assert.equal(e.confirmations(), 1);
});

test('read-only verification catches an original author lost after saving', async () => {
  const e = editor({ original: true, author: true });
  (e.document.querySelector('#js_original_edit_box input.js_author') as unknown as HTMLInputElement).value = '旧作者';
  await assert.rejects(verifyDeclarations(e.session, { original: true, author: 'Jeff.Liu' }, noWait), /verification.*author/i);
  assert.equal(e.confirmations(), 0);
});

test('read-only original author can be verified but cannot be overwritten', async () => {
  const matching = editor({ original: true });
  await applyDeclarations(matching.session, { original: true, author: 'Jeff.Liu' }, noWait);
  assert.equal(matching.confirmations(), 0);
  const different = editor({ original: true });
  await assert.rejects(applyDeclarations(different.session, { original: true, author: 'Other' }, noWait), /read-only/i);
  assert.equal(different.confirmations(), 0);
});

test('collection can be cleared without changing original or source', async () => {
  const e = editor({ original: true, source: '内容由AI生成', collection: 'AI相关' });
  await applyDeclarations(e.session, { collection: null }, noWait);
  await verifyDeclarations(e.session, { collection: null }, noWait);
  assert.equal(e.document.querySelector('#collection')!.textContent, '未添加');
  assert.equal((e.document.querySelector('.js_ori_setting_checkbox') as unknown as HTMLInputElement).checked, true);
  assert.equal(e.document.querySelector('.js_claim_source_selected')!.textContent, '内容由AI生成');
});

test('collection names must match exactly and ambiguous options fail without selecting one', async () => {
  for (const e of [editor(), editor({ duplicateCollection: true })]) {
    await assert.rejects(applyDeclarations(e.session, { collection: 'AI相关' + (e.document.querySelectorAll('li').length === 2 ? '不存在' : '') }, noWait), /collection/i);
    assert.equal(e.document.querySelector('#collection')!.textContent, '未添加');
  }
  const e = editor({ collection: '其他合集' });
  await assert.rejects(verifyDeclarations(e.session, { collection: 'AI相关' }, noWait), /verification/i);
});

test('collection selection waits for asynchronously loaded options', async () => {
  const e = editor();
  const list = e.document.querySelector('#album-dialog ul')!;
  const options = [...list.children];
  for (const option of options) option.remove();
  let waits = 0;
  await applyDeclarations(e.session, { collection: 'AI相关' }, async () => {
    waits++;
    for (const option of options) list.appendChild(option);
  });
  assert.equal(waits > 0, true);
  assert.equal(e.document.querySelector('#collection')!.textContent, 'AI相关');
});

test('Vue comment nodes in the collection row and options are ignored', async () => {
  const e = editor();
  for (const el of [e.document.querySelector('.js_article_tags_label')!, e.document.querySelector('li.select-opt-li')!]) {
    el.insertBefore(e.document.createComment('v-if'), el.firstChild);
  }
  await applyDeclarations(e.session, { collection: 'AI相关' }, noWait);
  assert.equal(e.document.querySelector('#collection')!.textContent, 'AI相关');
});

test('the original agreement can be located by its screenshot label if the legacy ID is absent', async () => {
  const e = editor();
  e.document.querySelector('#js_copyright_agree')!.removeAttribute('id');
  await applyDeclarations(e.session, { original: true }, noWait);
});

test('non-original does not accept the original agreement', async () => {
  const e = editor({ original: true });
  await applyDeclarations(e.session, { original: false }, noWait);
  assert.equal(Boolean((e.document.querySelector('#js_copyright_agree') as unknown as HTMLInputElement).checked), false);
});

test('opening an eager original switch still confirms the declaration dialog', async () => {
  const e = editor({ eagerOriginal: true });
  await applyDeclarations(e.session, { original: true }, noWait);
  assert.equal(e.document.querySelector('#js_original_edit_box')!.parentElement!.hasAttribute('hidden'), true);
});

test('no-declaration verification cannot pass when the source control is missing', async () => {
  const e = editor();
  e.document.querySelector('#js_claim_source_area')!.remove();
  await assert.rejects(verifyDeclarations(e.session, { contentSource: '无需声明' }, noWait), /verification/i);
});

test('verification does not accept a declaration while its dialog is still open', async () => {
  const e = editor({ original: true });
  e.document.querySelector('#js_original_edit_box')!.parentElement!.removeAttribute('hidden');
  await assert.rejects(verifyDeclarations(e.session, { original: true }, noWait), /verification/i);
});

test('an unready document cannot verify false/none from its empty initial controls', async () => {
  const e = editor();
  Object.defineProperty(e.document, 'readyState', { value: 'loading' });
  await assert.rejects(verifyDeclarations(e.session, { original: false, contentSource: '无需声明' }, noWait), /verification/i);
});

test('saved verification waits for a new document and rejects settings lost on reload', async () => {
  const e = editor({ original: true, source: '内容由AI生成' });
  const evaluate = e.session.cdp.send.bind(e.session.cdp);
  let reloading = false;
  let frameChecks = 0;
  e.session.cdp.send = (async (method: string, params: unknown) => {
    if (method === 'Page.reload') { reloading = true; return {}; }
    if (method === 'Page.getFrameTree') {
      if (reloading && ++frameChecks >= 2) {
        (e.document.querySelector('.js_ori_setting_checkbox') as unknown as HTMLInputElement).checked = false;
        return { frameTree: { frame: { url:'https://mp.weixin.qq.com/cgi-bin/appmsg?action=edit&type=10&appmsgid=111', loaderId: 'new-document' } } };
      }
      return { frameTree: { frame: { url:'https://mp.weixin.qq.com/cgi-bin/appmsg?action=edit&type=10&appmsgid=111', loaderId: 'old-document' } } };
    }
    return evaluate(method, params as never);
  }) as typeof e.session.cdp.send;
  await assert.rejects(verifySavedDeclarations(e.session, { original: true }, '111', noWait), /verification/i);
  assert.equal(frameChecks >= 2, true);
});

test('both CLI entrypoints reject an unsupported source before touching a browser or network', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-cli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const html = path.join(root, 'article.html');
  fs.writeFileSync(html, '<html><title>Test</title><body><p>Test article</p></body></html>');
  for (const [script, args] of [
    ['wechat-article.ts', ['--html', html, '--content-source', 'invalid']],
    ['wechat-api.ts', [html, '--content-source', 'invalid']],
    ['wechat-article.ts', ['--html', html, '--collection']],
    ['wechat-api.ts', [html, '--collection']],
  ] as const) {
    assert.throws(() => execFileSync(process.execPath, ['--import', import.meta.resolve('tsx'), path.join(import.meta.dirname, script), ...args], {
      cwd: root, encoding: 'utf8', timeout: 10_000, stdio: 'pipe', env: {
        ...process.env, HOME: root, XDG_CONFIG_HOME: root,
        WECHAT_BROWSER_CHROME_PATH: '/usr/bin/false', BAOYU_CHROME_PROFILE_DIR: path.join(root, 'profile'),
        WECHAT_APP_ID: '', WECHAT_APP_SECRET: '',
      },
    }), (error: unknown) => {
      const e = error as { stderr: string; status: number };
      assert.equal(e.status, 1);
      assert.match(e.stderr, args.includes('--collection') ? /--collection requires a value/ : /Invalid content_source/);
      return true;
    });
  }
});

test('article reload binds both frame URLs to the saved ID, even without declarations', async () => {
  const url = 'https://mp.weixin.qq.com/cgi-bin/appmsg?action=edit&type=10&appmsgid=111';
  for (const [before, after] of [[url,url], [url,url.replace('111','222')], [url.replace('111','222'),url], [url,url.replace('type=10','type=77')], [url,url.replace('mp.weixin.qq.com','example.test')]]) {
    let reload = false;
    const session = { cdp: { async send(method: string) {
      if (method === 'Page.reload') { reload = true; return {}; }
      return { frameTree: { frame: { url: reload ? after : before, loaderId: reload ? 'new' : 'old' } } };
    } } } as any;
    const result = verifySavedDeclarations(session, {}, '111', noWait);
    if (before === url && after === url) await result;
    else await assert.rejects(result, /identity/i);
  }
});
