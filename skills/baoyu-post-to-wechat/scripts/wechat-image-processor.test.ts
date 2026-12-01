import assert from 'node:assert/strict';
import test from 'node:test';
import { detectImageFormatFromBuffer, prepareWechatBodyImageUpload } from './wechat-image-processor.ts';

test('decodes just the WebP buffer slice and returns a PNG', async () => {
  const webp = Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ/+r3v/+BiOh/AAA=', 'base64');
  const buffer = Buffer.concat([Buffer.from([0, 0]), webp, Buffer.from([0])]).subarray(2, 2 + webp.length);
  const asset = { buffer, filename: 'cover.webp', fileExt: '.webp', fileSize: buffer.length, contentType: 'image/webp' };
  const output = await prepareWechatBodyImageUpload(asset);
  assert.equal(output.filename, 'cover.png');
  assert.equal(detectImageFormatFromBuffer(output.buffer)?.contentType, 'image/png');
  assert.equal(output.buffer.readUInt32BE(16), 1);
  assert.equal(output.buffer.readUInt32BE(20), 1);
  await assert.rejects(prepareWechatBodyImageUpload({ ...asset, buffer: buffer.subarray(0, 8) }));
});
