import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { parseFragment, serialize, type DefaultTreeAdapterTypes } from 'parse5';
import { assertArticleReview, isEditorImageSeparator, wechatImageKey } from './wechat-article-review.ts';
import { parseContentSource } from './wechat-declarations.ts';
import { draftVisibility } from './wechat-draft-save.ts';
import { articleTitleExpression } from './wechat-editor-title.ts';
import { locateDraftCard, type EgoDraftPage, type EgoDraftTask } from './wechat-existing-ego.ts';
import { editorSelector } from './wechat-existing-editor.ts';
import { runEgoProgram } from './wechat-ego-run.ts';

type GroupEntry = { index: number; title: string };
type Article = { draftId: string; articleIndex?: number; account: string; title: string; originality: string; creationSource: string; html: string; group?: GroupEntry[] };
type NativeUrl = { from: string; to: string; imageFileId?: string };
type Options = { spaceId: number; pageLabel: string; accountSelector: string; originalTitle?: string; articleIndexSelector?: string; articleEntrySelector?: string; originalCardTitle?: string; savedCardTitle?: string; accountAlias?: string; declarationOverride?: { originality?: string; creationSource?: string }; nativeUrls?: NativeUrl[] };
type Stage = 'before-edit' | 'before-save' | 'after-save' | 'after-create';
type Receipt = { stage: Stage; pageLabel: string; previewPage?: string; widths?: number[]; original?: Article };
type PreviewPage = EgoDraftPage & {
  cdp(method: string, params: Record<string, unknown>): Promise<unknown>;
};
const readGroupIndex = `(node => node.getAttribute('data-msgindex') ?? node.getAttribute('data-index'))`;

function readArticle(page: EgoDraftPage, options: Options): Promise<Article> {
  const selector = JSON.stringify(options.accountSelector);
  const articleIndex = JSON.stringify(options.articleIndexSelector ?? '');
  return page.evaluate(`(() => {
    const visible = ${draftVisibility};
    const one = (selector, label, root = document) => {
      const nodes = Array.from(root.querySelectorAll(selector)).filter(visible);
      if (nodes.length !== 1) throw new Error('无法确认唯一的' + label);
      return nodes[0];
    };
    const url = new URL(location.href);
    if (url.origin !== 'https://mp.weixin.qq.com' || url.pathname !== '/cgi-bin/appmsg' || url.searchParams.get('action') !== 'edit') throw new Error('当前页面不是微信草稿编辑器');
    const body = one(${JSON.stringify(editorSelector)}, '正文编辑器');
    const account = one(${selector}, '公众号');
    if (body.contains(account) || account.contains(body)) throw new Error('公众号须由正文之外的控件确认');
    const original = one('#js_original', '原创设置');
    const source = one('#js_claim_source_area', '创作来源设置');
    const declared = Array.from(original.querySelectorAll('#js_original_open')).filter(visible);
    const type = Array.from((declared[0] || original).querySelectorAll('.js_type_explicit')).filter(visible);
    const label = Array.from(source.querySelectorAll('.js_claim_source_selected')).filter(visible);
    if (declared.length > 1 || type.length > 1 || label.length > 1) throw new Error('原创或创作来源显示有歧义');
    const originality = type[0]?.textContent.trim() || (!declared.length && Array.from(original.querySelectorAll('.js_unset_original_title')).some(visible) ? '未声明' : '');
    const creationSource = label[0]?.textContent.trim() || (Array.from(source.querySelectorAll('.lbl_content_desc_default')).some(el => visible(el) && ['未添加', '无需声明'].includes(el.textContent.trim())) ? '无需声明' : '');
    const selected = ${articleIndex} ? one(${articleIndex}, '选中的组内文章') : undefined;
    const index = selected ? ${readGroupIndex}(selected) : undefined;
    if (index !== undefined && (index === null || !/^\\d+$/.test(index))) throw new Error('无法确认选中的组内文章序号');
    const group = selected && Array.from(selected.parentElement.children).flatMap(entry => {
      const position = ${readGroupIndex}(entry);
      if (entry.localName !== selected.localName || position === null || !visible(entry)) return [];
      if (!/^\\d+$/.test(position)) throw new Error('无法确认组内文章目录');
      return [{ index: Number(position), title: (entry.innerText || '').replace(/[\\u00a0 \\t\\n\\r]+/g, ' ').trim() }];
    });
    if (group && new Set(group.map(entry => entry.index)).size !== group.length) throw new Error('组内文章序号不唯一');
    return { draftId: url.searchParams.get('appmsgid'), account: account.textContent.trim(), title: ${articleTitleExpression()}, originality, creationSource, html: body.innerHTML, articleIndex: index === undefined ? undefined : Number(index), group };
  })()`) as Promise<Article>;
}

