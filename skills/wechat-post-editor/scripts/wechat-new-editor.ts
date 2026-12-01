import { waitForImageUploads, type ImageUploadStatus } from "./wechat-image-upload.ts";

import { titleFields } from './wechat-editor-title.ts';
import { sleep, type CdpConnection } from './cdp.ts';
import { draftVisibility } from './wechat-draft-save.ts';

type EditorKind = 'article' | 'image-text';
type PageTarget = { targetId: string; type: string; url: string; openerId?: string };

function isNewEditorUrl(raw: string, kind: EditorKind): boolean {
  let url: URL;
  try { url = new URL(raw); } catch { return false; }
  if (url.origin !== 'https://mp.weixin.qq.com' || url.username || url.password || url.pathname !== '/cgi-bin/appmsg') return false;
  const params = url.searchParams;
  return params.getAll('action').join() === 'edit'
    && params.getAll('type').join() === (kind === 'article' ? '10' : '77')
    && params.getAll('appmsgid').every(id => id === '')
    && params.getAll('isNew').every(value => value === '1');
}

export function assertNewEditorUrl(url: string, kind: EditorKind): void {
  if (!isNewEditorUrl(url, kind)) throw new Error('Cannot confirm the new editor for this operation');
}

export function selectNewEditor(targets: PageTarget[], initial: Set<string>, home: string, kind: EditorKind): string | undefined {
  const matches = targets.filter(t => t.type === 'page' && isNewEditorUrl(t.url, kind)
    && (t.targetId === home || (!initial.has(t.targetId) && t.openerId === home)));
  if (matches.length > 1) throw new Error('Ambiguous new editor tabs for this operation');
  return matches[0]?.targetId;
}

export async function waitForNewEditor(cdp: CdpConnection, initial: Set<string>, home: string, kind: EditorKind): Promise<string> {
  const deadline = Date.now() + 30_000;
  do {
    const { targetInfos } = await cdp.send<{ targetInfos: PageTarget[] }>('Target.getTargets');
    const target = selectNewEditor(targetInfos, initial, home, kind);
    if (target) return target;
    await sleep(500);
  } while (Date.now() < deadline);
  throw new Error('Cannot identify a new editor opened by this operation');
}

export async function verifyHomeAccount(name: string | undefined, read: (expression: string) => Promise<unknown>): Promise<void> {
  if (name === undefined) return;
  if (!name.trim()) throw new Error('The configured account needs an exact Official Account nickname');
  const matches = await read(`(() => {
    if (location.origin !== 'https://mp.weixin.qq.com' || location.pathname !== '/cgi-bin/home') return false;
    const visible = ${draftVisibility};
    const names = [...document.querySelectorAll('.weui-desktop-account__nickname')].filter(visible);
    return names.length === 1 && names[0].textContent.trim() === ${JSON.stringify(name.trim())};
  })()`);
  if (matches !== true) throw new Error('Cannot confirm the selected WeChat account on the home page');
}

function editorFields(kind: EditorKind): string {
  const bodyScope = kind === 'article'
    ? '.rich_media_content .ProseMirror'
    : '.rich_media_content .ProseMirror[contenteditable=true], .js_pmEditorArea[contenteditable=true], .js_pmEditorArea [contenteditable=true]';
  return `
    const visible = ${draftVisibility};
    const unique = (nodes, name) => {
      if (nodes.length !== 1) throw new Error('Cannot identify ' + name);
      return nodes[0];
    };
    const titleArea = '#title, .title-editor__input';
    ${titleFields}
    const candidates = selector => [...document.querySelectorAll(selector)].filter(el =>
      visible(el) && !el.closest(titleArea) && !el.contains(heading));
    const scoped = candidates(${JSON.stringify(bodyScope)});
    const body = unique(scoped.length || ${kind === 'article'} ? scoped : candidates('.ProseMirror[contenteditable=true]'), 'body');
  `;
}

export function emptyEditorExpression(kind: EditorKind): string {
  return `(() => {
    ${editorFields(kind)}
    return !readTitle().trim() && !body.textContent.trim()
      && !body.querySelector('img, a, video, audio, iframe, object, embed, svg, canvas, table, hr, [contenteditable=false]');
  })()`;
}

export function imageTextFields(title: string, content: string, write: boolean): string {
  return `(() => {
    ${editorFields('image-text')}
    const title = ${JSON.stringify(title)}, content = ${JSON.stringify(content.replace(/\r\n?/g, '\n'))};
    if (${write}) {
      writeTitle(title);
      body.replaceChildren(...content.split('\\n').map(line => {
        const p = document.createElement('p'); p.textContent = line; return p;
      }));
      body.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const text = [...body.childNodes].map(node => node.textContent).join('\\n');
    if (readTitle() !== title || text !== content)
      throw new Error('Image-text title or body mismatch');
    return true;
  })()`;
}

export async function verifySavedGallery(
  read: <T>(expression: string) => Promise<T>, reload: () => Promise<unknown>,
  before: string[], title: string, content: string, pause = sleep,
): Promise<void> {
  const identity = `(() => {
    const u = new URL(location.href);
    if (u.origin !== 'https://mp.weixin.qq.com' || u.pathname !== '/cgi-bin/appmsg' || u.searchParams.get('action') !== 'edit' || u.searchParams.get('type') !== '77') return null;
    return { id: u.searchParams.get('appmsgid'), clock: performance.timeOrigin };
  })()`;
  type Identity = {id: string; clock: number};
  let initial: Identity | null = null;
  for (let attempt = 0; attempt < 30; attempt++) {
    initial = await read<Identity>(identity).catch(() => null);
    if (initial && /^[1-9]\d*$/.test(initial.id)) break;
    if (attempt < 29) await pause(250);
  }
  if (!initial || !/^[1-9]\d*$/.test(initial.id) || !before.length) throw new Error('Cannot verify saved gallery identity. Inspect the draft before retrying.');
  await reload();
  for (let attempt = 0; attempt < 30; attempt++) {
    const current = await read<Identity>(identity).catch(() => null);
    if (current && current.clock !== initial.clock && current.id === initial.id) {
      const after = await waitForImageUploads(before.length, expression => read<ImageUploadStatus>(expression), pause);
      if (before.some((image, i) => image !== after[i])) throw new Error('Saved gallery image order or identity mismatch');
      if (await read(imageTextFields(title, content, false)) !== true) throw new Error('Saved gallery fields mismatch');
      return;
    }
    await pause(250);
  }
  throw new Error('Cannot verify reopened gallery. Inspect the saved draft before retrying.');
}
