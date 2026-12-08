# Save a new draft in Ego

Run `ego-browser skill` and use the installed guide to open or resume the Ego TaskSpace for this request. Use the signed-in WeChat Official Account dashboard at `https://mp.weixin.qq.com/`. If sign-in or a browser operation needs the user, hand off the same space. Continue in that space after the user returns control. A missing session, permission denial, or failed Ego connection does not select a different browser.

## Article

1. Start the [article review checklist](article-quality.md#article-review-checklist) before opening the article composer. Resolve title, author, summary, source URL, cover and article declarations using [the Skill](../SKILL.md#step-3-resolve-themecolor-and-validate-metadata). For Markdown or plain text, run the converter and read its JSON with the HTML path, selected series if present, and ordered local image placeholders. Use the same rendition for the layout preview and editor paste. Pass the current Ego space ID for uncached Mermaid diagrams. For an HTML input, keep the requested formatting and resolve local image paths relative to the input file. Convert SVG body images to PNG or JPEG before uploading.

   ```sh
   ${BUN_X} {baseDir}/scripts/md-to-wechat.ts /absolute/article.md --ego-space "$WECHAT_EGO_SPACE" --preview
   ```

2. Confirm the visible nickname matches the selected account before opening the article composer. Use the latest Ego page snapshot to identify the editor, title and other controls. Handle an editor opened in a new tab using the popup receipt or the managed page list in the same TaskSpace.
3. Fill the title and applicable metadata. Focus the **body** editor and use Ego `page.keyboard.paste({ text, html })` for formatted content. Paste the article fragment and verify the title, body and preserved links. Replace each local image placeholder at its position using WeChat's native upload controls and Ego `page.setInputFiles` or `page.waitForFileChooser`. Use absolute file paths. Verify image order and the cover before saving. Compare native uploads with the approved image styling in the preview, including any border, rounding or sizing supplied in the converter's image metadata. If a hyperlink loses its target, use the native hyperlink control and verify it again.
4. Set only requested or configured fields. Verify originality, original author, creation source, collection and 阅读原文 in the editor when applicable. Keep creation source and 阅读原文 separate, and select an existing collection by exact name. If a required control is unavailable or its state is ambiguous, stop with the editor open.

## Image-text draft (贴图)

Resolve title, text and one to nine images before opening the composer. Preserve explicit image order, or sort by name for a supplied directory. Confirm the visible account and open the **贴图** composer from the same Ego dashboard. Use the native image controls with absolute paths, then verify the title, body and image order. Use the first intended image as the gallery lead.

## Visual preview in Ego

Set `WECHAT_EGO_SPACE` to the active TaskSpace ID printed by Ego. Review the complete layout for every new article or body edit, including edits limited to one paragraph. The local preview uses the resolved article title and the same article fragment used for the write. Put formatting that must travel with an HTML article in the fragment's inline styles. The converter replaces image placeholders with local images in the preview. For HTML input, relative local images resolve from the original file. Remote resources and page scripts are disabled in the preview; verify such assets separately in the editor when required.

```sh
${BUN_X} {baseDir}/scripts/md-to-wechat.ts /absolute/article.md --preview --ego-space "$WECHAT_EGO_SPACE"
${BUN_X} {baseDir}/scripts/wechat-api.ts /absolute/article.html --dry-run --preview --ego-space "$WECHAT_EGO_SPACE"
```

The JSON reports the Ego page label. Inspect that page using Ego. Mermaid render pages are temporary and the layout preview stays available. A dry run without `--preview` still returns JSON; it uses a temporary Ego page only if the Markdown contains an uncached diagram. To repair a failed Ego operation, resume the same TaskSpace and retry after checking its state.

## Save and verify

- For a preview-only request, finish with the local artifact in Ego and report the applicable checklist results. For an authorized article save, confirm the expected article and settings, then follow [the new-draft check](article-quality.md#check-a-new-draft) to reopen the saved article from 「草稿箱」 by ID and compare its actual WeChat preview. Keep the editor available for review.
- For a 贴图 draft, click the verified draft-save control once. Use the save result and draft ID to reopen it in Ego and check the text, image order and settings. Save requests end in the draft box.
- A save timeout or missing draft ID means the result is unknown. Inspect the same account's draft box before another write. Continue the same draft if it exists.
- If Ego cannot finish, preserve the current editor and use the [method rules](../SKILL.md#step-2-select-publishing-method-and-configure). For edits to existing drafts, keep the original snapshot and follow [the update verification steps](article-quality.md#check-what-was-actually-saved).
