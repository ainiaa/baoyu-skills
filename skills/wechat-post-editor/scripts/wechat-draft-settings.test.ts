import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readDraftSettings, assertDraftSettingsUnchanged } from './wechat-draft-settings.ts';

const draft = () => ({ media_id: 'media-123', news_item: [{ title: 'Example', thumb_media_id: 'cover-1', thumb_url: 'https://example.test/cover', show_cover_pic: 0, need_open_comment: 1, only_fans_can_comment: 0, cover_info: { crop_percent_list: [
  { ratio: '2.35_1', x1: '0', y1: '0', x2: '1', y2: '0.999074936' },
  { ratio: '1_1', x1: '0.28682977', y1: '0', x2: '0.71317023', y2: '1' },
  { ratio: '16_9', x1: '0', y1: '0', x2: '0', y2: '0' },
] } }] });

test('reads real draft/get response shape with cover, crops, and both comment flags', () => {
  const settings = readDraftSettings(draft(), { mediaId: 'media-123', index: 0, title: 'Example' });
  assert.equal(settings.coverMediaId, 'cover-1');
  assert.equal(settings.commentsOpen, true);
  assert.equal(settings.fansOnly, false);
  assert.deepEqual(settings.crops.find(crop => crop.ratio === '1_1'), { ratio: '1_1', x1: 0.28682977, y1: 0, x2: 0.71317023, y2: 1 });
  assert.equal(settings.crops.find(crop => crop.ratio === '16_9')!.x2, 0);
});

test('offline CLI compares two saved responses and rejects changed settings', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'draft-settings-'));
  const before = path.join(directory, 'before.json'), after = path.join(directory, 'after.json');
  const cli = fileURLToPath(new URL('./wechat-draft-settings-cli.ts', import.meta.url));
  try {
    writeFileSync(before, JSON.stringify(draft())); writeFileSync(after, JSON.stringify(draft()));
    const args = ['--import', 'tsx', cli, '--before', before, '--after', after, '--media-id', 'media-123', '--index', '0', '--title', 'Example'];
    assert.match(execFileSync(process.execPath, args, { encoding: 'utf8' }), /unchanged/i);
    const changed = draft(); changed.news_item[0]!.only_fans_can_comment = 1;
    writeFileSync(after, JSON.stringify(changed));
    assert.throws(() => execFileSync(process.execPath, args, { stdio: 'pipe' }));
    writeFileSync(after, 'private-secret-not-json');
    try { execFileSync(process.execPath, args, { stdio: 'pipe' }); assert.fail('invalid JSON must fail'); }
    catch (error) { assert.doesNotMatch(String((error as { stderr?: Buffer }).stderr), /private-secret/); }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('fails closed on mismatched identity, malformed flags, crop data or missing cover', () => {
  const identity = { mediaId: 'media-123', index: 0, title: 'Example' };
  assert.throws(() => readDraftSettings(draft(), { ...identity, mediaId: 'wrong' }), /identity/i);
  assert.throws(() => readDraftSettings(draft(), { ...identity, index: 1 }), /article/i);
  assert.throws(() => readDraftSettings(draft(), { ...identity, title: 'Wrong' }), /title/i);
  const badFlag = draft(); (badFlag.news_item[0] as any).need_open_comment = '1';
  assert.throws(() => readDraftSettings(badFlag, identity), /comment/i);
  const badCover = draft(); badCover.news_item[0]!.thumb_media_id = '';
  assert.throws(() => readDraftSettings(badCover, identity), /cover/i);
  for (const invalid of ['', 'NaN', '-0.1', '1.1']) {
    const bad = draft(); bad.news_item[0]!.cover_info.crop_percent_list[0]!.x1 = invalid;
    assert.throws(() => readDraftSettings(bad, identity), /crop/i);
  }
  const duplicate = draft(); duplicate.news_item[0]!.cover_info.crop_percent_list.push(duplicate.news_item[0]!.cover_info.crop_percent_list[0]!);
  assert.throws(() => readDraftSettings(duplicate, identity), /crop/i);
  const missing = draft(); missing.news_item[0]!.cover_info.crop_percent_list = [];
  assert.throws(() => readDraftSettings(missing, identity), /crop/i);
});

test('compares the same article and rejects changes to each stored setting', () => {
  const identity = { mediaId: 'media-123', index: 0, title: 'Example' };
  const expected = readDraftSettings(draft(), identity);
  assert.doesNotThrow(() => assertDraftSettingsUnchanged(expected, readDraftSettings(draft(), identity)));
  for (const change of [
    (v: ReturnType<typeof draft>) => { v.news_item[0]!.thumb_media_id = 'cover-2'; },
    (v: ReturnType<typeof draft>) => { v.news_item[0]!.need_open_comment = 0; },
    (v: ReturnType<typeof draft>) => { v.news_item[0]!.only_fans_can_comment = 1; },
    (v: ReturnType<typeof draft>) => { v.news_item[0]!.cover_info.crop_percent_list[0]!.y2 = '0.9'; },
  ]) {
    const changed = draft(); change(changed);
    assert.throws(() => assertDraftSettingsUnchanged(expected, readDraftSettings(changed, identity)), /changed/i);
  }
});
