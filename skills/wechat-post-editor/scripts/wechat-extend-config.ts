import { parseYaml } from './wechat-yaml.ts';
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { parseOriginal, parseContentSource, parseCollection } from './wechat-declarations.ts';

export type StrictHostKeyChecking = "yes" | "no" | "accept-new";

export interface WechatAccount {
  name: string;
  alias: string;
  default?: boolean;
  default_publish_method?: string;
  default_author?: string;
  default_original?: boolean;
  default_content_source?: string;
  default_collection?: string | null;
  need_open_comment?: number;
  only_fans_can_comment?: number;
  app_id?: string;
  app_secret?: string;
  chrome_profile_path?: string;
  remote_publish_host?: string;
  remote_publish_user?: string;
  remote_publish_port?: number;
  remote_publish_identity_file?: string;
  remote_publish_known_hosts_file?: string;
  remote_publish_strict_host_key_checking?: StrictHostKeyChecking;
  remote_publish_connect_timeout?: number;
  remote_publish_proxy_jump?: string;
}

export interface WechatExtendConfig {
  default_theme?: string;
  default_color?: string;
  default_publish_method?: string;
  default_author?: string;
  default_original?: boolean;
  default_content_source?: string;
  default_collection?: string | null;
  need_open_comment?: number;
  only_fans_can_comment?: number;
  chrome_profile_path?: string;
  remote_publish_host?: string;
  remote_publish_user?: string;
  remote_publish_port?: number;
  remote_publish_identity_file?: string;
  remote_publish_known_hosts_file?: string;
  remote_publish_strict_host_key_checking?: StrictHostKeyChecking;
  remote_publish_connect_timeout?: number;
  remote_publish_proxy_jump?: string;
  accounts?: WechatAccount[];
}

export interface ResolvedAccount {
  multiAccount?: boolean;
  ambiguousCredentialPrefix?: boolean;
  name?: string;
  alias?: string;
  default_publish_method?: string;
  default_author?: string;
  default_original?: boolean;
  default_content_source?: string;
  default_collection?: string | null;
  need_open_comment: number;
  only_fans_can_comment: number;
  app_id?: string;
  app_secret?: string;
  chrome_profile_path?: string;
  remote_publish_host?: string;
  remote_publish_user?: string;
  remote_publish_port?: number;
  remote_publish_identity_file?: string;
  remote_publish_known_hosts_file?: string;
  remote_publish_strict_host_key_checking?: StrictHostKeyChecking;
  remote_publish_connect_timeout?: number;
  remote_publish_proxy_jump?: string;
}

function toBool01(v: string): number {
  if (/^(true|1)$/i.test(v)) return 1;
  if (/^(false|0)$/i.test(v)) return 0;
  throw new Error("Invalid comment setting: expected a boolean (true, false, 1 or 0)");
}

function homeDir(): string {
  return process.env.HOME || process.env.USERPROFILE || os.homedir();
}

function parsePort(key: string, v: string): number {
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n) || String(n) !== v.trim() || n < 1 || n > 65535) {
    throw new Error(`Invalid ${key}: ${v} (expected integer 1-65535)`);
  }
  return n;
}

function parsePositiveInt(key: string, v: string): number {
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n) || String(n) !== v.trim() || n <= 0) {
    throw new Error(`Invalid ${key}: ${v} (expected positive integer)`);
  }
  return n;
}

function parseStrictHostKeyChecking(key: string, v: string): StrictHostKeyChecking {
  const lower = v.toLowerCase();
  if (lower === "yes" || lower === "no" || lower === "accept-new") {
    return lower;
  }
  throw new Error(`Invalid ${key}: ${v} (expected yes|no|accept-new)`);
}

function checkSettingTypes(fields: Record<string, unknown>): void {
  for (const key of ['default_original', 'default_collection', 'default_content_source', 'need_open_comment', 'only_fans_can_comment']) {
    if (fields[key] != null && typeof fields[key] !== 'string') throw new Error('Invalid WeChat setting: ' + key);
  }
}

