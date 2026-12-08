import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test, { type TestContext } from "node:test";

import {
  browserAccountName,
  loadCredentials,
  loadWechatExtendConfig,
  resolveAccount,
} from "./wechat-extend-config.ts";
import { resolveDeclarations } from './wechat-declarations.ts';

test('rejects an explicit unknown account instead of taking the global profile', () => {
  const config = {
    chrome_profile_path: '/example/global',
    accounts: [{ name: 'Work', alias: 'work', default: true, chrome_profile_path: '/example/work' }],
  };
  assert.equal(resolveAccount(config).chrome_profile_path, '/example/work');
  assert.equal(resolveAccount(config, 'work').alias, 'work');
  assert.throws(() => resolveAccount(config, 'wrok'), /unknown wechat account/i);
  assert.throws(() => resolveAccount({ chrome_profile_path: '/example/global' }, 'wrok'), /unknown wechat account/i);
});

test('defaults to Ego and resolves legacy browser settings at either account scope', () => {
  assert.equal(resolveAccount({}).default_publish_method, 'ego');
  assert.equal(resolveAccount({ default_publish_method: 'browser' }).default_publish_method, 'ego');
  const config = {
    default_publish_method: 'remote-api',
    accounts: [
      { name: 'Legacy editor', alias: 'editor', default_publish_method: 'browser' },
      { name: 'Direct API', alias: 'direct', default_publish_method: 'api' },
      { name: 'Inherited', alias: 'inherited' },
    ],
  };
  assert.equal(resolveAccount(config, 'editor').default_publish_method, 'ego');
  assert.equal(resolveAccount(config, 'direct').default_publish_method, 'api');
  assert.equal(resolveAccount(config, 'inherited').default_publish_method, 'remote-api');
});

test('declaration defaults load and account false overrides global true', async (t) => {
  const root = await makeTempDir('wechat-declaration-config-');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  useCwd(t, root);
  await writeExtendFile(root, 'default_original: true\ndefault_content_source: 内容由AI生成\naccounts:\n  - name: Work\n    alias: work\n    default_original: false\n    default_content_source: 个人观点仅供参考\n');
  const config = loadWechatExtendConfig();
  assert.equal(config.default_original, true);
  assert.equal(resolveAccount(config, 'work').default_original, false);
  assert.equal(resolveAccount(config, 'work').default_content_source, '个人观点仅供参考');
});

test('the named Ego account resolves text originality and personal opinion defaults with a per-article override', async t => {
  const root = await makeTempDir('wechat-ego-account-defaults-');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  useCwd(t, root);
  await writeExtendFile(root, `default_publish_method: ego
accounts:
  - name: Jeff在魔都
    alias: jeff
    default: true
    default_original: true
    default_content_source: 个人观点，仅供参考
  - name: Other
    alias: other
`);
  const config = loadWechatExtendConfig();
  const account = resolveAccount(config);
  assert.equal(browserAccountName(config, account), 'Jeff在魔都');
  assert.equal(account.default_publish_method, 'ego');
  assert.deepEqual(resolveDeclarations({}, {}, account), { original: true, contentSource: '个人观点仅供参考' });
  assert.deepEqual(resolveDeclarations({}, { original: false, content_source: '内容由AI生成' }, account), {
    original: false, contentSource: '内容由AI生成',
  });
  assert.deepEqual(resolveDeclarations({}, {}, resolveAccount(config, 'other')), { original: undefined, contentSource: undefined });
});

test('invalid declaration defaults are rejected', async (t) => {
  const root = await makeTempDir('wechat-declaration-invalid-');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  useCwd(t, root);
  await writeExtendFile(root, 'default_original: maybe\n');
  assert.throws(() => loadWechatExtendConfig(), /original/i);
  await writeExtendFile(root, 'default_content_source: 猜测\n');
  assert.throws(() => loadWechatExtendConfig(), /content.source/i);
});

test('collection defaults load and an account can explicitly clear its global default', async (t) => {
  const root = await makeTempDir('wechat-collection-config-');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  useCwd(t, root);
  await writeExtendFile(root, 'default_collection: AI相关\naccounts:\n  - name: Work\n    alias: work\n    default_collection: none\n');
  const config = loadWechatExtendConfig();
  assert.equal(config.default_collection, 'AI相关');
  assert.equal(resolveAccount(config, 'work').default_collection, null);
});

