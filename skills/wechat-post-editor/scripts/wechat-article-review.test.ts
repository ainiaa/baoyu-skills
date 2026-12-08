import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { assertArticleReview } from './wechat-article-review.ts';

const approved = {
  account: '测试公众号', draftId: '123', title: '横评', originality: '文字原创',
  creationSource: '个人观点，仅供参考',
  html: `<h2 style="text-align:left">同档横评</h2>
<p>本周套餐结论。</p>
<table><thead><tr><th>套餐</th><th>额度</th></tr></thead><tbody><tr><td>入门</td><td>100</td></tr></tbody></table>
<p>打开设置</p><figure><img src="https://example.test/settings.png"><figcaption>设置入口</figcaption></figure>
<p>确认结果</p><figure><img src="https://example.test/result.png"><figcaption>确认页面</figcaption></figure>
<blockquote><p>读者须知</p></blockquote>
<ol><li><p>[1] <a href="https://example.test/reference">https://example.test/reference</a></p></li></ol>`,
};

test('accepts the approved article with equivalent entities, HTML formatting and source-label punctuation', () => {
  const html = approved.html.replace('入门', '&#20837;门').replace('text-align:left', 'text-align:left;').replace('<h2 ', '<h2 data-node-id="q1" ');
  assert.doesNotThrow(() => assertArticleReview(approved, { ...approved, html, creationSource: '个人观点仅供参考' }));
});

test('accepts WeChat CSS serialization and CDN rendition changes, but detects a different image', () => {
  const url = 'https://mmbiz.qpic.cn/mmbiz_png/live-sample/0?wx_fmt=png&from=appmsg';
  const stored = url.replace('/0?', '/640?');
  const expected = { ...approved, html: `<section style="color:red; text-align:center"><img src="${url}"><img class="ProseMirror-separator" alt=""></section>` };
  const html = `<section style="color:red;text-align:center;"><img src="${stored}" data-src="${stored}"></section>`;
  assert.doesNotThrow(() => assertArticleReview(expected, { ...approved, html }));
  assert.throws(() => assertArticleReview(expected, { ...approved, html: html.replace('data-src="'+stored, 'data-src="'+stored.replace('live-sample', 'other-image')) }), /正文、表格、配图或引用/);
  assert.throws(() => assertArticleReview({ ...approved, html: '<p style="content:\'a; b\'">文</p>' }, { ...approved, html: '<p style="content:\'a;b\'">文</p>' }), /正文/);
});

test('rejects a same-title duplicate or a different official account', () => {
  assert.throws(() => assertArticleReview(approved, { ...approved, draftId: '456' }), /草稿 ID/);
  assert.throws(() => assertArticleReview(approved, { ...approved, account: '另一公众号' }), /公众号/);
});

test('rejects a different grouped article with the same draft ID, title, and content', () => {
  const expected = { ...approved, articleIndex: 0 };
  assert.doesNotThrow(() => assertArticleReview(expected, { ...expected }));
  assert.throws(() => assertArticleReview(expected, { ...approved, articleIndex: 1 }), /组内文章/);
  assert.throws(() => assertArticleReview(expected, approved), /组内文章/);
  assert.throws(() => assertArticleReview({ ...approved, articleIndex: -1 }, approved), /组内文章/);
});

test('rejects a lost internal reference target while ignoring unrelated editor IDs', () => {
  for (const attribute of ['id', 'name']) {
    const expected = { ...approved, html: `<p><a href="#%E5%BC%95%E7%94%A8">来源</a></p><p id="editor-a">正文</p><p><a ${attribute}="引用"></a>参考资料</p>` };
    assert.doesNotThrow(() => assertArticleReview(expected, { ...expected, html: expected.html.replace('editor-a', 'editor-b') }));
    assert.throws(() => assertArticleReview(expected, { ...expected, html: expected.html.replace(` ${attribute}="引用"`, '') }), /引用/);
  }
});

test('rejects an older rendition even when headline, tables, images and links have the same counts', () => {
  for (const [from, to] of [
    ['本周套餐结论', '上周套餐结论'],
    ['<td>100</td>', '<td>90</td>'],
    ['<td>100</td>', '<td colspan="2">100</td>'],
    ['text-align:left', 'text-align:center'],
    ['settings.png', 'other.png'],
    ['设置入口', '确认入口'],
    ['<figure><img src="https://example.test/settings.png"><figcaption>设置入口</figcaption></figure>', '<ol><li><figure><img src="https://example.test/settings.png"><figcaption>设置入口</figcaption></figure></li></ol>'],
    ['href="https://example.test/reference"', 'href="https://example.test/other"'],
    ['<p>[1] <a', '<p>[1]</p><p><a'],
    ['<blockquote><p>读者须知</p></blockquote>', '<p>读者须知</p>'],
  ]) {
    assert.ok(approved.html.includes(from));
    assert.throws(() => assertArticleReview(approved, { ...approved, html: approved.html.replace(from, to) }), /正文、表格、配图或引用/);
  }
});

