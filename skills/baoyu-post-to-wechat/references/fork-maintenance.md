# Fork Maintenance

作者：Jeff.Liu

Repository: https://github.com/ainiaa/baoyu-skills, branch `main`.
Upstream: https://github.com/JimLiu/baoyu-skills.

The fork maintains account selection, browser and API draft creation, changes to existing drafts, and verification after saving.

## Updates

Use the maintained checkout as the source of the installed skill. Keep account settings and credentials outside the repository. Update on a clean working tree:

```sh
git switch main
git pull --ff-only origin main
node_modules/.bin/tsc -p skills/baoyu-post-to-wechat/scripts/tsconfig.check.json
node --import tsx --test skills/baoyu-post-to-wechat/scripts/*.test.ts packages/baoyu-chrome-cdp/src/index.test.ts
```

Resolve merge conflicts and verify before pushing. Do not use `reset --hard upstream/main`, replace the checkout with the upstream download, or reinstall `JimLiu/baoyu-skills` over the maintained skill. An installer may replace the local symlink; a symlink alone does not prevent that. The Git commits in the fork remain the recovery source.

Install already-declared dependencies on a fresh checkout with `npm ci --ignore-scripts` at the repository root and `bun install --frozen-lockfile --ignore-scripts` inside the skill's `scripts` directory. Tests use DOM fixtures, fake connections and local servers, without launching real Chrome or modifying a real account.

## Settings and Recovery

User settings remain in `~/.baoyu-skills/baoyu-post-to-wechat/EXTEND.md` (or the existing project/XDG override). For browser articles, `default_original: true`, `default_author: Jeff.Liu`, `default_collection: AI相关`, and `default_content_source: 内容由AI生成` request the screenshot-aligned settings. Use `default_publish_method: browser`; API mode cannot apply those settings. Each request can override them with `--author`, `--no-original`, `--no-collection`, and `--content-source none`.

The installed skill is a symlink to the maintained checkout. The previous installation and settings are backed up outside skill-discovery directories under `~/.codex/skill-backups`. To roll back, move the symlink aside and restore the backed-up directory to its original location; restore the settings backup if needed. Do not delete the browser profile: it holds the login session.

On connection failure, check the reported port/profile and the underlying error. The skill launches its Chrome in a separate process group so a failed command can leave the editor available for inspection. A failed explicit port does not start another browser. Startup failure terminates only the child started by that attempt.

## Verification Boundary

DOM fixtures cover both dialog-based and inline creation-source selection, including final state verification. A fake Chrome executable covers the launched process group and CDP reuse. Account-specific editor behavior can be checked on a real draft when authorized.
