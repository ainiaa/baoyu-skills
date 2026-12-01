---
name: wechat-post-editor
description: Saves WeChat Official Account (微信公众号) drafts through the browser by default, with a configured fixed-egress API fallback for eligible new article drafts. Supports new articles from HTML, Markdown or plain text, image-text posts (贴图), and appending published article links to an existing draft through the editor. Use when user mentions "发布公众号", "post to wechat", "微信公众号", or "贴图/图文/文章".
version: 0.1.0
metadata:
  openclaw:
    homepage: https://github.com/ainiaa/baoyu-skills
    requires:
      anyBins:
        - bun
        - npx
---

# WeChat Post Editor

## Maintained Fork

`wechat-post-editor` is maintained in `ainiaa/baoyu-skills`, branch `main`. It has its own installation and preferences. See [fork maintenance](references/fork-maintenance.md) for upstream tracking, rollback and verification.

## User Input Tools

When this skill prompts the user, follow this tool-selection rule (priority order):

1. **Prefer built-in user-input tools** exposed by the current agent runtime — e.g., `AskUserQuestion`, `request_user_input`, `clarify`, `ask_user`, or any equivalent.
2. **Fallback**: if no such tool exists, emit a numbered plain-text message and ask the user to reply with the chosen number/answer for each question.
3. **Batching**: if the tool supports multiple questions per call, combine all applicable questions into a single call; if only single-question, ask them one at a time in priority order.

Concrete `AskUserQuestion` references below are examples — substitute the local equivalent in other runtimes.

## Language

Reply in the user's language; keep paths, flags, field names in English.

## Script Directory

`{baseDir}` = this SKILL.md's directory. Resolve `${BUN_X}`: prefer `bun`; else `npx -y bun`; else suggest `brew install oven-sh/bun/bun`.

| Script | Purpose |
|--------|---------|
| `scripts/wechat-browser.ts` | Image-text posts (图文) |
| `scripts/wechat-article.ts` | Article posting via browser (文章) |
| `scripts/wechat-api.ts` | Article posting via API (文章) |
| `scripts/md-to-wechat.ts` | Markdown → WeChat-ready HTML with image placeholders |
| `scripts/check-permissions.ts` | Verify environment & permissions |

## Preferences (EXTEND.md)

First hit wins:

| Path | Scope |
|------|-------|
| `.baoyu-skills/wechat-post-editor/EXTEND.md` | Project |
| `${XDG_CONFIG_HOME:-$HOME/.config}/baoyu-skills/wechat-post-editor/EXTEND.md` | XDG |
| `$HOME/.baoyu-skills/wechat-post-editor/EXTEND.md` | User home |

When all three paths are absent, read the legacy `baoyu-post-to-wechat/EXTEND.md` paths in the same order. To change preferences while using a legacy file, first copy the complete file to the `wechat-post-editor` path at the same scope, then edit the copy. Each file supplies the complete configuration, including any account settings. If neither name has preferences, run [first-time setup](references/config/first-time-setup.md).

**Minimum keys** (case-insensitive, accept `1/0` or `true/false`):

| Key | Default | Mapping |
|-----|---------|---------|
| `default_author` | empty | Fallback for `author` when CLI/frontmatter not provided |
| `need_open_comment` | `1` | `articles[].need_open_comment` in `draft/add` |
| `only_fans_can_comment` | `0` | `articles[].only_fans_can_comment` in `draft/add` |

**Recommended EXTEND.md**:

```md
default_theme: default
default_color: blue
default_publish_method: browser
default_author: 宝玉
need_open_comment: 1
only_fans_can_comment: 0
default_original: true
default_content_source: 内容由AI生成
# Optional existing collection (exact name); use none to clear:
# default_collection: AI相关
chrome_profile_path: /path/to/chrome/profile

# Optional fixed-egress API fallback for eligible new drafts.
# Keep browser as the default and add this server's public egress IP to WeChat's allowlist.
# remote_publish_host: server.example.com
# remote_publish_user: deploy
# remote_publish_port: 22
# remote_publish_identity_file: ~/.ssh/id_ed25519
# remote_publish_known_hosts_file: ~/.ssh/known_hosts
# remote_publish_strict_host_key_checking: accept-new
# remote_publish_connect_timeout: 10
# remote_publish_proxy_jump: bastion.example.com
```

