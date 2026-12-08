import assert from "node:assert/strict";
import { lstat, readFile } from "node:fs/promises";
import test from "node:test";

test("the maintained editor is the single WeChat posting skill in the fork", async () => {
  const root = new URL("../../", import.meta.url);
  const marketplace: { plugins: { name: string; source: string | object; skills?: string[] }[] } =
    JSON.parse(await readFile(new URL(".claude-plugin/marketplace.json", root), "utf8"));
  const editor = new URL("skills/wechat-post-editor/", root);
  const legacy = new URL("skills/baoyu-post-to-wechat/", root);
  const registrations = [];
  for (const plugin of marketplace.plugins) {
    if (typeof plugin.source !== "string") continue;
    const pluginRoot = new URL(`${plugin.source.replace(/\/$/, "")}/`, root);
    const explicitSkills = (plugin.skills ?? []).map(skill => new URL(`${skill.replace(/\/$/, "")}/`, pluginRoot).href);
    assert.ok(!explicitSkills.includes(legacy.href), `${plugin.name} still lists the old skill`);
    if (explicitSkills.includes(editor.href)) registrations.push(plugin.name);
  }
  assert.deepEqual(registrations, ["baoyu-skills"]);

  const skill = await readFile(new URL("SKILL.md", editor), "utf8");
  assert.equal(/^---\r?\nname: ([^\r\n]+)/.exec(skill)?.[1], "wechat-post-editor");
  await assert.rejects(lstat(new URL("SKILL.md", legacy)), { code: "ENOENT" });
});


test("the repository CI runs the Bun-only baoyu-fetch suite", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/test.yml", import.meta.url), "utf8");
  assert.match(workflow, /working-directory: packages\/baoyu-fetch\r?\n\s+run: bun test/);
});
