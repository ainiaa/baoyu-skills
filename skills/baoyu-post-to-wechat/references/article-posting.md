# Article Posting (文章发表)

## Usage

```bash
${BUN_X} ./scripts/wechat-article.ts --markdown article.md --submit
${BUN_X} ./scripts/wechat-article.ts --markdown article.md --theme grace --author "作者名" --summary "摘要" --submit
```

## Parameters

| Parameter | Description |
|-----------|-------------|
| `--markdown <path>` | Markdown file to convert and post |
| `--theme <name>` | Theme: default, grace, simple, modern |
| `--no-cite` | Keep ordinary external links inline instead of converting them to bottom citations (default: convert) |
| `--title <text>` | Override title (auto-extracted from markdown) |
| `--author <name>` | Author name |
| `--summary <text>` | Article summary |
| `--html <path>` | Pre-rendered HTML file (alternative to markdown) |
| `--profile <dir>` | Chrome profile directory |
| `--cdp-port <port>` | Reuse this local debugging port; fail without launching another browser if unavailable |
| `--original` / `--no-original` | Explicit text-originality declaration; overrides frontmatter and defaults |
| `--content-source <text>` | Creation-source label, e.g. `内容由AI生成`; `none` means `无需声明` |
| `--collection <name>` / `--no-collection` | Choose one existing collection by exact name, or clear the selection |

Frontmatter `title` / `author` are read; otherwise the first `#` heading becomes the title.

## Article Declarations

Frontmatter can contain `original: true` (or `false`) and `content_source: 内容由AI生成`. Set `default_original` and `default_content_source` in global/account `EXTEND.md` for user-authorized defaults. CLI overrides frontmatter, which overrides account/global defaults. Omitted fields preserve the current editor state.

Supported creation-source labels are `内容由AI生成`, `素材来源官方媒体/网络新闻`, `内容剧情演绎仅供娱乐`, `个人观点仅供参考`, `健康医疗分享仅供参考`, `投资观点仅供参考`, and `无需声明`. Chinese/English commas and whitespace are normalized for label matching. Availability remains account-dependent; an unavailable choice is an error. `content_source_url` is the separate “阅读原文” URL.

The original dialog may show a read-only author or an editable author. Use `--author`, the article's author metadata, or `default_author`; an explicitly requested original author replaces a different editable value, even if originality is already enabled. A read-only author must match. After reload, verify the visible original-author summary without opening a dialog when available; otherwise open and cancel the dialog to check. If an editable author is blank and none was provided, the script stops instead of inventing one. The original-use agreement is accepted when declaring originality. Original declaration here means text originality and does not automatically enable rewards or change whitelist/reprint permissions.

## Collections

Use frontmatter `collection: AI相关`, `--collection "AI相关"`, or `default_collection: AI相关` in account/global `EXTEND.md`. CLI overrides frontmatter, then account/global defaults. Use `--no-collection` or `collection: none` to clear a default; an account's `default_collection: none` also overrides a global name. An omitted collection preserves the editor selection.

The script opens only the collection row, waits for dropdown options, chooses one exact existing name, confirms, and verifies the saved selection after reload. A missing/duplicate name is an error. It does not create collections. Screenshot-aligned defaults for Jeff.Liu are configured outside the repository: text originality, author `Jeff.Liu`, collection `AI相关`, creation source `内容由AI生成`.

After saving, the script waits for a new document loader and verifies declarations after reload. Interrupted uploads are not automatically recreated. Check the existing editor/draft first to avoid duplicate drafts. Account-specific layout changes may require selector updates; verification failure must not be reported as success.

## Image Handling

HTML image paths resolve relative to the input file. Browser article mode uploads each local `img src` as an editor image. For local responsive variants in `srcset`, use the direct or remote API path when the article settings allow it, or supply an HTML version with a single source per image. API mode uploads referenced candidates on both `img` and `picture > source`, preserving their descriptors.

1. **Parse**: Images in markdown are replaced with `WECHATIMGPH_N`
2. **Render**: HTML is generated with placeholders in text
3. **Paste**: HTML content is pasted into WeChat editor
4. **Replace**: for each placeholder — select it, scroll into view, Backspace to delete, paste the image from clipboard

## Scripts

| Script | Purpose |
|--------|---------|
| `wechat-article.ts` | Main article publishing script |
| `md-to-wechat.ts` | Markdown to HTML with placeholders |
| `md/render.ts` | Markdown rendering with themes |

# Existing drafts

## Update part of an existing draft

