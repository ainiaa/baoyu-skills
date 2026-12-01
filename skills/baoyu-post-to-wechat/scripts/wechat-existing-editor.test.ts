import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';
import { appendExistingDraft } from './wechat-existing-draft.ts';
import { createExistingDraftAdapter } from './wechat-existing-editor.ts';
import { selectDraftTarget, runExistingDraft, writeBackup } from './wechat-existing-draft-cli.ts';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const selectors = { expectedAccount:'Fixture', accountSelector:'#account', cover: '#cover', crop: '#crop', comments: '#comments', original: '#original', originalAuthor: '#original-author', source: '#source', sourceUrl: '#read-more', collection: '#collection' };
const links = [{ title: 'Earlier', url: 'https://mp.weixin.qq.com/s/example' }];

test('exports a ready-to-paste footer with only a links file and a new output path', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'wechat-footer-'));
  const input = path.join(directory, 'links.json');
  const output = path.join(directory, 'footer.html');
  const cli = fileURLToPath(new URL('./wechat-existing-draft-cli.ts', import.meta.url));
  const title = '往期 <script> & 文章';
  const url = 'https://mp.weixin.qq.com/s?__biz=a&mid=1&idx=1&sn=b';
  const run = (file: string) => spawnSync(process.execPath, ['--import', 'tsx', cli, '--links', input, '--export-html', file], { encoding: 'utf8' });
  try {
    await fs.writeFile(input, JSON.stringify([{ title, url }, links[0]]));
    const exported = run(output);
    assert.equal(exported.status, 0, exported.stderr);
    const html = await fs.readFile(output, 'utf8');
    const { document } = parseHTML(html);
    assert.match(document.body.textContent ?? '', /往期文章/);
    assert.deepEqual([...document.querySelectorAll('a')].map(a => ({ title: a.textContent, url: a.getAttribute('href') })), [{ title, url }, links[0]]);
    assert.equal(document.querySelector('script'), null);
    assert.equal(run(output).status, 1);
    assert.equal(await fs.readFile(output, 'utf8'), html);

    await fs.writeFile(input, JSON.stringify([{ title, url: 'https://mp.weixin.qq.com/s/example?tempkey=temporary' }]));
    const invalid = path.join(directory, 'invalid.html');
    const rejected = run(invalid);
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /article URL/i);
    await assert.rejects(fs.access(invalid), { code: 'ENOENT' });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

function browser(readFailuresAfterReload = 0, onReload: (document: any) => void = () => {}) {
  const { document, window } = parseHTML(`<html><body>
    <span id="account">Fixture</span><input id="title" value="Title"><input id="author" value="Author"><input id="js_description" value="Summary">
    <div id="cover">cover</div><div id="crop">crop</div><div id="comments">on</div><div id="original">yes</div>
    <div id="original-author">Author</div><div id="source">AI</div><input type="url" id="read-more" value="https://example.test/source"><div id="collection">Series</div>
    <div class="rich_media_content"><div class="ProseMirror" contenteditable="true"><p>Original</p></div></div>
    <div id="js_submit"><button>保存为草稿</button></div><div class="weui-desktop-toast" hidden></div>
  </body></html>`);
  const editor = document.querySelector('.ProseMirror')!;
  (window as any).getSelection = () => ({ removeAllRanges() {}, addRange() {} });
  (document as any).createRange = () => ({ selectNodeContents() {}, collapse() {} });
  (document as any).execCommand = (_cmd: string, _ui: boolean, html: string) => { editor.innerHTML += html; return true; };
  const location = { href: 'https://mp.weixin.qq.com/cgi-bin/appmsg?action=edit&appmsgid=123' };
  const css = { cover: 'url("https://example.test/a")' };
  let saved = editor.innerHTML, loader = 1, saves = 0;
  document.querySelector('#js_submit button')!.addEventListener('click', () => {
    saves++; saved = editor.innerHTML;
    const toast = document.querySelector('.weui-desktop-toast')!; toast.removeAttribute('hidden'); toast.textContent = '保存成功';
  });
  const cdp = { async send(method: string, params: any) {
    if (method === 'Target.getTargets') return { targetInfos: [{ targetId: 'target', type: 'page', url: location.href }] };
    if (method === 'Target.attachToTarget') return { sessionId: 'session' };
    if (['Page.enable', 'Runtime.enable', 'DOM.enable'].includes(method)) return {};
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { loaderId: String(loader) } } };
    if (method === 'Page.reload') { loader++; editor.innerHTML = saved; onReload(document); return {}; }
    if (method !== 'Runtime.evaluate') throw new Error(`Unexpected ${method}`);
    if (loader > 1 && readFailuresAfterReload-- > 0) return { exceptionDetails: { text: 'editor loading' } };
    try { return { result: { value: vm.runInNewContext(params.expression, { document, window, location, URL, InputEvent: window.Event, getComputedStyle: (node: any) => ({ display: node.style?.display || 'block', visibility: node.style?.visibility || 'visible', opacity: node.style?.opacity || '1', contentVisibility: node.style?.contentVisibility || 'visible', backgroundImage: node.id === 'cover' ? css.cover : 'none' }) }) } }; }
    catch (error) { return { exceptionDetails: { text: String(error) } }; }
  } };
  let backup: unknown;
  const session = { cdp, sessionId: 'session', targetId: 'target' } as any;
  const adapter = createExistingDraftAdapter(session, selectors, async value => { backup = structuredClone(value); }, async () => {});
  return { document, cdp, adapter, css, backup: () => backup, saves: () => saves };
}

