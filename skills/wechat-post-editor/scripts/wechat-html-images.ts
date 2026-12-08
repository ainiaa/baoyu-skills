import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse, parseFragment, serialize, type DefaultTreeAdapterTypes } from 'parse5';

type Element = DefaultTreeAdapterTypes.Element;

function elementsIn(root: DefaultTreeAdapterTypes.ParentNode): Element[] {
  const elements: Element[] = [];
  const visit = (parent: DefaultTreeAdapterTypes.ParentNode) => {
    for (const child of parent.childNodes) {
      if (!('tagName' in child)) continue;
      elements.push(child);
      visit(child);
    }
  };
  visit(root);
  return elements;
}

export type ArticleLink = { title: string; url: string };

// Also evaluated inside the browser; keep this function independent of module state.
export function publishedArticleUrl(href: string): string | undefined {
  let url: URL;
  try { url = new URL(href, 'https://mp.weixin.qq.com/cgi-bin/appmsg'); }
  catch { return undefined; }
  if (!['http:', 'https:'].includes(url.protocol) || url.host !== 'mp.weixin.qq.com' ||
      url.username || url.password || !/^\/s(?:\/|$)/.test(url.pathname)) return undefined;
  return url.href;
}

export function sameArticleLinks(expected: ArticleLink[], actual: ArticleLink[]): boolean {
  return expected.length === actual.length && expected.every((link, i) =>
    link.title === actual[i]?.title && link.url === actual[i]?.url);
}

function text(node: DefaultTreeAdapterTypes.ChildNode): string {
  if ('value' in node) return node.value;
  return 'childNodes' in node ? node.childNodes.map(text).join('') : '';
}

export function htmlMetadata(html: string, companion: Record<string, string> = {}) {
  const elements = elementsIn(parse(html));
  const head = elements.find(el => el.tagName === 'head');
  const headElements = head ? elementsIn(head) : [];
  const meta = (name: string) => headElements.find(el => el.tagName === 'meta' &&
    el.attrs.some(attr => attr.name === 'name' && attr.value.toLowerCase() === name))
    ?.attrs.find(attr => attr.name === 'content')?.value.trim() ?? '';
  const articleElements = elementsIn(parseFragment(articleHtmlBody(html)));
  const heading = headElements.find(el => el.tagName === 'title') ?? articleElements.find(el => el.tagName === 'h1');
  const paragraph = articleElements.find(el => el.tagName === 'p');
  const firstParagraph = paragraph ? text(paragraph).trim() : '';
  const fallbackSummary = firstParagraph.length > 120 ? firstParagraph.slice(0, 117) + '...' : firstParagraph;
  return {
    title: (heading && text(heading).trim()) || companion.title || '',
    author: meta('author') || companion.author || '',
    summary: meta('description') || companion.digest || companion.summary || companion.description || '',
    fallbackSummary: firstParagraph.length > 20 ? fallbackSummary : '',
  };
}

// Parse both versions so quoting and equivalent HTML escapes compare identically.
export function savedArticleMarkup(html: string): string {
  const root = parseFragment(html);
  for (const el of elementsIn(root)) {
    if (el.tagName === 'a') {
      const href = el.attrs.find(attr => attr.name === 'href');
      if (href) href.value = publishedArticleUrl(href.value) ?? href.value;
    }
    el.attrs.sort((a,b) => a.name.localeCompare(b.name));
  }
  return serialize(root).trim();
}

export function articleLinksFromHtml(html: string): ArticleLink[] {
  return elementsIn(parseFragment(html)).flatMap(el => {
    if (el.tagName !== 'a') return [];
    const href = el.attrs.find(attr => attr.name === 'href');
    const url = href && publishedArticleUrl(href.value);
    return url ? [{ title: text(el).trim(), url }] : [];
  });
}

export function articleHtmlBody(html: string): string {
  const doc = parse(html, { sourceCodeLocationInfo: true });
  const body = elementsIn(doc).find(el => el.tagName === 'body');
  if (!body) return html;
  const output = elementsIn(body).find(el => el.attrs.some(attr => attr.name === 'id' && attr.value === 'output'));
  const location = (output ?? body).sourceCodeLocation;
  if (!location?.startTag) {
    // An implicit body has no source span. Strip the envelope of a document,
    // but preserve the original spelling and whitespace of a body fragment.
    const elements = elementsIn(doc);
    const head = elements.find(el => el.tagName === 'head');
    const documentMarkup = elements.some(el =>
      (el.tagName === 'html' || el.tagName === 'head') && el.sourceCodeLocation?.startTag);
    if (documentMarkup || head?.childNodes.length || doc.childNodes.some(node => node.nodeName === '#documentType')) {
      return serialize(body);
    }
    return html;
  }
  return html.slice(location.startTag.endOffset, location.endTag?.startOffset ?? location.endOffset);
}

export function imageElements(html: string): Element[] {
  const root = parseFragment(html, { sourceCodeLocationInfo: true });
  return elementsIn(root).filter(el => el.tagName === 'img' || (el.tagName === 'source' && el.parentNode?.nodeName === 'picture'))
    .sort((a, b) => a.sourceCodeLocation!.startOffset - b.sourceCodeLocation!.startOffset);
}