1. Use the user's selected driver. For Ego, run `ego-browser skill`, open or resume the authorized Agent Space and take a read-only snapshot. Confirm the visible account, exact title and numeric `appmsgid` in the existing editor. When Chrome reports a busy session or a connection timeout and Ego is authorized, attempt this read in Ego and report its actual result. Respect explicit site or account restrictions when choosing a driver. After a save attempt with an unknown result, read back that draft before any further write, including when changing drivers.
2. Save a private pre-edit snapshot of the target draft and its observed settings. Capture the article body and ordered image and link targets, title, summary, author, cover and crops, comments, originality and original author, creation source, collection and the 「阅读原文」 link if set. Gather actual state from the editor or matched read-only evidence. If a setting that must be preserved cannot be established, report it before editing. WeChat can autosave editor input. Check identity and compare the current snapshot with the backup before the first edit.
3. In the body editor only, locate the exact old text or contiguous footer once. Select the smallest range, check the selected text, then edit through the keyboard or native editor controls. For an existing footer, edit the signature and heading in place and keep the retained link nodes with their original targets. Remove only the specified entries. If the range is ambiguous or the editor strips a retained link, stop and inspect the same draft against the backup. Compare the edited body with the backup after excluding the authorized range, and check the settings again.
4. Confirm the visible button identifies a draft save, click it once, and reopen the same draft to verify the expected body and retained link targets, ordered images and settings. Allow bounded read-only retries if the first reopen still shows the exact pre-edit draft. A timeout means the save result is unknown. Keep the existing editor and its backup available for inspection.

When adding or restoring links, prefer the native 「超链接」 control and select the exact title under 「已发表内容」. WeChat can show pasted anchors before saving and strip their targets on reopen. It can also turn native links into parameterized article URLs. If a target disappeared, reconcile the same draft. For a link that was already saved, compare its persisted target before and after the edit.

For a live smoke test, use an explicitly identified disposable draft or create a separate draft with a unique test title and synthetic content when authorized. Verify the test title and ID before editing. Test the retained links and settings after reopening. Leave the test draft in the draft box so the result can be inspected.

## Append published article links (experimental)

### Ego(lite) workflow

Use the official `ego-browser` runtime with a dedicated, already active Agent
Space. Check the installed `ego-browser skill` guide for the TaskSpace/Page API.
Complete WeChat sign-in in that Space and open the existing long-form draft from
the draft list. Use a disposable draft for the first live run when access is
available. The command works with the supplied Space ID and managed Page label.
It keeps the original editor and any verification page available for inspection.

Create an `ego-draft.json` using the observed page values. These example
selectors are candidates from prior evidence, and `#observed-account` stands for
the actual account name control you observe in the editor.

```json
{
  "spaceId": 7,
  "pageLabel": "p1",
  "id": "123",
  "title": "Exact article title",
  "account": "Exact Official Account nickname",
  "accountSelector": "#observed-account",
  "selectors": {
    "cover": "#js_cover_area .first_appmsg_cover",
    "original": "#js_original",
    "source": "#js_claim_source_area",
    "collection": "#js_article_tags_area .js_article_tags_label"
  }
}
```

Start with the read-only command. It checks the editor URL, draft ID, title and
visible account, then returns `inspected` with the names of missing or ambiguous
settings. Supply `sourceUrl` for the visible, enabled 阅读原文 URL input or textarea. Its empty value is a verified empty link. A missing, hidden, or disabled field leaves the setting unverified. `source` identifies the separate creation-source declaration.
A matched selector only establishes that one control was found.
Confirm it actually represents the setting before supplying it for a write.

```sh
bun scripts/wechat-existing-draft-cli.ts --ego /absolute/ego-draft.json
```

After the inspection is complete and all eight settings selectors have been
verified, submit with the same published-links JSON used by the offline exporter:

```sh
WECHAT_DRAFT_BACKUP=/private/new-ego-snapshot.json bun scripts/wechat-existing-draft-cli.ts \
  --ego /absolute/ego-draft.json --links /absolute/links.json --submit
```

This path backs up the draft, checks the keyboard caret is at the end of the
editable body, pastes the link block, verifies the links and preserved content,
clicks the draft save button once, and reads the same editor in a new Page.
Success requires matching content, links and observed settings in that Page.
If WeChat strips link targets, use the editor's native hyperlink control in the
live trial and verify the targets after reopening. A failed or interrupted save
requires inspecting the original draft before another write.

## Local CDP workflow

`wechat-existing-draft-cli.ts` is a separate, opt-in path for an already-open
draft editor on an existing local CDP connection. It does not launch a browser
or create a draft. Do not use it to bypass a browser or computer-use denial.
The integration has offline fixture coverage only; the actual editor selectors,
save notification, rich-text insertion and settings persistence must be checked
against a disposable real draft after access is allowed.

Prepare a JSON array of `{ "title": "...", "url": "https://mp.weixin.qq.com/s/..." }`
and a selectors JSON object containing `expectedAccount` (the exact visible account name), `accountSelector` (its unique control outside the body editor), and eight nonempty setting selectors: `cover`, `crop`,
`comments`, `original`, `originalAuthor`, `source`, `sourceUrl`, and `collection`. Each must
identify exactly one distinct control outside the body editor. These selectors
must be verified against the actual editor and must cover all relevant values;
there are deliberately no guessed defaults. If any control cannot be identified,
do not submit. The reader compares selected DOM and form values; this is not proof
that it captures hidden server-side settings or every aspect of a crop.

```sh
WECHAT_DRAFT_BACKUP=/absolute/private/new-snapshot.json bun scripts/wechat-existing-draft-cli.ts \
  --port 9222 --id 123 --title 'Exact article title' \
  --selectors /absolute/selectors.json --links /absolute/links.json --submit
```

