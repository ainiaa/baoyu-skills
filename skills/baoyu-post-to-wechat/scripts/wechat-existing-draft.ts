import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5';
import { isDeepStrictEqual } from 'node:util';
import { open } from 'node:fs/promises';

export type DraftLink = { title: string; url: string };
export type DraftSnapshot = { id: string; body: string; html?: string; links: DraftLink[]; settings: Record<string, unknown> };
export type DraftAdapter = {
  read(): Promise<DraftSnapshot>;
  backup(snapshot: DraftSnapshot): Promise<void>;
  append(links: DraftLink[]): Promise<void>;
  save(): Promise<void>;
  reopen(before: DraftSnapshot): Promise<DraftSnapshot>;
};

const equal = isDeepStrictEqual;

export async function writeBackup(filename: string, snapshot: unknown): Promise<void> {
  const handle = await open(filename, 'wx', 0o600);
  try { await handle.writeFile(JSON.stringify(snapshot, null, 2), 'utf8'); await handle.sync(); }
  finally { await handle.close(); }
}

export function draftLinkHtml(links: DraftLink[]): string {
  const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
  return ['<p>往期文章</p>', ...links.map(({ title, url }) => `<p><a href="${escape(url)}">${escape(title)}</a></p>`)].join('\n');
}

// A fragment changes the reading position within the same article.
export function articleUrlKey(value: string): string {
  try {
    const url = new URL(value, 'https://mp.weixin.qq.com/cgi-bin/appmsg');
    url.hash = '';
    return url.href;
  } catch { return value; }
}

export function validateDraftLinks(input: unknown): DraftLink[] {
  if (!Array.isArray(input) || !input.length) throw new Error('At least one article link is required');
  const urls = new Set<string>();
  return input.map((value: unknown) => {
    const link = value as Partial<DraftLink> | null;
    if (typeof link?.title !== 'string' || !link.title.trim()) throw new Error('Article link title is required');
    if (typeof link.url !== 'string' || /\s/.test(link.url)) throw new Error('Invalid article URL');
    let url: URL;
    try { url = new URL(link.url); } catch { throw new Error('Invalid article URL'); }
    const articlePath = /^\/s\/[^/]+$/.test(url.pathname) || (url.pathname === '/s' && ['__biz', 'mid', 'idx', 'sn'].every(key => !!url.searchParams.get(key)));
    if (url.origin !== 'https://mp.weixin.qq.com' || url.username || url.password || !articlePath || [...url.searchParams.keys()].some(key => key.toLowerCase() === 'tempkey')) throw new Error('Invalid article URL');
    const key = articleUrlKey(link.url);
    if (urls.has(key)) throw new Error('Duplicate article URL');
    urls.add(key);
    return { title: link.title, url: link.url };
  });
}

function matchesFooter(html: string, links: DraftLink[]): boolean {
  const parts: Array<string | DraftLink> = [];
  const wrappers = new Set(['section','div','p','br','span','strong','b','em','i']);
  let text = '';
  function flushText() {
    if (text.trim()) parts.push(text.trim());
    text = '';
  }
  function visit(node: DefaultTreeAdapterTypes.ChildNode, inLink = false): boolean {
    if ('value' in node) {
      text += node.value;
      return true;
    }
    if (!('tagName' in node)) return false;
    if (node.tagName === 'a') {
      if (inLink) return false;
      flushText();
      if (!node.childNodes.every(child => visit(child, true))) return false;
      parts.push({ title: text.trim(), url: node.attrs.find(attr => attr.name === 'href')?.value ?? '' });
      text = '';
      return true;
    }
    return wrappers.has(node.tagName) && node.childNodes.every(child => visit(child, inLink));
  }
  if (!parseFragment(html).childNodes.every(node => visit(node))) return false;
  flushText();
  return equal(parts, ['往期文章', ...links]);
}

/** Runs one append against an already selected draft. An adapter must read all relevant settings. */
export async function appendExistingDraft(adapter: DraftAdapter, id: string, input: DraftLink[]): Promise<DraftSnapshot> {
  if (!id.trim()) throw new Error('Draft identity is required');
  const links = validateDraftLinks(input);
  const before = structuredClone(await adapter.read());
  if (before.id !== id) throw new Error('Draft identity mismatch');
  const existingUrls = new Set(before.links.map(link => articleUrlKey(link.url)));
  if (links.some(link => existingUrls.has(articleUrlKey(link.url)))) throw new Error('Duplicate article URL already in draft');
  await adapter.backup(before);
  if (!equal(before, structuredClone(await adapter.read()))) throw new Error('Draft changed before editing');
  await adapter.append(links);
  const edited = structuredClone(await adapter.read());
  if (edited.id !== id) throw new Error('Draft identity changed');
  if (!equal(before.settings, edited.settings)) throw new Error('Draft settings changed');
  let visibleSuffix = edited.body.slice(before.body.length).trimStart();
  for (const expected of ['往期文章', ...links.map(link => link.title)]) {
    if (!visibleSuffix.startsWith(expected)) throw new Error('Draft content preservation failed: appended text is not visible');
    visibleSuffix = visibleSuffix.slice(expected.length).trimStart();
  }
  if (visibleSuffix || !edited.body.startsWith(before.body) || before.html === undefined || !edited.html?.startsWith(before.html)
      || !matchesFooter(edited.html.slice(before.html.length), links)
      || !equal(edited.links, [...before.links, ...links])) throw new Error('Draft content preservation failed');
  await adapter.save();
  const after = structuredClone(await adapter.reopen(before));
  if (!equal(after, edited)) throw new Error('Saved draft verification failed');
  return after;
}
