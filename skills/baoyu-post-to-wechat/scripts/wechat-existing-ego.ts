import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { appendExistingDraft, draftLinkHtml, writeBackup, type DraftLink, type DraftSnapshot } from './wechat-existing-draft.ts';
import { draftSnapshotExpression, editorSelector, settingNames, type SettingSelectors } from './wechat-existing-editor.ts';
import { draftSaveButton, draftSaveSelector } from './wechat-draft-save.ts';

export type EgoDraftOptions = {
  spaceId: number;
  pageLabel: string;
  id: string;
  title: string;
  account: string;
  accountSelector: string;
  selectors: Partial<SettingSelectors>;
  links: DraftLink[];
  submit: boolean;
};

type Page = {
  url(): Promise<string>;
  goto(url: string, options?: { timeout: number; waitUntil: 'load' }): Promise<unknown>;
  waitForSelector(selector: string, options: { state: 'visible'; timeout: number }): Promise<unknown>;
  click(selector: string, options: { label: string }): Promise<{ dialog?: unknown } | void>;
  evaluate(expression: string): Promise<unknown>;
  keyboard: {
    press(chord: string): Promise<unknown>;
    paste(content: { text: string; html: string }): Promise<{ dialog?: unknown } | void>;
  };
};
type Task = { page(label: string): Page; newPage(): Promise<Page> };
type Receipt = { status: 'inspected'; missing: string[] } | { status: 'verified'; missing: []; id: string };

const caretAtEnd = `(() => {
  const editors = document.querySelectorAll(${JSON.stringify(editorSelector)});
  if (editors.length !== 1) return false;
  const editor = editors[0];
  if (!editor.matches('[contenteditable="true"]') || document.activeElement !== editor) return false;
  const selection = window.getSelection();
  const node = selection?.focusNode;
  if (!selection?.isCollapsed || !node || !editor.contains(node)) return false;
  const end = node.nodeType === 3 ? node.nodeValue.length : node.childNodes.length;
  if (selection.focusOffset !== end) return false;
  for (let child = node; child !== editor; child = child.parentNode) {
    if (child.nextSibling) return false;
  }
  return true;
})()`;

export function validateEgoOptions(options: EgoDraftOptions): void {
  if (!Number.isSafeInteger(options.spaceId) || options.spaceId <= 0 || !/^p[1-9]\d*$/.test(options.pageLabel)) throw new Error('An existing Ego Space ID and managed Page label are required');
  if (typeof options.id !== 'string' || !/^[1-9]\d*$/.test(options.id)) throw new Error('An existing draft ID is required');
  for (const key of ['title', 'account', 'accountSelector'] as const) {
    if (typeof options[key] !== 'string' || !options[key].trim()) throw new Error(`Expected draft ${key} is required`);
  }
  if (!options.selectors || typeof options.selectors !== 'object' || Array.isArray(options.selectors)) throw new Error('Settings selectors must be an object');
}

export async function runEgoDraft(
  task: Task,
  options: EgoDraftOptions,
  backup: (snapshot: DraftSnapshot) => Promise<void>,
  sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
): Promise<Receipt> {
  validateEgoOptions(options);
  const page = task.page(options.pageLabel);
  const expression = draftSnapshotExpression(options.selectors, { inspect: !options.submit, accountSelector: options.accountSelector });
  const readPage = async (target: Page): Promise<DraftSnapshot> => {
    const snapshot = await target.evaluate(expression) as DraftSnapshot;
    if (!snapshot || snapshot.id !== options.id) throw new Error('Draft identity mismatch');
    if (snapshot.settings.account !== options.account) throw new Error('Draft account mismatch');
    if (snapshot.settings.title !== options.title) throw new Error('Draft title mismatch');
    return snapshot;
  };
  if (!options.submit) {
    const { settings } = await readPage(page);
    return { status: 'inspected', missing: settingNames.filter(key => !(key in settings)) };
  }

  let savedEditorUrl: URL | undefined;
  await appendExistingDraft({
    read: () => readPage(page),
    backup,
    async append(links) {
      const focus = await page.click(editorSelector, { label: 'Focus original article body' });
      if (focus?.dialog) throw new Error('Editor needs user attention before paste');
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
      if (await page.evaluate(caretAtEnd) !== true) throw new Error('Editor caret is not at the end of the article');
      const paste = await page.keyboard.paste({ text: ['往期文章', ...links.map(link => link.title)].join('\n'), html: draftLinkHtml(links) });
      if (paste?.dialog) throw new Error('Editor needs user attention after paste');
    },
    async save() {
      const url = new URL(await page.url());
      if (url.origin !== 'https://mp.weixin.qq.com' || url.username || url.password || url.pathname !== '/cgi-bin/appmsg' || url.searchParams.get('action') !== 'edit' || url.searchParams.get('appmsgid') !== options.id) {
        throw new Error('Draft identity changed before saving');
      }
      if (await page.evaluate(`Boolean(${draftSaveButton()})`) !== true) throw new Error('Cannot identify the draft save button');
      savedEditorUrl = url;
      const receipt = await page.click(draftSaveSelector, { label: 'Save existing draft' });
      if (receipt?.dialog) throw new Error('Draft save needs user attention; inspect the original draft before retrying');
    },
    async reopen(before) {
      if (!savedEditorUrl) throw new Error('Saved draft verification could not locate the original editor');
      const unknown = 'Saved draft verification timed out or could not read the editor. Save result is unknown; read the same draft before retrying.';
      try {
        const reopened = await task.newPage();
        for (let attempt = 0; attempt < 10; attempt++) {
          await reopened.goto(savedEditorUrl.href, { waitUntil: 'load', timeout: 15_000 });
          await reopened.waitForSelector(editorSelector, { state: 'visible', timeout: 10_000 });
          const current = await readPage(reopened);
          if (!isDeepStrictEqual(current, before)) return current;
          if (attempt < 9) await sleep(1000);
        }
      } catch (error) {
        throw new Error(`${unknown} ${error instanceof Error ? error.message : ''}`.trim());
      }
      throw new Error(unknown);
    },
  }, options.id, options.links);
  return { status: 'verified', missing: [], id: options.id };
}

// The CLI bundles this entry and passes the request to the Ego runtime via stdin.
declare const egoDraftRequest: (EgoDraftOptions & { backupPath?: string }) | undefined;
declare const taskSpace: (id: number) => Promise<Task>;
if (typeof egoDraftRequest !== 'undefined') {
  try {
    const { backupPath, ...options } = egoDraftRequest;
    validateEgoOptions(options);
    if (options.submit && (!backupPath || !isAbsolute(backupPath))) throw new Error('A new absolute backup path is required for submit');
    const result = await runEgoDraft(await taskSpace(options.spaceId), options, snapshot => writeBackup(backupPath!, snapshot));
    console.log(`WECHAT_EGO_RESULT ${JSON.stringify(result)}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Ego operation failed';
    console.log(`WECHAT_EGO_RESULT ${JSON.stringify({ status: 'stopped', message: message.replace(/https?:\/\/\S+/g, '[URL]') })}`);
    process.exitCode = 1;
  }
}
