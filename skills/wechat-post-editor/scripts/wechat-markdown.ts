import { unified } from 'unified';
import remarkParse from 'remark-parse';
import type { RootContent, Root } from 'mdast';
import { parseYaml } from './wechat-yaml.ts';
import { extractTitleFromMarkdown, stripWrappingQuotes } from 'baoyu-md/src/content.ts';

import { replaceMarkdownImagesWithPlaceholders as replaceImages } from 'baoyu-md/src/images.ts';


export function parseFrontmatter(content: string) {
  const plain = { frontmatter: {} as Record<string, string>, body: content };
  const opening = /^\s*---[^\S\r\n]*\r?\n/.exec(content);
  if (!opening) return plain;
  const remainder = content.slice(opening[0].length);
  const closing = /^---[ \t]*\r?$(?:\n)?/m.exec(remainder);
  const raw = closing ? remainder.slice(0, closing.index) : remainder;
  const first = raw.split(/\r?\n/).map(line => line.trim()).find(line => line && !line.startsWith('#'));
  const looksLikeMetadata = first && (/^[^:]+:(?:\s|$)/.test(first) || first.startsWith('{'));
  if (!closing) {
    if (looksLikeMetadata) throw new Error('Unclosed article frontmatter');
    return plain;
  }
  if (first && !looksLikeMetadata) return plain;
  const fields = parseYaml(raw) ?? {};
  if (typeof fields !== 'object' || Array.isArray(fields)) throw new Error('Article metadata must be a mapping');
  const frontmatter: Record<string, string> = Object.create(null);
  for (const [key, value] of Object.entries(fields)) {
    if (typeof value === 'string') frontmatter[key] = stripWrappingQuotes(value);
    else if (value != null && ['sourceUrl', 'contentSourceUrl', 'content_source_url'].includes(key)) throw new Error('Invalid source URL field: ' + key);
    else if (['original', 'content_source', 'collection'].includes(key)) throw new Error('Invalid declaration field: ' + key);
    else if (key === 'series') throw new Error('Invalid series field: expected a series name');
  }
  return { frontmatter, body: remainder.slice(closing.index + closing[0].length) };
}

export function removeDuplicateArticleTitle(markdown: string, titles: string[]): string {
  const first = unified().use(remarkParse).parse(markdown).children[0];
  if (first?.type !== 'heading' || first.depth > 2 || !first.position) return markdown;
  const { start, end } = first.position;
  const heading = extractTitleFromMarkdown(markdown.slice(start.offset, end.offset));
  if (!heading || !titles.includes(heading)) return markdown;
  return markdown.slice(0, start.offset) + markdown.slice(end.offset);
}

export function replaceMarkdownImagesWithPlaceholders(markdown: string, prefix: string) {
  const tree = unified().use(remarkParse).parse(markdown);
  const definitions = new Map<string, string>();
  const edits: Array<{start: number; end: number; originalPath: string; alt: string}> = [];
  function visit(node: Root | RootContent, collect: boolean): void {
    if (!collect && node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
    if (collect && node.position) {
      const start = node.position.start.offset!, end = node.position.end.offset!;
      if (node.type === 'image' || node.type === 'imageReference') {
        const url = node.type === 'image' ? node.url : definitions.get(node.identifier);
        if (url) edits.push({start, end, originalPath: url, alt: node.alt ?? ''});
      } else if (node.type === 'text') {
        const raw = markdown.slice(start, end);
        for (const match of raw.matchAll(/(\\*)!\[\[([^\]\n]+)\]\]/g)) {
          if (match[1]!.length % 2) continue;
          const wiki = match[0].slice(match[1]!.length);
          const image = replaceImages(wiki, prefix).images[0];
          if (image) edits.push({start:start + match.index! + match[1]!.length, end:start + match.index! + match[0].length, originalPath:image.originalPath, alt:image.alt ?? ''});
        }
      }
    }
    if ('children' in node) node.children.forEach(child => visit(child, collect));
  }
  visit(tree, false);
  visit(tree, true);
  let offset = 0, rewritten = '';
  const images = edits.map(({start, end, originalPath, alt}, index) => {
    const placeholder = prefix + (index + 1);
    rewritten += markdown.slice(offset,start) + placeholder;
    offset = end;
    return {originalPath, alt, placeholder};
  });
  return {markdown: rewritten + markdown.slice(offset), images};
}
