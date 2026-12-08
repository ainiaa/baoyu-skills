---
name: wechat-post-editor
description: Creates and edits WeChat Official Account (微信公众号) drafts using Ego by default. Supports articles, image-text posts (贴图), existing drafts and eligible API routes. Use for 微信公众号, 公众号草稿, or posting an article or gallery to a WeChat Official Account.
version: 0.1.2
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
| `scripts/wechat-api.ts` | Article posting via API (文章) |
| `scripts/md-to-wechat.ts` | Markdown → WeChat-ready HTML with image placeholders |
| `scripts/wechat-article-review.ts` | Compare the confirmed article with an Ego editor snapshot offline |
| `scripts/wechat-ego-article-check.ts` | Confirm an existing article in Ego before editing, before saving, and after reopening it from the draft box |
| `scripts/wechat-existing-draft-cli.ts` | Inspect and append published links to an existing draft in Ego |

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
default_publish_method: ego
default_author: 宝玉
need_open_comment: 1
only_fans_can_comment: 0
# Account declaration defaults require user authorization. Example account values:
# default_original: true            # 文字原创
# default_content_source: 个人观点，仅供参考
# Optional existing collection (exact name); use none to clear:
# default_collection: AI相关

# Optional fixed-egress API fallback for eligible new drafts.
# Keep Ego as the default and add this server's public egress IP to WeChat's allowlist.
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

## Ego preflight

Run `ego-browser skill` before opening or resuming the WeChat dashboard. Use its TaskSpace and handoff instructions. If Ego is unavailable or the account needs sign-in, report that or ask the user to resume in the same space. The Chrome permission probe is only for explicitly requested Chrome work.

## Image-Text Posting (图文)