function useCwd(t: TestContext, cwd: string): void {
  const previous = process.cwd();
  process.chdir(cwd);
  t.after(() => {
    process.chdir(previous);
  });
}

function useHome(t: TestContext, home: string): void {
  const previous = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    if (previous === undefined) {
      delete process.env.HOME;
      return;
    }
    process.env.HOME = previous;
  });
}

function useWechatEnv(
  t: TestContext,
  values: Partial<Record<"WECHAT_APP_ID" | "WECHAT_APP_SECRET", string | undefined>>,
): void {
  const previous = {
    WECHAT_APP_ID: process.env.WECHAT_APP_ID,
    WECHAT_APP_SECRET: process.env.WECHAT_APP_SECRET,
  };

  if (values.WECHAT_APP_ID === undefined) {
    delete process.env.WECHAT_APP_ID;
  } else {
    process.env.WECHAT_APP_ID = values.WECHAT_APP_ID;
  }

  if (values.WECHAT_APP_SECRET === undefined) {
    delete process.env.WECHAT_APP_SECRET;
  } else {
    process.env.WECHAT_APP_SECRET = values.WECHAT_APP_SECRET;
  }

  t.after(() => {
    if (previous.WECHAT_APP_ID === undefined) {
      delete process.env.WECHAT_APP_ID;
    } else {
      process.env.WECHAT_APP_ID = previous.WECHAT_APP_ID;
    }

    if (previous.WECHAT_APP_SECRET === undefined) {
      delete process.env.WECHAT_APP_SECRET;
    } else {
      process.env.WECHAT_APP_SECRET = previous.WECHAT_APP_SECRET;
    }
  });
}

async function makeTempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function writeEnvFile(root: string, content: string): Promise<void> {
  const envPath = path.join(root, ".baoyu-skills", ".env");
  await fs.mkdir(path.dirname(envPath), { recursive: true });
  await fs.writeFile(envPath, content);
}

async function writeExtendFile(root: string, content: string, skillName = "wechat-post-editor"): Promise<void> {
  const extendPath = path.join(root, ".baoyu-skills", skillName, "EXTEND.md");
  await fs.mkdir(path.dirname(extendPath), { recursive: true });
  await fs.writeFile(extendPath, content);
}

function useXdgConfigHome(t: TestContext, value: string | undefined): void {
  const previous = process.env.XDG_CONFIG_HOME;
  if (value === undefined) {
    delete process.env.XDG_CONFIG_HOME;
  } else {
    process.env.XDG_CONFIG_HOME = value;
  }
  t.after(() => {
    if (previous === undefined) {
      delete process.env.XDG_CONFIG_HOME;
      return;
    }
    process.env.XDG_CONFIG_HOME = previous;
  });
}

test("editor preferences use their own project, XDG and home paths before legacy preferences", async (t) => {
  const root = await makeTempDir("wechat-editor-preferences-");
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = path.join(root, "project");
  const home = path.join(root, "user");
  const xdg = path.join(root, "xdg");
  await writeExtendFile(project, "default_author: Legacy", "baoyu-post-to-wechat");
  useCwd(t, project);
  useHome(t, home);
  useXdgConfigHome(t, xdg);

  assert.equal(loadWechatExtendConfig().default_author, "Legacy");
  await writeExtendFile(home, "default_author: Editor home");
  assert.equal(loadWechatExtendConfig().default_author, "Editor home");
  await fs.mkdir(path.join(xdg, "baoyu-skills", "wechat-post-editor"), { recursive: true });
  await fs.writeFile(path.join(xdg, "baoyu-skills", "wechat-post-editor", "EXTEND.md"), "default_author: Editor XDG");
  assert.equal(loadWechatExtendConfig().default_author, "Editor XDG");
  await writeExtendFile(project, "default_author: Editor project");
  assert.equal(loadWechatExtendConfig().default_author, "Editor project");
});

test("invalid editor preferences do not fall through to legacy preferences", async (t) => {
  const root = await makeTempDir("wechat-editor-invalid-preferences-");
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await writeExtendFile(root, "default_original: true", "baoyu-post-to-wechat");
  await writeExtendFile(root, "default_original: invalid");
  useCwd(t, root);
  assert.throws(loadWechatExtendConfig, /original/i);
});