test('offline end-to-end snapshots, backs up, appends, saves and reopens one existing editor', async () => {
  const b = browser();
  const result = await appendExistingDraft(b.adapter, '123', links);
  assert.equal(b.saves(), 1);
  assert.equal((b.backup() as any).id, '123');
  assert.match(result.body, /Original.*Earlier/s);
  assert.deepEqual(result.links, links);
  assert.equal((b.backup() as any).settings.cover.includes('cover'), true);
});

test('cover snapshot detects changes in computed background with unchanged HTML', async () => {
  const b = browser();
  const before = await b.adapter.read();
  b.css.cover = 'url("https://example.test/b")';
  const after = await b.adapter.read();
  assert.notEqual(before.settings.cover, after.settings.cover);
});

test('reopen waits for the new editor document to finish loading', async () => {
  const b = browser(2);
  const result = await appendExistingDraft(b.adapter, '123', links);
  assert.equal(result.id, '123'); assert.equal(b.saves(), 1);
});

test('reopen detects a saved draft with altered cover or body formatting', async () => {
  for (const mutate of [
    (doc: any) => { doc.querySelector('#cover').textContent = 'different'; },
    (doc: any) => { doc.querySelector('.ProseMirror p').setAttribute('style', 'color:red'); },
  ]) {
    const b = browser(0, mutate);
    await assert.rejects(appendExistingDraft(b.adapter, '123', links), /verification/i);
    assert.equal(b.saves(), 1);
  }
});

