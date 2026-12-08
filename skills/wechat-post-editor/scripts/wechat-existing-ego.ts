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

type ActionReceipt = { dialog?: unknown; popups?: { label: string }[] };
export type EgoDraftPage = {
  readonly label: string;
  url(): Promise<string>;
  goto(url: string, options?: { timeout: number; waitUntil: 'load' }): Promise<unknown>;
  waitForSelector(selector: string, options: { state: 'visible'; timeout: number }): Promise<unknown>;
  waitForFunction(expression: string, argument: unknown, options: { timeout: number }): Promise<unknown>;
  click(selector: string, options: { label: string }): Promise<ActionReceipt | void>;
  hover(selector: string, options: { label: string }): Promise<unknown>;
  close(): Promise<unknown>;
  evaluate(expression: string): Promise<unknown>;
  keyboard: {
    press(chord: string): Promise<unknown>;
    paste(content: { text: string; html: string }): Promise<{ dialog?: unknown } | void>;
  };
};
export type EgoDraftTask = { page(label: string): EgoDraftPage; newPage(): Promise<EgoDraftPage> };
type Receipt = { status: 'inspected'; missing: string[] } | { status: 'verified'; missing: []; id: string; preview: 'pending' };
type DraftCardTarget = { id: string; protectedPageLabel: string };

const dashboardUrl = 'https://mp.weixin.qq.com/';
const contentMenu = 'text="内容管理"';
const draftBoxLink = 'loc=role:link[name="草稿箱"]';
const draftCard = '.weui-desktop-card__inner';
const cardTitle = 'weui-desktop-publish__cover__title';

function xpathLiteral(value: string): string {
  return value.includes('"') ? `concat("", ${value.split('"').map(part => `"${part}"`).join(`, '"', `)})` : `"${value}"`;
}