Only the typed `remote_publish_*` keys are honored (no raw `ssh`/`scp` options). SSH key auth only (no passwords).

WeChat API calls use a 30-second request deadline for both direct and SOCKS connections. A timed-out write may already have succeeded; check the existing draft or material before retrying.

**Theme options**: default, grace, simple, modern. **Color presets**: blue, green, vermilion, yellow, purple, sky, rose, olive, black, gray, pink, red, orange (or hex).

**Value priority**: CLI args → frontmatter → EXTEND.md (account-level → global) → skill defaults.

`default_original`, `default_content_source`, and `default_collection` apply to **browser articles**. They are optional: without an explicit value, preserve the editor's existing selection. Never infer originality or AI provenance from the article. Use only a user-authorized declaration/default. When a declaration or named collection is requested, select browser article mode; the API script rejects unsupported settings before uploading rather than silently dropping them. Image-text posting does not implement these article settings.

## Multi-Account

An `accounts:` block with 2+ entries adds Step 0.5 (account selection; auto-selects via `default: true` or `--account <alias>`). Per-account keys, credential resolution, Chrome profiles: `references/multi-account.md`.

## Pre-flight Check (Optional)

Before first use, suggest (user can skip):

```bash
${BUN_X} {baseDir}/scripts/check-permissions.ts
```

| Check fails | Fix |
|-------------|-----|
| Chrome | Install Chrome or set `WECHAT_BROWSER_CHROME_PATH` |
| Profile dir | Shared profile at `baoyu-skills/chrome-profile` |
| Bun runtime | `brew install oven-sh/bun/bun` or `npm install -g bun` |
| Accessibility (macOS) | System Settings → Privacy & Security → Accessibility → enable terminal app |
| Private image pasteboard (macOS) | Ensure Swift/AppKit (macOS: `xcode-select --install`) |
| Paste keystroke (Linux) | Install `xdotool` (X11) or `ydotool` (Wayland) |
| API credentials | Follow guided setup in Step 2, or set in `.baoyu-skills/.env` |

On macOS the preflight reads back an image on a private pasteboard and reports the probe process’s accessibility trust. Paste keystrokes remain untested.

## Image-Text Posting (图文)

Up to 9 images:

```bash
${BUN_X} {baseDir}/scripts/wechat-browser.ts --markdown article.md --images ./images/
${BUN_X} {baseDir}/scripts/wechat-browser.ts --title "标题" --content "内容" --image img.png --submit
```

Details: `references/image-text-posting.md`.

## Article Posting Workflow (文章)

