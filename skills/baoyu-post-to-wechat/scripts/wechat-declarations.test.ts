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

function editor(options: { original?: boolean; source?: string; author?: boolean; eagerOriginal?: boolean } = {}) {
  const { document, window } = parseHTML(`<html><body>
    <input id="author" value="正文作者"><input id="title" value="标题不能改变">
    <div id="js_original"><div class="js_original_apply js_edit_ori"><input type="checkbox" class="js_ori_setting_checkbox"><div class="js_unset_original_title">未声明</div></div></div>
    <div id="collection">未添加</div>
    <div id="js_claim_source_area"><div class="js_claim_source_desc"><span class="js_claim_source_selected"></span><span class="lbl_content_desc_default">未添加</span></div></div>
    <div class="weui-desktop-dialog" hidden><div id="js_original_edit_box">
      <label><input type="radio" class="js_original_type_radio" value="0">文字原创</label>
      <label><input type="radio" value="-1">不声明原创</label>
      ${options.author ? '<span class="js_customerauthor_container"><input class="js_author" value=""></span>' : '<span>只读作者</span>'}
      <button class="weui-desktop-btn_primary">确定</button>
    </div></div>
    <div class="claim-source-dialog" hidden>
      <label><input type="radio" value="1"><span class="weui-desktop-form__check-content">内容由AI生成</span></label>
      <label><input type="radio" value="4"><span class="weui-desktop-form__check-content">个人观点，仅供参考</span></label>
      <label><input type="radio" value="0"><span class="weui-desktop-form__check-content">无需声明</span></label>
      <button class="weui-desktop-btn_primary">确认</button>
    </div>
  </body></html>`);
  const original = document.querySelector('.js_ori_setting_checkbox') as unknown as HTMLInputElement;
  Object.defineProperty(document, 'readyState', { value: 'complete', configurable: true });
  original.checked = options.original ?? false;
  const source = document.querySelector('.js_claim_source_selected')!;
  source.textContent = options.source ?? '';
  let clicks = 0;
  document.addEventListener('click', () => clicks++);
  document.querySelector('.js_edit_ori')!.addEventListener('click', () => {
    if (options.eagerOriginal) original.checked = true;
    document.querySelector('#js_original_edit_box')!.parentElement!.removeAttribute('hidden');
  });
  document.querySelector('.js_claim_source_desc')!.addEventListener('click', () => document.querySelector('.claim-source-dialog')!.removeAttribute('hidden'));
  for (const label of document.querySelectorAll('label')) label.addEventListener('click', () => {
    for (const input of label.parentElement!.querySelectorAll('input[type=radio]')) (input as unknown as HTMLInputElement).checked = input === label.querySelector('input');
  });
  document.querySelector('#js_original_edit_box button')!.addEventListener('click', () => {
    const radios = [...document.querySelectorAll('#js_original_edit_box input[type=radio]')] as unknown as HTMLInputElement[];
    original.checked = radios.find(r => r.checked)?.value !== '-1';
    document.querySelector('#js_original_edit_box')!.parentElement!.setAttribute('hidden', '');
  });
  document.querySelector('.claim-source-dialog button')!.addEventListener('click', () => {
    const label = [...document.querySelectorAll('.claim-source-dialog label')].find(l => (l.querySelector('input') as unknown as HTMLInputElement).checked)!;
    source.textContent = label.querySelector('span')!.textContent;
    document.querySelector('.claim-source-dialog')!.setAttribute('hidden', '');
  });
  for (const el of document.querySelectorAll('*')) (el as unknown as HTMLElement).getBoundingClientRect = () => {
    const visible = !el.closest('[hidden]');
    return { width: visible ? 100 : 0, height: visible ? 20 : 0 } as DOMRect;
  };
  let evaluations = 0;
  const cdp = {
    async send(_method: string, params: { expression: string }) {
      evaluations++;
      try {
        return { result: { value: vm.runInNewContext(params.expression, { document, Event: window.Event, getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) }) } };
      } catch (error) { return { exceptionDetails: { text: String(error) } }; }
    },
  };
  return { document, session: { cdp, sessionId: 'fixture', targetId: 'fixture' } as unknown as ChromeSession, clicks: () => clicks, evaluations: () => evaluations };
}

const noWait = async () => {};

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
        return { frameTree: { frame: { loaderId: 'new-document' } } };
      }
      return { frameTree: { frame: { loaderId: 'old-document' } } };
    }
    return evaluate(method, params as never);
  }) as typeof e.session.cdp.send;
  await assert.rejects(verifySavedDeclarations(e.session, { original: true }, noWait), /verification/i);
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
      assert.match(e.stderr, /Invalid content_source/);
      return true;
    });
  }
});