function parseWechatExtend(content: string): WechatExtendConfig {
  const config: WechatExtendConfig = {};
  let document: unknown;
  try {
    document = parseYaml(content);
  } catch {
    // Older EXTEND.md files may surround top-level settings with prose or Markdown fences.
    const lines = content.split('\n');
    const settings = lines.filter(line => !/^(?:```|~~~|---\s*$)/.test(line) &&
      (!line.trim() || /^[\s#{[?-]/.test(line) || line.includes(':')));
    if (settings.length === lines.length) throw new Error('Invalid WeChat settings or accounts block');
    try { document = parseYaml(settings.join('\n')); }
    catch { throw new Error('Invalid WeChat settings or accounts block'); }
  }
  if (document == null || typeof document === 'string') return config;
  if (typeof document !== 'object' || Array.isArray(document)) throw new Error('WeChat settings must be a mapping');

  checkSettingTypes(document as Record<string, unknown>);
  const rawAccounts: Record<string, string>[] = [];
  for (const [key, val] of Object.entries(document)) {
    if (key === 'accounts') {
      if (!Array.isArray(val)) throw new Error("Invalid accounts block: expected a list");
      for (const item of val) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error("Invalid entry in accounts block");
        checkSettingTypes(item);
        for (const field of ['alias', 'name', 'app_id', 'app_secret']) {
          if (field in item && typeof item[field] !== 'string') throw new Error('Invalid accounts field: ' + field);
        }
        rawAccounts.push(Object.fromEntries(Object.entries(item).filter((entry): entry is [string,string] => typeof entry[1] === 'string')));
      }
      continue;
    }
    if (typeof val !== 'string' || val === 'null' || val === '') continue;

    switch (key) {
      case "default_theme": config.default_theme = val; break;
      case "default_color": config.default_color = val; break;
      case "default_publish_method": config.default_publish_method = val; break;
      case "default_author": config.default_author = val; break;
      case "default_original": config.default_original = parseOriginal(val); break;
      case "default_content_source": config.default_content_source = parseContentSource(val); break;
      case "default_collection": config.default_collection = parseCollection(val); break;
      case "need_open_comment": config.need_open_comment = toBool01(val); break;
      case "only_fans_can_comment": config.only_fans_can_comment = toBool01(val); break;
      case "chrome_profile_path": config.chrome_profile_path = val; break;
      case "remote_publish_host": config.remote_publish_host = val; break;
      case "remote_publish_user": config.remote_publish_user = val; break;
      case "remote_publish_port": config.remote_publish_port = parsePort("remote_publish_port", val); break;
      case "remote_publish_identity_file": config.remote_publish_identity_file = val; break;
      case "remote_publish_known_hosts_file": config.remote_publish_known_hosts_file = val; break;
      case "remote_publish_strict_host_key_checking": config.remote_publish_strict_host_key_checking = parseStrictHostKeyChecking("remote_publish_strict_host_key_checking", val); break;
      case "remote_publish_connect_timeout": config.remote_publish_connect_timeout = parsePositiveInt("remote_publish_connect_timeout", val); break;
      case "remote_publish_proxy_jump": config.remote_publish_proxy_jump = val; break;
    }
  }

  if (rawAccounts.some(account => !Object.keys(account).length)) throw new Error("Empty account entry");

  if (rawAccounts.length > 0) {
    config.accounts = rawAccounts.map(a => ({
      name: a.name || "",
      alias: a.alias || "",
      default: a.default === "true" || a.default === "1",
      default_publish_method: a.default_publish_method || undefined,
      default_author: a.default_author || undefined,
      default_original: parseOriginal(a.default_original),
      default_content_source: parseContentSource(a.default_content_source),
      default_collection: parseCollection(a.default_collection),
      need_open_comment: a.need_open_comment ? toBool01(a.need_open_comment) : undefined,
      only_fans_can_comment: a.only_fans_can_comment ? toBool01(a.only_fans_can_comment) : undefined,
      app_id: a.app_id || undefined,
      app_secret: a.app_secret || undefined,
      chrome_profile_path: a.chrome_profile_path || undefined,
      remote_publish_host: a.remote_publish_host || undefined,
      remote_publish_user: a.remote_publish_user || undefined,
      remote_publish_port: a.remote_publish_port ? parsePort("remote_publish_port", a.remote_publish_port) : undefined,
      remote_publish_identity_file: a.remote_publish_identity_file || undefined,
      remote_publish_known_hosts_file: a.remote_publish_known_hosts_file || undefined,
      remote_publish_strict_host_key_checking: a.remote_publish_strict_host_key_checking
        ? parseStrictHostKeyChecking("remote_publish_strict_host_key_checking", a.remote_publish_strict_host_key_checking)
        : undefined,
      remote_publish_connect_timeout: a.remote_publish_connect_timeout
        ? parsePositiveInt("remote_publish_connect_timeout", a.remote_publish_connect_timeout)
        : undefined,
      remote_publish_proxy_jump: a.remote_publish_proxy_jump || undefined,
    }));
  }

  return config;
}

export function loadWechatExtendConfig(): WechatExtendConfig {
  const configDirectories = [
    path.join(process.cwd(), ".baoyu-skills"),
    path.join(process.env.XDG_CONFIG_HOME || path.join(homeDir(), ".config"), "baoyu-skills"),
    path.join(homeDir(), ".baoyu-skills"),
  ];
  const paths = ["wechat-post-editor", "baoyu-post-to-wechat"].flatMap(skillName =>
    configDirectories.map(directory => path.join(directory, skillName, "EXTEND.md")),
  );
  for (const p of paths) {
    let content: string;
    try {
      content = fs.readFileSync(p, "utf-8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" && !fs.lstatSync(p, { throwIfNoEntry: false })) continue;
      throw error;
    }
    return parseWechatExtend(content);
  }
  return {};
}

export function browserOptionValue(flag: string, next?: string): string {
  if (!next || next.startsWith('--') || next === '-h') throw new Error(flag + ' requires a value');
  return next;
}

export function browserAccountName(config: WechatExtendConfig, account: ResolvedAccount): string | undefined {
  if (!config.accounts?.length) return undefined;
  const name = account.name?.trim();
  if (!name || config.accounts.filter(entry => entry.name.trim() === name).length !== 1) {
    throw new Error('Select a browser account with a unique Official Account nickname');
  }
  return name;
}

export function requireAccountAlias(value?: string, previous?: string): string {
  if (!value?.trim() || value.startsWith("--")) throw new Error("--account requires an alias");
  if (previous !== undefined && previous !== value) throw new Error("Conflicting --account values");
  return value;
}

function selectAccount(config: WechatExtendConfig, alias?: string): WechatAccount | undefined {
  const accounts = config.accounts ?? [];
  if (alias !== undefined) {
    const matches = accounts.filter(account => account.alias === alias);
    if (!alias.trim() || !matches.length) throw new Error("Unknown WeChat account alias");
    if (matches.length > 1) throw new Error("Ambiguous WeChat account alias");
    return matches[0];
  }
  if (!accounts.length) return undefined;
  if (accounts.length === 1) return accounts[0];
  const candidates = accounts.filter(account => account.default);
  if (candidates.length !== 1 || !candidates[0]?.alias.trim()) {
    throw new Error("Select the WeChat account with --account <alias>");
  }
  if (accounts.some(account => account !== candidates[0] && account.alias === candidates[0]!.alias)) {
    throw new Error("Ambiguous default WeChat account alias");
  }
  return candidates[0];
}

export function resolveAccount(config: WechatExtendConfig, alias?: string): ResolvedAccount {
  const acct = selectAccount(config, alias);
  const accounts = config.accounts ?? [];
  const multiAccount = accounts.length > 1;
  const method = acct?.default_publish_method ?? config.default_publish_method;
  return {
    multiAccount,
    ambiguousCredentialPrefix: !!acct && accounts.some(other => other !== acct && aliasToEnvKey(other.alias) === aliasToEnvKey(acct.alias)),
    name: acct?.name,
    alias: acct?.alias,
    default_publish_method: method && method !== 'browser' ? method : 'ego',
    default_author: acct?.default_author ?? config.default_author,
    default_original: acct?.default_original ?? config.default_original,
    default_content_source: acct?.default_content_source ?? config.default_content_source,
    default_collection: acct?.default_collection !== undefined ? acct.default_collection : config.default_collection,
    need_open_comment: acct?.need_open_comment ?? config.need_open_comment ?? 1,
    only_fans_can_comment: acct?.only_fans_can_comment ?? config.only_fans_can_comment ?? 0,
    app_id: acct?.app_id,
    app_secret: acct?.app_secret,
    chrome_profile_path: acct?.chrome_profile_path ?? (multiAccount ? undefined : config.chrome_profile_path),
    remote_publish_host: acct?.remote_publish_host ?? config.remote_publish_host,
    remote_publish_user: acct?.remote_publish_user ?? config.remote_publish_user,
    remote_publish_port: acct?.remote_publish_port ?? config.remote_publish_port,
    remote_publish_identity_file: acct?.remote_publish_identity_file ?? config.remote_publish_identity_file,
    remote_publish_known_hosts_file: acct?.remote_publish_known_hosts_file ?? config.remote_publish_known_hosts_file,
    remote_publish_strict_host_key_checking:
      acct?.remote_publish_strict_host_key_checking ?? config.remote_publish_strict_host_key_checking,
    remote_publish_connect_timeout: acct?.remote_publish_connect_timeout ?? config.remote_publish_connect_timeout,
    remote_publish_proxy_jump: acct?.remote_publish_proxy_jump ?? config.remote_publish_proxy_jump,
  };
}

function loadEnvFile(envPath: string): Record<string, string> {
  const env: Record<string, string> = {};
  if (!fs.existsSync(envPath)) return env;
  const content = fs.readFileSync(envPath, "utf-8");
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx > 0) {
      const key = trimmed.slice(0, eqIdx).trim();
      let value = trimmed.slice(eqIdx + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      env[key] = value;
    }
  }
  return env;
}

function aliasToEnvKey(alias: string): string {
  return alias.toUpperCase().replace(/-/g, "_");
}

interface CredentialSource {
  name: string;
  appIdKey: string;
  appSecretKey: string;
  appId?: string;
  appSecret?: string;
}

export interface LoadedCredentials {
  appId: string;
  appSecret: string;
  source: string;
  skippedSources: string[];
}

function normalizeCredentialValue(value?: string): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function describeMissingKeys(source: CredentialSource): string {
  const missingKeys: string[] = [];
  if (!source.appId) missingKeys.push(source.appIdKey);
  if (!source.appSecret) missingKeys.push(source.appSecretKey);
  return `${source.name} missing ${missingKeys.join(" and ")}`;
}

function buildCredentialSource(
  name: string,
  values: Record<string, string | undefined>,
  appIdKey: string,
  appSecretKey: string,
): CredentialSource {
  return {
    name,
    appIdKey,
    appSecretKey,
    appId: normalizeCredentialValue(values[appIdKey]),
    appSecret: normalizeCredentialValue(values[appSecretKey]),
  };
}

function resolveCredentialSource(
  sources: CredentialSource[],
  account?: ResolvedAccount,
  expectedId?: string,
): LoadedCredentials {
  const skippedSources: string[] = [];

  for (const source of sources) {
    if (source.appId && expectedId && source.appId !== expectedId) {
      skippedSources.push(source.name + " belongs to a different account");
      continue;
    }
    if (source.appId && source.appSecret) {
      return {
        appId: source.appId,
        appSecret: source.appSecret,
        source: source.name,
        skippedSources,
      };
    }

    if (source.appId || source.appSecret) {
      skippedSources.push(describeMissingKeys(source));
    }
  }

  const hint = account?.alias ? ` (account: ${account.alias})` : "";
  const partialHint = skippedSources.length > 0
    ? `\nIncomplete credential sources skipped:\n- ${skippedSources.join("\n- ")}`
    : "";

  throw new Error(
    `Missing WECHAT_APP_ID or WECHAT_APP_SECRET${hint}.\n` +
    "Set via EXTEND.md account config, environment variables, or .baoyu-skills/.env file." +
    partialHint
  );
}

export function loadCredentials(account?: ResolvedAccount): LoadedCredentials {
  const cwdEnvPath = path.join(process.cwd(), ".baoyu-skills", ".env");
  const homeEnvPath = path.join(homeDir(), ".baoyu-skills", ".env");
  const cwdEnv = loadEnvFile(cwdEnvPath);
  const homeEnv = loadEnvFile(homeEnvPath);

  const sources: CredentialSource[] = [];

  if (account?.app_id || account?.app_secret) {
    sources.push({
      name: account.alias ? `EXTEND.md account "${account.alias}"` : "EXTEND.md account config",
      appIdKey: "app_id",
      appSecretKey: "app_secret",
      appId: normalizeCredentialValue(account.app_id),
      appSecret: normalizeCredentialValue(account.app_secret),
    });
  }

  const prefix = account?.alias ? `WECHAT_${aliasToEnvKey(account.alias)}_` : "";
  if (prefix && (!account?.ambiguousCredentialPrefix || account.app_id)) {
    const prefixedKeyLabel = `${prefix}APP_ID/${prefix}APP_SECRET`;
    sources.push(
      buildCredentialSource(`process.env (${prefixedKeyLabel})`, process.env, `${prefix}APP_ID`, `${prefix}APP_SECRET`),
      buildCredentialSource(`<cwd>/.baoyu-skills/.env (${prefixedKeyLabel})`, cwdEnv, `${prefix}APP_ID`, `${prefix}APP_SECRET`),
      buildCredentialSource(`~/.baoyu-skills/.env (${prefixedKeyLabel})`, homeEnv, `${prefix}APP_ID`, `${prefix}APP_SECRET`),
    );
  }

  const expectedId = sources.find(source => source.appId)?.appId;
  if (expectedId || !account?.multiAccount) {
    sources.push(
      buildCredentialSource("process.env", process.env, "WECHAT_APP_ID", "WECHAT_APP_SECRET"),
      buildCredentialSource("<cwd>/.baoyu-skills/.env", cwdEnv, "WECHAT_APP_ID", "WECHAT_APP_SECRET"),
      buildCredentialSource("~/.baoyu-skills/.env", homeEnv, "WECHAT_APP_ID", "WECHAT_APP_SECRET"),
    );
  }

  return resolveCredentialSource(sources, account, expectedId);
}

export function listAccounts(config: WechatExtendConfig): string[] {
  return (config.accounts || []).map(a => a.alias);
}