function verifyArticleUpdate(expected: Article, actual: Article, original?: Article): void {
  assertArticleReview(expected, actual);
  if (original?.group) {
    const isSibling = (entry: GroupEntry) => entry.index !== expected.articleIndex;
    const before = original.group.filter(isSibling);
    const current = actual.group?.filter(isSibling);
    if (!current || before.length !== current.length || before.some((entry, index) => entry.index !== current[index]!.index || entry.title !== current[index]!.title)) {
      throw new Error('其他组内文章的标题、数量或顺序与原稿快照不一致');
    }
  }
}

async function selectGroupedArticle(page: EgoDraftPage, options: Options, index: number, title: string): Promise<void> {
  if (!options.articleIndexSelector || !options.articleEntrySelector) throw new Error('未配置可核对的组内条目和当前选中项');
  const selectors = JSON.stringify({ active: options.articleIndexSelector, entry: options.articleEntrySelector, editor: editorSelector });
  const agrees = await page.evaluate(`(() => {
    // 核对待切换的组内条目
    const selectors = ${selectors};
    const visible = ${draftVisibility};
    const active = Array.from(document.querySelectorAll(selectors.active)).filter(visible);
    const entry = Array.from(document.querySelectorAll(selectors.entry)).filter(visible);
    const body = document.querySelector(selectors.editor);
    if (active.length !== 1 || entry.length !== 1 || !body) return false;
    const candidate = entry[0];
    if (candidate.parentElement !== active[0].parentElement || candidate.localName !== active[0].localName ||
        ${readGroupIndex}(candidate) !== ${JSON.stringify(String(index))} || candidate.contains(body) || body.contains(candidate)) return false;
    const normalize = text => (text || '').replace(/[\\u00a0 \\t\\n\\r]+/g, ' ').trim();
    return [candidate, ...candidate.querySelectorAll('*')].some(node => visible(node) && normalize(node.textContent) === normalize(${JSON.stringify(title)}));
  })()`);
  if (agrees !== true) throw new Error('无法核对目标组内条目的序号和标题');
  const result = await page.click(options.articleEntrySelector, { label: 'Select the verified grouped article' });
  if (result?.dialog || result?.popups?.length) throw new Error('组内条目未在同一编辑页切换');
  await page.waitForFunction(`() => {
    const visible = ${draftVisibility};
    const selected = Array.from(document.querySelectorAll(${JSON.stringify(options.articleIndexSelector)})).filter(visible);
    return selected.length === 1 && ${readGroupIndex}(selected[0]) === ${JSON.stringify(String(index))} &&
      (${articleTitleExpression()})?.trim() === ${JSON.stringify(title)};
  }`, undefined, { timeout: 8000 });
}

type Node = DefaultTreeAdapterTypes.ChildNode;
const textBlocks = new Set(['p', 'li', 'blockquote', 'pre', 'td', 'th', 'tr', 'ul', 'ol', 'table']);

function normalizeText(value: string) { return value.replace(/\s+/g, ' ').trim(); }

function samePublishedLink(from: string, to: URL): boolean {
  let source: URL;
  try { source = new URL(from); } catch { return false; }
  return source.origin === 'https://mp.weixin.qq.com' && source.origin === to.origin && source.pathname === to.pathname && source.hash === to.hash &&
    (/^\/s\/[^/]+$/.test(source.pathname) || source.pathname === '/s' && ['__biz', 'mid', 'idx', 'sn'].every(key => !!source.searchParams.get(key))) &&
    [...source.searchParams.keys()].every(key => isDeepStrictEqual(source.searchParams.getAll(key), to.searchParams.getAll(key)));
}