For up to nine images, use the [Ego image-text workflow](references/ego-posting.md#image-text-draft-贴图). A selected API route uses `--type newspic` and the [gallery payload rules](#step-4-publish). The [Chrome image-text commands](references/image-text-posting.md) apply when the user explicitly requests Chrome.

## Article Posting Workflow (文章)

For an existing article update, start with [the original draft and final version checks](references/article-posting.md#update-part-of-an-existing-draft). Use Ego to confirm the account, draft ID, and final version before any editor change. Every body edit, including a one-line correction, requires a full-article layout review before completing the task. After saving, reopen the same draft from 「草稿箱」 in Ego and check the actual WeChat preview from the first section through the references at mobile and desktop widths.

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

Load EXTEND.md (see Preferences), including article declarations. If preferences are missing, follow first-time setup. Resolve the account before applying its options.

### Step 1: Determine Input Type

| Input | Detection | Next |
|-------|-----------|------|
| HTML file | Path ends `.html`, file exists | Skip to Step 3 |
| Markdown file | Path ends `.md`, file exists | Step 2 |
| Plain text | Not a file path, or file doesn't exist | Save to markdown, then Step 2 |

**Plain text**: save to `post-to-wechat/YYYY-MM-DD/<slug>.md` (slug = 2-4 meaningful words, kebab-case, Chinese translated to English), then treat as markdown.

### Step 1.5: Series, writing and visuals

For a new article or a requested revision, read [article-quality.md](references/article-quality.md) before syncing. For a series, inspect the actual earlier articles and their saved/rendered styles, then select that series' [named template](references/article-quality.md#series-templates) for new Markdown drafts. A shared subject or account does not establish a series. When updating an existing draft, preserve the confirmed original styling unless the user requests a restyle. Review the complete final draft for natural expression, factual consistency and unverified claims. By default deliver an illustrated article with a cover and relevant body figures; use tables or diagrams when they clarify the topic. Honor explicit text-only, unchanged-content, no-image, or other user instructions. If a required reference or asset is unavailable, state the gap rather than claiming completion.

For an already-finished article supplied solely for syncing, review and identify problems; make corrections and add figures within the user's authorization, preserving meaning. Do not silently rewrite user-specified wording or invent facts. Do not treat a successful renderer or a checklist as a substitute for reading the article.

### Step 2: Select Publishing Method and Configure

Use the method explicitly requested in the current turn. For new drafts with no explicit method, honor the selected account’s configured `api` or `remote-api` route when it supports the request. Use `ego` for an unset method or the legacy `browser` value. For existing drafts, default to Ego. Select Chrome/CDP only if the user explicitly requests it in the current turn. Never switch to Chrome, Playwright, or another standalone browser automatically.

| Method | Role | Requires |
|--------|------|----------|
| `ego` | Default editor for new articles, image-text posts and existing drafts | Ego and a signed-in WeChat session |
| `remote-api` | Configured route or allowed fallback for eligible drafts | API credentials and an SSH-reachable server with an allowlisted public egress IP |
| `api` | Explicit or configured direct API | API credentials and an allowlisted local public egress IP |
| Chrome/CDP | Explicit Chrome request only | See [Chrome article instructions](references/article-posting.md#chrome-article-commands) |

For a **new article draft**, use a configured `remote-api` fallback after an Ego technical failure only when all of the following hold:

- The failure happened before a draft could have been saved, or inspecting the draft box confirmed that the browser did not create the draft. A save or read-back timeout leaves the result unknown until it is checked.
- The API can preserve all requested and configured settings. If `original` resolves to `true`, a creation-source label is set, or a collection is named, continue in the editor. Preserve those settings even when the browser fails.
- The selected account has API credentials and a configured `remote_publish_host` whose public egress IP is allowlisted. Use `wechat-api.ts --remote` with the same account and article input. If configuration is missing, report which part is missing. A site or permission denial is not a browser connection failure.

For **existing drafts**, prefer the editor. If it is unavailable and the user requests the fixed-egress API fallback, use the [existing-draft mode](references/article-posting.md#fixed-egress-api-for-eligible-existing-drafts), which can find a draft by exact title and calls `draft/get` and `draft/update` for the same API `media_id` and article index. Start with a read-only preview. An editor save with an unknown result must be checked before making any further write.

The public draft API does not expose originality, creation-source label, or collection. The observed account lost all three after a `draft/update` call. `content_source_url` controls 「阅读原文」. Submit an API update only when those three settings are verified absent on the target and the selected account's configuration does not require them. Use the editor for drafts with those settings or when their state is unknown. If a requested setting is already visibly correct, leave it untouched without opening its dialog.

**API selected + missing credentials** → run guided setup per `references/api-setup.md` (writes to `.baoyu-skills/.env`).

**`remote-api`** uses the server's allowlisted public IP. Rendering, image processing, draft assembly and snapshots stay local. HTTPS requests to `api.weixin.qq.com` use an SSH SOCKS5 forward (`ssh -N -D`). The remote host needs `sshd` and outbound network access. Use the remote API command in Step 4 to create a draft.

### Step 3: Resolve Theme/Color and Validate Metadata

1. **Series template**: for new Markdown articles, use the confirmed series name in `series` frontmatter or `--series`. Use one template per article. Conflicting selections and missing templates stop rendering.
2. **Theme and color**: for standalone articles, use CLI `--theme` and `--color`, then EXTEND.md `default_theme` and `default_color`, then the built-in defaults. HTML input uses its supplied layout.
3. **Validate metadata** (frontmatter for markdown, meta tags for HTML):

| Field | Missing → |
|-------|-----------|
| Title | Ask, or press Enter to auto-generate from content |
| Summary | Frontmatter `description` → `summary` → ask or auto-generate |
| Author | CLI `--author` → frontmatter `author` → EXTEND.md `default_author` |
| Source URL | CLI `--source-url` → frontmatter `sourceUrl`/`contentSourceUrl`/`content_source_url` |

Auto-generation: title = first H1/H2 or first sentence; summary = first paragraph, truncated to 120 chars.

For HTML input, both routes use explicit CLI values first, then metadata in the HTML, then the same-name Markdown file. A configured author or an automatically derived digest fills a remaining empty field.

Browser article mode checks the Markdown source or the same-name Markdown file beside an HTML input for declarations. For a requested read-more URL, use the visible enabled 阅读原文 field in Ego or an eligible API route.

4. **Cover image** (required for API `article_type=news`): CLI `--cover` → frontmatter (`coverImage` / `featureImage` / `cover_image` / `cover` / `image`) → `imgs/cover.png` → first inline image → stop and request one if still missing. Local paths and `http(s)://` URLs are both accepted.

### Step 4: Publish

**Ego method (default)** follows the [new draft workflow](references/ego-posting.md) for Markdown, HTML and plain text. Prepare Markdown with `md-to-wechat.ts`. For a series, keep the established saved HTML style. Verify formatting and links in the reopened draft because the editor may normalize pasted HTML.

Markdown preparation and both API routes reuse cached Mermaid images. Pass `--ego-space <id>` from the active Ego TaskSpace to render uncached diagrams there. For visual layout review, use [an Ego preview](references/ego-posting.md#visual-preview-in-ego) in the same space. A missing or failed Ego space leaves the operation stopped rather than switching browsers.

**No SVG body images**: convert to PNG/JPG first.

**Citations**: markdown input converts ordinary external links to bottom citations by default; pass `--no-cite` only if the user explicitly wants inline links. HTML input is left as-is.

**API method** (accepts `.md` or `.html`):

```bash
${BUN_X} {baseDir}/scripts/wechat-api.ts <file> --direct --theme <theme> [--ego-space <id>] [--color <color>] [--title <title>] [--summary <summary>] [--author <author>] [--cover <cover_path>] [--source-url <url>] [--no-cite]
```

Use `--direct` when selecting the direct API. `--dry-run` shows the resolved API route before any draft write. Add `--preview --ego-space <id>` when layout needs a visual review. Pass `--theme` (even `default`) and pass `--color` when set by the user or EXTEND.md.

**Remote API method** (same script, adds `--remote`):

```bash
${BUN_X} {baseDir}/scripts/wechat-api.ts <file> --theme <theme> --remote [--ego-space <id>] [--remote-host <host>] [--remote-user <user>] [--remote-port <port>] [--remote-identity-file <path>] [--remote-known-hosts-file <path>] [--remote-strict-host-key-checking yes|no|accept-new] [--remote-connect-timeout <s>] [--remote-proxy-jump <spec>]
```

Any `--remote-*` flag implies `--remote`. CLI values override account-level then global `remote_publish_*` keys from EXTEND.md. Setting `default_publish_method: remote-api` also enables remote mode without `--remote`.

**`draft/add` payload rules**:
- Endpoint: `POST https://api.weixin.qq.com/cgi-bin/draft/add?access_token=ACCESS_TOKEN`
- `article_type`: `news` (default) or `newspic`
- For `newspic`, put the intended cover image first and omit a separate cover, summary and read-more URL. Explicit values for any of those fields stop both dry-run and submission before upload.
- For `news`, include `thumb_media_id` (cover required)
- Always include `need_open_comment` (default `1`) and `only_fans_can_comment` (default `0`), even though the CLI doesn't expose them
- For `news`, optional `content_source_url` ("阅读原文", HTTPS, up to 1024 bytes, without credentials) from `--source-url` or frontmatter (see Step 3)

**Chrome/CDP method** is available for an explicit Chrome request. See [Chrome article commands](references/article-posting.md#chrome-article-commands).

Editor article declarations use explicit request/CLI values, then frontmatter, then account/global defaults. Use `content_source: none` for “无需声明”. Verify declarations and the selected account after reopening the saved draft. Treat unavailable controls or failed verification as errors; keep the editor available and inspect the same draft before retrying an interrupted save.

Both API routes read back every created draft once using the returned `media_id`. For news, verification checks the body (including image markup and ordered article links), cover, title, comment settings and supplied metadata. For galleries it checks the saved text, ordered photo IDs, title, author when supplied, and comment settings. If verification fails, inspect the reported draft ID before submitting again.

Follow [the article verification workflow](references/article-quality.md#check-what-was-actually-saved) for every Ego article draft. Its completion check covers draft identity, the confirmed version, body, tables, figures, references and settings, and actual WeChat layout from the reopened draft. Apply the account's authorized settings on existing updates as well as new articles. Surface any declaration changes before editing and verify the exact options after reopening.

For appending published article links or changing an existing footer, follow the scoped Ego editor workflow. The experimental [append tooling](references/article-posting.md#egolite-workflow) can inspect an existing editor, and `--export-html` prepares a complete link block offline. If a save was already attempted, check the existing draft before appending again.

For collections: `--collection <exact name>` / `--no-collection` → frontmatter `collection` → account/global `default_collection`. Choose exactly one existing collection; do not create a collection or guess among duplicate names. The selected collection is verified after reload. An explicit original author is filled when needed; after reload, verify the visible original author without opening a dialog when available, otherwise use and cancel the scoped original dialog. Read-only authors must match the requested value. Declaring originality accepts the original-use agreement shown in that dialog; whitelist, quick-reprint and rewards settings remain unchanged.

In Ego, follow the installed guide for connection failures or handoff. Keep the same space and account. Verify the saved draft before attempting another write. Use mock/local protocol fixtures for automated checks.

Parameters and placeholder flow: `references/article-posting.md`.

### Step 5: Completion Report

For an Ego article, report the account, title and draft ID, the result of reopening from 「草稿箱」, the result of the full-article layout review in the actual preview, and the verified declaration selections. Report unverified checks or an unknown save outcome explicitly. Include relevant source or generated file paths. For API draft results, report `media_id`, title, summary, image count and applied comment settings. A draft save ends with the article in the draft box.

## Feature Comparison

| Feature | Image-Text (Ego) | Article (API) | Article (Remote API) | Article (Ego) |
|---------|:---:|:---:|:---:|:---:|
| Plain text input | ✗ | ✓ | ✓ | ✓ |
| HTML input | ✗ | ✓ | ✓ | ✓ |
| Markdown input | Title/content | ✓ | ✓ | ✓ |
| Multiple images | ✓ (up to 9) | ✓ (inline) | ✓ (inline) | ✓ (inline) |
| Themes | ✗ | ✓ | ✓ | ✓ |
| Auto-generate metadata | ✗ | ✓ | ✓ | ✓ |
| Default cover fallback (`imgs/cover.png`) | ✗ | ✓ | ✓ | ✗ |
| Comment control | ✗ | ✓ | ✓ | ✗ |
| Requires Ego | ✓ | ✗ | ✗ | ✓ |

## Troubleshooting

| Issue | Fix |
|-------|-----|
| Missing API credentials | Follow guided setup in Step 2 |
| Access token error | Verify credentials valid and not expired |
| WeChat sign-in required | Hand off the existing Ego space for QR sign-in and resume there |
| No cover image | Add frontmatter cover or place `imgs/cover.png` in article directory |
| Wrong comment defaults | Check `need_open_comment` / `only_fans_can_comment` in EXTEND.md |
| Ego paste fails | Verify the focused body editor and inspect the same page before retrying |
| `Remote publish host is required` | Set `--remote-host` or `remote_publish_host` in EXTEND.md |
| `SOCKS proxy on 127.0.0.1:… not ready` | SSH could not start the tunnel — check key, host, `StrictHostKeyChecking`, or use `--remote-connect-timeout` |
| `ssh exited early` during remote publish | Verify the user can `ssh` non-interactively to the server; raise `--remote-connect-timeout` if the link is slow |
| Remote API call returns `errcode 40164` (invalid IP) | The remote server's egress IP is not on WeChat's allowlist; add it in 公众号设置 → IP 白名单 |

## Extension Support

Custom configuration via EXTEND.md — see Preferences.
