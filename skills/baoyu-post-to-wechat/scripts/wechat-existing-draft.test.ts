import assert from 'node:assert/strict';
import test from 'node:test';
import { appendExistingDraft, draftLinkHtml, type DraftSnapshot } from './wechat-existing-draft.ts';

const original: DraftSnapshot = { id: '123', body: 'Original', html:'<p>Original</p>', settings: { title: 'Title', cover: 'cover', original: true }, links: [] };
const links = [{ title: 'Earlier article', url: 'https://mp.weixin.qq.com/s/example' }];

function fixture() {
  let current = structuredClone(original);
  let saved = structuredClone(original);
  let writes = 0;
  let saves = 0;
  const adapter = {
    async read() { return structuredClone(current); },
    async backup(_snapshot: DraftSnapshot) {},
    async append(items: typeof links) { writes++; current.body += `\n往期文章\n${items[0]!.title}`; current.html += draftLinkHtml(items); current.links.push(...items); },
    async save() { saves++; saved = structuredClone(current); },
    async reopen() { current = structuredClone(saved); return structuredClone(current); },
  };
  return { adapter, get writes() { return writes; }, get saves() { return saves; }, change(snapshot: DraftSnapshot) { current = snapshot; }, saved(snapshot: DraftSnapshot) { saved = snapshot; } };
}

test('appends once, saves once, then verifies the reopened draft', async () => {
  const f = fixture();
  const result = await appendExistingDraft(f.adapter, '123', links);
  assert.equal(result.id, '123');
  assert.equal(f.writes, 1);
  assert.equal(f.saves, 1);
  assert.equal(result.body, 'Original\n往期文章\nEarlier article');
});

test('rejects invalid identity, links, duplicates, and changed drafts before writing', async () => {
  const f = fixture();
  await assert.rejects(appendExistingDraft(f.adapter, 'other', links), /identity/i);
  await assert.rejects(appendExistingDraft(f.adapter, '123', []), /link/i);
  await assert.rejects(appendExistingDraft(f.adapter, '123', [{ title: 'x', url: 'javascript:alert(1)' }]), /url/i);
  await assert.rejects(appendExistingDraft(f.adapter, '123', [links[0]!, links[0]!]), /duplicate/i);
  let reads = 0;
  const changed = { ...f.adapter, async read() { return ++reads === 1 ? original : { ...original, body: 'changed' }; } };
  await assert.rejects(appendExistingDraft(changed, '123', links), /changed/i);
  assert.equal(f.writes, 0);
  assert.equal(f.saves, 0);
});

test('does not save if expected links are missing after insertion', async () => {
  const f = fixture();
  f.adapter.append = async () => { f.change({ ...original, body: 'Original\n往期文章\nEarlier article' }); };
  await assert.rejects(appendExistingDraft(f.adapter, '123', links), /preservation/i);
  assert.equal(f.saves, 0);
});

test('does not save if link data is present but the visible text was lost', async () => {
  const f = fixture();
  f.adapter.append = async () => { f.change({ ...original, body: 'Original\nother text', links }); };
  await assert.rejects(appendExistingDraft(f.adapter, '123', links), /preservation/i);
  assert.equal(f.saves, 0);
});

test('rejects drafts that already contain the target link', async () => {
  const f = fixture();
  f.change({ ...original, links });
  await assert.rejects(appendExistingDraft(f.adapter, '123', links), /duplicate/i);
  assert.equal(f.saves, 0);
});

test('freezes the initial snapshot even if the adapter reuses mutable objects', async () => {
  const f = fixture();
  const shared = structuredClone(original);
  f.adapter.read = async () => shared;
  f.adapter.append = async () => { shared.settings.cover = 'other'; shared.body += 'x'; shared.links.push(...links); };
  await assert.rejects(appendExistingDraft(f.adapter, '123', links), /setting/i);
  assert.equal(f.saves, 0);
});

test('rejects temporary preview links', async () => {
  const f = fixture();
  await assert.rejects(appendExistingDraft(f.adapter, '123', [{ title: 'preview', url: 'https://mp.weixin.qq.com/s/example?tempkey=temporary' }]), /url/i);
  assert.equal(f.saves, 0);
});

test('accepts a permanent published article URL with message identifiers', async () => {
  const f = fixture();
  const permanent = [{ title: 'Earlier article', url: 'https://mp.weixin.qq.com/s?__biz=a&mid=1&idx=1&sn=b' }];
  const result = await appendExistingDraft(f.adapter, '123', permanent);
  assert.equal(result.links[0]!.url, permanent[0]!.url);
});

test('stops before saving when append changes settings or fails to preserve the body', async () => {
  for (const changed of [
    { ...original, body: 'overwritten' },
    { ...original, body: original.body + 'new', settings: { ...original.settings, cover: 'other' } },
    { ...original, id: 'other', body: original.body + 'new' },
  ]) {
    const f = fixture();
    f.adapter.append = async () => { f.change(changed); };
    await assert.rejects(appendExistingDraft(f.adapter, '123', links), /preserv|identity|setting/i);
    assert.equal(f.saves, 0);
  }
});

test('save uncertainty and readback mismatch fail without retrying', async () => {
  const timeout = fixture();
  let calls = 0;
  timeout.adapter.save = async () => { calls++; throw new Error('timeout'); };
  await assert.rejects(appendExistingDraft(timeout.adapter, '123', links), /timeout/i);
  assert.equal(calls, 1);
  const mismatch = fixture();
  mismatch.adapter.reopen = async () => ({ ...original, body: 'wrong' });
  await assert.rejects(appendExistingDraft(mismatch.adapter, '123', links), /verification/i);
  assert.equal(mismatch.saves, 1);
});

test('extra suffix media or prose aborts before save', async () => {
  for (const extra of ['<img src="unexpected">','EXTRA']) {
    const before = {...original, html:'<p>Original</p>'};
    let current = before, saves = 0;
    await assert.rejects(appendExistingDraft({
      read:async()=>current, backup:async()=>{}, reopen:async()=>current, save:async()=>{saves++;},
      append:async()=>{current={...before,body:'Original往期文章Earlier article',links,html:before.html+'<p>往期文章</p><a href="'+links[0]!.url+'">Earlier article</a>'+extra};}
    },'123',links), /content/i);
    assert.equal(saves,0);
  }
});

test('accepts inline styling across a heading and a multiword link title', async () => {
  const f = fixture();
  f.adapter.append = async () => f.change({
    ...original, links, body: 'Original\n往期文章\nEarlier article',
    html: original.html + '<p><strong>往期</strong>文章</p><a href="' + links[0]!.url + '"><b>Earlier </b>article</a>',
  });
  await appendExistingDraft(f.adapter, '123', links);
  assert.equal(f.saves, 1);
});

test('equivalent article URLs cannot be appended twice or duplicate an existing link', async () => {
  const other = {...links[0]!, url:links[0]!.url.replace('mp.weixin.qq.com','MP.WEIXIN.QQ.COM:443')+'#wechat_redirect'};
  for (const existing of [false,true]) {
    const f = fixture();
    if (existing) f.change({...original,links});
    await assert.rejects(appendExistingDraft(f.adapter,'123',existing ? [other] : [...links,other]), /duplicate/i);
    assert.equal(f.writes,0);
  }
});
