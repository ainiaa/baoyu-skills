import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';
import { selectNewEditor, assertNewEditorUrl, imageTextFields } from './wechat-new-editor.ts';

const home = 'home';
const url = 'https://mp.weixin.qq.com/cgi-bin/appmsg?action=edit&type=10&token=private';
const page = (targetId: string, openerId = home, href = url) => ({ targetId, openerId, url: href, type: 'page' });
const initial = new Set([home, 'old']);
test('only the clicked home or its unique new editor can be selected', () => {
  const other = [page('old'), page('other', 'another-home'), page('foreign', home, 'https://private.test/?next=' + url),
    page('draft', home, url + '&appmsgid=11'), page('gallery', home, url.replace('type=10','type=77'))];
  assert.equal(selectNewEditor(other, initial, home, 'article'), undefined);
  assert.equal(selectNewEditor([...other, page('ours')], initial, home, 'article'), 'ours');
  assert.equal(selectNewEditor([page(home)], initial, home, 'article'), home);
  assert.throws(() => selectNewEditor([page('one'), page('two')], initial, home, 'article'), /ambiguous/i);
  assert.throws(() => assertNewEditorUrl(url + '&appmsgid=&appmsgid=9', 'article'), /new editor/i);
  assert.throws(() => assertNewEditorUrl(url.replace('/appmsg?', '/home?'), 'article'), /new editor/i);
  assert.doesNotThrow(() => assertNewEditorUrl(url.replace('type=10','type=77'), 'image-text'));
});

function fields(markup: string) {
  const { document, window } = parseHTML('<html><body>' + markup + '</body></html>');
  const run = (write: boolean) => vm.runInNewContext(imageTextFields('Title', '<input>\n\n正文', write),
    { document, Event: window.Event, getComputedStyle: (el: any) => el.style });
  return { document, run };
}
const title = '<input id="title" hidden><div class="title-editor__input"><div class="ProseMirror" contenteditable="true"></div></div>';
const body = '<div class="js_pmEditorArea"><div class="ProseMirror" contenteditable="true"></div></div>';
test('visible title and body round-trip literal markup and blank lines independently', () => {
  for (const heading of [title, '<input id="title">']) {
    const f = fields(heading + body);
    assert.equal(f.run(true), true);
    assert.equal(f.run(false), true);
    const editor = f.document.querySelector('.js_pmEditorArea .ProseMirror')!;
    assert.deepEqual([...editor.children].map(p => p.textContent), ['<input>', '', '正文']);
    assert.equal(editor.querySelector('input'), null);
    editor.firstElementChild!.textContent = 'lost';
    assert.throws(() => f.run(false), /mismatch/i);
  }
});
test('missing or ambiguous body aborts before changing the title', () => {
  for (const markup of ['', body + body]) {
    const f = fields(title + markup);
    assert.throws(() => f.run(true), /body/i);
    assert.equal(f.document.querySelector('.title-editor__input')!.textContent, '');
  }
});

test('a restored body, title or media prevents first write even on a new-editor URL', async () => {
  const { emptyEditorExpression } = await import('./wechat-new-editor.ts');
  for (const kind of ['article', 'image-text'] as const) {
    const wrapper = kind === 'article' ? 'rich_media_content' : 'js_pmEditorArea';
    for (const [heading, markup, empty] of [['', '<p><br></p>', true], ['Restored', '', false],
      ['', '<p>Existing</p>', false], ['', '<img src="about:blank">', false]] as const) {
      const { document } = parseHTML('<input id="title" value="' + heading + '"><div class="' + wrapper + '"><div class="ProseMirror" contenteditable="true">' + markup + '</div></div>');
      const result = vm.runInNewContext(emptyEditorExpression(kind), { document, getComputedStyle: (el: any) => el.style });
      assert.equal(result, empty);
    }
  }
});

test('image-text fields ignore unrelated rich inputs when a dedicated body is present', () => {
  const f = fields(title + '<div class="summary"><div class="ProseMirror" contenteditable="true">摘要</div></div>' + body);
  assert.equal(f.run(true), true);
  assert.equal(f.document.querySelector('.summary')!.textContent, '摘要');
});

test('browser account identity uses the visible home nickname and exact home origin', async () => {
  const { verifyHomeAccount } = await import('./wechat-new-editor.ts');
  for (const [markup, href, ok] of [
    ['<span class="weui-desktop-account__nickname">B</span>', 'https://mp.weixin.qq.com/cgi-bin/home', true],
    ['<span class="weui-desktop-account__nickname">A</span><p>B</p>', 'https://mp.weixin.qq.com/cgi-bin/home', false],
    ['<span hidden class="weui-desktop-account__nickname">B</span>', 'https://mp.weixin.qq.com/cgi-bin/home', false],
    ['<span class="weui-desktop-account__nickname">B</span>', 'https://example.test/cgi-bin/home', false],
    ['', 'https://mp.weixin.qq.com/cgi-bin/home', false],
  ] as const) {
    const { document } = parseHTML('<html><body>' + markup + '</body></html>');
    const read = async (expr: string) => vm.runInNewContext(expr, { document, location: new URL(href), getComputedStyle: (el: any) => el.style });
    if (ok) await verifyHomeAccount('B', read);
    else await assert.rejects(verifyHomeAccount('B', read), /account/i);
  }
});
