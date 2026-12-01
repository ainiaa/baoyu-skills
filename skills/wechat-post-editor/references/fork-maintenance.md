# Fork Maintenance

作者：Jeff.Liu

Repository: https://github.com/ainiaa/baoyu-skills, branch `main`.
Upstream: https://github.com/JimLiu/baoyu-skills.

The maintained editor lives in `skills/wechat-post-editor`. It supports creating and editing drafts with save verification, browser connection recovery, account and profile selection, and a fixed-egress API fallback for eligible new articles. The upstream source is available at `upstream/main:skills/baoyu-post-to-wechat`.

## Install

The fork's `baoyu-skills` marketplace plugin discovers `wechat-post-editor` in its `skills/` directory. To install just the editor in Codex, run the following from the repository root:

```sh
(cd skills/wechat-post-editor/scripts && bun install --frozen-lockfile --ignore-scripts) &&
  mkdir -p "$HOME/.codex/skills" &&
  ln -s "$PWD/skills/wechat-post-editor" "$HOME/.codex/skills/"
```

When upgrading an installation under `baoyu-post-to-wechat`, remove the old installation link after linking the new directory so Codex discovers a single WeChat posting skill.

## Updates

Latest upstream commit reviewed for the editor: `bf1ff076e25f8da4a339eb1c8cf03361fea5ea4c`.

Review changes to the original skill and its shared WeChat dependencies before syncing:

```sh
git fetch upstream
git diff bf1ff076e25f8da4a339eb1c8cf03361fea5ea4c upstream/main -- \
  skills/baoyu-post-to-wechat packages/baoyu-chrome-cdp packages/baoyu-md
```

Port selected Skill changes to `skills/wechat-post-editor` on a clean sync branch and bring in any required updates to shared packages. After review, record the upstream commit above. Keep `skills/wechat-post-editor` as the only WeChat posting skill, then verify the result before integrating it into the maintained branch:

```sh
node_modules/.bin/tsc -p skills/wechat-post-editor/scripts/tsconfig.check.json
node_modules/.bin/tsc -p skills/wechat-post-editor/scripts/tsconfig.draft-check.json
node --import tsx --test scripts/lib/wechat-post-editor-layout.test.ts \
  skills/wechat-post-editor/scripts/*.test.ts packages/baoyu-chrome-cdp/src/index.test.ts
```

Install already-declared dependencies on a fresh checkout with `npm ci --ignore-scripts` at the repository root and `bun install --frozen-lockfile --ignore-scripts` inside the skill's `scripts` directory. Tests use DOM fixtures, fake connections and local servers, without launching real Chrome or modifying a real account.

## Settings and Recovery

Save new preferences in `~/.baoyu-skills/wechat-post-editor/EXTEND.md` or the corresponding project/XDG path. If none of those files exists, the editor reads the legacy `baoyu-post-to-wechat/EXTEND.md` settings. Keep preferences and credentials outside Git. For browser articles, `default_original: true`, `default_author: Jeff.Liu`, `default_collection: AI相关`, and `default_content_source: 内容由AI生成` request the corresponding editor settings. Each request can override them with `--author`, `--no-original`, `--no-collection`, and `--content-source none`.

To roll back, link the skill from a known-good fork checkout and keep the Chrome profile to retain the login session. With a checkout that predates the rename, use the previous installation name from that checkout and remove the newer link.

On connection failure, check the reported port/profile and the underlying error. The skill launches its Chrome in a separate process group so a failed command can leave the editor available for inspection. A failed explicit port does not start another browser. Startup failure terminates only the child started by that attempt.

## Verification Boundary

DOM fixtures cover both dialog-based and inline creation-source selection, including final state verification. A fake Chrome executable covers the launched process group and CDP reuse. Account-specific editor behavior can be checked on a real draft when authorized.