export function assertSameApprovedArticle(approved: Article, effective: Article, changes: NativeUrl[] = []): void {
  const mapped = new Map<string, { destination: URL; imageFileId?: string }>();
  for (const { from, to, imageFileId } of changes) {
    const destination = new URL(to);
    if (!from.trim() || mapped.has(from) || destination.protocol !== 'https:' || destination.username || destination.password) throw new Error('原生链接映射无效或重复');
    if (imageFileId !== undefined && (typeof imageFileId !== 'string' || !/^[1-9]\d*$/.test(imageFileId) || !wechatImageKey(destination.href))) {
      throw new Error('微信图片编号无效');
    }
    mapped.set(from, { destination, imageFileId });
  }
  const found = new Set<string>();
  const root = parseFragment(approved.html);
  function visit(node: Node) {
    if (!('tagName' in node)) return;
    let fileId: string | undefined;
    for (const attr of node.attrs) {
      const mapping = mapped.get(attr.value);
      if (!mapping) continue;
      const { destination, imageFileId } = mapping;
      const image = node.tagName === 'img' && ['src', 'data-src', 'data-original'].includes(attr.name) && !!wechatImageKey(destination.href);
      const link = !imageFileId && node.tagName === 'a' && attr.name === 'href' && samePublishedLink(attr.value, destination);
      if (!image && !link) continue;
      if (fileId && imageFileId && fileId !== imageFileId) throw new Error('同一张配图的微信图片编号不一致');
      fileId ??= imageFileId;
      found.add(attr.value);
      attr.value = destination.href;
    }
    if (fileId) {
      const current = node.attrs.find(attr => attr.name === 'data-imgfileid');
      if (current) current.value = fileId;
      else node.attrs.push({ name: 'data-imgfileid', value: fileId });
    }
    node.childNodes.forEach(visit);
  }
  root.childNodes.forEach(visit);
  if (found.size !== mapped.size) throw new Error('确认稿中未找到每个允许转换的原生图片或文章链接');
  assertArticleReview({ ...approved, html: serialize(root) }, effective);
}

function previewContent(html: string) {
  const tables: unknown[] = [];
  const images: { offset: number; context: string; source: string; id?: string }[] = [];
  const links: { offset: number; text: string; href: string }[] = [];
  const structure: unknown[] = [];
  // WeChat can rewrap an element or insert whitespace without moving it through the article text.
  let textOffset = 0;
  function visit(node: Node, enclosing: string[] = []): string {
    if ('value' in node) {
      textOffset += node.value.replace(/\s+/g, '').length;
      return node.value;
    }
    if (!('tagName' in node) || ['script', 'style', 'template'].includes(node.tagName) || node.attrs.some(a => a.name === 'hidden')) return '';
    const attrs = new Map(node.attrs.map(a => [a.name, a.value]));
    const offset = textOffset;
    if (node.tagName === 'br') return '\n';
    if (node.tagName === 'img') {
      if (isEditorImageSeparator(attrs)) return '';
      const raw = attrs.get('data-src') || attrs.get('src') || '';
      const nativeSource = wechatImageKey(raw);
      const fileId = attrs.get('data-imgfileid');
      let source = raw;
      try {
        const url = new URL(raw, 'https://mp.weixin.qq.com');
        source = nativeSource ?? url.href;
      } catch { /* Preserve unrecognized source for exact comparison. */ }
      images.push({ offset, context: enclosing.join('/'), source, id: nativeSource && fileId && /^[1-9]\d*$/.test(fileId) ? fileId : undefined });
    }
    const context = ['blockquote', 'ul', 'ol', 'li', 'table'].includes(node.tagName) ? [...enclosing, node.tagName] : enclosing;
    const content = node.childNodes.map(child => visit(child, context)).join('');
    const text = normalizeText(content);
    const href = attrs.get('href');
    if (node.tagName === 'a' && href && text) links.push({ offset, text, href });
    if (['table', 'tr', 'td', 'th'].includes(node.tagName)) tables.push([node.tagName, attrs.get('rowspan') ?? '1', attrs.get('colspan') ?? '1', text]);
    const heading = /^h[1-6]$/.test(node.tagName);
    if (text && (['p', 'li', 'blockquote'].includes(node.tagName) || heading)) {
      const breaks = node.childNodes.filter(child => child.nodeName === 'br').length;
      structure.push([node.tagName, text, breaks]);
    }
    return textBlocks.has(node.tagName) || heading ? `\n${content}\n` : content;
  }
  const text = normalizeText(parseFragment(html).childNodes.map(node => visit(node)).join(''));
  return { text, tables, images, structure, links };
}

const previewSnapshot = `(() => ({ title: document.querySelector('#activity-name')?.textContent.trim(), html: document.querySelector('#js_content')?.innerHTML }))()`;

