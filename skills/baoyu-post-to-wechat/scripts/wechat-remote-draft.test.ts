import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import { publishToDraft, runWechatApi } from "./wechat-api.ts";
import type { WechatClient, WechatHttpResponse } from "./wechat-http.ts";

const title = "Project Docs v0.12.0";
const source = "https://github.com/ainiaa/skills-project-docs";
const mediaId = "draft-media-id";
const link = { title: "Project Docs v0.11.0", url: "https://mp.weixin.qq.com/s/old-article" };
const target = {
  title, article_type: "news", author: "Jeff.Liu", digest: "Release notes",
  content: '<section><p>Original</p><img src="https://mmbiz.qpic.cn/cover"></section>',
  content_source_url: "https://example.test/old", thumb_media_id: "cover-media-id",
  thumb_url: "https://mmbiz.qpic.cn/cover", show_cover_pic: 0,
  need_open_comment: 0, only_fans_can_comment: 1,
  cover_info: { crop_percent_list: [
    { ratio: "2.35_1", x1: "0", y1: "0", x2: "1", y2: "0.8" },
    { ratio: "1_1", x1: "0.2", y1: "0", x2: "0.8", y2: "1" },
    { ratio: "16_9", x1: "0", y1: "0", x2: "0", y2: "0" },
  ] },
};

test("draft/add requires a successful response and a draft media ID", async () => {
  const article = { title, content: "<p>Draft</p>", thumbMediaId: "cover-media-id", articleType: "news" as const };
  const client = (status: number, value: unknown): WechatClient =>
    async () => ({ status, json: async () => value }) as WechatHttpResponse;
  assert.equal((await publishToDraft(article, "fixture-token", async (url,init) => client(200, url.includes("/get?") ? {news_item:[{title,content:article.content,thumb_media_id:"cover-media-id",need_open_comment:1,only_fans_can_comment:0}]} : { media_id: mediaId })(url,init))).media_id, mediaId);
  for (const [status, value] of [[502, { media_id: mediaId }], [200, {}], [200, { media_id: " " }], [200, null]] as const) {
    await assert.rejects(publishToDraft(article, "fixture-token", client(status, value)), /result may be unknown/i);
  }
  await assert.rejects(publishToDraft(article, "fixture-token", client(200, { errcode: 40001 })), /40001/);
});

type Call = { endpoint: string; body: Record<string, any> };
type FixtureArticle = Record<string, any>;
type Hooks = {
  beforeGet?: (draft: FixtureArticle[], reads: number) => void;
  beforeUpdate?: (draft: FixtureArticle[], call: Call) => Promise<void> | void;
  onUpdate?: (draft: FixtureArticle[]) => Record<string, unknown>;
};

