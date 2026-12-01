import { articleTitleExpression } from './wechat-editor-title.ts';
import type { ChromeSession } from './cdp.ts';
import type { DraftAdapter, DraftLink, DraftSnapshot } from './wechat-existing-draft.ts';
import { draftVisibility, saveDraftWithToast } from './wechat-draft-save.ts';

export const settingNames = ['cover', 'crop', 'comments', 'original', 'originalAuthor', 'source', 'sourceUrl', 'collection'] as const;
export type SettingSelectors = Record<typeof settingNames[number], string>;
export const editorSelector = '.rich_media_content .ProseMirror';
const visibility = `const visible = ${draftVisibility};`;

async function evaluate<T>(session: ChromeSession, expression: string): Promise<T> {
  const response = await session.cdp.send<{ result?: { value?: T }; exceptionDetails?: { text?: string } }>('Runtime.evaluate', { expression, returnByValue: true, userGesture: true }, { sessionId: session.sessionId });
  if (response.exceptionDetails || response.result?.value === undefined) throw new Error(response.exceptionDetails?.text || 'Editor returned no result');
  return response.result.value;
}

export function draftSnapshotExpression(selectors: Partial<SettingSelectors>, options: { inspect?: boolean; accountSelector?: string } = {}): string {
  if (!options.inspect) for (const key of settingNames) {
    if (typeof selectors[key] !== 'string' || !selectors[key]?.trim()) throw new Error(`Missing ${key} selector`);
  }
  return `(() => {
    ${visibility}
    const unique = (selector, name) => { const nodes = document.querySelectorAll(selector); if (nodes.length !== 1) throw new Error(name + ': expected exactly one control'); return nodes[0]; };
    const url = new URL(location.href);
    if (url.origin !== 'https://mp.weixin.qq.com' || url.username || url.password || url.pathname !== '/cgi-bin/appmsg' || url.searchParams.get('action') !== 'edit') throw new Error('Not an existing draft editor');
    const id = url.searchParams.get('appmsgid'); if (!id) throw new Error('Draft identity missing');
    const editor = unique(${JSON.stringify(editorSelector)}, 'editor');
    const settings = {}; const seen = new Set();
    const selectors = ${JSON.stringify(selectors)};
    for (const key of ${JSON.stringify(settingNames)}) {
      const selector = selectors[key];
      if (${Boolean(options.inspect)} && (!selector || document.querySelectorAll(selector).length !== 1)) continue;
      const node = unique(selector, key);
      if (seen.has(node) || node === editor || node.contains(editor) || editor.contains(node)) throw new Error('Settings must use distinct controls outside the editor');
      seen.add(node);
      if (key === 'sourceUrl') {
        const field = 'input[type=url], input[type=text], input:not([type]), textarea';
        if (!node.matches(field) || !visible(node) || node.disabled || typeof node.value !== 'string') {
          if (${Boolean(options.inspect)}) continue;
          throw new Error('Unreadable sourceUrl: select the visible read-more URL field');
        }
        settings.sourceUrl = node.value;
        continue;
      }
      const controls = [node, ...node.querySelectorAll('input, textarea, select')].filter(el => 'value' in el).map(el => ({ value: el.value, checked: !!el.checked }));
      const visuals = key === 'cover' || key === 'crop' ? [node, ...node.querySelectorAll('*')].map(el => ({ background: getComputedStyle(el).backgroundImage || '', image: el.currentSrc || el.getAttribute('src') || '' })) : [];
      settings[key] = JSON.stringify({ html: node.outerHTML, controls, visuals });
    }
    settings.title = ${articleTitleExpression()};
    for (const [key, selector] of Object.entries({ author: '#author', summary: '#js_description' })) {
      settings[key] = unique(selector, key).value;
    }
    const accountSelector = ${JSON.stringify(options.accountSelector ?? '')};
    if (accountSelector) {
      const account = unique(accountSelector, 'account');
      if (!visible(account) || account.contains(editor) || editor.contains(account)) throw new Error('Account is not independently visible');
      settings.account = account.textContent.trim();
    }
    const visibleText = node => {
      if (node.nodeType === 3) return node.nodeValue || '';
      if (node.nodeType !== 1 || !visible(node)) return '';
      return Array.from(node.childNodes, visibleText).join('');
    };
    return { id, body: visibleText(editor), html: editor.innerHTML, links: Array.from(editor.querySelectorAll('a[href]'), a => ({ title: a.textContent || '', url: a.getAttribute('href') || '' })), settings };
  })()`;
}

/** Selectors must be confirmed for the target editor; missing or ambiguous controls fail closed. */
export function createExistingDraftAdapter(session: ChromeSession, selectors: SettingSelectors, backup: (snapshot: DraftSnapshot) => Promise<void>, sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)), accountSelector?: string): DraftAdapter {
  const expression = draftSnapshotExpression(selectors, {accountSelector});
  const read = async (): Promise<DraftSnapshot> => evaluate(session, expression);

  return {
    read, backup,
    async append(links: DraftLink[]) {
      await evaluate<boolean>(session, `(() => {
        const nodes = document.querySelectorAll(${JSON.stringify(editorSelector)});
        if (nodes.length !== 1) throw new Error('Editor is unavailable');
        const editor = nodes[0]; const wrapper = document.createElement('section');
        const heading = document.createElement('p'); heading.textContent = '往期文章'; wrapper.appendChild(heading);
        for (const item of ${JSON.stringify(links)}) { const p = document.createElement('p'); const a = document.createElement('a'); a.setAttribute('href', item.url); a.textContent = item.title; p.appendChild(a); wrapper.appendChild(p); }
        editor.focus(); const selection = window.getSelection(); if (!selection) throw new Error('Editor selection unavailable');
        const range = document.createRange(); range.selectNodeContents(editor); range.collapse(false); selection.removeAllRanges(); selection.addRange(range);
        if (!document.execCommand('insertHTML', false, wrapper.outerHTML)) throw new Error('Editor refused append');
        editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertHTML' })); return true;
      })()`);
    },
    async save() {
      await saveDraftWithToast(expression => evaluate(session, expression), { sleep });
    },
    async reopen() {
      const before = await session.cdp.send<{ frameTree: { frame: { loaderId: string } } }>('Page.getFrameTree', {}, { sessionId: session.sessionId });
      const loader = before.frameTree.frame.loaderId; if (!loader) throw new Error('Cannot identify editor document');
      await session.cdp.send('Page.reload', {}, { sessionId: session.sessionId });
      for (let attempt = 0; attempt < 60; attempt++) {
        const current = await session.cdp.send<{ frameTree: { frame: { loaderId: string } } }>('Page.getFrameTree', {}, { sessionId: session.sessionId });
        if (current.frameTree.frame.loaderId && current.frameTree.frame.loaderId !== loader) {
          try { return await read(); } catch { /* The new editor may still be loading. */ }
        }
        await sleep(250);
      }
      throw new Error('Saved draft reload unconfirmed');
    },
  };
}