test('requires readable snapshots and matches declaration type and creation source independently', () => {
  assert.throws(() => assertArticleReview(approved, { ...approved, originality: '图片原创' }), /原创/);
  assert.throws(() => assertArticleReview(approved, { ...approved, creationSource: '内容由AI生成' }), /创作来源/);
  assert.throws(() => assertArticleReview(approved, { ...approved, originality: '' }), /原创/);
  assert.throws(() => assertArticleReview(approved, { ...approved, html: '<p><br></p>' }), /正文/);
  assert.throws(() => assertArticleReview(approved, { ...approved, html: '<p hidden>不可见正文</p><script>hidden</script>' }), /正文为空/);
  assert.throws(() => assertArticleReview({}, approved), /草稿 ID/);
});

test('the offline CLI rejects a mismatched readback and does not echo draft contents', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-review-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const expected = path.join(dir, 'expected.json');
  const saved = path.join(dir, 'saved.json');
  const cli = fileURLToPath(new URL('./wechat-article-review.ts', import.meta.url));
  fs.writeFileSync(expected, JSON.stringify(approved));
  fs.writeFileSync(saved, JSON.stringify(approved));
  const run = () => spawnSync(process.execPath, ['--import', 'tsx', cli, expected, saved], { encoding: 'utf8' });
  assert.equal(run().status, 0);
  fs.writeFileSync(saved, JSON.stringify({ ...approved, html: '<p>未公开的错误草稿</p>' }));
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /正文、表格、配图或引用/);
  assert.doesNotMatch(result.stderr + result.stdout, /未公开的错误草稿/);
});

test('the Skill routes existing articles through pre-edit confirmation and post-save draft-box verification', () => {
  const read = (file: string) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  const workflow = read('references/article-quality.md');
  const before = workflow.split('### Before the first edit')[1]?.split('### After saving in Ego')[0] ?? '';
  const after = workflow.split('### After saving in Ego')[1] ?? '';
  assert.match(before, /original draft[\s\S]*appmsgid[\s\S]*confirmed final version/i);
  assert.match(before, /autosav/i);
  assert.match(read('SKILL.md'), /article-quality\.md#article-review-checklist/i);
  assert.match(before, /compare the entire edited body[\s\S]*including sections outside the changed range/i);
  assert.match(after, /Ego[\s\S]*草稿箱[\s\S]*appmsgid[\s\S]*wechat-article-review\.ts/i);
  assert.match(after, /WeChat preview[\s\S]*body[\s\S]*tables[\s\S]*figures[\s\S]*references/i);
  assert.match(after, /first section to the last reference at 320, 390 and 1024 pixels\. Include sections outside the edit/i);
  assert.match(after, /文字原创[\s\S]*个人观点，仅供参考/);
  assert.match(before, /Apply the resolved declarations to both partial and full updates/);
  assert.match(after, /articleIndex[\s\S]*grouped draft/i);
  for (const file of ['SKILL.md', 'references/article-posting.md', 'references/ego-posting.md']) {
    assert.match(read(file), /article-quality\.md#check-what-was-actually-saved/, file);
  }
});

test('every article input uses the same default writing and layout checklist', () => {
  const read = (file: string) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  const skill = read('SKILL.md');
  const quality = read('references/article-quality.md');
  const inputs = skill.split('### Step 1: Determine Input Type')[1]?.split('### Step 1.5:')[0] ?? '';
  assert.match(inputs, /All article inputs continue to Step 1\.5/i);
  const checklist = quality.split('## Article review checklist')[1]?.split('\n## ')[0] ?? '';
  assert.match(checklist, /by default for every new article and body edit, including a one-line correction/i);
  assert.match(checklist, /^- \[ \] \*\*Writing and expression\.?\*\*.*after the last substantive change and before writing to the editor.*flag issues outside the authorized edit without rewriting them/im);
  assert.match(checklist, /^- \[ \] \*\*Full-article layout\.?\*\*.*320, 390 and 1024 pixels/im);
  const completion = skill.split('### Step 5: Completion Report')[1]?.split('## Feature Comparison')[0] ?? '';
  assert.match(completion, /report the status of each applicable checklist item/i);
});

test('preview-only requests stop locally and every article write route uses the review checklist', () => {
  const read = (file: string) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  const quality = read('references/article-quality.md');
  const skill = read('SKILL.md');
  const ego = read('references/ego-posting.md');
  const existing = read('references/article-posting.md');
  assert.match(quality, /For a preview-only request, stop at the rendered local artifact\.[^\n]*post-save checks as inapplicable/i);
  assert.match(ego, /article-quality\.md#article-review-checklist[^\n]*before opening the article composer/i);
  assert.match(ego, /For a preview-only request, finish with the local artifact in Ego/i);
  assert.match(skill, /for either API route[^\n]*default layout review[^\n]*--dry-run --preview --ego-space/i);
  assert.match(existing, /#article-review-checklist[^\n]*including for partial edits/i);
  assert.match(existing.split('### Fixed-egress API for eligible existing drafts')[1] ?? '', /#article-review-checklist[^\n]*before adding `--submit`/i);
});