async function fixture(t: TestContext, hooks: Hooks = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "baoyu-remote-draft-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const linksPath = path.join(directory, "links.json");
  const backup = path.join(directory, "backup.json");
  await writeFile(linksPath, JSON.stringify([link]));
  const draft: FixtureArticle[] = [{ ...structuredClone(target), title: "Sibling", content: "<p>Sibling</p>" }, structuredClone(target)];
  const calls: Call[] = [];
  let reads = 0;
  let tunnelCount = 0;
  let tunnelClosed = 0;
  const output: unknown[] = [];
  const client: WechatClient = async (url, init) => {
    const request = new URL(url);
    assert.equal(request.origin, "https://api.weixin.qq.com");
    const endpoint = request.pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const call = { endpoint, body };
    calls.push(call);
    const respond = (value: object, status = 200) => ({ status, json: async () => structuredClone(value) }) as WechatHttpResponse;
    if (endpoint === "/cgi-bin/token") {
      assert.equal(request.searchParams.get("appid"), "fixture-app");
      assert.equal(request.searchParams.get("secret"), "fixture-secret");
      return respond({ access_token: "fixture-token" });
    }
    assert.equal(request.searchParams.get("access_token"), "fixture-token");
    assert.equal(init?.method, "POST");
    if (endpoint === "/cgi-bin/draft/get") {
      assert.deepEqual(body, { media_id: mediaId });
      hooks.beforeGet?.(draft, ++reads);
      return respond({ news_item: draft.map(article => ({ ...article, url: "https://draft.test/preview?token=" + reads })) });
    }
    if (endpoint === "/cgi-bin/draft/batchget") {
      assert.equal(body.count, 20);
      assert.equal(body.no_content, 1);
      if (body.offset === 0) return respond({ total_count: 2, item_count: 1, item: [
        { media_id: "other-media-id", content: { news_item: [{ title }] } },
      ] });
      assert.equal(body.offset, 1);
      return respond({ total_count: 2, item_count: 1, item: [
        { media_id: mediaId, content: { news_item: [{ title: "Sibling" }, { title }] } },
      ] });
    }
    if (endpoint === "/cgi-bin/draft/update") {
      await hooks.beforeUpdate?.(draft, call);
      assert.equal(body.media_id, mediaId);
      assert.equal(body.index, 1);
      assert.equal(Array.isArray(body.articles), false);
      const article = { ...structuredClone(body.articles) };
      article.cover_info.crop_percent_list.push(draft[1]!.cover_info.crop_percent_list[2]);
      draft[1] = { ...draft[1], ...article };
      return respond(hooks.onUpdate?.(draft) ?? { errcode: 0, errmsg: "ok" });
    }
    throw new Error("Unexpected endpoint: " + endpoint);
  };
  const args = [
    "--remote", "--existing-draft", mediaId, "--index", "1", "--title", title,
    "--account", "jeff", "--source-url", source, "--links", linksPath,
  ];
  const submit = ["--submit", "--without-editor-declarations", "--backup", backup];
  const run = (flags: string[] = args, configured = true, protectedDefaults = false) => runWechatApi(flags, {
    loadConfig: () => ({ accounts: [{ alias: "jeff", name: "Test account",
      ...(configured ? { remote_publish_host: "fixed-egress.test" } : {}),
      ...(protectedDefaults ? { default_original: true } : {}),
      app_id: "fixture-app", app_secret: "fixture-secret",
    }] }),
    loadCredentials: credentials => {
      assert.equal(credentials.alias, "jeff");
      return { appId: credentials.app_id!, appSecret: credentials.app_secret!, source: "fixture", skippedSources: [] };
    },
    withTunnel: async (config, work) => {
      assert.equal(config.host, "fixed-egress.test");
      ++tunnelCount;
      try { return await work(client); }
      finally { ++tunnelClosed; }
    },
    print: value => output.push(JSON.parse(value)),
  });
  return { args, submit, run, backup, draft, calls, output, tunnelState: () => [tunnelCount, tunnelClosed] };
}

test("CLI updates an existing article through the configured tunnel and verifies it", async t => {
  const f = await fixture(t, { beforeUpdate: async (_draft, { body }) => {
    assert.equal(body.articles.thumb_media_id, target.thumb_media_id);
    assert.deepEqual(body.articles.cover_info.crop_percent_list, target.cover_info.crop_percent_list.slice(0, 2));
    assert.equal(body.articles.need_open_comment, 0);
    assert.equal(body.articles.only_fans_can_comment, 1);
    assert.equal(body.articles.author, target.author);
    assert.equal(body.articles.digest, target.digest);
    assert.equal((await stat(f.backup)).mode & 0o777, 0o600);
    const saved = JSON.parse(await readFile(f.backup, "utf8"));
    assert.equal(saved.media_id, mediaId);
    assert.equal(saved.news_item[1].content, target.content);
  } });
  const sibling = structuredClone(f.draft[0]);
  await f.run([...f.args, ...f.submit]);
  assert.deepEqual(f.calls.map(call => call.endpoint), [
    "/cgi-bin/token", "/cgi-bin/draft/get", "/cgi-bin/draft/get", "/cgi-bin/draft/update", "/cgi-bin/draft/get",
  ]);
  assert.deepEqual(f.draft[0], sibling);
  assert.equal(f.draft[1]!.content_source_url, source);
  assert.ok(f.draft[1]!.content.startsWith(target.content));
  assert.match(f.draft[1]!.content, /往期文章/);
  assert.ok(f.draft[1]!.content.includes(link.url));
  assert.deepEqual(f.output, [{ status: "verified", media_id: mediaId, index: 1, title }]);
  assert.deepEqual(f.tunnelState(), [1, 1]);

  await f.run([...f.args, ...f.submit]);
  assert.equal(f.calls.filter(call => call.endpoint.endsWith("/update")).length, 1);
  assert.equal((f.output.at(-1) as { status: string }).status, "unchanged");
});

