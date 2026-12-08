import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("ClawHub sync requires a real version bump and exposes failed uploads", t => {
  const root = mkdtempSync(path.join(tmpdir(), "clawhub-sync-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const skill = path.join(root, "fixture-skill");
  mkdirSync(skill);
  const config = path.join(root, "config.json");
  writeFileSync(config, '{"token":"test-token"}');
  const mock = path.join(root, "fetch.mjs");
  writeFileSync(mock, `globalThis.fetch = async (input, options) => {
    const url = new URL(input);
    if (url.origin !== "https://fixture.invalid") throw new Error("Unexpected network");
    if (url.pathname.endsWith("/whoami")) return Response.json({});
    if (url.pathname.endsWith("/resolve")) return Response.json({latestVersion: {version:"1.0.0"}});
    if (options.method === "POST") return process.env.FIXTURE_FAIL_UPLOAD === "1"
      ? Response.json({error:"mock upload failed"}, {status:500})
      : Response.json({versionId:"fixture"});
    throw new Error("Unexpected endpoint");
  };`);
  const cli = fileURLToPath(new URL("../sync-clawhub.mjs", import.meta.url));
  const run = (version: string, fail: boolean, ...args: string[]) => {
    writeFileSync(path.join(skill, "SKILL.md"), `---\nname: fixture-skill\nversion: ${version}\n---\nContent\n`);
    return spawnSync(process.execPath, ["--import", mock, cli, "--root", skill, ...args], {
      encoding: "utf8", env: { ...process.env, CLAWHUB_CONFIG_PATH: config, CLAWHUB_REGISTRY: "https://fixture.invalid", FIXTURE_FAIL_UPLOAD: fail ? "1" : "0" },
    });
  };
  for (const flags of [[], ["--dry-run"]]) {
    const unbumped = run("1.0.0", false, ...flags);
    assert.equal(unbumped.status, 1);
    assert.match(unbumped.stderr, /SKILL\.md.*1\.0\.0.*1\.0\.1/s);
  }
  const failed = run("1.0.1", true);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /mock upload failed/);
  const success = run("1.0.1", false);
  assert.equal(success.status, 0);
  assert.match(success.stdout, /Uploaded 1\/1/);
});