export async function locateDraftCard(task: EgoDraftTask, dashboard: EgoDraftPage, title: string, target: DraftCardTarget) {
  await dashboard.goto(dashboardUrl, { waitUntil: 'load', timeout: 10_000 });
  const linkVisible = await dashboard.waitForSelector(draftBoxLink, { state: 'visible', timeout: 1000 }).then(() => true, () => false);
  if (!linkVisible) {
    await dashboard.waitForSelector(contentMenu, { state: 'visible', timeout: 5000 });
    await dashboard.click(contentMenu, { label: 'Open WeChat content menu' });
    await dashboard.waitForSelector(draftBoxLink, { state: 'visible', timeout: 5000 });
  }
  const list = await dashboard.click(draftBoxLink, { label: 'Open WeChat draft box' });
  if (list?.dialog || list?.popups?.length) throw new Error('Could not open the draft box in the dashboard');
  const normalized = title.replace(/[\u00a0 \t\n\r]+/g, ' ').trim();
  const titleTest = `contains(concat(' ', normalize-space(@class), ' '), ' ${cardTitle} ') and normalize-space(translate(., '\u00a0', ' '))=${xpathLiteral(normalized)}`;
  const matchedCards = `//div[contains(concat(' ', normalize-space(@class), ' '), ' weui-desktop-card__inner ')][.//a[${titleTest}]]`;
  await dashboard.waitForSelector(`css=${draftCard} >> nth=0`, { state: 'visible', timeout: 8000 });
  const readCards = async () => await dashboard.evaluate(`(() => {
    const title = ${JSON.stringify(normalized)};
    const normalize = text => (text || '').replace(/[\\u00a0 \\t\\n\\r]+/g, ' ').trim();
    return Array.from(document.querySelectorAll(${JSON.stringify(draftCard)})).filter(card =>
      Array.from(card.querySelectorAll('a.${cardTitle}')).some(link => normalize(link.textContent) === title)
    ).map(card => normalize(card.textContent));
  })()`) as string[];
  const candidates = await readCards();
  if (!candidates.length) throw new Error('Could not find the draft title in the draft box');
  if (candidates.length > 1 && new Set(candidates).size !== candidates.length) throw new Error('Same-title draft cards have no distinct entries to verify');
  async function verifyList() {
    const latest = await readCards();
    if (latest.length !== candidates.length || candidates.some((candidate, index) => candidate !== latest[index])) {
      throw new Error('Matching draft cards changed during verification');
    }
  }
  const selector = (ordinal: number) => `(${matchedCards})[${ordinal}]`;
  const titleSelector = (ordinal: number) => `xpath=${selector(ordinal)}//a[${titleTest}]`;
  async function open(selector: string, label: string) {
    const opened = await dashboard.click(selector, { label });
    if (opened?.dialog || (opened?.popups?.length ?? 0) > 1) throw new Error('Draft card did not open one page');
    const popup = opened?.popups?.[0];
    return popup ? task.page(popup.label) : dashboard;
  }
  async function edit(ordinal: number) {
    await verifyList();
    await dashboard.hover(titleSelector(ordinal), { label: 'Inspect original draft card' });
    const editSelector = `xpath=${selector(ordinal)}//div[contains(concat(' ', normalize-space(@class), ' '), ' weui-desktop-tooltip__wrp ')][normalize-space(.)='编辑']/a`;
    return open(editSelector, 'Reopen saved draft from list');
  }
  let ordinal = 1;
  let verifiedEditor: EgoDraftPage | undefined;
  if (candidates.length > 1) {
    const opened: EgoDraftPage[] = [];
    try {
      for (let index = 0; index < candidates.length; index++) {
        const editor = await edit(index + 1);
        if (editor.label === dashboard.label || editor.label === target.protectedPageLabel || opened.some(page => page.label === editor.label)) {
          throw new Error('Could not verify same-title drafts in separate read-only editor pages');
        }
        opened.push(editor);
        await editor.waitForSelector(editorSelector, { state: 'visible', timeout: 10_000 });
        const url = new URL(await editor.url());
        const id = url.searchParams.get('appmsgid');
        if (url.origin !== 'https://mp.weixin.qq.com' || url.pathname !== '/cgi-bin/appmsg' || url.searchParams.get('action') !== 'edit' || !id || !/^[1-9]\d*$/.test(id)) {
          throw new Error('Could not read a draft ID from the matching card');
        }
        if (id === target.id) {
          if (verifiedEditor) throw new Error('Expected exactly one matching draft ID');
          ordinal = index + 1;
          verifiedEditor = editor;
        } else {
          await editor.close();
          opened.pop();
        }
      }
      if (!verifiedEditor) throw new Error('Expected exactly one matching draft ID');
      await verifyList();
    } catch (error) {
      await Promise.allSettled(opened.map(page => page.close()));
      throw error;
    }
  }
  return {
    async edit() { return verifiedEditor ?? edit(ordinal); },
    async preview(articleTitle?: string) {
      await verifyList();
      if (articleTitle === undefined) return open(titleSelector(ordinal), 'Open saved WeChat article preview');
      const childTitle = xpathLiteral(articleTitle.replace(/[\u00a0 \t\n\r]+/g, ' ').trim());
      const child = `xpath=${selector(ordinal)}//a[normalize-space(translate(., '\u00a0', ' '))=${childTitle}][not(contains(concat(' ', normalize-space(@class), ' '), ' ${cardTitle} '))][not(ancestor::*[contains(concat(' ', normalize-space(@class), ' '), ' weui-desktop-tooltip__wrp ')])]`;
      return open(child, 'Open verified grouped article preview');
    },
  };
}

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
  task: EgoDraftTask,
  options: EgoDraftOptions,
  backup: (snapshot: DraftSnapshot) => Promise<void>,
  sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
): Promise<Receipt> {
  validateEgoOptions(options);
  const page = task.page(options.pageLabel);
  const expression = draftSnapshotExpression(options.selectors, { inspect: !options.submit, accountSelector: options.accountSelector });
  const readPage = async (target: EgoDraftPage): Promise<DraftSnapshot> => {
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
      const receipt = await page.click(draftSaveSelector, { label: 'Save existing draft' });
      if (receipt?.dialog) throw new Error('Draft save needs user attention; inspect the original draft before retrying');
    },
    async reopen(before) {
      const unknown = 'Could not verify the saved article from the draft box. Save result is unknown; read the same draft before retrying.';
      try {
        const dashboard = await task.newPage();
        for (let attempt = 0; attempt < 3; attempt++) {
          const reopened = await (await locateDraftCard(task, dashboard, options.title, { id: options.id, protectedPageLabel: options.pageLabel })).edit();
          if (reopened.label === options.pageLabel) throw new Error('Draft card reused the original editing tab');
          await reopened.waitForSelector(editorSelector, { state: 'visible', timeout: 10_000 });
          const current = await readPage(reopened);
          if (!isDeepStrictEqual(current, before)) return current;
          if (attempt < 2) {
            if (reopened !== dashboard) await reopened.close();
            await sleep(1000);
          }
        }
      } catch (error) {
        throw new Error(`${unknown} ${error instanceof Error ? error.message : ''}`.trim());
      }
      throw new Error(unknown);
    },
  }, options.id, options.links);
  return { status: 'verified', missing: [], id: options.id, preview: 'pending' };
}

// The CLI bundles this entry and passes the request to the Ego runtime via stdin.
declare const egoDraftRequest: (EgoDraftOptions & { backupPath?: string }) | undefined;
declare const taskSpace: (id: number) => Promise<EgoDraftTask>;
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
