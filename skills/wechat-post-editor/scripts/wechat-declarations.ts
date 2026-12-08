import type { ChromeSession } from './cdp.ts';

export interface DeclarationOptions {
  original?: boolean;
  contentSource?: string;
  author?: string;
  collection?: string | null;
}

const sources = ['无需声明', '内容由AI生成', '素材来源官方媒体/网络新闻', '内容剧情演绎仅供娱乐', '个人观点仅供参考', '健康医疗分享仅供参考', '投资观点仅供参考'];
const normalize = (value: string) => value.replace(/[\s，,。]/g, '');

export function parseOriginal(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (value === true || value === 1 || value === 'true' || value === '1') return true;
  if (value === false || value === 0 || value === 'false' || value === '0') return false;
  throw new Error('Invalid original: expected true, false, 1 or 0.');
}

export function parseContentSource(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (value === 'none') return sources[0];
  const source = typeof value === 'string' ? sources.find(s => normalize(s) === normalize(value)) : undefined;
  if (!source) throw new Error(`Invalid content_source. Expected one of: ${sources.join(' / ')}`);
  return source;
}

export function parseCollection(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === 'none') return null;
  if (typeof value !== 'string' || !value.trim()) throw new Error('Invalid collection: expected an exact collection name or none.');
  return value.trim();
}

export function resolveDeclarations(
  options: DeclarationOptions = {},
  frontmatter: Record<string, unknown> = {},
  defaults: { default_original?: boolean; default_content_source?: string; default_collection?: string | null } = {},
): DeclarationOptions {
  const collection = parseCollection(options.collection !== undefined ? options.collection : frontmatter.collection !== undefined ? frontmatter.collection : defaults.default_collection);
  return {
    original: parseOriginal(options.original ?? frontmatter.original ?? defaults.default_original),
    contentSource: parseContentSource(options.contentSource ?? frontmatter.content_source ?? defaults.default_content_source),
    ...(collection !== undefined ? { collection } : {}),
  };
}

export function assertApiDeclarationsSupported(options: DeclarationOptions): void {
  if (options.original === true || (options.contentSource && options.contentSource !== '无需声明') || options.collection) {
    throw new Error('Original, content-source and collection settings require browser article mode (wechat-article.ts). No API draft was created.');
  }
}

const dom = String.raw`
  const visible = el => {
    if (!el) return false;
    for (let p = el; p; p = p.parentElement) {
      const style = getComputedStyle(p);
      if (p.hidden || style.display === 'none' || style.visibility === 'hidden') return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const norm = text => (text || '').replace(/[\s，,。]/g, '');
  const unique = (elements, what) => {
    const matches = Array.from(elements).filter(visible);
    if (matches.length !== 1) throw new Error(what + ': expected one visible control, found ' + matches.length);
    return matches[0];
  };
  const click = el => {
    if (el.disabled || el.getAttribute('aria-disabled') === 'true' || el.classList.contains('weui-desktop-btn_disabled')) throw new Error('Declaration control is disabled');
    el.click();
  };
  const originalRoot = document.querySelector('#js_original');
  const originalInput = originalRoot?.querySelector('.js_ori_setting_checkbox');
  const declared = originalRoot?.querySelector('#js_original_open');
  const undeclared = originalRoot?.querySelector('.js_unset_original_title');
  const original = !visible(originalRoot) ? null : declared
    ? visible(declared) ? true : visible(undeclared) ? false : null
    : originalInput ? !!originalInput.checked : null;
  const typeSummary = (declared || originalRoot)?.querySelector('.js_type_explicit');
  const originalType = original === true ? (visible(typeSummary) ? norm(typeSummary.textContent) || null : null) : undefined;
  const authorSummary = declared && visible(declared) ? declared.querySelector('.js_author_explicit') : null;
  const displayedAuthor = authorSummary && visible(authorSummary)
    ? (authorSummary.textContent || '').replace(/^\s*[·•]?\s*作者\s*[:：]\s*/, '').trim() || undefined
    : undefined;
  const sourceRoot = document.querySelector('#js_claim_source_area');
  const selected = sourceRoot?.querySelector('.js_claim_source_selected');
  const source = !visible(sourceRoot) ? undefined : selected && visible(selected) && selected.textContent.trim() ? norm(selected.textContent) : null;
  const originalDialog = Array.from(document.querySelectorAll('#js_original_edit_box, .original_dialog'))
    .map(el => el.closest('.weui-desktop-dialog') || el).find(visible);
  const originalRadios = () => Array.from(originalDialog?.querySelectorAll('input.js_original_type_radio, input[type=radio][value="-1"]') || [])
    .filter(radio => visible(radio.closest('label') || radio));
  const sourceDialog = Array.from(document.querySelectorAll('.claim-source-dialog, .claim-source-con'))
    .map(el => el.closest('.weui-desktop-dialog') || el).find(visible);
  const text = el => Array.from(el.childNodes).map(n => n.nodeType === 3 ? n.textContent : n.nodeType === 1 && visible(n) && !n.matches('i, svg, input, button') ? text(n) : '').join('').trim();
  const collectionLabel = document.querySelector('#js_article_tags_area .js_article_tags_label');
  const collectionText = visible(collectionLabel) ? text(collectionLabel) : undefined;
  const collection = collectionText === undefined ? undefined : !collectionText || collectionText === '未添加' ? null : collectionText;
  const collectionInput = Array.from(document.querySelectorAll('input[placeholder="请选择合集"]')).find(visible);
  const collectionDialog = collectionInput?.closest('.weui-desktop-dialog');
  const originalAuthor = () => {
    if (!originalDialog) return undefined;
    const input = Array.from(originalDialog.querySelectorAll('input.js_author')).find(visible);
    if (input) return input.value.trim();
    const label = Array.from(originalDialog.querySelectorAll('label, .weui-desktop-form__label, .frm_label')).filter(visible).find(el => el.textContent.trim() === '作者');
    return label?.parentElement ? text(label.parentElement).replace(/^作者\s*/, '').trim() : undefined;
  };
  const confirm = (dialog, texts) => {
    if (!visible(dialog)) throw new Error('Declaration dialog is not visible');
    const button = unique(Array.from(dialog.querySelectorAll('button')).filter(b => texts.includes(b.textContent.trim())), 'Declaration confirmation');
    click(button);
  };
`;