test("loadCredentials selects the first complete source without mixing values across sources", async (t) => {
  const cwdRoot = await makeTempDir("wechat-creds-cwd-");
  const homeRoot = await makeTempDir("wechat-creds-home-");

  useCwd(t, cwdRoot);
  useHome(t, homeRoot);
  useWechatEnv(t, {
    WECHAT_APP_ID: undefined,
    WECHAT_APP_SECRET: "stale-secret-from-process-env",
  });

  await writeEnvFile(cwdRoot, "WECHAT_APP_ID=cwd-app-id\nWECHAT_APP_SECRET=cwd-app-secret\n");
  await writeEnvFile(homeRoot, "WECHAT_APP_ID=home-app-id\nWECHAT_APP_SECRET=home-app-secret\n");

  const credentials = loadCredentials();

  assert.equal(credentials.appId, "cwd-app-id");
  assert.equal(credentials.appSecret, "cwd-app-secret");
  assert.equal(credentials.source, "<cwd>/.baoyu-skills/.env");
  assert.deepEqual(credentials.skippedSources, [
    "process.env missing WECHAT_APP_ID",
  ]);
});

test("loadCredentials prefers a complete process.env pair over lower-priority files", async (t) => {
  const cwdRoot = await makeTempDir("wechat-creds-cwd-");
  const homeRoot = await makeTempDir("wechat-creds-home-");

  useCwd(t, cwdRoot);
  useHome(t, homeRoot);
  useWechatEnv(t, {
    WECHAT_APP_ID: "env-app-id",
    WECHAT_APP_SECRET: "env-app-secret",
  });

  await writeEnvFile(cwdRoot, "WECHAT_APP_ID=cwd-app-id\nWECHAT_APP_SECRET=cwd-app-secret\n");
  await writeEnvFile(homeRoot, "WECHAT_APP_ID=home-app-id\nWECHAT_APP_SECRET=home-app-secret\n");

  const credentials = loadCredentials();

  assert.equal(credentials.appId, "env-app-id");
  assert.equal(credentials.appSecret, "env-app-secret");
  assert.equal(credentials.source, "process.env");
  assert.deepEqual(credentials.skippedSources, []);
});

test("resolveAccount returns global remote_publish_* values when no account is configured", async (t) => {
  const cwdRoot = await makeTempDir("wechat-extend-cwd-");
  const homeRoot = await makeTempDir("wechat-extend-home-");

  useCwd(t, cwdRoot);
  useHome(t, homeRoot);
  useXdgConfigHome(t, undefined);

  await writeExtendFile(
    cwdRoot,
    [
      "default_publish_method: remote-api",
      "remote_publish_host: bastion.example.com",
      "remote_publish_user: deploy",
      "remote_publish_port: 2222",
      "remote_publish_identity_file: /home/me/.ssh/id_ed25519",
      "remote_publish_known_hosts_file: /home/me/.ssh/known_hosts",
      "remote_publish_strict_host_key_checking: accept-new",
      "remote_publish_connect_timeout: 12",
      "remote_publish_proxy_jump: jump.example.com",
    ].join("\n"),
  );

  const config = loadWechatExtendConfig();
  const resolved = resolveAccount(config);

  assert.equal(resolved.default_publish_method, "remote-api");
  assert.equal(resolved.remote_publish_host, "bastion.example.com");
  assert.equal(resolved.remote_publish_user, "deploy");
  assert.equal(resolved.remote_publish_port, 2222);
  assert.equal(resolved.remote_publish_identity_file, "/home/me/.ssh/id_ed25519");
  assert.equal(resolved.remote_publish_known_hosts_file, "/home/me/.ssh/known_hosts");
  assert.equal(resolved.remote_publish_strict_host_key_checking, "accept-new");
  assert.equal(resolved.remote_publish_connect_timeout, 12);
  assert.equal(resolved.remote_publish_proxy_jump, "jump.example.com");
});

