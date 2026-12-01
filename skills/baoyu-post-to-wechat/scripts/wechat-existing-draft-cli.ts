import fs from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CdpConnection } from './cdp.ts';
import { appendExistingDraft, draftLinkHtml, validateDraftLinks, writeBackup, type DraftLink, type DraftSnapshot } from './wechat-existing-draft.ts';
import { createExistingDraftAdapter, type SettingSelectors } from './wechat-existing-editor.ts';
import type { EgoDraftOptions } from './wechat-existing-ego.ts';

type Target = { targetId: string; type: string; url: string };
export function selectDraftTarget(targets: Target[], id: string): string {
  if (!/^\d+$/.test(id)) throw new Error('Draft ID must contain digits only');
  const matches = targets.filter(target => {
    if (target.type !== 'page') return false;
    try {
      const url = new URL(target.url);
      return url.origin === 'https://mp.weixin.qq.com' && !url.username && !url.password && url.pathname === '/cgi-bin/appmsg' && url.searchParams.get('action') === 'edit' && url.searchParams.get('appmsgid') === id;
    } catch { return false; }
  });
  if (matches.length !== 1) throw new Error(`Expected exactly one matching draft editor; found ${matches.length}`);
  return matches[0]!.targetId;
}

export { writeBackup };

export async function runExistingDraft(cdp: CdpConnection, id: string, title: string, selectors: SettingSelectors & {expectedAccount:string; accountSelector:string}, links: DraftLink[], backup: (snapshot: DraftSnapshot) => Promise<void>, sleep?: (ms: number) => Promise<void>): Promise<void> {
  if (!selectors?.expectedAccount?.trim() || !selectors.accountSelector?.trim()) throw new Error('Expected account and account selector are required');
  if (!title.trim()) throw new Error('Expected article title is required');
  const targets = await cdp.send<{ targetInfos: Target[] }>('Target.getTargets');
  const targetId = selectDraftTarget(targets.targetInfos, id);
  const { sessionId } = await cdp.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
  for (const domain of ['Page', 'Runtime', 'DOM']) await cdp.send(`${domain}.enable`, {}, { sessionId });
  const adapter = createExistingDraftAdapter({ cdp, sessionId, targetId }, selectors, backup, sleep, selectors.accountSelector);
  const read = adapter.read;
  adapter.read = async () => { const snapshot = await read(); if (snapshot.settings.account !== selectors.expectedAccount) throw new Error('Draft account mismatch'); if (snapshot.settings.title !== title) throw new Error('Draft title mismatch'); return snapshot; };
  await appendExistingDraft(adapter, id, links);
}