// A comma inside a URL belongs to the URL. A trailing comma or a comma after
// the descriptor ends a candidate (e.g. "small.png, large.png 2x").
export function srcsetCandidates(value: string): Array<{ url: string; descriptor: string }> {
  const result = [];
  let remaining = value.trim();
  while (remaining) {
    remaining = remaining.replace(/^[\s,]+/, '');
    if (!remaining) break;
    const token = remaining.match(/^\S+/)![0];
    remaining = remaining.slice(token.length);
    let descriptor = '';
    if (!token.endsWith(',')) {
      const end = remaining.indexOf(',');
      descriptor = (end < 0 ? remaining : remaining.slice(0, end)).trim();
      remaining = end < 0 ? '' : remaining.slice(end + 1);
    }
    result.push({ url: token.replace(/,+$/, ''), descriptor });
  }
  return result;
}

export type ArticleImage = { originalPath: string; localPath: string; placeholder: string; alt?: string; style?: string };

// Restore renderer text tokens before walking the HTML, so both image syntaxes share one order.
export function restoreMarkdownImages(html: string, images: ArticleImage[], mode: 'restore' | 'style-inlining' = 'restore'): string {
  if (!images.length) return html;
  const byToken = new Map(images.map(image => [image.placeholder, image]));
  const seen = new Set<string>();
  const edits: Array<{ start: number; end: number; html: string }> = [];
  const attribute = (name: string, value: string) =>
    ' ' + name + '="' + value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;') + '"';
  function visit(parent: DefaultTreeAdapterTypes.ParentNode): void {
    for (const node of parent.childNodes) {
      if ('tagName' in node && !['script', 'style', 'template'].includes(node.tagName)) visit(node);
      if (node.nodeName !== '#text' || !node.sourceCodeLocation) continue;
      const { startOffset, endOffset } = node.sourceCodeLocation;
      const raw = html.slice(startOffset, endOffset);
      for (const match of raw.matchAll(/WECHATIMGPH_\d+/g)) {
        const image = byToken.get(match[0]);
        if (!image) continue;
        if (seen.has(match[0])) throw new Error('Ambiguous image placeholder ' + match[0]);
        seen.add(match[0]);
        const src = attribute('src', mode === 'style-inlining' ? image.originalPath : image.localPath || image.originalPath);
        const appearance = mode === 'style-inlining'
          ? attribute('data-wechat-image-placeholder', image.placeholder)
          : attribute('style', image.style ?? 'display: block; width: 100%; margin: 1.5em auto;');
        const alt = image.alt === undefined ? '' : attribute('alt', image.alt);
        const start = startOffset + match.index!;
        edits.push({ start, end: start + match[0].length, html: '<img' + src + alt + appearance + '>' });
      }
    }
  }
  visit(parseFragment(html, { sourceCodeLocationInfo: true }));
  const missing = images.find(image => !seen.has(image.placeholder));
  if (missing) throw new Error('Missing image placeholder for ' + missing.originalPath);
  let end = 0;
  const parts = [];
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    parts.push(html.slice(end, edit.start), edit.html);
    end = edit.end;
  }
  return parts.join('') + html.slice(end);
}

export function prepareArticleImages(input: string, htmlFile: string, provided: ArticleImage[] = []) {
  const html = articleHtmlBody(input);
  const base = pathToFileURL(path.resolve(htmlFile)).href;
  const prefix = 'WECHATIMG_' + randomUUID() + '_';
  const images: ArticleImage[] = [];
  const consumed = new Set<ArticleImage>();
  let prepared = '';
  let offset = 0;
  for (const el of imageElements(html)) {
    const srcset = el.attrs.find(attr => attr.name === 'srcset')?.value ?? '';
    if (srcsetCandidates(srcset).some(({ url }) => new URL(url, base).protocol === 'file:' && !url.startsWith('//'))) {
      throw new Error('Local srcset variants require the API route or a single img src in browser input');
    }
    if (el.tagName !== 'img') continue;
    const src = el.attrs.find(attr => attr.name === 'src')?.value.trim();
    if (!src) throw new Error('Body image is missing its source');
    const local = el.attrs.find(attr => attr.name === 'data-local-path')?.value;
    if (src.startsWith('//') || /^https?:/i.test(src)) continue;
    const mapping = provided.find(image => image.placeholder === src);
    if (mapping) consumed.add(mapping);
    const url = new URL(src, base);
    if (!mapping && !local && url.protocol !== 'file:') continue;
    const localPath = mapping?.localPath ?? (local ? path.resolve(path.dirname(htmlFile), local) : fileURLToPath(url));
    const placeholder = prefix + images.length + '_END';
    images.push({ originalPath: src, localPath, placeholder });
    const location = el.sourceCodeLocation!;
    prepared += html.slice(offset, location.startOffset) + placeholder;
    offset = location.endOffset;
  }
  images.push(...provided.filter(image => !consumed.has(image)));
  return { html: prepared + html.slice(offset), images };
}