test('command execution selects the editor, writes a private backup and saves the same draft', async () => {
  const b = browser();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wechat-draft-test-'));
  const file = path.join(dir, 'snapshot.json');
  try {
    await runExistingDraft(b.cdp as any, '123', 'Title', selectors, links, snapshot => writeBackup(file, snapshot), async () => {});
    assert.equal(b.saves(), 1);
    assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).body, 'Original');
    assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
    await assert.rejects(writeBackup(file, {} as any), /EEXIST/);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('command execution rejects an unexpected title before backup or save', async () => {
  const b = browser(); let backups = 0;
  await assert.rejects(runExistingDraft(b.cdp as any, '123', 'Wrong', selectors, links, async () => { backups++; }, async () => {}), /title/i);
  assert.equal(backups, 0); assert.equal(b.saves(), 0);
});

test('missing or ambiguous settings and failed backup prevent editor changes', async () => {
  for (const mode of ['missing', 'ambiguous', 'backup']) {
    const b = browser();
    if (mode === 'missing') b.document.querySelector('#cover')!.remove();
    if (mode === 'ambiguous') b.document.querySelector('#cover')!.after(b.document.querySelector('#cover')!.cloneNode(true));
    if (mode === 'backup') b.adapter.backup = async () => { throw new Error('backup failed'); };
    await assert.rejects(appendExistingDraft(b.adapter, '123', links), /cover|backup/i);
    assert.equal(b.saves(), 0);
    assert.equal(b.document.querySelector('.ProseMirror')!.textContent, 'Original');
  }
});

test('save without explicit success is not reloaded or retried', async () => {
  const b = browser();
  b.document.querySelector('#js_submit button')!.remove();
  await assert.rejects(appendExistingDraft(b.adapter, '123', links), /save/i);
  assert.equal(b.saves(), 0);
});

test('CDP refuses a publish button, a hidden save button, and an aria-disabled save button', async () => {
  for (const change of [
    (button: Element) => { button.textContent = '发表'; },
    (button: Element) => { button.parentElement!.setAttribute('hidden', ''); },
    (button: Element) => { button.setAttribute('aria-disabled', 'true'); },
  ]) {
    const b = browser();
    change(b.document.querySelector('#js_submit button')!);
    await assert.rejects(appendExistingDraft(b.adapter, '123', links), /draft save button/i);
    assert.equal(b.saves(), 0);
  }
});

test('a CSS-hidden toast does not prove saving succeeded', async () => {
  const b = browser();
  (b.document.querySelector('.weui-desktop-toast') as any).style.display = 'none';
  await assert.rejects(appendExistingDraft(b.adapter, '123', links), /save unconfirmed/i);
  assert.equal(b.saves(), 1);
});

test('target selection requires one exact existing editor and never accepts another host or ID', () => {
  const target = { type: 'page', targetId: 'a', url: 'https://mp.weixin.qq.com/cgi-bin/appmsg?action=edit&appmsgid=123' };
  assert.equal(selectDraftTarget([target], '123'), 'a');
  assert.throws(() => selectDraftTarget([target], '124'), /exactly one/i);
  assert.throws(() => selectDraftTarget([target, { ...target, targetId: 'b' }], '123'), /exactly one/i);
  assert.throws(() => selectDraftTarget([{ ...target, url: 'https://mp.weixin.qq.com.evil.test/cgi-bin/appmsg?action=edit&appmsgid=123' }], '123'), /exactly one/i);
  assert.throws(() => selectDraftTarget([{ ...target, url: target.url.replace('action=edit', 'action=create') }], '123'), /exactly one/i);
  assert.throws(() => selectDraftTarget([{ ...target, url: target.url.replace('mp.weixin.qq.com', 'mp.weixin.qq.com:444') }], '123'), /exactly one/i);
});

test('the same control cannot stand in for several independent settings', async () => {
  const b = browser();
  const wrong = { ...selectors, crop: selectors.cover };
  const adapter = createExistingDraftAdapter({ cdp: b.cdp, sessionId: 'session', targetId: 'target' } as any, wrong, async () => {}, async () => {});
  await assert.rejects(appendExistingDraft(adapter, '123', links), /settings.*distinct/i);
  assert.equal(b.saves(), 0);
});

test('read-more URL is backed up and checked after reopen, including empty and cleared values', async () => {
  for (const original of ['', 'https://example.test/a']) {
    const b = browser();
    b.document.querySelector('input#read-more')!.setAttribute('value', original);
    await appendExistingDraft(b.adapter, '123', links);
    assert.equal((b.backup() as any).settings.sourceUrl, original);
  }
  const changed = browser(0, doc => { doc.querySelector('#read-more').value = ''; });
  await assert.rejects(appendExistingDraft(changed.adapter, '123', links), /verification/i);
  assert.equal(changed.saves(), 1);
});

test('an unreadable read-more control stops before backup or write', async () => {
  const b = browser();
  b.document.querySelector('#read-more')!.outerHTML = '<div id="read-more"></div>';
  await assert.rejects(appendExistingDraft(b.adapter, '123', links), /sourceUrl/);
  assert.equal(b.backup(), undefined);
  assert.equal(b.saves(), 0);
});

test('CDP snapshots the visible title and rejects an ambiguous title', async () => {
  const b = browser();
  const input = b.document.querySelector('#title')!;
  input.setAttribute('hidden', '');
  input.insertAdjacentHTML('afterend', '<div class="title-editor__input"><div class="ProseMirror" contenteditable="true">Visible</div></div>');
  assert.equal((await b.adapter.read()).settings.title, 'Visible');
  input.removeAttribute('hidden');
  await assert.rejects(b.adapter.read(), /title/i);
});

test('CDP rejects a different visible account before backup or save', async () => {
  const b = browser(); let backups = 0;
  await assert.rejects(runExistingDraft(b.cdp as any,'123','Title',{...selectors, expectedAccount:'Other', accountSelector:'#account'},links,async()=>{backups++;},async()=>{}),/account/i);
  assert.equal(backups,0); assert.equal(b.saves(),0);
});

test('visible footer text and links are required before save and after reopen', async () => {
  for (const [target,style] of [['p','display:none'], ['a','visibility:hidden'], ['a','opacity:0']]) {
    const b = browser();
    const append = b.adapter.append;
    b.adapter.append = async items => {
      await append(items);
      b.document.querySelector('.ProseMirror section ' + target)!.setAttribute('style',style);
    };
    await assert.rejects(appendExistingDraft(b.adapter, '123', links), /preservation|visible/i);
    assert.equal(b.saves(), 0);
  }
  const b = browser(0, doc => doc.querySelector('.ProseMirror a').setAttribute('hidden', ''));
  await assert.rejects(appendExistingDraft(b.adapter, '123', links), /verification|visible/i);
});