For a request to edit an existing article, start with [updating part of an existing draft](references/article-posting.md#update-part-of-an-existing-draft). Use the browser the user names and confirm the existing account and draft in that browser. This path starts with the existing editor and its saved settings.

```
- [ ] Step 0: Load preferences (EXTEND.md)
- [ ] Step 0.5: Resolve account (multi-account only — see references/multi-account.md)
- [ ] Step 1: Determine input type
- [ ] Step 1.5: Match prior series and review the complete article
- [ ] Step 2: Select method and configure credentials
- [ ] Step 3: Resolve theme/color and validate metadata
- [ ] Step 4: Publish to WeChat
- [ ] Step 5: Report completion
```

### Step 0: Load Preferences

Load EXTEND.md (see Preferences); if missing, finish first-time setup before any other question. Cache `default_theme`, `default_color`, `default_author`, `need_open_comment`, `only_fans_can_comment`.

### Step 1: Determine Input Type

| Input | Detection | Next |
|-------|-----------|------|
| HTML file | Path ends `.html`, file exists | Skip to Step 3 |
| Markdown file | Path ends `.md`, file exists | Step 2 |
| Plain text | Not a file path, or file doesn't exist | Save to markdown, then Step 2 |

**Plain text**: save to `post-to-wechat/YYYY-MM-DD/<slug>.md` (slug = 2-4 meaningful words, kebab-case, Chinese translated to English), then treat as markdown.

### Step 1.5: Series, writing and visuals

For a new article or a requested revision, read [article-quality.md](references/article-quality.md) before syncing. For a series, first find and inspect the actual earlier articles and their saved/rendered styles; a generic theme or a local preview is not evidence of a match. Review the complete final draft for natural expression, factual consistency and unverified claims. By default deliver an illustrated article with a cover and relevant body figures; use tables or diagrams when they clarify the topic. Honor explicit text-only, unchanged-content, no-image, or other user instructions. If a required reference or asset is unavailable, state the gap rather than claiming completion.

For an already-finished article supplied solely for syncing, review and identify problems; make corrections and add figures within the user's authorization, preserving meaning. Do not silently rewrite user-specified wording or invent facts. Do not treat a successful renderer or a checklist as a substitute for reading the article.

### Step 2: Select Publishing Method and Configure

For article drafts, use the method the user explicitly requests or the selected account's configured default. When neither is set, start with `browser`. Keep `default_publish_method: browser` to use this order with a configured fixed-egress fallback.

| Method | Role | Requires |
|--------|------|----------|
| `browser` | First choice by default | A signed-in browser session |
| `remote-api` | Fallback for eligible new and existing drafts, or an explicitly selected route | API credentials and an SSH-reachable server with an allowlisted public egress IP |
| `api` | Direct API when requested or explicitly configured | API credentials and an allowlisted local public egress IP |

For a **new article draft**, switch from `browser` to `remote-api` after a technical browser failure only when all of the following hold:

- The failure happened before a draft could have been saved, or inspecting the draft box confirmed that the browser did not create the draft. A save or read-back timeout leaves the result unknown until it is checked.
- The API can preserve all requested and configured settings. If `original` resolves to `true`, a creation-source label is set, or a collection is named, continue in the editor. Preserve those settings even when the browser fails.
- The selected account has API credentials and a configured `remote_publish_host` whose public egress IP is allowlisted. Use `wechat-api.ts --remote` with the same account and article input. If configuration is missing, report which part is missing. A site or permission denial is not a browser connection failure.

For **existing drafts**, prefer the editor. If it is unavailable and the user requests the fixed-egress API fallback, use the [existing-draft mode](references/article-posting.md#fixed-egress-api-for-eligible-existing-drafts), which can find a draft by exact title and calls `draft/get` and `draft/update` for the same API `media_id` and article index. Start with a read-only preview. An editor save with an unknown result must be checked before making any further write.

The public draft API does not expose originality, creation-source label, or collection. The observed account lost all three after a `draft/update` call. `content_source_url` controls 「阅读原文」. Submit an API update only when those three settings are verified absent on the target and the selected account's configuration does not require them. Use the editor for drafts with those settings or when their state is unknown. If a requested setting is already visibly correct, leave it untouched without opening its dialog.

**API selected + missing credentials** → run guided setup per `references/api-setup.md` (writes to `.baoyu-skills/.env`).

**`remote-api`** uses the server's allowlisted public IP. Rendering, image processing, draft assembly and snapshots stay local. HTTPS requests to `api.weixin.qq.com` use an SSH SOCKS5 forward (`ssh -N -D`). The remote host needs `sshd` and outbound network access. Use the remote API command in Step 4 to create a draft.

### Step 3: Resolve Theme/Color and Validate Metadata

1. **Theme**: CLI `--theme` → EXTEND.md `default_theme` → `default` (don't ask if resolved).
2. **Color**: CLI `--color` → EXTEND.md `default_color` → omit (theme default applies).
3. **Validate metadata** (frontmatter for markdown, meta tags for HTML):

| Field | Missing → |
|-------|-----------|
| Title | Ask, or press Enter to auto-generate from content |
| Summary | Frontmatter `description` → `summary` → ask or auto-generate |
| Author | CLI `--author` → frontmatter `author` → EXTEND.md `default_author` |
| Source URL | CLI `--source-url` → frontmatter `sourceUrl`/`contentSourceUrl`/`content_source_url` |

Auto-generation: title = first H1/H2 or first sentence; summary = first paragraph, truncated to 120 chars.

For HTML input, both routes use explicit CLI values first, then metadata in the HTML, then the same-name Markdown file. A configured author or an automatically derived digest fills a remaining empty field.

Browser article mode checks the Markdown source or the same-name Markdown file beside an HTML input for declarations. A configured read-more URL requires an eligible API route or manual entry in the editor.

4. **Cover image** (required for API `article_type=news`): CLI `--cover` → frontmatter (`coverImage` / `featureImage` / `cover_image` / `cover` / `image`) → `imgs/cover.png` → first inline image → stop and request one if still missing. Local paths and `http(s)://` URLs are both accepted.

### Step 4: Publish

For a normal Markdown submission, let the script convert internally: API renders `<img>` for upload, browser uses placeholders for paste-and-replace. For a series with an established saved HTML style, use a verified HTML input matching that style and the selected method's image rules; do not replace the style with a default Markdown theme. Verify the saved output, since the editor may normalize pasted HTML.

**No SVG body images**: convert to PNG/JPG first.

**Citations**: markdown input converts ordinary external links to bottom citations by default; pass `--no-cite` only if the user explicitly wants inline links. HTML input is left as-is.

**API method** (accepts `.md` or `.html`):

```bash
${BUN_X} {baseDir}/scripts/wechat-api.ts <file> --theme <theme> [--color <color>] [--title <title>] [--summary <summary>] [--author <author>] [--cover <cover_path>] [--source-url <url>] [--no-cite]
```

Always pass `--theme` (even `default`). Pass `--color` only when set by the user or EXTEND.md.

**Remote API method** (same script, adds `--remote`):

```bash
${BUN_X} {baseDir}/scripts/wechat-api.ts <file> --theme <theme> --remote [--remote-host <host>] [--remote-user <user>] [--remote-port <port>] [--remote-identity-file <path>] [--remote-known-hosts-file <path>] [--remote-strict-host-key-checking yes|no|accept-new] [--remote-connect-timeout <s>] [--remote-proxy-jump <spec>]
```

Any `--remote-*` flag implies `--remote`. CLI values override account-level then global `remote_publish_*` keys from EXTEND.md. Setting `default_publish_method: remote-api` also enables remote mode without `--remote`.

**`draft/add` payload rules**:
- Endpoint: `POST https://api.weixin.qq.com/cgi-bin/draft/add?access_token=ACCESS_TOKEN`
- `article_type`: `news` (default) or `newspic`
- For `newspic`, put the intended cover image first and omit a separate cover, summary and read-more URL. Explicit values for any of those fields stop both dry-run and submission before upload.
- For `news`, include `thumb_media_id` (cover required)
- Always include `need_open_comment` (default `1`) and `only_fans_can_comment` (default `0`), even though the CLI doesn't expose them
- For `news`, optional `content_source_url` ("阅读原文", HTTPS, up to 1024 bytes, without credentials) from `--source-url` or frontmatter (see Step 3)

**Browser method** (accepts `--markdown` or `--html`):

```bash
${BUN_X} {baseDir}/scripts/wechat-article.ts --markdown <markdown_file> --theme <theme> [--color <color>] [--no-cite] --submit
${BUN_X} {baseDir}/scripts/wechat-article.ts --html <html_file> --submit
${BUN_X} {baseDir}/scripts/wechat-article.ts --markdown <markdown_file> --original --content-source "内容由AI生成" --submit
${BUN_X} {baseDir}/scripts/wechat-article.ts --markdown <markdown_file> --author "Jeff.Liu" --collection "AI相关" --submit
```

Browser article declarations: CLI `--original` / `--no-original` and `--content-source` → Markdown frontmatter `original` / `content_source` → account/global `default_original` / `default_content_source`. Use `--content-source none` for “无需声明”. These are independent of `--source-url` (“阅读原文”). With `--submit` the script saves the draft, checks that the reloaded editor belongs to the same numeric draft ID, and verifies persisted selections; without it the editor is prepared without an explicit save. Missing/ambiguous/disabled controls or failed verification are errors, not successful completion. Leave the browser available for inspection and check the existing draft before rerunning after an interrupted save.

Both API routes read back every created draft once using the returned `media_id`. For news, verification checks the body (including image markup and ordered article links), cover, title, comment settings and supplied metadata. For galleries it checks the saved text, ordered photo IDs, title, author when supplied, and comment settings. If verification fails, inspect the reported draft ID before submitting again.

The browser article script checks input text, image count, code-block text, and the titles, URLs and order of linked WeChat articles before saving and again after reload. Text comparison normalizes ordinary whitespace; code indentation is checked separately. An editor normalization mismatch stops the operation and requires inspection, rather than being reported as success.

When modifying an existing draft, read and snapshot its current content, images, title, cover/crops, author, comments, originality, original author, source and collection before the first write. Preserve the user's current selections, including changes made since a previous read. Check for drift before writing; update the same draft, not a duplicate. After saving, reload and verify those settings and the article itself. Never report a change as saved based only on a local preview or an unsaved editor.

For appending published article links, start with the [Ego inspection workflow](references/article-posting.md#egolite-workflow) on an allowed editor. The append script adds a new block. To change an existing footer or link list, follow the scoped editor workflow linked above. Use the [fallbacks for the same draft](references/article-posting.md#fallbacks-for-the-same-draft) if the browser connection fails. The offline `--export-html` mode prepares a complete link block from the same input when the editor cannot be automated. If a save was already attempted, check the existing draft before appending again.

For collections: `--collection <exact name>` / `--no-collection` → frontmatter `collection` → account/global `default_collection`. Choose exactly one existing collection; do not create a collection or guess among duplicate names. The selected collection is verified after reload. An explicit original author is filled when needed; after reload, verify the visible original author without opening a dialog when available, otherwise use and cancel the scoped original dialog. Read-only authors must match the requested value. Declaring originality accepts the original-use agreement shown in that dialog; whitelist, quick-reprint and rewards settings remain unchanged.

Connection handling: reuse the selected account/profile, retry connection at most three times, and preserve the underlying error. A failed explicit `--cdp-port` does not launch a different browser. A running profile without a working debug endpoint is reported; never kill unrelated Chrome processes or delete the profile to recover. Tests must use Mock/local protocol fixtures and must not launch desktop apps without the user's explicit consent.

Parameters and placeholder flow: `references/article-posting.md`.

### Step 5: Completion Report

Report: input type + path; method; theme/color; title, summary, inline image count; comments open/closed + fans-only/all (API only); requested original/creation-source settings and whether reload verification passed (browser articles); "✓ Draft saved to WeChat Official Account" + `media_id` (API only); next step for API: https://mp.weixin.qq.com → 内容管理 → 草稿箱; files created (`post-to-wechat/YYYY-MM-DD/slug.md` for plain text, `slug.html` if converted). Do not describe a saved draft as published.

## Feature Comparison

| Feature | Image-Text | Article (API) | Article (Remote API) | Article (Browser) |
|---------|:---:|:---:|:---:|:---:|
| Plain text input | ✗ | ✓ | ✓ | ✓ |
| HTML input | ✗ | ✓ | ✓ | ✓ |
| Markdown input | Title/content | ✓ | ✓ | ✓ |
| Multiple images | ✓ (up to 9) | ✓ (inline) | ✓ (inline) | ✓ (inline) |
| Themes | ✗ | ✓ | ✓ | ✓ |
| Auto-generate metadata | ✗ | ✓ | ✓ | ✓ |
| Default cover fallback (`imgs/cover.png`) | ✗ | ✓ | ✓ | ✗ |
| Comment control | ✗ | ✓ | ✓ | ✗ |
| Requires Chrome | ✓ | ✗ | ✗ | ✓ |

## Troubleshooting

| Issue | Fix |
|-------|-----|
| Missing API credentials | Follow guided setup in Step 2 |
| Access token error | Verify credentials valid and not expired |
| Not logged in (browser) | First run opens browser — scan QR to log in. Set `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID` to receive a uniquely identified login QR image via Telegram. If it cannot be isolated, scan in the browser |
| Chrome not found | Set `WECHAT_BROWSER_CHROME_PATH` |
| No cover image | Add frontmatter cover or place `imgs/cover.png` in article directory |
| Wrong comment defaults | Check `need_open_comment` / `only_fans_can_comment` in EXTEND.md |
| Paste fails | Check system clipboard permissions |
| `Remote publish host is required` | Set `--remote-host` or `remote_publish_host` in EXTEND.md |
| `SOCKS proxy on 127.0.0.1:… not ready` | SSH could not start the tunnel — check key, host, `StrictHostKeyChecking`, or use `--remote-connect-timeout` |
| `ssh exited early` during remote publish | Verify the user can `ssh` non-interactively to the server; raise `--remote-connect-timeout` if the link is slow |
| Remote API call returns `errcode 40164` (invalid IP) | The remote server's egress IP is not on WeChat's allowlist; add it in 公众号设置 → IP 白名单 |

## Extension Support

Custom configuration via EXTEND.md — see Preferences.
