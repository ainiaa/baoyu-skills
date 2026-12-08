import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';
import { runEgoDraft, type EgoDraftOptions } from './wechat-existing-ego.ts';

const options: EgoDraftOptions = {
  spaceId: 7, pageLabel: 'p1', id: '123', title: '目标文章', account: '目标公众号',
  accountSelector: '#account',
  selectors: { cover: '#cover', crop: '#crop', comments: '#comments', original: '#original', originalAuthor: '#original-author', source: '#source', sourceUrl: '#read-more', collection: '#collection' },
  links: [{ title: 'Earlier & more', url: 'https://mp.weixin.qq.com/s/example' }],
  submit: true,
};

function browser({ stripLinks = false, loseSave = false, caretAtEnd = true, redirectOnSave = false, staleReopens = 0, cardIds = ['123'], popup = true, expanded = false } = {}) {
  let saved = '<p>原稿</p>';
  let pending: string | undefined;
  const url = 'https://mp.weixin.qq.com/cgi-bin/appmsg?action=edit&appmsgid=123';
  const actions: string[] = [];
  let listOpen = false;
  function completeSave() {
    if (pending && staleReopens-- <= 0) { saved = pending; pending = undefined; }
    return saved;
  }
  function makePage(body: string, label = 'p1', id = '123') {
    const { document } = parseHTML(`<html><body><span id="account">目标公众号</span>
      <div class="title-editor__input"><div class="ProseMirror" contenteditable="true">目标文章</div></div>
      <textarea id="title" hidden>stale title</textarea><input id="author" value="Author"><textarea id="js_description">摘要</textarea>
      <div id="cover">cover</div><div id="crop">crop</div><div id="comments">on</div><div id="original">yes</div>
      <div id="original-author">Author</div><div id="source">AI</div><input type="url" id="read-more" value="https://example.test/source"><div id="collection">Series</div>
      <div class="rich_media_content"><div class="ProseMirror" contenteditable="true">${body}</div></div>
      <div id="js_submit"><button>保存为草稿</button></div>
    </body></html>`);
    const editor = document.querySelector('.rich_media_content .ProseMirror')!;
    let focused = false, end = false, currentUrl = url.replace('appmsgid=123', 'appmsgid=' + id);
    const page = {
      label,
      async url() { return currentUrl; },
      async goto(target: string) {
        assert.equal(target, url);
        actions.push('reopen');
        editor.innerHTML = completeSave();
      },
      async waitForSelector() {},
      async hover() {},
      async close() {},
      async click(selector: string) {
        if (selector === '#js_submit button, button#js_submit') {
          actions.push('save');
          if (!loseSave) {
            if (staleReopens > 0) pending = editor.innerHTML;
            else saved = editor.innerHTML;
          }
          if (redirectOnSave) currentUrl = 'https://mp.weixin.qq.com/';
        } else { assert.equal(document.querySelector(selector), editor); actions.push('focus'); focused = true; }
      },
      async evaluate(expression: string) {
        const window = { getSelection: () => ({ isCollapsed: true, focusNode: editor, focusOffset: end ? editor.childNodes.length : 0 }) };
        Object.defineProperty(document, 'activeElement', { configurable: true, value: focused ? editor : document.body });
        const href = url.replace('appmsgid=123', 'appmsgid=' + id);
        return structuredClone(vm.runInNewContext(expression, { document, window, location: { href }, URL, getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) }));
      },
      keyboard: {
        async press() { end = caretAtEnd; },
        async paste({ html }: { html: string; text: string }) {
          actions.push('paste');
          editor.innerHTML += stripLinks ? html.replace(/<\/?a\b[^>]*>/g, '') : html;
        },
      },
    };
    return { page, document };
  }
  const main = makePage(saved);
  let opened: typeof main.page | undefined;
  let sequence = 2;
  const pages = new Map<string, typeof main.page>();
  const task = {
    page(label: string) {
      if (label === 'p1') return main.page;
      assert.ok(pages.has(label));
      return pages.get(label)!;
    },
    async newPage() {
      const fallback = makePage(saved, 'p2').page;
      const { document } = parseHTML(`<html><body>${cardIds.map((_id,index) => '<div class="weui-desktop-card__inner"><a class="weui-desktop-publish__cover__title">目标文章</a><span>更新于 11:0' + index + '</span></div>').join('')}<div class="weui-desktop-card__inner"><a class="weui-desktop-publish__cover__title">相关旧稿</a></div></body></html>`);
      let menuOpen = expanded;
      return {
        ...fallback,
        async goto(destination: string) {
          if (destination === url) return fallback.goto(destination);
          assert.equal(destination, 'https://mp.weixin.qq.com/');
          listOpen = false;
          opened = undefined;
          menuOpen = expanded;
          actions.push('dashboard');
        },
        async waitForSelector(selector: string) {
          if (selector.includes('草稿箱') && !menuOpen) throw new Error('Draft box link is hidden');
          if (selector.includes('weui-desktop-card__inner') && !selector.includes(' >> nth=0')) throw new Error('Waiting on a non-unique card selector');
        },
        async click(selector: string) {
          if (selector.includes('内容管理')) { assert.ok(!menuOpen); menuOpen = true; actions.push('content-menu'); return; }
          if (selector.includes('草稿箱')) { assert.ok(menuOpen); listOpen = true; actions.push('draft-box'); return; }
          assert.ok(listOpen);
          assert.match(selector, /xpath=.*目标文章.*编辑/);
          actions.push('edit-from-card');
          const ordinal = Number(/\)\[(\d+)\]\/\/div/.exec(selector)?.[1] ?? '1');
          const id = cardIds[ordinal - 1];
          assert.ok(id);
          const label = 'p' + ++sequence;
          opened = makePage(completeSave(), label, id).page;
          pages.set(label, opened);
          if (cardIds.length > 1) actions.push('candidate:' + id);
          return popup ? { popups: [{ label }] } : undefined;
        },
        async hover() { assert.ok(listOpen); },
        async evaluate(expression: string) {
          if (opened && !popup) return opened.evaluate(expression);
          if (listOpen) return vm.runInNewContext(expression, { document });
          return fallback.evaluate(expression);
        },
        async close() {},
      };
    },
  };
  return { task, actions, document: main.document, get saved() { return saved; } };
}