// Evaluated in the WeChat preview. The approved markup stays in an inert template.
const previewStyleDifferences = String.raw`function previewStyleDifferences(html) {
  const approved = document.createElement('template');
  approved.innerHTML = html;
  const preview = document.querySelector('#js_content');
  const contentTags = 'h1,h2,h3,h4,h5,h6,p,li,blockquote,figcaption,th,td,pre,img';
  const tags = contentTags + ',section,div,ul,ol,figure,table,caption,hr,code,i,em,strong,span';
  const sides = ['top', 'right', 'bottom', 'left'];
  const properties = [
    'display', 'box-sizing', 'width', 'max-width', 'min-width', 'height', 'max-height', 'min-height',
    'text-align', 'font-size', 'font-family', 'font-style', 'line-height', 'font-weight', 'letter-spacing',
    'color', 'background-color', 'white-space', 'overflow-wrap', 'word-break', 'table-layout', 'border-collapse',
    'list-style-type', 'vertical-align', 'object-fit', 'text-indent',
    ...sides.flatMap(side => ['margin-' + side, 'padding-' + side, ...['width', 'style', 'color'].map(part => 'border-' + side + '-' + part)]),
    ...['top-left', 'top-right', 'bottom-left', 'bottom-right'].map(corner => 'border-' + corner + '-radius'),
  ];
  const collect = root => Array.from(root.querySelectorAll(tags))
    .filter(el => el.textContent?.trim() || el.matches('img,hr,table,th,td') || !!el.querySelector('img,hr,table'))
    .filter(el => !el.matches('img.ProseMirror-separator') || ['src', 'data-src', 'data-original'].some(name => el.getAttribute(name)));
  const inlineRanges = root => {
    const ranges = new WeakMap();
    let offset = 0;
    function visit(node) {
      if (node.nodeType === 3) {
        offset += node.textContent.replace(/\s+/g, '').length;
        return;
      }
      if (node.nodeType === 1 && node.matches('script,style,template,[hidden]')) return;
      const start = offset;
      for (const child of node.childNodes) visit(child);
      if (node.nodeType === 1 && offset > start && node.matches('span,code,i,em,strong')) {
        ranges.set(node, node.localName + ':' + start + ':' + offset);
      }
    }
    visit(root);
    return ranges;
  };
  const approvedRanges = inlineRanges(approved.content);
  const previewRanges = inlineRanges(preview);
  const displayed = new Map();
  for (const item of collect(preview)) {
    const key = previewRanges.get(item) ?? item.localName;
    const nodes = displayed.get(key) ?? [];
    nodes.push(item);
    displayed.set(key, nodes);
  }

  let colorContext;
  const canonicalColor = value => {
    let normalized = value.replace(/\s/g, '').toLowerCase();
    if (normalized === 'transparent') return 'rgba(0,0,0,0)';
    if (/^[a-z]+$/.test(normalized) && globalThis.CSS?.supports('color', normalized)) {
      colorContext ??= document.createElement('canvas').getContext('2d');
      if (colorContext) {
        colorContext.fillStyle = normalized;
        normalized = colorContext.fillStyle.replace(/\s/g, '').toLowerCase();
      }
    }
    if (/^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/.test(normalized)) {
      const digits = normalized.length === 4 ? normalized.slice(1).replace(/(.)/g, '$1$1') : normalized.slice(1);
      return 'rgb(' + digits.match(/../g).map(part => parseInt(part, 16)).join(',') + ')';
    }
    return normalized;
  };
  const aligned = (value, direction) => {
    if (value === 'start') return direction === 'rtl' ? 'right' : 'left';
    if (value === 'end') return direction === 'rtl' ? 'left' : 'right';
    return value;
  };
  const weight = value => value === 'bold' ? '700' : value === 'normal' ? '400' : value;
  const fontFamily = value => value.replace(/["']/g, '').replace(/\s*,\s*/g, ',').toLowerCase();
  const computed = new WeakMap();
  const styleOf = element => {
    if (!element) return undefined;
    if (!computed.has(element)) computed.set(element, getComputedStyle(element));
    return computed.get(element);
  };
  const hidden = (element, readStyle) => {
    let visibility;
    for (let node = element; node; node = node.parentElement) {
      const style = readStyle(node);
      visibility ||= style.getPropertyValue('visibility');
      if (node.hasAttribute('hidden') || style.getPropertyValue('display') === 'none' ||
          style.getPropertyValue('content-visibility') === 'hidden' || parseFloat(style.getPropertyValue('opacity')) === 0) return true;
    }
    return visibility === 'hidden' || visibility === 'collapse';
  };
  const dimension = (value, property, shown) => {
    const match = /^(-?(?:\d+(?:\.\d+)?|\.\d+))(px|em|rem|%)?$/.exec(value);
    if (!match) return undefined;
    const number = Number(match[1]);
    const unit = match[2];
    if (unit === 'px' || number === 0) return number;
    if (unit === 'rem') return number * parseFloat(styleOf(document.documentElement).getPropertyValue('font-size'));
    const needsFont = unit === 'em' || (unit === '%' && ['font-size', 'line-height'].includes(property)) || (!unit && property === 'line-height');
    if (needsFont) {
      const basis = property === 'font-size' ? shown.parentElement : shown;
      return number * parseFloat(styleOf(basis)?.getPropertyValue('font-size')) / (unit === '%' ? 100 : 1);
    }
    return undefined;
  };
  const same = (property, wanted, shown, actual, typed) => {
    const value = actual.getPropertyValue(property) || '';
    if (property === 'text-align') return aligned(wanted, actual.direction) === aligned(value, actual.direction);
    if (property === 'font-weight') return weight(wanted) === weight(value);
    if (property === 'font-family') return fontFamily(wanted) === fontFamily(value);
    if (property.endsWith('color')) return canonicalColor(wanted) === canonicalColor(value);
    // For box sizes the typed computed value retains percentages and auto instead of viewport-specific pixels.
    const computedValue = /^(?:(?:max-|min-)?(?:width|height)|margin-|padding-)/.test(property)
      ? (typed?.get(property)?.toString() || value) : value;
    if (wanted === computedValue) return true;
    const expectedSize = dimension(wanted, property, shown);
    const observedSize = dimension(computedValue, property, shown);
    return Number.isFinite(expectedSize) && Number.isFinite(observedSize) && Math.abs(expectedSize - observedSize) < 0.3;
  };

  const positions = new Map();
  const differences = [];
  for (const element of collect(approved.content)) {
    const tag = element.localName;
    const index = positions.get(tag) ?? 0;
    positions.set(tag, index + 1);
    const range = approvedRanges.get(element);
    const candidates = range ? (displayed.get(range) ?? []) : (displayed.get(tag)?.slice(index, index + 1) ?? []);
    const shown = candidates[0];
    if (element.matches(contentTags) && !hidden(element, node => node.style) && (!shown || hidden(shown, styleOf))) {
      differences.push(tag + ' ' + (index + 1) + ' not visible');
      continue;
    }
    const rules = properties.flatMap(property => {
      const value = (element.style.getPropertyValue(property) || '').trim();
      return value && !/^(?:inherit|initial|unset|revert|currentcolor|bolder|lighter|match-parent|var\()/i.test(value) ? [[property, value]] : [];
    });
    if (!rules.length) continue;
    if (!shown) {
      differences.push(tag + ' ' + (index + 1) + ' missing');
      continue;
    }
    const mismatches = candidates.map(candidate => {
      const actual = styleOf(candidate);
      const typed = candidate.computedStyleMap?.();
      return rules.filter(([property, value]) => !same(property, value, candidate, actual, typed));
    });
    const closest = mismatches.reduce((best, current) => current.length < best.length ? current : best);
    for (const [property] of closest) {
      differences.push(tag + ' ' + (index + 1) + ' ' + property);
    }
  }
  return differences;
}`;

