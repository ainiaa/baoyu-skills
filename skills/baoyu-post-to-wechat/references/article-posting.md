# Article Posting (文章发表)

## Usage

```bash
${BUN_X} ./scripts/wechat-article.ts --markdown article.md
${BUN_X} ./scripts/wechat-article.ts --markdown article.md --theme grace --author "作者名" --summary "摘要"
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

Frontmatter `title` / `author` are read; otherwise the first `#` heading becomes the title.

## Article Declarations

Frontmatter can contain `original: true` (or `false`) and `content_source: 内容由AI生成`. Set `default_original` and `default_content_source` in global/account `EXTEND.md` for user-authorized defaults. CLI overrides frontmatter, which overrides account/global defaults. Omitted fields preserve the current editor state.

Supported creation-source labels are `内容由AI生成`, `素材来源官方媒体/网络新闻`, `内容剧情演绎仅供娱乐`, `个人观点仅供参考`, `健康医疗分享仅供参考`, `投资观点仅供参考`, and `无需声明`. Chinese/English commas and whitespace are normalized for label matching. Availability remains account-dependent; an unavailable choice is an error. `content_source_url` is the separate “阅读原文” URL.

The original dialog may show a read-only author or an editable author. If its editable author is blank, pass `--author` or configure `default_author`; the script does not invent an author. Original declaration here means text originality and does not automatically enable rewards or change reprint permissions.

After saving, the script waits for a new document loader and verifies declarations after reload. Interrupted uploads are not automatically recreated. Check the existing editor/draft first to avoid duplicate drafts. Account-specific layout changes may require selector updates; verification failure must not be reported as success.

## Image Handling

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