test("resolveAccount lets account-level remote_publish_* override globals", async (t) => {
  const cwdRoot = await makeTempDir("wechat-extend-cwd-");
  const homeRoot = await makeTempDir("wechat-extend-home-");

  useCwd(t, cwdRoot);
  useHome(t, homeRoot);
  useXdgConfigHome(t, undefined);

  await writeExtendFile(
    cwdRoot,
    [
      "default_publish_method: browser",
      "remote_publish_host: global.example.com",
      "remote_publish_user: deploy",
      "remote_publish_port: 22",
      "accounts:",
      "  - name: Primary",
      "    alias: primary",
      "    default: true",
      "    remote_publish_host: primary.example.com",
      "    remote_publish_user: primary-user",
      "    remote_publish_port: 2200",
      "    remote_publish_identity_file: /p/id_primary",
      "  - name: Secondary",
      "    alias: secondary",
      "    remote_publish_proxy_jump: jump.example.com",
    ].join("\n"),
  );

  const config = loadWechatExtendConfig();
  const primary = resolveAccount(config, "primary");
  assert.equal(primary.alias, "primary");
  assert.equal(primary.remote_publish_host, "primary.example.com");
  assert.equal(primary.remote_publish_user, "primary-user");
  assert.equal(primary.remote_publish_port, 2200);
  assert.equal(primary.remote_publish_identity_file, "/p/id_primary");
  assert.equal(primary.remote_publish_proxy_jump, undefined);

  const secondary = resolveAccount(config, "secondary");
  assert.equal(secondary.alias, "secondary");
  assert.equal(secondary.remote_publish_host, "global.example.com");
  assert.equal(secondary.remote_publish_user, "deploy");
  assert.equal(secondary.remote_publish_port, 22);
  assert.equal(secondary.remote_publish_proxy_jump, "jump.example.com");
});

test("loadWechatExtendConfig throws on invalid remote_publish_port", async (t) => {
  const cwdRoot = await makeTempDir("wechat-extend-cwd-");
  const homeRoot = await makeTempDir("wechat-extend-home-");

  useCwd(t, cwdRoot);
  useHome(t, homeRoot);
  useXdgConfigHome(t, undefined);

  await writeExtendFile(
    cwdRoot,
    [
      "remote_publish_host: example.com",
      "remote_publish_port: 99999",
    ].join("\n"),
  );

  assert.throws(() => loadWechatExtendConfig(), /Invalid remote_publish_port: 99999/);
});

test("loadWechatExtendConfig throws on invalid remote_publish_connect_timeout", async (t) => {
  const cwdRoot = await makeTempDir("wechat-extend-cwd-");
  const homeRoot = await makeTempDir("wechat-extend-home-");

  useCwd(t, cwdRoot);
  useHome(t, homeRoot);
  useXdgConfigHome(t, undefined);

  await writeExtendFile(
    cwdRoot,
    [
      "remote_publish_host: example.com",
      "remote_publish_connect_timeout: 0",
    ].join("\n"),
  );

  assert.throws(() => loadWechatExtendConfig(), /Invalid remote_publish_connect_timeout: 0/);
});

test("loadWechatExtendConfig throws on invalid remote_publish_strict_host_key_checking", async (t) => {
  const cwdRoot = await makeTempDir("wechat-extend-cwd-");
  const homeRoot = await makeTempDir("wechat-extend-home-");

  useCwd(t, cwdRoot);
  useHome(t, homeRoot);
  useXdgConfigHome(t, undefined);

  await writeExtendFile(
    cwdRoot,
    [
      "remote_publish_host: example.com",
      "remote_publish_strict_host_key_checking: maybe",
    ].join("\n"),
  );

  assert.throws(
    () => loadWechatExtendConfig(),
    /Invalid remote_publish_strict_host_key_checking: maybe/,
  );
});

test("loadCredentials reports skipped incomplete sources when no complete pair exists", async (t) => {
  const cwdRoot = await makeTempDir("wechat-creds-cwd-");
  const homeRoot = await makeTempDir("wechat-creds-home-");

  useCwd(t, cwdRoot);
  useHome(t, homeRoot);
  useWechatEnv(t, {
    WECHAT_APP_ID: "env-app-id",
    WECHAT_APP_SECRET: undefined,
  });

  await writeEnvFile(cwdRoot, "WECHAT_APP_SECRET=cwd-app-secret\n");

  assert.throws(
    () => loadCredentials(),
    /Incomplete credential sources skipped:\n- process\.env missing WECHAT_APP_SECRET\n- <cwd>\/\.baoyu-skills\/\.env missing WECHAT_APP_ID/,
  );
});

