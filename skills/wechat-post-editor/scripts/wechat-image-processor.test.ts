import assert from 'node:assert/strict';
import test from 'node:test';
import { Jimp, JimpMime } from 'jimp';
import { WECHAT_BODY_IMAGE_MAX_SIZE, detectImageFormatFromBuffer, prepareWechatBodyImageUpload } from './wechat-image-processor.ts';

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

test('preserves small JPEG and PNG uploads and converts a transparent GIF', async () => {
  const image = new Jimp({ width: 2, height: 2, color: 0xff0000ff });
  const formats = [['.jpg', JimpMime.jpeg], ['.png', JimpMime.png]] as const;
  for (const [fileExt, contentType] of formats) {
    const buffer = await image.getBuffer(contentType);
    const upload = await prepareWechatBodyImageUpload({
      buffer, filename: 'fixture' + fileExt, fileExt, fileSize: buffer.length, contentType,
    });
    assert.equal(upload.wasProcessed, false);
    assert.equal(upload.buffer, buffer);
  }

  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
  const upload = await prepareWechatBodyImageUpload({
    buffer: gif, filename: 'fixture.gif', fileExt: '.gif', fileSize: gif.length, contentType: 'image/gif',
  });
  assert.equal(upload.contentType, JimpMime.png);
  assert.equal((await Jimp.read(upload.buffer)).bitmap.data[3], 0);
});

test('converts an oversized transparent PNG to a JPEG under the upload limit', async () => {
  const width = 640;
  const height = 560;
  const data = Buffer.alloc(width * height * 4);
  let state = 7;
  for (let i = width * 32 * 4; i < data.length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    data[i] = state >>> 24;
  }
  const input = await new Jimp({ data, width, height }).getBuffer(JimpMime.png);
  assert.ok(input.length > WECHAT_BODY_IMAGE_MAX_SIZE);

  const upload = await prepareWechatBodyImageUpload({
    buffer: input, filename: 'fixture.png', fileExt: '.png', fileSize: input.length, contentType: 'image/png',
  });
  assert.equal(upload.contentType, JimpMime.jpeg);
  assert.ok(upload.buffer.length <= WECHAT_BODY_IMAGE_MAX_SIZE);
  const decoded = await Jimp.read(upload.buffer);
  assert.equal(decoded.bitmap.width, width);
  assert.equal(decoded.bitmap.height, height);
  assert.equal(decoded.getPixelColor(0, 0), 0xffffffff);
});