async function run<T>(session: ChromeSession, action: string, options: DeclarationOptions): Promise<T> {
  const result = await session.cdp.send<{ result?: { value?: T }; exceptionDetails?: { text?: string; exception?: { description?: string } } }>('Runtime.evaluate', {
    expression: `(() => { ${dom}
      const options = ${JSON.stringify(options)};
      switch (${JSON.stringify(action)}) {
        case 'read': return { original, originalType, originalAuthor: displayedAuthor, contentSource: source, collection, ready: document.readyState === 'complete', originalDialogOpen: !!originalDialog, sourceDialogOpen: !!sourceDialog, collectionDialogOpen: !!collectionDialog };
        case 'open-original':
          click(unique(originalRoot?.querySelectorAll('.js_edit_ori') || [], 'Original declaration'));
          return;
        case 'prepare-original': {
          if (!visible(originalDialog)) throw new Error('Original declaration dialog is not visible');
          const choices = originalRadios().filter(radio => radio.value === (options.original ? '0' : '-1'));
          if (choices.length !== 1) throw new Error('Requested original declaration type is missing or ambiguous');
          const radio = choices[0];
          const author = Array.from(originalDialog.querySelectorAll('input.js_author')).find(visible);
          if (author && options.original) {
            if (!options.author && !author.value.trim()) throw new Error('Original author is required; pass --author or configure default_author');
            if (options.author && author.value !== options.author) {
              if (author.disabled || author.readOnly) throw new Error('Original author is read-only and differs from the requested author');
              author.value = options.author;
              author.dispatchEvent(new Event('input', { bubbles: true }));
              author.dispatchEvent(new Event('change', { bubbles: true }));
            }
          } else if (options.original && options.author && originalAuthor() !== options.author) {
            throw new Error('Original author is read-only or unavailable and differs from the requested author');
          }
          if (!radio.checked) click(radio.closest('label') || radio);
          const agreementLabel = Array.from(originalDialog.querySelectorAll('label')).filter(visible).find(l => l.textContent.includes('原创声明及相关功能使用协议'));
          const agreement = originalDialog.querySelector('#js_copyright_agree') || agreementLabel?.querySelector('input[type=checkbox]');
          if (options.original && agreement && !agreement.checked) {
            if (agreement.disabled) throw new Error('Original agreement is disabled');
            click(unique([agreement.closest('label') || agreementLabel || agreement], 'Original agreement'));
          }
          return;
        }
        case 'confirm-original': confirm(originalDialog, ['确定', '声明原创']); return;
        case 'read-text-original': {
          const selected = originalRadios().filter(radio => radio.checked);
          return selected.length === 1 && selected[0].value === '0';
        }
        case 'read-original-author': return originalAuthor();
        case 'cancel-original': confirm(originalDialog, ['取消']); return;
        case 'open-source': click(unique(sourceRoot?.querySelectorAll('.js_claim_source_desc') || [], 'Content source')); return;
        case 'choose-source': {
          if (!sourceDialog) throw new Error('Content source dialog is not visible');
          const labels = Array.from(sourceDialog.querySelectorAll('label')).filter(l => norm(l.textContent) === norm(options.contentSource));
          const label = unique(labels, 'Content source option');
          const input = label.querySelector('input');
          if (input?.disabled) throw new Error('Content source option is disabled');
          if (!input?.checked) click(label);
          return;
        }
        case 'confirm-source': confirm(sourceDialog, ['确认', '确定']); return;
        case 'open-collection': click(unique(document.querySelectorAll('#js_article_tags_area .js_article_tags_label'), 'Collection entry')); return;
        case 'expand-collection': click(unique([collectionInput].filter(Boolean), 'Collection dropdown')); return;
        case 'collection-option-count': return collectionDialog ? Array.from(collectionDialog.querySelectorAll('li.select-opt-li')).filter(el => visible(el) && text(el) === options.collection).length : 0;
        case 'choose-collection': {
          if (!collectionDialog) throw new Error('Collection dialog is not visible');
          const choices = Array.from(collectionDialog.querySelectorAll('li.select-opt-li')).filter(el => text(el) === options.collection);
          click(unique(choices, 'Collection option'));
          return;
        }
        case 'clear-collection': {
          if (!collectionDialog) throw new Error('Collection dialog is not visible');
          click(unique(Array.from(collectionDialog.querySelectorAll('a,button')).filter(el => el.textContent.trim() === '清空'), 'Clear collection'));
          return;
        }
        case 'confirm-collection': confirm(collectionDialog, ['确认', '确定']); return;
      }
    })()`,
    returnByValue: true,
    userGesture: true,
  }, { sessionId: session.sessionId });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'Declaration operation failed');
  return result.result?.value as T;
}

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
type State = { original: boolean | null; originalType?: string | null; originalAuthor?: string; contentSource: string | null | undefined; collection?: string | null; ready?: boolean; originalDialogOpen?: boolean; sourceDialogOpen?: boolean; collectionDialogOpen?: boolean };

