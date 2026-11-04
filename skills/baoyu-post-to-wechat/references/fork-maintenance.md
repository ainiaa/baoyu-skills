# Fork Maintenance

作者：Jeff.Liu

Repository: https://github.com/ainiaa/baoyu-skills, branch `jeff/wechat-reliability`.
Upstream: https://github.com/JimLiu/baoyu-skills.

Local additions are limited to browser connection recovery/profile selection, browser article originality/author, creation-source declarations and existing-collection selection, their tests and documentation. No new runtime dependency is introduced.

## Updates

Use the maintained checkout as the source of the installed skill. Keep account settings and credentials outside the repository. Update on a clean working tree:

```sh
git switch jeff/wechat-reliability
git fetch upstream
git merge upstream/main
node --import tsx --test skills/baoyu-post-to-wechat/scripts/*.test.ts packages/baoyu-chrome-cdp/src/index.test.ts
git push origin jeff/wechat-reliability
```

Resolve merge conflicts and verify before pushing. Do not use `reset --hard upstream/main`, replace the checkout with the upstream download, or reinstall `JimLiu/baoyu-skills` over the maintained skill. An installer may replace the local symlink; a symlink alone does not prevent that. The Git commits in the fork remain the recovery source.

Install already-declared dependencies on a fresh checkout with `npm ci --ignore-scripts` at the repository root and `bun install --frozen-lockfile --ignore-scripts` inside the skill's `scripts` directory. Tests use DOM fixtures, fake connections and local servers, without launching real Chrome or modifying a real account.

## Settings and Recovery

User settings remain in `~/.baoyu-skills/baoyu-post-to-wechat/EXTEND.md` (or the existing project/XDG override). For browser articles, `default_original: true`, `default_author: Jeff.Liu`, `default_collection: AI相关`, and `default_content_source: 内容由AI生成` request the screenshot-aligned settings. Use `default_publish_method: browser`; API mode cannot apply those settings. Each request can override them with `--author`, `--no-original`, `--no-collection`, and `--content-source none`.

The installed skill is a symlink to the maintained checkout. The previous installation and settings are backed up outside skill-discovery directories under `~/.codex/skill-backups`. To roll back, move the symlink aside and restore the backed-up directory to its original location; restore the settings backup if needed. Do not delete the browser profile: it holds the login session.

On connection failure, check the reported port/profile and the underlying error. Only close the named automation instance after saving its work. A failed explicit port does not start another browser. Startup failure terminates only the child started by that attempt; existing browsers are left untouched.

## Verification Boundary

DOM fixtures exercise the generated browser expressions, but cannot prove a particular account's live editor layout. This change has not been tested by launching a desktop browser, uploading a real draft or publishing an article. A first real draft should verify the two requested settings in that account. No automatic publication or group-send is added.
