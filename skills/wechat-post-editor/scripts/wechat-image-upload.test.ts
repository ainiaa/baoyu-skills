import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';
import { waitForImageUploads } from './wechat-image-upload.ts';

test('image-text upload requires the exact completed count before proceeding', async () => {
  const preview = (src: string) => '<div class="pic_item"><img class="weui-desktop-upload__thumb" src="' + src + '"></div>';
  const item = preview('https://mmbiz.qpic.cn/completed');

  const loading = '<div class="upload_loading"></div>';
  const failed = '<div class="upload_error"></div>';
  async function run(expected: number, frames: string[]) {
    let reads = 0;
    await waitForImageUploads(expected, async expression => {
      const { document } = parseHTML('<html><body>' + frames[Math.min(reads++, frames.length - 1)] + '</body></html>');
      return vm.runInNewContext(expression, { document, getComputedStyle: (el: HTMLElement) => el.style });
    }, async () => {});
    return reads;
  }
  await assert.rejects(run(1, [preview('/assets/placeholder.svg')]), /0\/1/);
  assert.equal(await run(2, ['<div class="upload_thumbs">' + item + item + '</div>']), 1);
  assert.equal(await run(1, ['<div class="pic_item" data-media-id="uploaded-id"><img src="/assets/placeholder.svg"></div>']), 1);
  assert.equal(await run(0, ['']), 1);
  assert.equal(await run(2, [item, item + item + loading, item + item]), 3);
  await assert.rejects(run(0, [item]), /existing|empty/i);
  await assert.rejects(run(2, [item]), /1\/2/);
  await assert.rejects(run(1, [item + loading]), /upload/i);
  await assert.rejects(run(2, [item + preview('')]), /1\/2/);
  await assert.rejects(run(2, [item + preview('blob:pending')]), /1\/2/);
  await assert.rejects(run(1, [item + failed]), /fail/i);
  await assert.rejects(run(1, [item + item]), /upload|count/i);
});