test("preview is read-only and an update requires explicit eligibility and a configured fixed egress", async t => {
  const f = await fixture(t);
  await f.run();
  assert.deepEqual(f.calls.map(call => call.endpoint), ["/cgi-bin/token", "/cgi-bin/draft/get"]);
  assert.equal((f.output[0] as { status: string }).status, "preview");
  await assert.rejects(f.run([...f.args, "--submit", "--backup", f.backup]), /declarations/i);
  await assert.rejects(f.run([...f.args, ...f.submit], true, true), /declarations/i);
  await assert.rejects(f.run(f.args, false), /requires a host/i);
  await assert.rejects(f.run(f.args.slice(1)), /--remote/i);
  await assert.rejects(f.run([...f.args, "--cover", "change.jpg"]), /Unknown option/i);
  await assert.rejects(f.run([...f.args, "--index", "0"]), /must not be repeated/i);
  assert.deepEqual(f.tunnelState(), [1, 1]);
});

test("finds exact titles across draft list pages without exposing article content or writing anything", async t => {
  const f = await fixture(t);
  const find = ["--remote", "--find-draft", "--account", "jeff", "--title", title];
  await f.run(find);
  assert.deepEqual(f.calls.map(call => call.endpoint), ["/cgi-bin/token", "/cgi-bin/draft/batchget", "/cgi-bin/draft/batchget"]);
  assert.deepEqual(f.output, [{ status: "found", matches: [
    { media_id: "other-media-id", index: 0, title }, { media_id: mediaId, index: 1, title },
  ] }]);
  await assert.rejects(f.run([...find, ...f.submit]), /read-only/i);
  assert.deepEqual(f.tunnelState(), [1, 1]);
});

test("can update either field by itself while preserving the other", async t => {
  const sourceOnly = await fixture(t);
  await sourceOnly.run([...sourceOnly.args.slice(0, -2), ...sourceOnly.submit]);
  assert.equal(sourceOnly.draft[1]!.content, target.content);
  assert.equal(sourceOnly.draft[1]!.content_source_url, source);
  const linksOnly = await fixture(t);
  const linksOnlyArgs = [...linksOnly.args.slice(0, -4), ...linksOnly.args.slice(-2)];
  await linksOnly.run([...linksOnlyArgs, ...linksOnly.submit]);
  assert.equal(linksOnly.draft[1]!.content_source_url, target.content_source_url);
  assert.ok(linksOnly.draft[1]!.content.includes(link.url));
});

test("stops before write on wrong identity, duplicate links, incomplete settings, or a preflight change", async t => {
  const wrong = await fixture(t);
  await assert.rejects(wrong.run([...wrong.args.map(arg => arg === title ? "Other title" : arg), ...wrong.submit]), /title mismatch/i);
  const duplicate = await fixture(t);
  duplicate.draft[1]!.content += '<p><a href="' + link.url + '">Other title</a></p>';
  await assert.rejects(duplicate.run([...duplicate.args, ...duplicate.submit]), /already in draft/i);
  const incomplete = await fixture(t);
  delete incomplete.draft[1]!.only_fans_can_comment;
  await assert.rejects(incomplete.run([...incomplete.args, ...incomplete.submit]), /comment/i);
  const long = await fixture(t);
  long.draft[1]!.content = "x".repeat(20_000);
  await assert.rejects(long.run([...long.args, ...long.submit]), /20,000 characters/i);
  const drift = await fixture(t, { beforeGet: (draft, reads) => {
    if (reads === 2) draft[0]!.content = "<p>Edited by another operator</p>";
  } });
  await assert.rejects(drift.run([...drift.args, ...drift.submit]), /changed before/i);
  const preexisting = await fixture(t);
  await writeFile(preexisting.backup, "keep me");
  await assert.rejects(preexisting.run([...preexisting.args, ...preexisting.submit]), /EEXIST/i);
  assert.equal(await readFile(preexisting.backup, "utf8"), "keep me");
  for (const f of [wrong, duplicate, incomplete, long, drift, preexisting]) {
    assert.equal(f.calls.some(call => call.endpoint.endsWith("/update")), false);
    assert.deepEqual(f.tunnelState(), [1, 1]);
  }
});

