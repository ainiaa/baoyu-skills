import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5';
import { parseContentSource } from './wechat-declarations.ts';

type Node = DefaultTreeAdapterTypes.ChildNode;
type ArticleNode = string | { tag: string; attrs: [string, string][]; children: ArticleNode[] };

const presentationAttrs = new Set([
  'style', 'class', 'align', 'hidden', 'aria-hidden', 'dir', 'start', 'reversed', 'value',
  'colspan', 'rowspan', 'scope', 'width', 'height', 'src', 'srcset', 'sizes', 'data-src', 'data-original',
  'data-ratio', 'data-w', 'data-width', 'data-height', 'data-imgfileid', 'alt', 'href', 'title', 'cite',
]);
const structuralParents = new Set(['', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'colgroup', 'ol', 'ul']);
const nonContentTags = new Set(['script', 'style', 'template']);
const imageSources = ['src', 'data-src', 'data-original'];

export function wechatImageKey(value: string): string | undefined {
  let url: URL;
  try { url = new URL(value, 'https://mp.weixin.qq.com'); } catch { return undefined; }
  if (!/^mmbiz\.(qpic|qlogo)\.cn$/.test(url.hostname) || url.protocol !== 'https:' || url.username || url.password) return undefined;
  url.pathname = url.pathname.replace(/^(\/(?:sz_)?mmbiz_(?:png|jpg|gif|webp)\/[^/]+)\/\d+$/, '$1/0');
  for (const key of ['wx_fmt', 'from', 'wxfrom', 'wx_lazy', 'tp', 'wx_co']) url.searchParams.delete(key);
  return url.href;
}

export function isEditorImageSeparator(attrs: Map<string, string>): boolean {
  return !!attrs.get('class')?.split(/\s+/).includes('ProseMirror-separator') && !imageSources.some(key => attrs.get(key));
}

function styleValue(value: string): string {
  return value.trim().replace(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|;\s+/g, (_match, quoted) => quoted ?? ';').replace(/;$/, '');
}

function collectReferenceTargets(nodes: Node[], targets = new Set<string>()): Set<string> {
  for (const node of nodes) {
    if (!('tagName' in node)) continue;
    const href = node.tagName === 'a' && node.attrs.find(attr => attr.name === 'href')?.value;
    if (href && href.startsWith('#') && href.length > 1) {
      const target = href.slice(1);
      try { targets.add(decodeURIComponent(target)); }
      catch { targets.add(target); }
    }
    collectReferenceTargets(node.childNodes, targets);
  }
  return targets;
}

function articleNodes(nodes: Node[], targets: Set<string>, parent = ''): ArticleNode[] {
  return nodes.flatMap<ArticleNode>(node => {
    if ('value' in node) {
      return structuralParents.has(parent) && !node.value.trim() ? [] : [node.value];
    }
    if (!('tagName' in node)) return [];
    const imageAttrs = node.tagName === 'img' ? new Map(node.attrs.map(({ name, value }) => [name, value])) : undefined;
    if (imageAttrs && isEditorImageSeparator(imageAttrs)) return [];
    const urls = imageAttrs ? imageSources.map(key => imageAttrs.get(key)).filter((value): value is string => !!value) : [];
    const keys = urls.map(wechatImageKey);
    const nativeImage = keys.length > 0 && keys.every(Boolean);
    const attrs = node.attrs
      .filter(({ name, value }) => presentationAttrs.has(name) ||
        ((name === 'id' || (name === 'name' && node.tagName === 'a')) && targets.has(value)))
      .filter(({ name }) => !nativeImage || !imageSources.includes(name))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(({ name, value }): [string, string] => [name, name === 'style' ? styleValue(value) : value]);
    if (nativeImage) attrs.push(['src', [...new Set(keys)].sort().join('\n')]);
    return [{ tag: node.tagName, attrs, children: articleNodes(node.childNodes, targets, node.tagName) }];
  });
}

function hasContent(nodes: ArticleNode[]): boolean {
  return nodes.some(node => {
    if (typeof node === 'string') return !!node.trim();
    if (nonContentTags.has(node.tag) || node.attrs.some(([key]) => key === 'hidden')) return false;
    const image = node.tag === 'img' && node.attrs.some(([key, value]) => ['src', 'data-src', 'data-original'].includes(key) && !!value.trim());
    return image || hasContent(node.children);
  });
}

const fields = {
  draftId: '草稿 ID', account: '公众号', title: '标题', originality: '原创类型', creationSource: '创作来源', html: '正文 HTML',
};

function snapshot(input: unknown) {
  const value = input as Partial<Record<keyof typeof fields | 'articleIndex', unknown>> | null | undefined;
  const field = (name: keyof typeof fields): string => {
    const text = value?.[name];
    if (typeof text !== 'string' || !text.trim()) throw new Error(`缺少可核对的${fields[name]}`);
    return text.trim();
  };
  const draftId = field('draftId');
  if (!/^[1-9]\d*$/.test(draftId)) throw new Error('草稿 ID 无效');
  const articleIndex = value?.articleIndex;
  if (articleIndex !== undefined && (typeof articleIndex !== 'number' || !Number.isSafeInteger(articleIndex) || articleIndex < 0)) {
    throw new Error('组内文章序号无效');
  }
  const account = field('account');
  const title = field('title');
  const originality = field('originality');
  const creationSource = parseContentSource(field('creationSource'));
  const nodes = parseFragment(field('html')).childNodes;
  const body = articleNodes(nodes, collectReferenceTargets(nodes));
  if (!hasContent(body)) throw new Error('正文为空');
  return { draftId, articleIndex, account, title, originality, creationSource, body };
}

export function assertArticleReview(expected: unknown, observed: unknown): void {
  const wanted = snapshot(expected);
  const actual = snapshot(observed);
  for (const field of ['draftId', 'account', 'title', 'originality', 'creationSource'] as const) {
    if (actual[field] !== wanted[field]) throw new Error(`${fields[field]}与待保存成稿不一致`);
  }
  if (wanted.articleIndex !== actual.articleIndex) throw new Error('组内文章与待保存成稿不一致');
  if (!isDeepStrictEqual(actual.body, wanted.body)) {
    throw new Error('正文、表格、配图或引用与待保存成稿不一致');
  }
}

function readSnapshot(file: string): unknown {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch { throw new Error('无法读取草稿快照 JSON'); }
}

if (process.argv[1] && import.meta.url.startsWith('file:') && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [expected, observed] = process.argv.slice(2);
    if (!expected || !observed || process.argv.length !== 4) {
      throw new Error('用法：wechat-article-review.ts <成稿快照.json> <待核对快照.json>');
    }
    assertArticleReview(readSnapshot(expected), readSnapshot(observed));
    console.log('草稿内容和声明比对通过。渲染排版须在 Ego 实际预览中核对。');
  } catch (error) {
    console.error(error instanceof Error ? error.message : '草稿快照比对失败');
    process.exitCode = 1;
  }
}
