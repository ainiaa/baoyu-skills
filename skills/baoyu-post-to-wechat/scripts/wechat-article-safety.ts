import { articleTitleExpression } from './wechat-editor-title.ts';
import { type CdpConnection, type ChromeSession } from './cdp.ts';
import fs from 'node:fs';

import { type ArticleLink, publishedArticleUrl, sameArticleLinks } from './wechat-html-images.ts';
export type ArticleSnapshot = { title: string; author: string; summary: string; text: string; images: string[]; links: ArticleLink[] };

const editorSelector = '.rich_media_content .ProseMirror';
const collectText = String.raw`
  const collectText = node => {
    if (node.nodeType === 3) {
      const text = node.nodeValue || '';
      if (/^\s*$/.test(text) && /[\r\n]/.test(text) && !node.parentElement?.closest('pre')) return '';
      return text;
    }
    if (node.nodeType === 1 && node.matches('script, style, noscript, template, head')) return '';
    return Array.from(node.childNodes || [], collectText).join('');
  };
`;

function normalizeText(text: string): string {
  return text.normalize('NFC').replace(/[\u200b\ufeff]/g, '').replace(/\s+/g, ' ').trim();
}

export type ArticleDetails = { images: number; code: string[]; links: ArticleLink[] };
type ArticleText = { inserted: string; final: string; insertedDetails: ArticleDetails; finalDetails: ArticleDetails };
// Only published WeChat article links are part of this check; ordinary citations use the renderer’s own format.
const articleLinks = String.raw`node => Array.from(node.querySelectorAll('a[href]')).flatMap(a => {
  const url = (${publishedArticleUrl})(a.getAttribute('href'));
  return url ? [{ title: a.textContent.trim(), url }] : [];
})`;

const details = `node => ({ images: node.querySelectorAll('img').length, code: Array.from(node.querySelectorAll('pre'), pre => pre.textContent || ''), links: (${articleLinks})(node) })`;

export async function verifyArticleText(session: ChromeSession, expected: string, expectedDetails?: ArticleDetails): Promise<void> {
  const response = await session.cdp.send<{ result?: { value?: { text: string; details: ArticleDetails } }; exceptionDetails?: { text?: string } }>('Runtime.evaluate', {
    expression: `(() => { ${collectText} const editor = document.querySelector(${JSON.stringify(editorSelector)}); if (!editor) throw new Error('editor missing'); return { text: collectText(editor), details: (${details})(editor) }; })()`,
    returnByValue: true,
  }, { sessionId: session.sessionId });
  const value = response.result?.value;
  if (response.exceptionDetails || typeof value?.text !== 'string' || !value.details || !Array.isArray(value.details.code) || !Array.isArray(value.details.links)) throw new Error('Cannot read article body for content verification');
  if (normalizeText(expected) !== normalizeText(value.text)) throw new Error('Article content mismatch between input and editor');
  if (expectedDetails) {
    if (expectedDetails.images !== value.details.images) throw new Error('Article image count mismatch between input and editor');
    if (!sameArticleLinks(expectedDetails.links, value.details.links)) throw new Error('Article link title, URL or order mismatch between input and editor');
    const normalizeCode = (s: string) => s.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').replace(/[\u200b\ufeff]/g, '').replace(/\n+$/, '');
    if (expectedDetails.code.length !== value.details.code.length || expectedDetails.code.some((code, index) => normalizeCode(code) !== normalizeCode(value.details.code[index]!))) throw new Error('Article code block mismatch between input and editor');
  }
}

