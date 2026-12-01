import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';

test('Telegram output contains only a uniquely identified login QR image', async t => {
  const { sendQrToTelegram } = await import('./wechat-login-qr.ts');
  const png = 'data:image/png;base64,' + Buffer.from('fixture-qr').toString('base64');
  t.mock.method(globalThis,'fetch',async (_url, init) => {
    assert.match(Buffer.from(init.body).toString(), /fixture-qr/);
    return Response.json({ok:true});
  });
  const env = { ...process.env };
  t.after(() => { for (const k of ['TELEGRAM_CHAT_ID','TELEGRAM_BOT_TOKEN']) if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; });
  process.env.TELEGRAM_CHAT_ID = 'fixture'; process.env.TELEGRAM_BOT_TOKEN = 'test';
  for (const [html, expected] of [
    ['<canvas></canvas><img src="/login-logo.png">',0],
    ['<div class="login_img"><img src="'+png+'"><img src="'+png+'"></div>',0],
    ['<div class="qrcode"><img src="'+png+'"></div>',0],
    ['<div id="login_container"><div class="qrcode"><img src="'+png+'"></div></div>',1],
  ] as const) {
    const {document} = parseHTML(html);
    const methods: string[] = [];
    const session = {cdp:{send:async(method, params) => {
      methods.push(method);
      return {result:{value:vm.runInNewContext(params.expression,{document,location:new URL('https://mp.weixin.qq.com/'),URL})}};
    }}};
    await sendQrToTelegram(session, async () => {});
    assert.deepEqual(methods,['Runtime.evaluate']);
    assert.equal(globalThis.fetch.mock.callCount(),expected);
  }
});