test('account selection requires one identifiable account', () => {
  const a = { name: 'Account A', alias: 'a' };
  const b = { name: 'Account B', alias: 'b' };
  const config = { accounts: [a, b], chrome_profile_path: '/fixture/shared' };
  assert.throws(() => resolveAccount(config), /--account/);
  assert.throws(() => resolveAccount({ accounts: [a, a] }, 'a'), /ambiguous|unique/i);
  assert.throws(() => resolveAccount({ accounts: [a, b].map(account => ({ ...account, default: true })) }), /--account/);
  assert.throws(() => resolveAccount({ accounts: [{ ...a, alias: '', default: true }, b] }), /alias|--account/);
  assert.equal(resolveAccount(config, 'b').alias, 'b');
  assert.equal(resolveAccount({ accounts: [a, { ...b, default: true }] }).alias, 'b');
  assert.equal(resolveAccount({ accounts: [a] }).alias, 'a');
  assert.equal(resolveAccount({}).alias, undefined);
});

test('the new-draft CLIs reject a dangling --account before opening an input or browser', async t => {
  const root = await makeTempDir('wechat-missing-account-');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await writeExtendFile(root, 'default_publish_method: api');
  for (const script of ['wechat-article.ts', 'wechat-browser.ts', 'wechat-api.ts']) {
    const args = script === 'wechat-api.ts' ? ['absent.html', '--dry-run'] : [];
    const result = spawnSync(process.execPath,
      ['--import', import.meta.resolve('tsx'), path.join(import.meta.dirname, script), ...args, '--account'],
      { cwd: root, encoding: 'utf8', timeout: 10_000 });
    assert.equal(result.status, 1, script);
    assert.match(result.stderr, /--account requires/, script);
  }
});

test('accounts blocks accept header comments and flush-left YAML lists', async t => {
  const root = await makeTempDir('wechat-account-layout-');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  useCwd(t, root);
  for (const indent of ['', '  ']) {
    await writeExtendFile(root, 'accounts: # publication accounts\n' +
      indent + '- name: Alpha\n' + indent + '  alias: alpha\n' +
      indent + '- name: Beta\n' + indent + '  alias: beta\nchrome_profile_path: /global\n');
    const config = loadWechatExtendConfig();
    assert.deepEqual(config.accounts?.map(a => a.alias), ['alpha', 'beta']);
    assert.throws(() => resolveAccount(config), /--account/);
    assert.equal(resolveAccount(config, 'beta').name, 'Beta');
  }
  await writeExtendFile(root, 'accounts: [broken]\n');
  assert.throws(() => loadWechatExtendConfig(), /accounts/i);
});

test('each new-draft CLI honors --account=alias even with a default', async t => {
  const root = await makeTempDir('wechat-account-cli-');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await writeExtendFile(root, 'accounts:\n  - name: Alpha\n    alias: alpha\n    default: true\n  - name: Beta\n    alias: beta\n');
  await fs.writeFile(path.join(root, 'post.html'), '<title>Fixture</title><p>Text</p>');
  for (const script of ['wechat-article.ts', 'wechat-browser.ts', 'wechat-api.ts']) {
    const args = script === 'wechat-api.ts' ? ['post.html', '--dry-run'] : [];
    for (const alias of ['beta', 'missing', '']) {
      const result = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), path.join(import.meta.dirname, script), ...args, '--account=' + alias],
        { cwd: root, encoding: 'utf8', timeout: 10000 });
      if (alias === 'beta') {
        // Browser CLIs exit at missing input, before connecting to a browser.
        assert.match(result.stdout + result.stderr, /Beta \(beta\)|"account": "beta"/, script);
      } else {
        assert.equal(result.status, 1);
        assert.match(result.stderr, /Unknown WeChat account|--account requires/i);
      }
    }
  }
});

test('an incomplete account entry cannot disappear and leave a sole default route', async t => {
  const root = await makeTempDir('wechat-account-entry-');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  useCwd(t, root);
  await writeExtendFile(root, 'accounts:\n- name: Alpha\n  alias: alpha\n-\n  name: Beta\n  alias: beta\n');
  assert.throws(() => resolveAccount(loadWechatExtendConfig()), /--account/);
  assert.equal(resolveAccount(loadWechatExtendConfig(), 'beta').name, 'Beta');
  await writeExtendFile(root, 'accounts:\n- unexpected-scalar\n');
  assert.throws(() => loadWechatExtendConfig(), /account/i);
  const shared = { name: 'Alpha', alias: 'same' };
  assert.throws(() => resolveAccount({ accounts: [{ ...shared, default: true }, { ...shared, name: 'Beta' }] }), /ambiguous|unique/i);
});

