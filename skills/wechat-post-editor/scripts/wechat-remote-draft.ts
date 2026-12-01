import { articleLinksFromHtml } from "./wechat-html-images.ts";
import { isDeepStrictEqual } from "node:util";
import { readDraftCrops, type DraftIdentity } from "./wechat-draft-settings.ts";
import { articleUrlKey, draftLinkHtml, writeBackup, type DraftLink } from "./wechat-existing-draft.ts";

type DraftArticle = Record<string, unknown>;
type DraftUpdate = DraftIdentity & { sourceUrl?: string; links: DraftLink[]; backupPath?: string };
type DraftMatch = { media_id: string; index: number; title: string };
type DraftClient = (
  url: string,
  init: { method: "POST"; headers: Record<string, string>; body: string },
) => Promise<{ status: number; json(): Promise<unknown> }>;

const fixedFields = [
  "article_type", "title", "author", "digest", "thumb_media_id", "need_open_comment",
  "only_fans_can_comment", "product_info",
] as const;

export function validateSourceUrl(value: string): string {
  let url: URL;
  try { url = new URL(value); }
  catch { throw new Error("Invalid --source-url"); }
  if (url.protocol !== "https:" || url.username || url.password ||
      /[\s<>"\u0000-\u001f]/u.test(value) || Buffer.byteLength(value) > 1024) {
    throw new Error("--source-url must be an HTTPS URL of at most 1024 bytes without credentials");
  }
  return value;
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Invalid ${name}`);
  }
  return value as Record<string, unknown>;
}

function sameArticles(articles: DraftArticle[]): DraftArticle[] {
  // draft/get may issue a fresh temporary preview URL on each read.
  return articles.map(({ url: _previewUrl, ...article }) => article);
}

export async function requestDraft(
  client: DraftClient,
  token: string,
  operation: "batchget" | "get" | "update",
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const url = new URL(`https://api.weixin.qq.com/cgi-bin/draft/${operation}`);
  url.searchParams.set("access_token", token);
  const write = operation === "update";
  const failure = write
    ? "draft/update result may be unknown. Read the same draft before retrying."
    : "Could not read the draft through the configured API route.";
  let data: Record<string, unknown>;
  try {
    const response = await client(url.href, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (response.status < 200 || response.status >= 300) throw new Error("HTTP error");
    data = record(await response.json(), "draft response");
  } catch {
    throw new Error(failure);
  }
  if (typeof data.errcode === "number" && data.errcode !== 0) {
    const hint = data.errcode === 40164 ? " Check the server’s public egress IP against the WeChat allowlist." : "";
    throw new Error(`draft/${operation} failed with WeChat error ${data.errcode}.${hint}`);
  }
  if ((write || data.errcode !== undefined) && data.errcode !== 0) throw new Error(failure);
  return data;
}

export async function findRemoteDrafts(client: DraftClient, token: string, title: string): Promise<DraftMatch[]> {
  const matches: DraftMatch[] = [];
  const seen = new Set<string>();
  let offset = 0;
  let total: number | undefined;
  do {
    const page = await requestDraft(client, token, "batchget", { offset, count: 20, no_content: 1 });
    const { total_count: count, item_count: pageCount, item = [] } = page;
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0 ||
        !Array.isArray(item) || pageCount !== item.length || offset + item.length > count) {
      throw new Error("Invalid draft list response");
    }
    if ((total !== undefined && count !== total) || (item.length === 0 && offset < count)) {
      throw new Error("Draft list changed while reading it. Run the search again.");
    }
    total = count;
    for (const entry of item) {
      const { media_id, content } = record(entry, "draft list item");
      const { news_item } = record(content, "draft list content");
      if (typeof media_id !== "string" || !media_id || !Array.isArray(news_item)) throw new Error("Invalid draft list item");
      if (seen.has(media_id)) throw new Error("Draft list changed while reading it. Run the search again.");
      seen.add(media_id);
      for (const [index, value] of news_item.entries()) {
        if (record(value, "draft list article").title === title) matches.push({ media_id, index, title });
      }
    }
    offset += item.length;
  } while (offset < total);
  return matches;
}

function articlePatch(article: DraftArticle, update: DraftUpdate): Record<string, unknown> {
  if (article.title !== update.title) throw new Error("Draft article title mismatch");
  if (article.article_type !== undefined && article.article_type !== "news") throw new Error("Only news drafts can be updated");
  if (typeof article.content !== "string" || typeof article.thumb_media_id !== "string" || !article.thumb_media_id.trim()) {
    throw new Error("Draft content or cover information missing");
  }
  for (const field of ["need_open_comment", "only_fans_can_comment"]) {
    if (article[field] !== 0 && article[field] !== 1) throw new Error("Draft comment settings are incomplete");
  }
  if (article.show_cover_pic !== undefined && article.show_cover_pic !== 0) {
    throw new Error("The API cannot preserve this cover display setting");
  }
  if (article.image_info != null) throw new Error("The API update does not support drafts with image message settings");

  const crops = readDraftCrops(article.cover_info);
  const supportedCrops = crops.filter(crop => {
    if (crop.ratio === "2.35_1" || crop.ratio === "1_1") {
      if (crop.x1 >= crop.x2 || crop.y1 >= crop.y2) throw new Error("Draft cover crop has invalid dimensions");
      return true;
    }
    // draft/get may include a disabled crop from the image-message editor.
    if (crop.ratio === "16_9" && crop.x1 === 0 && crop.y1 === 0 && crop.x2 === 0 && crop.y2 === 0) return false;
    throw new Error("The API cannot preserve this cover crop ratio");
  });
  if (!supportedCrops.length) throw new Error("Draft cover crop is missing");
  const cover_info = {
    crop_percent_list: supportedCrops.map(({ ratio, x1, y1, x2, y2 }) => ({ ratio, x1: String(x1), y1: String(y1), x2: String(x2), y2: String(y2) })),
  };

  let content = article.content;
  if (update.links.length) {
    const block = draftLinkHtml(update.links);
    if (!content.trimEnd().endsWith(block)) {
      const existingUrls = new Set(articleLinksFromHtml(content).map(link => articleUrlKey(link.url)));
      if (update.links.some(({ url }) => existingUrls.has(articleUrlKey(url)))) {
        throw new Error("An article URL is already in draft. Reconcile the existing links before updating.");
      }
      content += `\n${block}`;
    }
  }
  if (content.length >= 20_000) throw new Error("Article exceeds the WeChat draft update limit of fewer than 20,000 characters");
  const fields = Object.fromEntries(fixedFields.filter(field => article[field] !== undefined).map(field => [field, article[field]]));
  const contentSourceUrl = update.sourceUrl ?? article.content_source_url;
  return { ...fields, content, cover_info, ...(contentSourceUrl !== undefined ? { content_source_url: contentSourceUrl } : {}) };
}

export async function updateRemoteDraft(
  client: DraftClient,
  token: string,
  update: DraftUpdate,
): Promise<{ status: "preview" | "unchanged" | "verified"; media_id: string; index: number; title: string }> {
  const { mediaId, index, title, backupPath } = update;
  const identity = { media_id: mediaId, index, title };
  const get = async () => {
    const response = await requestDraft(client, token, "get", { media_id: mediaId });
    if (response.media_id !== undefined && response.media_id !== mediaId) throw new Error("Draft identity mismatch");
    if (!Array.isArray(response.news_item) || index >= response.news_item.length) throw new Error("Draft article not found");
    return { response, articles: response.news_item.map(article => record(article, "draft article")) };
  };
  const before = await get();
  const current = before.articles[index]!;
  const patch = articlePatch(current, update);
  if (!backupPath) return { status: "preview", ...identity };
  if (patch.content === current.content && patch.content_source_url === current.content_source_url) {
    return { status: "unchanged", ...identity };
  }
  await writeBackup(backupPath, { ...before.response, media_id: mediaId });
  const latest = await get();
  const expected = sameArticles(before.articles);
  if (!isDeepStrictEqual(expected, sameArticles(latest.articles))) throw new Error("Draft changed before update");

  await requestDraft(client, token, "update", { media_id: mediaId, index, articles: patch });
  const after = await get().catch(() => {
    throw new Error("Saved draft verification failed: read-back unavailable. Read the same draft before retrying.");
  });
  expected[index] = { ...expected[index], content: patch.content };
  if (patch.content_source_url !== undefined) expected[index]!.content_source_url = patch.content_source_url;
  if (!isDeepStrictEqual(expected, sameArticles(after.articles))) {
    throw new Error("Saved draft verification failed: content or settings differ. Inspect the draft and backup before retrying.");
  }
  return { status: "verified", ...identity };
}