const previewLayout = `(() => {
  const body = document.querySelector('#js_content');
  const bounds = body.getBoundingClientRect();
  const images = [...body.querySelectorAll('img')].flatMap((img, index) => {
    const box = img.getBoundingClientRect();
    return img.complete && img.naturalWidth > 0 && box.width > 0 && box.height > 0 ? [] : [index];
  });
  const overflow = [...body.querySelectorAll('section,div,h1,h2,h3,h4,h5,h6,p,blockquote,li,a,table,th,td,figure,figcaption,img,pre,code')].filter(node => {
    const box = node.getBoundingClientRect();
    if (box.width <= 0) return false;
    const verticalClip = node.clientHeight > 0 && node.scrollHeight > node.clientHeight + 2 && ['hidden', 'clip'].includes(getComputedStyle(node).overflowY);
    return verticalClip || box.left < bounds.left - 2 || box.right > bounds.right + 2 || (node.clientWidth > 0 && node.scrollWidth > node.clientWidth + 2);
  }).map(node => node.localName);
  if (bounds.width <= 0 || body.scrollWidth > body.clientWidth + 2 || bounds.right > document.documentElement.clientWidth + 2) overflow.unshift('body');
  return { width: document.documentElement.clientWidth, images, overflow };
})()`;

function samePreviewLinks(wanted: ReturnType<typeof previewContent>['links'], observed: ReturnType<typeof previewContent>['links']): boolean {
  let index = 0;
  for (const link of wanted) {
    const current = observed[index];
    if (current?.text === link.text && current.offset === link.offset) {
      index++;
      if (current.href === link.href) continue;
      try { if (samePublishedLink(link.href, new URL(current.href))) continue; }
      catch { /* Relative or unrecognized destinations must match exactly. */ }
      return false;
    }
    try {
      const external = new URL(link.href);
      if (external.origin !== 'https://mp.weixin.qq.com' && ['https:', 'http:'].includes(external.protocol) && new URL(link.text).href === external.href) continue;
    } catch { /* A named, relative or otherwise non-URL link must remain clickable. */ }
    return false;
  }
  return index === observed.length;
}