test('selected accounts bind fallback credentials to the expected app ID', async t => {
  const root = await makeTempDir('wechat-binding-');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  useCwd(t, root); useHome(t, root);
  useWechatEnv(t, { WECHAT_APP_ID: 'id-a', WECHAT_APP_SECRET: 'global' });
  const a = { name: 'A', alias: 'fixture-a' }, b = { name: 'B', alias: 'fixture-b' };
  const selected = (extra = {}) => resolveAccount({ accounts: [a, { ...b, ...extra }] }, b.alias);
  assert.throws(() => loadCredentials(selected({ app_id: 'id-b' })), /account|credential/i);
  assert.throws(() => loadCredentials(selected()), /account|credential/i);
  await writeEnvFile(root, 'WECHAT_FIXTURE_B_APP_ID=id-b\nWECHAT_FIXTURE_B_APP_SECRET=scoped');
  assert.equal(loadCredentials(selected()).appId, 'id-b');
  assert.throws(() => loadCredentials(selected({ app_id: 'id-c' })), /account|credential/i);
  const overlapping = { name: 'Other', alias: 'fixture_b' };
  const collision = (extra = {}) => resolveAccount({ accounts: [overlapping, { ...b, ...extra }] }, b.alias);
  assert.throws(() => loadCredentials(collision()), /account|credential/i);
  assert.equal(loadCredentials(collision({ app_id: 'id-b' })).appSecret, 'scoped');
  await writeEnvFile(root, 'WECHAT_APP_ID=id-b\nWECHAT_APP_SECRET=matching');
  assert.equal(loadCredentials(selected({ app_id: 'id-b' })).appSecret, 'matching');
  assert.equal(loadCredentials().appId, 'id-a');
});

test('multi-account browser profiles do not inherit a shared global login', () => {
  const accounts = [{ name: 'A', alias: 'a' }, { name: 'B', alias: 'b' }];
  const config = { accounts, chrome_profile_path: '/shared' };
  assert.equal(resolveAccount(config, 'b').chrome_profile_path, undefined);
  assert.equal(resolveAccount({ ...config, accounts: [accounts[0]!] }).chrome_profile_path, '/shared');
});

test('browser commands reject malformed or unsupported options before touching input', async t => {
  const root = await makeTempDir('wechat-cli-options-');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await writeExtendFile(root, 'accounts:\n  - name: A\n    alias: a\n    default: true\n  - name: B\n    alias: b\n');
  for (const [file, args, error] of [
    ['wechat-article.ts', ['--summary', '--account', 'b', '--submit'], /--summary requires/],
    ['wechat-browser.ts', ['--title', '--account', 'b', '--submit'], /--title requires/],
    ['wechat-article.ts', ['--source-url', 'https://example.test'], /unknown.*--source-url/i],
    ['wechat-agent-browser.ts', ['--account', 'b'], /--account/],
    ['wechat-agent-browser.ts', [], /configured account|multi-account/i],
    ['wechat-browser.ts', ['--title', 'T', '--content', 'C', '--images', 'absent', '--image', 'absent.png'], /--images.*--image|--image.*--images/i],
  ] as const) {
    const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), path.join(import.meta.dirname, file), ...args], { cwd: root, encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, error, file);
  }
});

test('browser identity requires a unique configured nickname when an account is selected', async () => {
  const { browserAccountName } = await import('./wechat-extend-config.ts');
  const config = { accounts: [{ alias: 'a', name: 'Same' }, { alias: 'b', name: ' Same ' }] };
  assert.throws(() => browserAccountName(config, resolveAccount(config, 'b')), /nickname/i);
  assert.equal(browserAccountName({}, resolveAccount({})), undefined);
  const only = { accounts: [config.accounts[0]!] };
  assert.equal(browserAccountName(only, resolveAccount(only)), 'Same');
});

