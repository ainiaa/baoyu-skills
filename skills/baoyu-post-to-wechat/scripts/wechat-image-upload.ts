export function checkGallerySize(count: number): void {
  if (count === 0) throw new Error('At least one image is required');
  if (count > 9) throw new Error('A browser gallery supports at most 9 images');
}

export type ImageUploadStatus = { uploaded: number; loading: boolean; failed: boolean; images?: string[] };

export async function waitForImageUploads(
  expected: number,
  evaluate: (expression: string) => Promise<ImageUploadStatus>,
  pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
): Promise<string[]> {
  const expression = String.raw`(() => {
    const visible = node => {
      for (let el = node; el; el = el.parentElement) {
        const style = getComputedStyle(el);
        if (el.hidden || style.display === 'none' || style.visibility === 'hidden') return false;
      }
      return true;
    };
    const selector = '.pic_item, .weui-desktop-upload__thumb, .upload_thumb, .upload__thumb';
    const items = [...document.querySelectorAll(selector)].filter(el => visible(el) && !el.parentElement?.closest(selector));
    const hasUploadedImage = item => {
      const thumb = item.querySelector(selector) || item;
      for (const el of [item, thumb]) {
        for (const attr of ['data-media-id', 'data-fileid']) {
          const id = el.getAttribute(attr)?.trim();
          if (id && id !== '0') return attr + ':' + id;
        }
      }
      const image = thumb.matches('img') ? thumb : thumb.querySelector('img');
      const source = image?.getAttribute('data-src') || image?.getAttribute('src') || '';
      const background = getComputedStyle(thumb).backgroundImage || '';
      const cdn = /^(?:https?:)?\/\/mmbiz\.(?:qpic|qlogo)\.cn\/[^/?#]/i;
      const backgroundUrl = background.match(/^url\(\s*["']?([^"')]+)["']?\s*\)$/i)?.[1] || '';
      return cdn.test(source) ? source : cdn.test(backgroundUrl) ? backgroundUrl : '';
    };
    const images = items.map(hasUploadedImage).filter(Boolean);
    const uploaded = images.length;
    const anyVisible = selector => [...document.querySelectorAll(selector)].some(visible);
    return {
      images, uploaded,
      loading: uploaded < items.length || anyVisible('[class*="upload_loading"], [class*="uploading"], .weui-desktop-upload__loading'),
      failed: anyVisible('.upload_error, .upload_failed, .weui-desktop-upload__error')
    };
  })()`;
  let uploaded = 0;
  for (let attempt = 0; attempt < 30; attempt++) {
    const status = await evaluate(expression);
    uploaded = status.uploaded;
    if (status.failed) throw new Error(`Image upload failed (${uploaded}/${expected})`);
    if (uploaded === expected && status.loading === false) return status.images ?? [];
    if (expected === 0) throw new Error('Expected an empty image list before uploading');
    if (uploaded > expected) break;
    if (attempt < 29) await pause(2000);
  }
  throw new Error(`Image upload incomplete (${uploaded}/${expected} thumbnails); inspect the editor before saving`);
}

type ChooserEvents = {
  on(method: string, listener: (params: unknown) => void): void;
  off(method: string, listener: (params: unknown) => void): void;
};

export async function chooseUploadFile(events: ChooserEvents, click: () => Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let listener!: (params: unknown) => void;
  const opened = new Promise<{ backendNodeId: number }>((resolve, reject) => {
    listener = params => resolve(params as { backendNodeId: number });
    events.on('Page.fileChooserOpened', listener);
    timer = setTimeout(() => reject(new Error('File chooser timed out')), 10_000);
  });
  try {
    const [chooser] = await Promise.all([opened, click()]);
    return chooser;
  } finally {
    clearTimeout(timer);
    events.off('Page.fileChooserOpened', listener);
  }
}
