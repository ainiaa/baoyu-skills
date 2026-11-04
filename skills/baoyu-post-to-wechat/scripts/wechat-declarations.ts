import type { ChromeSession } from './cdp.ts';

export interface DeclarationOptions {
  original?: boolean;
  contentSource?: string;
  author?: string;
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

export function resolveDeclarations(
  options: DeclarationOptions = {},
  frontmatter: Record<string, unknown> = {},
  defaults: { default_original?: boolean; default_content_source?: string } = {},
): DeclarationOptions {
  return {
    original: parseOriginal(options.original ?? frontmatter.original ?? defaults.default_original),
    contentSource: parseContentSource(options.contentSource ?? frontmatter.content_source ?? defaults.default_content_source),
  };
}

export function assertApiDeclarationsSupported(options: DeclarationOptions): void {
  if (options.original === true || (options.contentSource && options.contentSource !== '无需声明')) {
    throw new Error('Original and content-source declarations require browser article mode (wechat-article.ts). No API draft was created.');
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
  const original = visible(originalRoot) && originalInput ? !!originalInput.checked : null;
  const sourceRoot = document.querySelector('#js_claim_source_area');
  const selected = sourceRoot?.querySelector('.js_claim_source_selected');
  const source = !visible(sourceRoot) ? undefined : selected && visible(selected) && selected.textContent.trim() ? norm(selected.textContent) : null;
  const originalDialog = Array.from(document.querySelectorAll('#js_original_edit_box, .original_dialog'))
    .map(el => el.closest('.weui-desktop-dialog') || el).find(visible);
  const sourceDialog = Array.from(document.querySelectorAll('.claim-source-dialog')).find(visible);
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
        case 'read': return { original, contentSource: source, ready: document.readyState === 'complete', originalDialogOpen: !!originalDialog, sourceDialogOpen: !!sourceDialog };
        case 'open-original':
          click(unique(originalRoot?.querySelectorAll('.js_edit_ori') || [], 'Original declaration'));
          return;
        case 'prepare-original': {
          if (!visible(originalDialog)) throw new Error('Original declaration dialog is not visible');
          const author = Array.from(originalDialog.querySelectorAll('input.js_author')).find(visible);
          if (author && !author.value.trim() && options.original) {
            if (!options.author) throw new Error('Original author is required; pass --author or configure default_author');
            author.value = options.author;
            author.dispatchEvent(new Event('input', { bubbles: true }));
            author.dispatchEvent(new Event('change', { bubbles: true }));
          }
          const radios = Array.from(originalDialog.querySelectorAll('input.js_original_type_radio, input[type=radio][value="-1"]'));
          if (radios.length) {
            const radio = radios.find(r => r.value === (options.original ? '0' : '-1'));
            if (!radio) throw new Error('Requested original declaration type is unavailable');
            if (!radio.checked) click(unique([radio.closest('label') || radio], 'Original type'));
          } else if (!options.original) {
            throw new Error('Non-original choice is unavailable in the original dialog');
          }
          const agreement = originalDialog.querySelector('#js_copyright_agree');
          if (agreement && !agreement.checked) click(unique([agreement.closest('label') || agreement], 'Original agreement'));
          return;
        }
        case 'confirm-original': confirm(originalDialog, ['确定', '声明原创']); return;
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
      }
    })()`,
    returnByValue: true,
    userGesture: true,
  }, { sessionId: session.sessionId });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'Declaration operation failed');
  return result.result?.value as T;
}

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
type State = { original: boolean | null; contentSource: string | null | undefined; ready?: boolean; originalDialogOpen?: boolean; sourceDialogOpen?: boolean };

function matches(state: State, options: DeclarationOptions): boolean {
  return (options.original === undefined || (!state.originalDialogOpen && state.original === options.original))
    && (options.contentSource === undefined || (!state.sourceDialogOpen && (state.contentSource === normalize(options.contentSource)
      || (options.contentSource === '无需声明' && state.contentSource === null))));
}

export async function verifyDeclarations(session: ChromeSession, options: DeclarationOptions, sleep = wait): Promise<void> {
  if (options.original === undefined && options.contentSource === undefined) return;
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      const state = await run<State>(session, 'read', options);
      if (state.ready && matches(state, options)) return;
    } catch (error) {
      if (!/Execution context was destroyed|Cannot find context|Inspected target navigated/i.test(String(error))) throw error;
    }
    await sleep(250);
  }
  throw new Error('Draft declaration verification failed. Keep the editor open and check original/content source; do not blindly create another draft.');
}

export async function verifySavedDeclarations(session: ChromeSession, options: DeclarationOptions, sleep = wait): Promise<void> {
  if (options.original === undefined && options.contentSource === undefined) return;
  const before = await session.cdp.send<{ frameTree: { frame: { loaderId: string } } }>('Page.getFrameTree', {}, { sessionId: session.sessionId });
  const loaderId = before.frameTree.frame.loaderId;
  if (!loaderId) throw new Error('Cannot identify the saved draft document for reload verification.');
  await session.cdp.send('Page.reload', {}, { sessionId: session.sessionId });
  for (let attempt = 0; attempt < 60; attempt++) {
    const current = await session.cdp.send<{ frameTree: { frame: { loaderId: string } } }>('Page.getFrameTree', {}, { sessionId: session.sessionId });
    if (current.frameTree.frame.loaderId && current.frameTree.frame.loaderId !== loaderId) {
      await verifyDeclarations(session, options, sleep);
      return;
    }
    await sleep(250);
  }
  throw new Error('Saved draft reload verification timed out; the old document was not accepted as proof.');
}

async function waitForDialog(session: ChromeSession, key: 'originalDialogOpen' | 'sourceDialogOpen', options: DeclarationOptions, sleep: typeof wait): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt++) {
    if ((await run<State>(session, 'read', options))[key]) return;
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
  if (options.original === undefined && options.contentSource === undefined) return;
  const state = await run<State>(session, 'read', options);
  if (options.original !== undefined && state.original !== options.original) {
    await run(session, 'open-original', options);
    await waitForDialog(session, 'originalDialogOpen', options, sleep);
    await run(session, 'prepare-original', options);
    await confirmDeclaration(session, 'confirm-original', options, sleep);
  }
  if (options.contentSource !== undefined && !matches({ original: options.original ?? null, contentSource: state.contentSource }, options)) {
    await run(session, 'open-source', options);
    await waitForDialog(session, 'sourceDialogOpen', options, sleep);
    await run(session, 'choose-source', options);
    await confirmDeclaration(session, 'confirm-source', options, sleep);
  }
  await verifyDeclarations(session, options, sleep);
}
