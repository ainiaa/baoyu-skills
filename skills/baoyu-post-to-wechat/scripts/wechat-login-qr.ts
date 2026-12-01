import { sleep, type ChromeSession } from './cdp.ts';

export async function sendQrToTelegram(session: ChromeSession, pause = sleep): Promise<void> {
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!botToken || !chatId) return;

  // Wait for QR to render before extracting
  await pause(2000);

  try {
    const domResult = await session.cdp.send<{ result: { value: string } }>('Runtime.evaluate', {
      expression: `
        (function() {
          if (location.origin !== 'https://mp.weixin.qq.com') return '';
          const containers = '.login__type__container__scan, .login_img, #login_container .qrcode';
          const candidates = [...document.querySelectorAll('img, canvas')].filter(el => el.closest(containers));
          if (candidates.length !== 1) return '';
          const el = candidates[0];
          if (el.tagName.toLowerCase() === 'canvas') return el.toDataURL('image/png');
          const src = el.src;
          if (src?.startsWith('data:image/')) return src;
          if (src) {
            const url = new URL(src, location.href);
            if (url.origin === location.origin) return 'url:' + url.href;
          }
          return '';
        })()
      `,
      returnByValue: true,
    }, { sessionId: session.sessionId });

    const raw = (domResult.result.value as string) ?? '';
    let imgBuffer: Buffer;

    if (raw.startsWith('data:image')) {
      imgBuffer = Buffer.from(raw.split(',')[1] ?? '', 'base64');
    } else if (raw.startsWith('url:')) {
      // Fetch inside Chrome to carry WeChat session cookies
      const imgUrl = raw.slice(4);
      const inBrowserFetch = await session.cdp.send<{ result: { value: string } }>('Runtime.evaluate', {
        expression: `
          (async () => {
            const resp = await fetch(${JSON.stringify(imgUrl)}, { credentials: 'same-origin', redirect: 'error' });
            if (!resp.ok || !resp.headers.get('content-type')?.startsWith('image/')) return '';
            const buf = await resp.arrayBuffer();
            const bytes = new Uint8Array(buf);
            let b = '';
            for (let i = 0; i < bytes.length; i++) b += String.fromCharCode(bytes[i]);
            return btoa(b);
          })()
        `,
        returnByValue: true,
        awaitPromise: true,
      }, { sessionId: session.sessionId });
      imgBuffer = Buffer.from((inBrowserFetch.result.value as string) ?? '', 'base64');
    } else {
      console.log('[wechat] Login QR could not be identified. Please scan it in the browser.');
      return;
    }
    if (!imgBuffer.length) return;

    const boundary = `tgboundary${Date.now()}`;
    const parts: Buffer[] = [
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="chat_id"\r\n\r\n${chatId}\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="caption"\r\n\r\nWeChat QR code — please scan to log in\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="photo"; filename="qr.png"\r\nContent-Type: image/png\r\n\r\n`),
      imgBuffer,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ];
    const tgResp = await fetch(`https://api.telegram.org/bot${botToken}/sendPhoto`, {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      body: Buffer.concat(parts),
      signal: AbortSignal.timeout(10_000),
    });
    const tgJson = await tgResp.json() as { ok: boolean; description?: string };
    if (tgJson.ok) {
      console.log('[wechat] QR code sent to Telegram.');
    } else {
      console.error('[wechat] Telegram send failed:', tgJson.description);
    }
  } catch (err) {
    console.error('[wechat] Failed to send QR to Telegram:', err);
  }
}