The editor URL must match the draft ID, exactly one tab must match, and its title
must match. A new backup is written with mode 0600 before the append; an existing
file is never overwritten. The backup contains draft content and settings, so
store it privately. The tool checks for drift before editing, verifies the original
body, settings and visible footer text (including each link title), waits for an explicit save-success message, reloads the same
editor and compares the saved snapshot. A timeout means the result is unknown:
inspect the existing draft before retrying. These checks cannot rule out concurrent
changes in another session after the last read, or detect changes to settings not
represented by the supplied selectors.

### Fallbacks for the same draft

| What failed | Next action | What it can complete |
| --- | --- | --- |
| Ego itself fails to control the page and the account and site allow automation | Use Playwright with a dedicated persistent profile and repeat the same draft workflow. Confirm the account, title and ID, append with the visible editor controls, save once, and reopen to verify. | The switch replaces the browser driver. It needs its own live test and the same checks for links and settings. |
| The editor is unavailable and the user selects the fixed-egress API | Run the read-only preview for the API draft ID and index. Update only after confirming that originality, creation source and collection are all absent. | Updates 「阅读原文」 and appends historical article links to the same eligible draft. |
| Automated access is unavailable, but the account owner can use the editor | Generate the HTML below. Copy the rendered block and paste it at the end of the existing article. Verify that the editor preserved the links, and save the same draft. | The tool prepares the entire block offline. The account owner completes the paste and save. |
| A save was attempted but its result is unknown | Read the same draft before attempting another write. If the complete block is already there, verify it. If the block is partial, reconcile it in place. | Prevents a second append or a duplicate draft. |

```sh
bun scripts/wechat-existing-draft-cli.ts --links /absolute/links.json --export-html /absolute/new-footer.html
```

The export uses the same link validation as the CDP workflow and requires only
the links file and a new output path. Open the exported file and copy the
rendered block, or pass it to `copy-to-clipboard.ts html --file`. If the editor
discards pasted links, insert them using its hyperlink controls.

### Fixed-egress API for eligible existing drafts

Reuse the account's API credentials and `remote_publish_host` with an
allowlisted public egress IP. Find the API `media_id` and zero-based article
index by exact title. If multiple drafts match, identify the correct item
before submitting. The editor's numeric `appmsgid` is a different identifier.

```sh
bun scripts/wechat-api.ts --remote --account ACCOUNT_ALIAS \
  --find-draft --title 'Exact draft title'

bun scripts/wechat-api.ts --remote --account ACCOUNT_ALIAS \
  --existing-draft MEDIA_ID --index 0 --title 'Exact draft title' \
  --source-url 'https://github.com/OWNER/REPOSITORY' --links /absolute/links.json
```

This is a read-only preview. `--source-url` sets 「阅读原文」. `--links`
accepts the same list of published WeChat article links as the browser editor
command. Supply one or both to update. Some accounts can lose HTML links during
WeChat's server-side processing. A mismatch on read-back fails verification.

Submit only after verifying that the target has no originality declaration,
creation-source label or collection. The public API omits these editor
settings, and a previous live update dropped them. Account defaults that
require any of the three also block submission. If any setting is unknown or
must be preserved, use the editor path.

To submit, add `--submit --without-editor-declarations --backup /absolute/new-draft-snapshot.json`.
The command saves a private copy of the full response, checks for edits on a
second read, updates the selected article once, and checks the saved content
and settings together with the other articles in the group. WeChat does not
offer a conditional write to guard against simultaneous edits after that
second read. If the write result is unknown, read the same draft before retrying.

### Offline settings evidence and type checking

The existing declaration reader uses `#js_original`, `#js_claim_source_area`,
and `#js_article_tags_area .js_article_tags_label`. The open-source
[wechat-mp-publisher-skill](https://github.com/ruiduobao/wechat-mp-publisher-skill/blob/main/scripts/editor-features.ts)
reports `#js_cover_area .first_appmsg_cover` as a cover preview. These are
evidence for candidate selectors, not verification of the current account or a
complete selectors file. In particular, the persisted crop coordinates and both
comment switches have not been identified in an observed editor DOM. Do not
invent selectors or use an arbitrary node as evidence for those settings.

`wechat-draft-settings-cli.ts` compares **previously saved** `draft/get` JSON
responses without network access. It checks `media_id`, zero-based article
index, exact title, cover media ID and URL, cover-display flag, all crop ratios
and coordinates, and both comment flags:

```sh
bun scripts/wechat-draft-settings-cli.ts --before /private/before.json --after /private/after.json \
  --media-id 'MEDIA_ID' --index 0 --title 'Exact article title'
```

The API `media_id` is not the browser's `appmsgid`; a matching title alone does
not establish their relationship. This comparison is not yet connected to the
editor command and cannot verify unexposed settings such as originality or
collection. Obtain and correlate the two read-only responses only after access
is allowed; never update the original draft through `draft/update` merely to
run this check. Keep response files private: they contain full article content.

From the repository root, run the strict TypeScript check for all production scripts:

```sh
node_modules/.bin/tsc --project skills/baoyu-post-to-wechat/scripts/tsconfig.check.json
```