test('Ego inspects identity and reports missing evidence without changing the editor', async () => {
  const b = browser();
  const result = await runEgoDraft(b.task, { ...options, submit: false, selectors: {} }, async () => assert.fail('backup'));
  assert.equal(result.status, 'inspected');
  assert.ok(result.missing.includes('crop'));
  assert.deepEqual(b.actions, []);
});

test('Ego CLI executes a self-contained read-only program in a simulated runtime', async t => {
  if (spawnSync('bun', ['--version']).error) return t.skip('Bun is unavailable');
  const dir = await mkdtemp(path.join(tmpdir(), 'wechat-ego-'));
  const cli = fileURLToPath(new URL('./wechat-existing-draft-cli.ts', import.meta.url));
  try {
    const config = path.join(dir, 'config.json');
    const stdin = path.join(dir, 'stdin.txt');
    await writeFile(config, JSON.stringify({ ...options, submit: true, links: [] }));
    const mock = path.join(dir, 'mock-runtime.mjs');
    await writeFile(mock, `import { readFileSync, writeFileSync } from 'node:fs';
console.log = (...fields) => console.error(...fields);
const code = readFileSync(0, 'utf8');
writeFileSync(process.env.WECHAT_EGO_TEST_STDIN, code);
globalThis.taskSpace = async id => {
  if (id !== 7) throw new Error('Unexpected space');
  return { page: label => {
    if (label !== 'p1') throw new Error('Unexpected page');
    return { evaluate: async () => ({ id: '123', settings: { title: '目标文章', account: '目标公众号' } }) };
  } };
};
await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
`);
    await writeFile(path.join(dir, 'ego-browser'), '#!/bin/sh\n[ "$1" = nodejs ] || exit 5\nexec "$WECHAT_EGO_TEST_NODE" "$WECHAT_EGO_TEST_MOCK"\n', { mode: 0o700 });
    const result = spawnSync(process.execPath, ['--import', 'tsx', cli, '--ego', config], {
      encoding: 'utf8', env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, WECHAT_EGO_TEST_STDIN: stdin, WECHAT_EGO_TEST_MOCK: mock, WECHAT_EGO_TEST_NODE: process.execPath },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /inspected.*crop/);
    const program = await readFile(stdin, 'utf8');
    assert.match(program, /taskSpace\(options.spaceId\)/);
    assert.match(program, /\\"submit\\":false/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

const listActions = ['dashboard', 'content-menu', 'draft-box', 'edit-from-card'];

test('Ego reopens the card from the draft box even if save redirects the editor tab', async () => {
  const b = browser({ redirectOnSave: true });
  const result = await runEgoDraft(b.task, options, async () => {});
  assert.deepEqual(result, { status: 'verified', missing: [], id: '123', preview: 'pending' });
  assert.deepEqual(b.actions, ['focus', 'paste', 'save', ...listActions]);
});

test('Ego retries an unchanged read-back after a delayed save without clicking again', async () => {
  const b = browser({ staleReopens: 2 });
  const result = await runEgoDraft(b.task, options, async () => {}, async () => {});
  assert.equal(result.status, 'verified');
  assert.deepEqual(b.actions, ['focus', 'paste', 'save', ...listActions, ...listActions, ...listActions]);
});

test('Ego backs up before native paste and verifies the same draft in a new page', async () => {
  const b = browser();
  const result = await runEgoDraft(b.task, options, async snapshot => {
    assert.deepEqual(b.actions, []);
    assert.equal(snapshot.id, '123');
    assert.equal(snapshot.body, '原稿');
  });
  assert.equal(result.status, 'verified');
  assert.deepEqual(b.actions, ['focus', 'paste', 'save', ...listActions]);
  assert.match(b.saved, /Earlier &amp; more/);
});

test('Ego verifies duplicate titles by opening the candidates read-only and retaining the requested ID', async () => {
  const duplicate = browser({ cardIds: ['456', '123'] });
  assert.equal((await runEgoDraft(duplicate.task, options, async () => {})).status, 'verified');
  assert.deepEqual(duplicate.actions.filter(action => action.startsWith('candidate:')), ['candidate:456', 'candidate:123']);
  assert.equal(duplicate.actions.filter(action => action === 'save').length, 1);
});

test('Ego rejects duplicate matches or a different reopened ID without resaving', async () => {
  const duplicate = browser({ cardIds: ['123', '123'] });
  await assert.rejects(runEgoDraft(duplicate.task, options, async () => {}), /exactly one matching draft ID/i);
  const wrong = browser({ cardIds: ['456'] });
  await assert.rejects(runEgoDraft(wrong.task, options, async () => {}), /draft identity mismatch/i);
  assert.equal(wrong.actions.filter(action => action === 'save').length, 1);
});

test('Ego accepts a draft card that opens the editor in the draft-box tab', async () => {
  const b = browser({ popup: false, expanded: true });
  assert.equal((await runEgoDraft(b.task, options, async () => {})).status, 'verified');
  assert.deepEqual(b.actions, ['focus', 'paste', 'save', 'dashboard', 'draft-box', 'edit-from-card']);
});

test('Ego refuses wrong account, missing evidence or wrong caret before writing', async () => {
  for (const [request, caret, error] of [
    [{ ...options, id: '0' }, true, /existing draft id/i],
    [{ ...options, account: '其他公众号' }, true, /account/i],
    [{ ...options, selectors: {} }, true, /selector/i],
    [options, false, /caret/i],
  ] as const) {
    const b = browser({ caretAtEnd: caret });
    await assert.rejects(runEgoDraft(b.task, request, async () => {}), error);
    assert.ok(!b.actions.includes('paste') && !b.actions.includes('save'));
  }
});

test('Ego never clicks a publish control even when it matches the save selector', async () => {
  const b = browser();
  b.document.querySelector('#js_submit button')!.textContent = '发表';
  await assert.rejects(runEgoDraft(b.task, options, async () => {}), /save button/i);
  assert.ok(!b.actions.includes('save'));
});

test('Ego does not save a stripped link or retry an unverified save', async () => {
  const stripped = browser({ stripLinks: true });
  await assert.rejects(runEgoDraft(stripped.task, options, async () => {}), /preservation/i);
  assert.ok(!stripped.actions.includes('save'));
  const unsaved = browser({ loseSave: true });
  await assert.rejects(runEgoDraft(unsaved.task, options, async () => {}, async () => {}), /result is unknown/i);
  assert.equal(unsaved.actions.filter(action => action === 'save').length, 1);
});

test('Ego inspection reports an unreadable sourceUrl and write stops before paste', async () => {
  const b = browser();
  b.document.querySelector('#read-more')!.outerHTML = '<div id="read-more"></div>';
  const backup = async () => assert.fail('backup');
  const receipt = await runEgoDraft(b.task, { ...options, submit: false }, backup);
  assert.ok(receipt.missing.includes('sourceUrl'));
  await assert.rejects(runEgoDraft(b.task, options, backup), /sourceUrl/);
  assert.deepEqual(b.actions, []);
});

test('Ego rejects an invisible pasted footer before saving', async () => {
  const b = browser();
  const page = b.task.page('p1');
  const paste = page.keyboard.paste;
  page.keyboard.paste = ({html,text}) => paste({html:'<section hidden>'+html+'</section>',text});
  await assert.rejects(runEgoDraft(b.task, options, async () => {}, async () => {}), /visible|preservation/i);
  assert.equal(b.actions.includes('save'), false);
});