function samePreviewBody(expected: string, rendered: string): boolean {
  const { images: wanted, links: wantedLinks, ...expectedContent } = previewContent(expected);
  const { images: observed, links: observedLinks, ...renderedContent } = previewContent(rendered);
  return isDeepStrictEqual(expectedContent, renderedContent) && wanted.length === observed.length &&
    wanted.every((image, index) => {
      const current = observed[index]!;
      return image.offset === current.offset && image.context === current.context &&
        (image.id && current.id ? image.id === current.id : image.source === current.source);
    }) && samePreviewLinks(wantedLinks, observedLinks);
}

async function checkPreview(page: PreviewPage, expected: Article): Promise<number[]> {
  await page.waitForSelector('#js_content', { state: 'visible', timeout: 10_000 });
  const url = new URL(await page.url());
  if (url.origin !== 'https://mp.weixin.qq.com' || url.pathname !== '/s' && !url.pathname.startsWith('/s/')) throw new Error('未打开微信实际预览');
  const rendered = await page.evaluate(previewSnapshot) as { title?: string; html?: string };
  if (rendered.title !== expected.title || !rendered.html || !samePreviewBody(expected.html, rendered.html)) {
    throw new Error('微信预览的标题、内容、表格、配图或引用链接与已核对的编辑器不一致');
  }
  const widths = [320, 390, 1024];
  try {
    for (const width of widths) {
      await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 920, deviceScaleFactor: 1, mobile: width < 500 });
      const measure = () => page.evaluate(previewLayout) as Promise<{ width: number; images: number[]; overflow: string[] }>;
      let layout = await measure();
      if (Math.abs(layout.width - width) > 2) throw new Error(`${width}px 预览视口未生效`);
      for (const index of layout.images) {
        await page.evaluate(`document.querySelectorAll('#js_content img')[${index}]?.scrollIntoView({block:'center'})`);
        await page.waitForFunction(`index => { const img = document.querySelectorAll('#js_content img')[index]; return img?.complete && img.naturalWidth > 0; }`, index, { timeout: 3500 }).catch(() => undefined);
      }
      if (layout.images.length) layout = await measure();
      if (layout.images.length) throw new Error(`${width}px 预览有配图未加载或不可见`);
      if (layout.overflow.length) throw new Error(`${width}px 预览出现裁切或横向溢出 ${layout.overflow.join(', ')}`);
      const differences = await page.evaluate(`(${previewStyleDifferences})(${JSON.stringify(expected.html)})`) as string[];
      if (!Array.isArray(differences)) throw new Error('无法核对微信预览样式');
      if (differences.length) throw new Error(`${width}px 微信预览样式与确认稿不一致 ${differences.slice(0, 5).join(', ')}`);
    }
  } finally {
    await page.cdp('Emulation.clearDeviceMetricsOverride', {});
  }
  return widths;
}