test("dropped links, cover or comment drift, and changed sibling articles each fail read-back", async t => {
  for (const change of [
    (draft: FixtureArticle[]) => { draft[1]!.content = target.content; },
    (draft: FixtureArticle[]) => { draft[1]!.cover_info.crop_percent_list[0].y2 = "0.9"; },
    (draft: FixtureArticle[]) => { draft[1]!.only_fans_can_comment = 0; },
    (draft: FixtureArticle[]) => { draft[0]!.content = "<p>Changed sibling</p>"; },
  ]) {
    const f = await fixture(t, { onUpdate: draft => { change(draft); return { errcode: 0 }; } });
    await assert.rejects(f.run([...f.args, ...f.submit]), /verification failed/i);
    assert.equal(f.calls.filter(call => call.endpoint.endsWith("/update")).length, 1);
    assert.deepEqual(f.output, []);
    assert.deepEqual(f.tunnelState(), [1, 1]);
  }
});

test("reports API errors and ambiguous writes without leaking tokens or retrying", async t => {
  const f = await fixture(t, { onUpdate: () => ({ errcode: 40164, errmsg: "internal fixture-token" }) });
  await assert.rejects(f.run([...f.args, ...f.submit]), error => /40164/.test(String(error)) && !/fixture-token/.test(String(error)));
  const interrupted = await fixture(t, { beforeUpdate: () => { throw new Error("transport failed: fixture-secret"); } });
  await assert.rejects(interrupted.run([...interrupted.args, ...interrupted.submit]),
    error => /result may be unknown/i.test(String(error)) && !/fixture-secret/.test(String(error)));
  for (const run of [f, interrupted]) {
    assert.equal(run.calls.filter(call => call.endpoint.endsWith("/update")).length, 1);
    assert.deepEqual(run.output, []);
  }
});

test('new linked drafts verify the saved links through the same client without repeating the write', async () => {
  const a = '<a href="//mp.weixin.qq.com/s/a"><strong>甲&amp;乙</strong></a>';
  const b = '<a href="https://mp.weixin.qq.com/s/b">丙</a>';
  const options = { title, content: a + b, thumbMediaId: 'cover', articleType: 'news' as const };
  for (const [saved, pass] of [
    [a.replace('href="//', 'href="https://') + b, true], [b + a, false],
    [a + b.replace('/s/b', '/s/a'), false], [a + b.replace('丙', '丁'), false],
    [a, false], [null, false],
  ] as const) {
    const calls: string[] = [];
    const client: WechatClient = async (url, init) => {
      const endpoint = new URL(url).pathname;
      calls.push(endpoint);
      if (endpoint.endsWith('/add')) return { status: 200, json: async () => ({ media_id: mediaId }) } as WechatHttpResponse;
      assert.deepEqual(JSON.parse(String(init?.body)), { media_id: mediaId });
      if (saved === null) throw new Error('fixture timeout');
      return { status: 200, json: async () => ({ news_item: [{ title, content: saved, thumb_media_id:"cover",need_open_comment:1,only_fans_can_comment:0 }] }) } as WechatHttpResponse;
    };
    if (pass) assert.equal((await publishToDraft(options, 'token', client)).media_id, mediaId);
    else await assert.rejects(publishToDraft(options, 'token', client), /draft-media-id/);
    assert.deepEqual(calls, ['/cgi-bin/draft/add', '/cgi-bin/draft/get']);
  }
});

test('append compares complete link destinations and ignores URL examples in prose', async t => {
  const f = await fixture(t);
  f.draft[1]!.content += '<code>' + link.url + '</code><a href="' + link.url + '-other">Other</a>';
  await f.run([...f.args, ...f.submit]);
  assert.match(f.draft[1]!.content, /往期文章/);
});

test('remote append recognizes an existing article with a different fragment', async t => {
  const f = await fixture(t);
  f.draft[1]!.content += '<p><a href="' + link.url + '#wechat_redirect">Earlier</a></p>';
  await assert.rejects(f.run([...f.args,...f.submit]), /already in draft/i);
  assert.equal(f.calls.some(c => c.endpoint.endsWith('/update')),false);
});