async function exportHtml(input: string, output: string): Promise<void> {
  const json = await fs.readFile(input, 'utf8');
  let data: unknown;
  try { data = JSON.parse(json); } catch { throw new Error('Links file is not valid JSON'); }
  const links = validateDraftLinks(data);
  const html = `<!doctype html>\n<html lang="zh-CN">\n<head><meta charset="utf-8"><title>往期文章</title></head>\n<body>\n${draftLinkHtml(links)}\n</body>\n</html>\n`;
  await fs.writeFile(output, html, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  console.log('Exported an article link block for pasting into the existing draft.');
}

async function runEgoCommand(args: string[]): Promise<void> {
  const submit = args.length === 5 && args[2] === '--links' && args[4] === '--submit';
  if (args.length !== 2 && !submit) throw new Error('Usage: --ego <config.json> [--links <links.json> --submit]');
  const raw = await fs.readFile(args[1]!, 'utf8');
  let config: Omit<EgoDraftOptions, 'submit' | 'links'>;
  try { config = JSON.parse(raw); } catch { throw new Error('Ego config must be valid JSON'); }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Ego config must be an object');
  const backupPath = submit ? process.env.WECHAT_DRAFT_BACKUP : undefined;
  if (submit && (!backupPath || !path.isAbsolute(backupPath))) throw new Error('WECHAT_DRAFT_BACKUP must be an absolute path to a new file');
  let links: DraftLink[] = [];
  if (submit) {
    const json = await fs.readFile(args[3]!, 'utf8');
    let data: unknown;
    try { data = JSON.parse(json); } catch { throw new Error('Links file is not valid JSON'); }
    links = validateDraftLinks(data);
  }

  const entry = fileURLToPath(new URL('./wechat-existing-ego.ts', import.meta.url));
  const build = spawnSync('bun', ['build', entry, '--target=node', '--format=esm'], { encoding: 'utf8', timeout: 10_000 });
  if (build.status !== 0 || !build.stdout) throw new Error('Could not build the local Ego command with Bun');
  const request = JSON.stringify({ ...config, selectors: config.selectors ?? {}, submit, links, backupPath });
  const input = `const egoDraftRequest = JSON.parse(${JSON.stringify(request)});\n${build.stdout}`;
  const runtime = spawnSync('ego-browser', ['nodejs'], { input, encoding: 'utf8', timeout: 90_000 });
  const error = runtime.error as NodeJS.ErrnoException | undefined;
  if (error?.code === 'ENOENT') throw new Error('ego-browser is unavailable on PATH');
  if (error?.code === 'ETIMEDOUT') throw new Error('Ego command timed out; inspect the original draft before retrying');
  const prefix = 'WECHAT_EGO_RESULT ';
  const lines = (runtime.stdout ?? '').split(/\r?\n/).filter(line => line.startsWith(prefix));
  if (lines.length !== 1) throw new Error('Ego did not return an editor result; check the runtime and task Space');
  const result = JSON.parse(lines[0]!.slice(prefix.length));
  if (result.status === 'stopped' && typeof result.message === 'string') throw new Error(result.message);
  if (runtime.status !== 0 || result.status !== (submit ? 'verified' : 'inspected') || (submit && result.id !== config.id) || !Array.isArray(result.missing)) {
    throw new Error('Ego returned an unexpected result');
  }
  console.log(JSON.stringify(result));
}

async function main(args: string[]): Promise<void> {
  if (args.length !== 11 || args[0] !== '--port' || args[2] !== '--id' || args[4] !== '--title' || args[6] !== '--selectors' || args[8] !== '--links' || args[10] !== '--submit') {
    throw new Error('Usage: --ego <config.json> [--links <json> --submit], --port <cdp-port> --id <draft-id> --title <exact-title> --selectors <json> --links <json> --submit, or --links <json> --export-html <file>. Submit requires WECHAT_DRAFT_BACKUP.');
  }
  const port = Number(args[1]), id = args[3]!, backupPath = process.env.WECHAT_DRAFT_BACKUP;
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^\d+$/.test(id)) throw new Error('Invalid port or draft ID');
  if (!backupPath || !path.isAbsolute(backupPath)) throw new Error('WECHAT_DRAFT_BACKUP must be an absolute path to a new file');
  const selectors = JSON.parse(await fs.readFile(args[7]!, 'utf8')) as SettingSelectors & {expectedAccount:string; accountSelector:string};
  const links = JSON.parse(await fs.readFile(args[9]!, 'utf8')) as DraftLink[];
  const { tryConnectExisting } = await import('./cdp.ts');
  const cdp = await tryConnectExisting(port);
  if (!cdp) throw new Error('CDP port unavailable; no browser was launched');
  try {
    await runExistingDraft(cdp, id, args[5]!, selectors, links, snapshot => writeBackup(backupPath, snapshot));
    console.log('Draft saved and reopened; inspect the account and settings before publishing.');
  } finally { cdp.close(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length === 4 && args[0] === '--links' && args[2] === '--export-html') {
    exportHtml(args[1]!, args[3]!).catch(error => { console.error(`Export stopped: ${error.message}`); process.exitCode = 1; });
  } else if (args[0] === '--ego') {
    runEgoCommand(args).catch(error => { console.error(`Ego draft operation stopped: ${error.message}`); process.exitCode = 1; });
  } else {
    main(args).catch(error => { console.error(`Draft update stopped: ${error.message}. Inspect the existing draft before retrying.`); process.exitCode = 1; });
  }
}