export async function runEgoArticleCheck(task: EgoDraftTask, options: Options, stage: Stage, expected: Article, original?: Article): Promise<Receipt> {
  assertArticleReview(expected, expected);
  if (stage === 'before-save') {
    const page = task.page(options.pageLabel);
    verifyArticleUpdate(expected, await readArticle(page, options), original);
    return { stage, pageLabel: page.label };
  }
  if (stage === 'before-edit' && !options.originalTitle) throw new Error('缺少用于核对的原草稿标题');
  const articleTitle = stage === 'before-edit' ? options.originalTitle! : expected.title;
  const title = (stage === 'before-edit' ? options.originalCardTitle : options.savedCardTitle) ?? articleTitle;
  const dashboard = await task.newPage();
  const target = { id: expected.draftId, protectedPageLabel: options.pageLabel };
  const reopen = async () => {
    const card = await locateDraftCard(task, dashboard, title, target);
    const editor = await card.edit();
    if (editor.label === options.pageLabel) throw new Error('草稿箱重用了原来的编辑页');
    await editor.waitForSelector(editorSelector, { state: 'visible', timeout: 10_000 });
    let actual = await readArticle(editor, options);
    if (actual.draftId !== expected.draftId || actual.account !== expected.account) throw new Error('重开的草稿 ID 或公众号与确认目标不一致');
    if (expected.articleIndex !== undefined && actual.articleIndex !== expected.articleIndex) {
      await selectGroupedArticle(editor, options, expected.articleIndex, articleTitle);
      actual = await readArticle(editor, options);
    }
    return { card, editor, actual };
  };
  let reopened = await reopen();
  if (stage === 'before-edit') {
    const { editor, actual } = reopened;
    if (actual.draftId !== expected.draftId || actual.account !== expected.account || actual.title !== options.originalTitle || actual.articleIndex !== expected.articleIndex) throw new Error('原草稿的公众号、草稿 ID、标题或组内文章与确认目标不一致');
    if (!actual.originality || !actual.creationSource) throw new Error('原稿原创类型或创作来源无法读取');
    return { stage, pageLabel: editor.label, original: actual };
  }
  for (let attempt = 0; ; attempt++) {
    try { verifyArticleUpdate(expected, reopened.actual, original); break; }
    catch (error) {
      const { group, ...article } = reopened.actual;
      const current = original?.group === undefined ? article : reopened.actual;
      if (attempt >= 2 || !isDeepStrictEqual(original, current)) throw error;
      if (reopened.editor.label !== dashboard.label) await reopened.editor.close();
      await new Promise(resolve => setTimeout(resolve, 800));
      reopened = await reopen();
    }
  }
  try {
    const { editor, actual } = reopened;
    const card = editor.label === dashboard.label ? await locateDraftCard(task, dashboard, title, target) : reopened.card;
    const preview = await card.preview(expected.articleIndex !== undefined && expected.articleIndex > 0 ? expected.title : undefined) as PreviewPage;
    const widths = await checkPreview(preview, actual);
    return { stage, pageLabel: editor.label, previewPage: preview.label, widths };
  } catch (error) {
    throw new Error(`草稿箱编辑器回读通过。${error instanceof Error ? error.message : '微信实际预览检查失败'}`);
  }
}

const resultPrefix = 'WECHAT_EGO_ARTICLE_CHECK ';

