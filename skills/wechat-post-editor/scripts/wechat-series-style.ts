import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHtmlDocument, inlineCss, loadCodeThemeCss, modifyHtmlStructure } from 'baoyu-md/src/html-builder.ts';
import type { HtmlDocumentMeta } from 'baoyu-md/src/types.ts';
import { imageElements, restoreMarkdownImages, type ArticleImage } from './wechat-html-images.ts';

export function loadSeriesStyle(selected?: string, declared?: string) {
  if (selected !== undefined && declared !== undefined && selected !== declared) {
    throw new Error('Conflicting series in --series and Markdown frontmatter');
  }
  const name = selected ?? declared;
  if (name === undefined) return undefined;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
    throw new Error('Invalid series name. Use lowercase letters, digits and hyphens.');
  }

  const directories = [
    path.join(process.cwd(), '.baoyu-skills', 'wechat-post-editor'),
    path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'baoyu-skills', 'wechat-post-editor'),
    path.join(os.homedir(), '.baoyu-skills', 'wechat-post-editor'),
  ];
  const builtin = fileURLToPath(new URL('../styles/', import.meta.url));
  const matches = new Set<string>();
  for (const directory of [...directories.map(root => path.join(root, 'styles')), builtin]) {
    const file = path.join(directory, name + '.css');
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) continue;
    if (!stat.isFile()) throw new Error('Series template must be a regular CSS file: ' + file);
    matches.add(fs.realpathSync(file));
  }
  if (!matches.size) throw new Error('Unknown series: ' + name);
  if (matches.size !== 1) throw new Error('Conflicting CSS templates for series: ' + name);
  const css = fs.readFileSync([...matches][0]!, 'utf8');
  if (!css.trim() || /<\/style|@import\b/i.test(css)) {
    throw new Error('Series template must contain self-contained CSS: ' + name);
  }
  return { name, css };
}

export async function renderSeriesHtml(meta: HtmlDocumentMeta, css: string, content: string, images: ArticleImage[]) {
  const document = buildHtmlDocument(meta, css, content, loadCodeThemeCss('github'));
  const styled = modifyHtmlStructure(await inlineCss(restoreMarkdownImages(document, images, 'style-inlining')));
  if (!images.length) return { html: styled, images };

  const styles = new Map<string, string | undefined>();
  const placeholders = new Set(images.map(image => image.placeholder));
  const fragments = [];
  let offset = 0;
  for (const element of imageElements(styled)) {
    if (element.tagName !== 'img') continue;
    const token = element.attrs.find(attr => attr.name === 'data-wechat-image-placeholder')?.value;
    if (!token || !placeholders.has(token)) continue;
    if (styles.has(token)) throw new Error('Ambiguous styled image placeholder ' + token);
    const location = element.sourceCodeLocation!;
    styles.set(token, element.attrs.find(attr => attr.name === 'style')?.value);
    fragments.push(styled.slice(offset, location.startOffset), token);
    offset = location.endOffset;
  }
  if (styles.size !== images.length) throw new Error('A Markdown image was lost while applying the series style');
  fragments.push(styled.slice(offset));
  return { html: fragments.join(''), images: images.map(image => ({ ...image, style: styles.get(image.placeholder) })) };
}
