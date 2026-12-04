# Multi-Account Support

Read when EXTEND.md has an `accounts:` block, the user names a specific account, or per-account credentials are needed.

## Compatibility

| Condition | Mode | Behavior |
|-----------|------|----------|
| No `accounts` block | Single-account | Original behavior |
| `accounts` with 1 entry | Single-account | Auto-select, no prompt |
| `accounts` with 2+ entries | Multi-account | Prompt to select before publishing |
| `accounts` with `default: true` | Multi-account | Pre-select default; user can switch |

## EXTEND.md Example

```md
default_theme: default
default_color: blue

accounts:
  - name: 宝玉的技术分享
    alias: baoyu
    default: true
    default_publish_method: api
    default_author: 宝玉
    need_open_comment: 1
    only_fans_can_comment: 0
    app_id: your_wechat_app_id
    app_secret: your_wechat_app_secret
  - name: AI工具集
    alias: ai-tools
    default_publish_method: ego
    default_author: AI工具集
    need_open_comment: 1
    only_fans_can_comment: 0
```

## Per-Account vs Global Keys

**Per-account** (also accepted globally as fallback): `default_publish_method`, `default_author`, `need_open_comment`, `only_fans_can_comment`, `remote_publish_host`, `remote_publish_user`, `remote_publish_port`, `remote_publish_identity_file`, `remote_publish_known_hosts_file`, `remote_publish_strict_host_key_checking`, `remote_publish_connect_timeout`, `remote_publish_proxy_jump`.

**Global-only** (always shared): `default_theme`, `default_color`.

## Account Selection (Step 0.5)

The new-draft commands accept both `--account <alias>` and `--account=<alias>`. With multiple accounts, choose an alias when there is no unique default.

Between Step 0 and Step 1:

```
if --account <alias> is supplied:
    → require exactly one matching account
elif no accounts block:
    → single-account mode (original behavior)
elif accounts.length == 1:
    → auto-select the only account
elif one account has default: true:
    → require a unique alias for the default and select it
else:
    → ask the user to choose, then pass the alias to the command
```

## Credential Resolution (API Method)

For the selected account with alias `{alias}`, try in this order (first hit wins):

1. `app_id` / `app_secret` inline in the EXTEND.md account block
2. Env vars `WECHAT_{ALIAS}_APP_ID` / `WECHAT_{ALIAS}_APP_SECRET` (alias uppercased, hyphens → underscores)
3. `.baoyu-skills/.env` with the prefixed key `WECHAT_{ALIAS}_APP_ID`
4. `~/.baoyu-skills/.env` with the prefixed key
5. For multiple accounts, an unprefixed pair is eligible only when its App ID matches an ID established by the selected account’s inline or alias-specific settings. A single account can use the unprefixed pair when no App ID is configured. A configured App ID must match in either mode.

### .env Multi-Account Example

```bash
# Account: baoyu
WECHAT_BAOYU_APP_ID=your_wechat_app_id
WECHAT_BAOYU_APP_SECRET=your_wechat_app_secret

# Account: ai-tools
WECHAT_AI_TOOLS_APP_ID=your_ai_tools_wechat_app_id
WECHAT_AI_TOOLS_APP_SECRET=your_ai_tools_wechat_app_secret
```

## Ego account identity and explicit Chrome profiles

Set each account’s `name` to its exact, unique Official Account nickname. In Ego, check the visible nickname before opening the editor. If it does not match, resume or hand off the same space to switch accounts. The profile options below apply only to explicitly requested Chrome work.

| Source | Path |
|--------|------|
| Account `chrome_profile_path` in EXTEND.md | Use as-is |
| Auto-generated from alias | `{shared_profile_parent}/wechat-{alias}/` |
| Single-account fallback | Global `chrome_profile_path` or default profile |

## CLI `--account` Flag

For an explicitly selected API or Chrome route, pass the selected alias to its command. The legacy `wechat-agent-browser.ts` entry uses an unbound session and rejects configured accounts and account flags.

```bash
${BUN_X} {baseDir}/scripts/wechat-api.ts <file> --theme default --account ai-tools
${BUN_X} {baseDir}/scripts/wechat-article.ts --markdown <file> --theme default --account baoyu --submit
${BUN_X} {baseDir}/scripts/wechat-browser.ts --markdown <file> --images ./photos/ --account baoyu
```

## Remote API Publishing

How `remote-api` works: SKILL.md Step 2.

### Per-Account Configuration

```md
default_theme: default
default_color: blue
default_publish_method: ego   # Ego is the default

accounts:
  - name: 宝玉的技术分享
    alias: baoyu
    default: true
    default_publish_method: api
    # ...
  - name: AI工具集
    alias: ai-tools
    default_publish_method: remote-api
    default_author: AI工具集
    app_id: your_ai_tools_app_id
    app_secret: your_ai_tools_app_secret
    remote_publish_host: ai-tools-server.example.com
    remote_publish_user: deploy
    remote_publish_port: 22
    remote_publish_identity_file: /home/me/.ssh/id_ed25519
    remote_publish_known_hosts_file: /home/me/.ssh/known_hosts
    remote_publish_strict_host_key_checking: accept-new
```

Account-level `remote_publish_*` values override top-level globals. CLI `--remote-*` flags override both.
To use a fixed egress IP only as a fallback, keep the account's `default_publish_method` as `ego` and set its `remote_publish_*` keys. The Skill switches eligible new drafts by adding `--remote`, following the [method selection rules](../SKILL.md#step-2-select-publishing-method-and-configure).

### CLI Usage

```bash
# Use the account's default_publish_method (remote-api here):
${BUN_X} {baseDir}/scripts/wechat-api.ts <file> --theme default --account ai-tools

# Force remote mode regardless of default_publish_method:
${BUN_X} {baseDir}/scripts/wechat-api.ts <file> --theme default --account baoyu --remote --remote-host other-server.example.com
```

### Security Notes

- Authentication is SSH key only. Passwords and `ssh-askpass` are not used.
- Only the typed `remote_publish_*` keys are read; raw `ssh` / `scp` options are intentionally not supported.
- The tunnel forwards raw TCP; TLS verification for `api.weixin.qq.com` is still performed end-to-end by the local process.

Keep each account’s alias, name and credentials directly on that account entry. Nested metadata does not supply credentials. Conflicting `--account` values stop the command before it opens an editor or contacts the API.

Account keys follow YAML quoting and spacing rules. If a higher-priority EXTEND.md exists but cannot be read, fix that file before proceeding. Lookup advances to the next location only for a missing file.