function writePreparedReceipt(file: string, digest: string, previousDigest: string): void {
  try { writeFileSync(file, JSON.stringify({ digest }), { mode: 0o600, flag: 'wx' }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    if (![digest, previousDigest].includes(JSON.parse(readFileSync(file, 'utf8')).digest)) throw new Error('保存前已核对另一份成稿，请先确认保存结果和待提交版本');
  }
}

declare const egoArticleCheckRequest: { options: Options; stage: Stage; expected: Article; original?: Article } | undefined;
declare const taskSpace: (id: number) => Promise<EgoDraftTask>;

if (typeof egoArticleCheckRequest !== 'undefined') {
  try {
    const { options, stage, expected, original } = egoArticleCheckRequest;
    const result = await runEgoArticleCheck(await taskSpace(options.spaceId), options, stage, expected, original);
    console.log(resultPrefix + JSON.stringify(result));
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Ego 核对失败';
    console.log(resultPrefix + JSON.stringify({ status: 'stopped', message: message.replace(/https?:\/\/\S+/g, '[URL]') }));
    process.exitCode = 1;
  }
} else if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [stage, configPath, expectedPath, baselinePath] = process.argv.slice(2);
    const stages = ['before-edit', 'before-save', 'after-save', 'after-create'] as const;
    if (!stages.some(value => stage === value) || !configPath || !expectedPath ||
        (stage === 'after-create' ? process.argv.length !== 5 : !baselinePath || !path.isAbsolute(baselinePath) || process.argv.length !== 6)) {
      throw new Error('用法：wechat-ego-article-check.ts <before-edit|before-save|after-save> <配置.json> <确认成稿.json> <原稿快照绝对路径>，或 after-create <配置.json> <确认成稿.json>');
    }
    const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
    const options = read(configPath) as Options;
    if (!Number.isSafeInteger(options?.spaceId) || options.spaceId < 1 || !/^p[1-9]\d*$/.test(options.pageLabel) || typeof options.accountSelector !== 'string' || !options.accountSelector.trim()) {
      throw new Error('缺少有效的 Ego spaceId、pageLabel 或 accountSelector');
    }
    if (stage !== 'after-create' && (typeof options.originalTitle !== 'string' || !options.originalTitle.trim())) throw new Error('缺少用于核对的 originalTitle');
    const expected = read(expectedPath) as Article;
    assertArticleReview(expected, expected);
    const { browserAccountName, loadWechatExtendConfig, resolveAccount } = await import('./wechat-extend-config.ts');
    const preferences = loadWechatExtendConfig();
    const account = resolveAccount(preferences, options.accountAlias);
    const nickname = browserAccountName(preferences, account);
    if (nickname && nickname !== expected.account) throw new Error('成稿的公众号与已选配置不一致');
    const defaultOriginal = account.default_original === undefined ? undefined : account.default_original ? '文字原创' : '未声明';
    const originality = options.declarationOverride?.originality ?? defaultOriginal;
    const creationSource = parseContentSource(options.declarationOverride?.creationSource ?? account.default_content_source);
    if (originality !== undefined && expected.originality !== originality) throw new Error('成稿原创类型与该账号的默认值或单篇覆盖不一致');
    if (creationSource !== undefined && parseContentSource(expected.creationSource) !== creationSource) throw new Error('成稿创作来源与该账号的默认值或单篇覆盖不一致');
    const target = { draftId: expected.draftId, account: expected.account, articleIndex: expected.articleIndex, title: expected.title };
    const preparedPath = `${baselinePath}.prepared`;
    const digest = createHash('sha256').update(JSON.stringify([
      expected.draftId, expected.account, expected.articleIndex, expected.title, expected.originality, parseContentSource(expected.creationSource), expected.html,
    ])).digest('hex');
    const previousDigest = createHash('sha256').update(JSON.stringify(expected)).digest('hex');
    let original: Article | undefined;
    if (stage === 'before-save' || stage === 'after-save') {
      const before = read(baselinePath!);
      if (!isDeepStrictEqual(before.target, JSON.parse(JSON.stringify(target))) || before.original?.title !== options.originalTitle || before.spaceId !== options.spaceId) throw new Error('请用相同公众号、草稿、标题和 Ego 空间的原稿快照核对');
      if (before.pageLabel !== options.pageLabel) throw new Error('请使用从草稿箱打开并记录在原稿快照中的编辑页');
      assertSameApprovedArticle(before.approved, expected, options.nativeUrls);
      original = before.original as Article;
      if (stage === 'after-save') {
        if (![digest, previousDigest].includes(read(preparedPath).digest)) throw new Error('成稿与保存前通过的版本不同');
      }
    }
    const result = runEgoProgram<Receipt>(new URL('./wechat-ego-article-check.ts', import.meta.url), 'egoArticleCheckRequest', { options, stage, expected, original }, resultPrefix);
    if (result?.stage !== stage || !/^p[1-9]\d*$/.test(result.pageLabel)) throw new Error('Ego 未返回对应阶段的有效回执');
    if (stage === 'before-edit') {
      if (!result.original) throw new Error('Ego 未返回原稿快照');
      writeFileSync(baselinePath!, JSON.stringify({ target, original: result.original, approved: expected, spaceId: options.spaceId, pageLabel: result.pageLabel }), { mode: 0o600, flag: 'wx' });
    } else if (stage === 'before-save') {
      writePreparedReceipt(preparedPath, digest, previousDigest);
    } else if (!result.previewPage || !isDeepStrictEqual(result.widths, [320, 390, 1024])) {
      throw new Error('Ego 未完成微信实际预览检查');
    }
    const { original: _original, ...publicReceipt } = result;
    console.log(JSON.stringify(publicReceipt));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Ego 文章核对失败');
    process.exitCode = 1;
  }
}