function matches(state: State, options: DeclarationOptions): boolean {
  return (options.original === undefined || (!state.originalDialogOpen && state.original === options.original))
    && (options.contentSource === undefined || (!state.sourceDialogOpen && (state.contentSource === normalize(options.contentSource)
      || (options.contentSource === '无需声明' && state.contentSource === null))))
    && (options.collection === undefined || (!state.collectionDialogOpen && state.collection === options.collection));
}

export async function verifyDeclarations(session: ChromeSession, options: DeclarationOptions, sleep = wait): Promise<void> {
  if (options.original === undefined && options.contentSource === undefined && options.collection === undefined) return;
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      const state = await run<State>(session, 'read', options);
      if (state.ready && matches(state, options)) {
        if (options.original) {
          const typeError = 'Draft verification failed: text originality could not be verified.';
          const authorError = 'Draft verification failed: original author does not match the requested author.';
          if (state.originalType && state.originalType !== '文字原创') throw new Error(typeError);
          if (options.author && state.originalAuthor !== undefined && state.originalAuthor !== options.author) throw new Error(authorError);
          const inspectAuthor = options.author && state.originalAuthor === undefined;
          if (state.originalType === null || inspectAuthor) {
            await run(session, 'open-original', options);
            await waitForDialog(session, 'originalDialogOpen', options, sleep);
            try {
              if (state.originalType === null && !await run<boolean>(session, 'read-text-original', options)) throw new Error(typeError);
              if (inspectAuthor && await run<string | undefined>(session, 'read-original-author', options) !== options.author) throw new Error(authorError);
            } finally {
              await run(session, 'cancel-original', options);
            }
          }
        }
        return;
      }
    } catch (error) {
      if (!/Execution context was destroyed|Cannot find context|Inspected target navigated/i.test(String(error))) throw error;
    }
    await sleep(250);
  }
  throw new Error('Draft declaration verification failed. Keep the editor open and check original/content source; do not blindly create another draft.');
}