export async function insertArticleHtml(session: ChromeSession, html: string, images: Array<{ placeholder: string; localPath: string }>): Promise<ArticleText> {
  const response = await session.cdp.send<{ result?: { value?: ArticleText & { ok: boolean } }; exceptionDetails?: { text?: string } }>('Runtime.evaluate', {
    expression: `(() => {
      ${collectText}
      const editor = document.querySelector(${JSON.stringify(editorSelector)});
      if (!editor) throw new Error('editor missing');
      const template = document.createElement('template');
      template.innerHTML = ${JSON.stringify(html)};
      const replacements = ${JSON.stringify(images)};
      const originalSource = template.content.cloneNode(true);
      const original = originalSource.querySelector('#output') || originalSource;
      const removePlaceholder = (node, placeholder) => {
        if (node.nodeType === 3) {
          const text = node.nodeValue || '';
          let position = 0;
          while ((position = text.indexOf(placeholder, position)) !== -1) {
            const end = position + placeholder.length;
            if (!/\\d$/.test(placeholder) || end === text.length || !/\\d/.test(text[end])) {
              node.nodeValue = text.slice(0, position) + text.slice(end);
              return true;
            }
            position = end;
          }
          return false;
        }
        if (node.nodeType === 1 && node.matches('script, style, noscript, template, head')) return false;
        return Array.from(node.childNodes || []).some(child => removePlaceholder(child, placeholder));
      };
      let textImages = 0;
      for (const item of replacements) {
        const matchingImage = Array.from(original.querySelectorAll('img')).some(img => (img.getAttribute('src') || '') === item.placeholder || (img.getAttribute('data-local-path') || '') === item.localPath);
        if (!matchingImage) {
          if (!removePlaceholder(original, item.placeholder)) throw new Error('image placeholder missing from source');
          textImages++;
        }
      }
      const final = collectText(original);
      const finalDetails = (${details})(original);
      finalDetails.images += textImages;
      for (const img of Array.from(template.content.querySelectorAll('img'))) {
        const src = img.getAttribute('src') || '';
        const localPath = img.getAttribute('data-local-path') || '';
        const replacement = replacements.find(item => item.placeholder === src || item.localPath === localPath);
        if (replacement) img.replaceWith(document.createTextNode(replacement.placeholder));
      }
      const output = template.content.querySelector('#output');
      const wrapper = document.createElement('div');
      if (output) wrapper.innerHTML = output.innerHTML;
      else wrapper.appendChild(template.content.cloneNode(true));
      const inserted = collectText(wrapper);
      const insertedDetails = (${details})(wrapper);
      editor.focus();
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(editor); range.deleteContents(); range.collapse(true);
      selection.removeAllRanges(); selection.addRange(range);
      const ok = document.execCommand('insertHTML', false, wrapper.innerHTML);
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertHTML', data: wrapper.innerText || '' }));
      return { ok: ok || !!collectText(editor).trim() || !!editor.querySelector('img'), inserted, final, insertedDetails, finalDetails };
    })()`,
    returnByValue: true,
  }, { sessionId: session.sessionId });
  const value = response.result?.value;
  const validDetails = (item: ArticleDetails | undefined) => !!item && Number.isInteger(item.images) && item.images >= 0 && Array.isArray(item.code) && item.code.every(code => typeof code === 'string') && Array.isArray(item.links);
  if (response.exceptionDetails || !value?.ok || typeof value.inserted !== 'string' || typeof value.final !== 'string' || !validDetails(value.insertedDetails) || !validDetails(value.finalDetails)) throw new Error(`Failed to insert HTML into body editor${response.exceptionDetails?.text ? `: ${response.exceptionDetails.text}` : ''}`);
  return { inserted: value.inserted, final: value.final, insertedDetails: value.insertedDetails, finalDetails: value.finalDetails };
}

export async function saveIfRequested<T>(submit: boolean, save: () => Promise<T>): Promise<T | undefined> {
  return submit ? await save() : undefined;
}

export function assertArticleFiles(htmlFile?: string, images: string[] = []): void {
  for (const [kind, file] of [...(htmlFile ? [['HTML', htmlFile]] : []), ...images.map(image => ['Image', image])]) {
    try {
      if (fs.statSync(file!).isFile()) continue;
    } catch {}
    throw new Error(`${kind} file is missing or not a regular file: ${file}`);
  }
}

export function assertArticleHasContent(article: Pick<ArticleSnapshot, 'text' | 'images'> & { author?: string }, expectedAuthor?: string): void {
  if (expectedAuthor && article.author !== expectedAuthor) throw new Error('Requested article author does not match the editor');
  if (!article.text.trim() && article.images.length === 0) throw new Error('Article body is empty');
}

export async function openArticleHome(cdp: CdpConnection, url: string): Promise<ChromeSession> {
  const { targetId } = await cdp.send<{ targetId: string }>('Target.createTarget', { url });
  const { sessionId } = await cdp.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
  for (const domain of ['Page', 'Runtime', 'DOM']) await cdp.send(`${domain}.enable`, {}, { sessionId });
  return { cdp, targetId, sessionId };
}

export async function readArticle(session: ChromeSession): Promise<ArticleSnapshot> {
  const response = await session.cdp.send<{ result: { value?: ArticleSnapshot }; exceptionDetails?: { text?: string } }>('Runtime.evaluate', { expression: `(() => {
    const body = document.querySelector('.rich_media_content .ProseMirror');
    if (!body) throw new Error('Article body editor not found');
    return { title: ${articleTitleExpression()}, author: document.querySelector('#author')?.value || '',
      summary: document.querySelector('#js_description')?.value || '', text: (body.innerText || '').trim(),
      links: (${articleLinks})(body),
      images: Array.from(body.querySelectorAll('img'), image => image.getAttribute('data-src') || image.getAttribute('src') || '') };
  })()`, returnByValue: true }, { sessionId: session.sessionId });
  const article = response.result?.value;
  if (response.exceptionDetails || !article || !Array.isArray(article.links) || !Array.isArray(article.images) || article.images.some(image => !/^(?:https?:)?\/\/[^/]/i.test(image))) {
    throw new Error(`Cannot read article editor${response.exceptionDetails?.text ? `: ${response.exceptionDetails.text}` : ''}`);
  }
  return article;
}

export function assertSavedArticle(before: ArticleSnapshot, after: ArticleSnapshot): void {
  for (const field of ['title', 'author', 'summary', 'text'] as const) {
    if (before[field] !== after[field]) throw new Error(`Saved article verification failed: ${field} differs after reload`);
  }
  if (!sameArticleLinks(before.links, after.links)) throw new Error('Saved article verification failed: link title, URL or order differs after reload');
  if (before.images.length !== after.images.length || before.images.some((image, index) => image !== after.images[index])) {
    throw new Error('Saved article verification failed: images differ after reload');
  }
}

export async function verifySavedArticle(expected: ArticleSnapshot, read: () => Promise<ArticleSnapshot>, sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 20; attempt++) {
    try { assertSavedArticle(expected, await read()); return; }
    catch (error) { lastError = error; }
    await sleep(250);
  }
  throw new Error(`Saved article verification failed: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}