test('comment settings accept mixed case and reject misspellings', async t => {
  const root = await makeTempDir('wechat-comments-');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  useCwd(t, root);
  await writeExtendFile(root, 'need_open_comment: TRUE\naccounts:\n  - alias: one\n    only_fans_can_comment: True\n');
  const selected = resolveAccount(loadWechatExtendConfig());
  assert.deepEqual([selected.need_open_comment, selected.only_fans_can_comment], [1, 1]);
  await writeExtendFile(root, 'only_fans_can_comment: treu\n');
  assert.throws(loadWechatExtendConfig, /boolean/i);
});

test('account credential lookup stays at the selected mapping depth', async t => {
  const root = await makeTempDir('wx-depth-');
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  useCwd(t,root);
  await writeExtendFile(root,'accounts:\n  - alias: b\n    app_id: B\n    app_secret: fixture\n    previous:\n      app_id: A\n      app_secret: old\n');
  assert.equal(loadCredentials(resolveAccount(loadWechatExtendConfig(),'b')).appId,'B');
  for (const cli of ['wechat-article.ts','wechat-browser.ts','wechat-api.ts']) {
    const r = spawnSync(process.execPath,['--import',import.meta.resolve('tsx'),path.join(import.meta.dirname,cli),'--account=a','--account','b','--dry-run'].filter(arg => cli === 'wechat-api.ts' || arg !== '--dry-run'),{cwd:root,encoding:'utf8'});
    assert.match(r.stderr,/conflicting.*account/i);
  }
});

test('all posting entrypoints recognize YAML account keys before opening a browser or API', async t => {
  const root = await makeTempDir('wechat-account-key-');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'fixture.html'), '<p>Body</p>');
  for (const header of ['accounts :', '"accounts":', "'accounts':"]) {
    await writeExtendFile(root, header + '\n- alias: alpha\n  name: Alpha\n- alias: beta\n  name: Beta\n');
    for (const [script, args] of [
      ['wechat-api.ts', ['fixture.html', '--dry-run', '--title', 'Fixture']],
      ['wechat-browser.ts', []], ['wechat-article.ts', []],
    ] as const) {
      const run = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), path.join(import.meta.dirname, script), ...args], { cwd: root, encoding: 'utf8' });
      assert.equal(run.status, 1);
      assert.match(run.stderr, /Select the WeChat account/);
    }
  }
});

test('an unreadable project config cannot fall through to a different account', async t => {
  const root = await makeTempDir('wechat-config-read-');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  useCwd(t, root);
  await fs.mkdir('.baoyu-skills/wechat-post-editor/EXTEND.md', { recursive: true });
  assert.throws(loadWechatExtendConfig, { code: 'EISDIR' });
});

test('reads account keys from complete YAML mappings and legacy Markdown settings', async t => {
  const root = await makeTempDir('wechat-yaml-map-');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  useCwd(t, root);
  const accounts = [{name:'Alpha',alias:'alpha'}, {name:'Beta',alias:'beta'}];
  for (const content of [
    JSON.stringify({ accounts, default_author:'Fixture' }),
    '  accounts:\n    - {name: Alpha, alias: alpha}\n    - {name: Beta, alias: beta}\n  default_author: Fixture',
    'Local editor notes.\n\n```yaml\n"accounts" : ' + JSON.stringify(accounts) + '\ndefault_author: Fixture\n```',
  ]) {
    await writeExtendFile(root, content);
    const config = loadWechatExtendConfig();
    assert.throws(() => resolveAccount(config), /Select the WeChat account/);
    assert.equal(resolveAccount(config,'beta').default_author,'Fixture');
  }
});

test('a broken project config symlink cannot select fallback credentials', async t => {
  const root = await makeTempDir('wechat-config-symlink-');
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  useCwd(t,root);
  await fs.mkdir('.baoyu-skills/wechat-post-editor', {recursive:true});
  await fs.symlink('missing.md','.baoyu-skills/wechat-post-editor/EXTEND.md');
  assert.throws(loadWechatExtendConfig, {code:'ENOENT'});
});

test('structured declaration or comment settings cannot silently fall back', async t => {
  const root = await makeTempDir('wechat-config-type-');
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  useCwd(t, root);
  for (const field of ['default_original','default_collection','default_content_source','need_open_comment','only_fans_can_comment']) {
    for (const config of [field+': [unexpected]', 'accounts:\n- alias: work\n  '+field+': [unexpected]']) {
      await writeExtendFile(root,config);
      assert.throws(loadWechatExtendConfig, new RegExp(field));
    }
  }
});