export async function verifySavedDeclarations(session: ChromeSession, options: DeclarationOptions, savedId: string, sleep = wait): Promise<void> {
  const readFrame = async () => {
    const { frameTree } = await session.cdp.send<{ frameTree: { frame: { loaderId: string; url: string } } }>('Page.getFrameTree', {}, { sessionId: session.sessionId });
    const { url: rawUrl, loaderId } = frameTree.frame;
    const url = URL.canParse(rawUrl) ? new URL(rawUrl) : undefined;
    if (!/^[1-9]\d*$/.test(savedId) || url?.origin !== 'https://mp.weixin.qq.com' ||
        url.username || url.password || url.pathname !== '/cgi-bin/appmsg' ||
        url.searchParams.getAll('action').join() !== 'edit' || url.searchParams.getAll('type').join() !== '10' ||
        url.searchParams.getAll('appmsgid').join() !== savedId) {
      throw new Error('Saved article identity mismatch. Inspect the original draft before retrying.');
    }
    if (!loaderId) throw new Error('Cannot identify the saved draft document for reload verification.');
    return loaderId;
  };
  const before = await readFrame();
  await session.cdp.send('Page.reload', {}, { sessionId: session.sessionId });
  for (let attempt = 0; attempt < 60; attempt++) {
    if (await readFrame() !== before) {
      await verifyDeclarations(session, options, sleep);
      return;
    }
    await sleep(250);
  }
  throw new Error('Saved draft reload verification timed out; the old document was not accepted as proof.');
}

async function waitForDialog(session: ChromeSession, key: 'originalDialogOpen' | 'sourceDialogOpen' | 'collectionDialogOpen', options: DeclarationOptions, sleep: typeof wait): Promise<State> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const state = await run<State>(session, 'read', options);
    if (state[key]) return state;
    // The editor can apply the source inline without showing a dialog.
    if (key === 'sourceDialogOpen' && options.contentSource !== undefined
      && matches(state, { contentSource: options.contentSource })) return state;
    await sleep(250);
  }
  throw new Error(`Declaration dialog did not open: ${key}`);
}

async function confirmDeclaration(session: ChromeSession, action: string, options: DeclarationOptions, sleep: typeof wait): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt++) {
    try { await run(session, action, options); return; }
    catch (error) {
      if (!/control is disabled/i.test(String(error))) throw error;
    }
    await sleep(250);
  }
  throw new Error('Declaration confirmation remained disabled.');
}

export async function applyDeclarations(session: ChromeSession, options: DeclarationOptions, sleep = wait): Promise<void> {
  if (options.original === undefined && options.contentSource === undefined && options.collection === undefined) return;
  const state = await run<State>(session, 'read', options);
  const checkType = options.original && state.originalType !== undefined && state.originalType !== '文字原创';
  const checkAuthor = options.original && options.author && state.originalAuthor !== options.author;
  if (options.original !== undefined && (state.original !== options.original || checkType || checkAuthor)) {
    await run(session, 'open-original', options);
    await waitForDialog(session, 'originalDialogOpen', options, sleep);
    const typeMatches = !checkType || (state.originalType === null && await run<boolean>(session, 'read-text-original', options));
    const authorMatches = !checkAuthor || await run<string | undefined>(session, 'read-original-author', options) === options.author;
    if (state.original === options.original && typeMatches && authorMatches) {
      await run(session, 'cancel-original', options);
    } else {
      await run(session, 'prepare-original', options);
      await confirmDeclaration(session, 'confirm-original', options, sleep);
    }
  }
  if (options.contentSource !== undefined) {
    let source = await run<State>(session, 'read', options);
    if (!matches(source, { contentSource: options.contentSource })) {
      if (!source.sourceDialogOpen) {
        await run(session, 'open-source', options);
        source = await waitForDialog(session, 'sourceDialogOpen', options, sleep);
      }
      if (source.sourceDialogOpen) {
        await run(session, 'choose-source', options);
        await confirmDeclaration(session, 'confirm-source', options, sleep);
      }
    }
  }
  if (options.collection !== undefined && !matches(state, { collection: options.collection })) {
    await run(session, 'open-collection', options);
    await waitForDialog(session, 'collectionDialogOpen', options, sleep);
    if (options.collection === null) await run(session, 'clear-collection', options);
    else {
      await run(session, 'expand-collection', options);
      for (let attempt = 0; attempt < 20; attempt++) {
        const count = await run<number>(session, 'collection-option-count', options);
        if (count > 1) throw new Error('Collection name is ambiguous; no option was selected.');
        if (count === 1) break;
        if (attempt === 19) throw new Error('Collection option did not load or is unavailable.');
        await sleep(250);
      }
      await run(session, 'choose-collection', options);
    }
    await confirmDeclaration(session, 'confirm-collection', options, sleep);
  }
  await verifyDeclarations(session, options, sleep);
}
