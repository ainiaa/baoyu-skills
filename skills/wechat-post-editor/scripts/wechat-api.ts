import { parseFrontmatter } from "./wechat-markdown.ts";
import { serializeOuter, parseFragment, type DefaultTreeAdapterTypes } from 'parse5';
import { htmlMetadata, articleHtmlBody, savedArticleMarkup, imageElements, restoreMarkdownImages, srcsetCandidates, type ArticleImage as ImageInfo } from './wechat-html-images.ts';
import fs from "node:fs";
import path from "node:path";
import { runBunScript } from "./wechat-bun.ts";
import { fileURLToPath } from "node:url";
import { parseArgs as parseOptions } from "node:util";
import { openEgoPreview, parseEgoSpaceId } from "./wechat-ego-artifacts.ts";
import {
  browserOptionValue,
  loadWechatExtendConfig,
  requireAccountAlias,
  resolveAccount,
  loadCredentials,
  type ResolvedAccount,
  type StrictHostKeyChecking,
  type WechatExtendConfig,
} from "./wechat-extend-config.ts";
import {
  type WechatUploadAsset,
  prepareWechatBodyImageUpload,
  needsWechatBodyImageProcessing,
} from "./wechat-image-processor.ts";
import { loadUploadAsset } from "./wechat-image-loader.ts";
import { wechatHttp, buildMultipart, type WechatClient } from "./wechat-http.ts";
import { resolveDeclarations, assertApiDeclarationsSupported } from './wechat-declarations.ts';
import {
  type RemotePublishConfig,
  normalizeRemoteConfig,
  withSshTunnel,
} from "./wechat-remote-publish.ts";
import { validateDraftLinks } from "./wechat-existing-draft.ts";
import { findRemoteDrafts, requestDraft, updateRemoteDraft, validateSourceUrl } from "./wechat-remote-draft.ts";

interface AccessTokenResponse {
  access_token?: string;
  errcode?: number;
  errmsg?: string;
}

interface UploadResponse {
  media_id: string;
  url: string;
  errcode?: number;
  errmsg?: string;
}

interface PublishResponse {
  media_id?: string;
  errcode?: number;
  errmsg?: string;
}

interface MarkdownRenderResult {
  title: string;
  author: string;
  summary: string;
  htmlPath: string;
  contentImages: ImageInfo[];
  series?: string;
}

type ArticleType = "news" | "newspic";

interface ArticleOptions {
  title: string;
  author?: string;
  digest?: string;
  content: string;
  thumbMediaId: string;
  articleType: ArticleType;
  contentSourceUrl?: string;
  imageMediaIds?: string[];
  needOpenComment?: number;
  onlyFansCanComment?: number;
}

const TOKEN_URL = "https://api.weixin.qq.com/cgi-bin/token";
const UPLOAD_BODY_IMG_URL = "https://api.weixin.qq.com/cgi-bin/media/uploadimg";
const UPLOAD_MATERIAL_URL = "https://api.weixin.qq.com/cgi-bin/material/add_material";
const DRAFT_URL = "https://api.weixin.qq.com/cgi-bin/draft/add";

async function fetchAccessToken(
  appId: string,
  appSecret: string,
  client: WechatClient = wechatHttp,
): Promise<string> {
  const url = new URL(TOKEN_URL);
  url.search = new URLSearchParams({ grant_type: "client_credential", appid: appId, secret: appSecret }).toString();
  let data: AccessTokenResponse;
  try {
    const res = await client(url.href);
    if (res.status < 200 || res.status >= 300) throw new Error("HTTP error");
    data = await res.json<AccessTokenResponse>();
  } catch {
    throw new Error("Could not fetch the WeChat access token.");
  }
  if (Number.isInteger(data?.errcode) && data.errcode !== 0) {
    const hint = data.errcode === 40164 ? " Check the server’s public egress IP against the WeChat allowlist." : "";
    throw new Error(`Access token error ${data.errcode}.${hint}`);
  }
  if (typeof data?.access_token !== "string" || !data.access_token) {
    throw new Error("No access_token in response");
  }
  return data.access_token;
}

function toHttpsUrl(url: string | undefined): string {
  if (!url) return "";
  return url.startsWith("http://") ? url.replace(/^http:\/\//i, "https://") : url;
}

function htmlToPlainText(html: string): string {
  const lines: string[] = [];
  const blockTags = new Set(['p', 'div', 'section', 'article', 'blockquote', 'pre', 'li', 'tr', 'td', 'th', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
  function visit(node: DefaultTreeAdapterTypes.ChildNode): void {
    if ('value' in node) {
      lines.push(node.value);
      return;
    }
    if (!('tagName' in node) || ['style', 'script', 'template', 'noscript', 'head'].includes(node.tagName)
        || node.attrs.some(attr => attr.name === 'hidden')) return;
    if (node.tagName === 'br') {
      lines.push('\n');
      return;
    }
    const block = blockTags.has(node.tagName);
    if (block && lines.length && !lines.at(-1)?.endsWith('\n')) lines.push('\n');
    node.childNodes.forEach(visit);
    if (block && !lines.at(-1)?.endsWith('\n')) lines.push('\n');
  }
  parseFragment(html).childNodes.forEach(visit);
  return lines.join('').replace(/[ \t\u00a0]+/g, ' ').split('\n')
    .map(line => line.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function uploadImage(
  imagePath: string,
  accessToken: string,
  baseDir?: string,
  uploadType: "body" | "material" = "body",
  client: WechatClient = wechatHttp,
): Promise<UploadResponse> {
  const asset = await loadUploadAsset(imagePath, baseDir);
  let uploadAsset = asset;

  if (uploadType === "body" && needsWechatBodyImageProcessing(asset)) {
    const prepared = await prepareWechatBodyImageUpload(asset);
    uploadAsset = {
      ...asset,
      buffer: prepared.buffer,
      filename: prepared.filename,
      contentType: prepared.contentType,
      fileExt: path.extname(prepared.filename).toLowerCase(),
      fileSize: prepared.buffer.length,
    };
    const note = prepared.processingNotes.join(", ");
    console.error(`[wechat-api] Processed ${asset.filename} for body upload: ${note}`);
  }

  const result = await uploadToWechat(
    uploadAsset.buffer,
    uploadAsset.filename,
    uploadAsset.contentType,
    accessToken,
    uploadType,
    client,
  );

  // media/uploadimg 接口只返回 URL，material/add_material 返回 media_id
  if (uploadType === "body") {
    return {
      url: toHttpsUrl(result.url),
      media_id: "",
    } as UploadResponse;
  } else {
    result.url = toHttpsUrl(result.url);
    return result;
  }
}

async function uploadToWechat(
  fileBuffer: Buffer,
  filename: string,
  contentType: string,
  accessToken: string,
  uploadType: "body" | "material",
  client: WechatClient = wechatHttp,
): Promise<UploadResponse> {
  const multipart = buildMultipart([
    { name: "media", filename, contentType, data: fileBuffer },
  ]);

  const uploadUrl = uploadType === "body" ? UPLOAD_BODY_IMG_URL : UPLOAD_MATERIAL_URL;
  const url = `${uploadUrl}?type=image&access_token=${accessToken}`;
  const res = await client(url, {
    method: "POST",
    headers: { "Content-Type": multipart.contentType },
    body: multipart.body,
  });

  if (res.status < 200 || res.status >= 300) throw new Error(`Upload failed with HTTP ${res.status}`);
  const data = await res.json<UploadResponse>();
  if (data?.errcode !== undefined && data.errcode !== 0) {
    throw new Error(`Upload failed ${data.errcode}: ${data.errmsg}`);
  }
  const field = uploadType === "body" ? "url" : "media_id";
  if (typeof data?.[field] !== "string" || !data[field].trim()) {
    throw new Error(`Upload response is missing ${field}`);
  }

  if (uploadType === "body") {
    const url = new URL(data.url);
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Invalid body image URL");
    data.url = url.href;
  }
  return data;
}

async function uploadImagesInHtml(
  html: string,
  accessToken: string,
  baseDir: string,
  contentImages: ImageInfo[] = [],
  articleType: ArticleType = "news",
  collectNewsCoverFallback: boolean = false,
  client: WechatClient = wechatHttp,
): Promise<{ html: string; firstCoverMediaId: string; imageMediaIds: string[] }> {
  let firstCoverMediaId = "";
  const imageMediaIds: string[] = [];
  const bodyUploads = new Map<string, UploadResponse>();
  const materials = new Map<string, UploadResponse>();

  async function upload(imagePath: string, kind: "body" | "material"): Promise<UploadResponse> {
    const cache = kind === "body" ? bodyUploads : materials;
    const previous = cache.get(imagePath);
    if (previous) return previous;
    try {
      const result = await uploadImage(imagePath, accessToken, baseDir, kind, client);
      cache.set(imagePath, result);
      return result;
    } catch (error) {
      throw new Error(`Failed to upload ${kind} image ${imagePath}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function collectCoverFallback(imagePath: string): Promise<void> {
    if (collectNewsCoverFallback && !firstCoverMediaId) {
      // A body image is already usable here. Another can still provide the optional cover.
      try { firstCoverMediaId = (await upload(imagePath, "material")).media_id; }
      catch (error) { console.error(`[wechat-api] Could not reuse body image as cover: ${error instanceof Error ? error.message : String(error)}`); }
    }
  }

  async function bodyUrl(value: string): Promise<string> {
    const source = value.startsWith("//") ? "https:" + value : value;
    if (/^https:\/\/mmbiz\.qpic\.cn\//i.test(source)) return source;
    return (await upload(source, "body")).url;
  }

  html = restoreMarkdownImages(html, contentImages);
  let unchangedFrom = 0;
  let rewritten = "";
  for (const el of imageElements(html)) {
    if (articleType === "newspic" && el.tagName !== "img") continue;
    const srcset = el.attrs.find(attr => attr.name === "srcset");
    if (el.tagName === "img") {
      const src = el.attrs.find(attr => attr.name === "src");
      if (!src?.value.trim()) throw new Error("Body image is missing its source");
      const local = el.attrs.find(attr => attr.name === "data-local-path");
      const source = src.value.startsWith("//") ? "https:" + src.value : src.value;
      const imagePath = /^https:\/\/mmbiz\.qpic\.cn\//i.test(source) ? source : local?.value || source;
      if (articleType === 'newspic') {
        imageMediaIds.push((await upload(imagePath, 'material')).media_id);
        continue;
      }
      src.value = await bodyUrl(imagePath);
      el.attrs = el.attrs.filter(attr => attr !== local);
      await collectCoverFallback(imagePath);
    }
    if (srcset) {
      const candidates: string[] = [];
      for (const { url, descriptor } of srcsetCandidates(srcset.value)) {
        const uploadedUrl = await bodyUrl(url);
        candidates.push(descriptor ? uploadedUrl + " " + descriptor : uploadedUrl);
      }
      srcset.value = candidates.join(", ");
    }
    const location = el.sourceCodeLocation!;
    rewritten += html.slice(unchangedFrom, location.startOffset) + serializeOuter(el);
    unchangedFrom = location.endOffset;
  }
  return { html: rewritten + html.slice(unchangedFrom), firstCoverMediaId, imageMediaIds };
}

function assertGalleryFields(type: ArticleType, digest?: string, sourceUrl?: string): void {
  if (type === 'newspic' && (digest || sourceUrl)) {
    throw new Error('newspic cannot save a summary (digest) or source URL. Remove those fields or use news.');
  }
}

export async function publishToDraft(
  options: ArticleOptions,
  accessToken: string,
  client: WechatClient = wechatHttp,
): Promise<PublishResponse> {
  if (options.articleType === "newspic" && options.thumbMediaId) throw new Error("newspic cannot apply a separate cover.");
  assertGalleryFields(options.articleType, options.digest, options.contentSourceUrl);
  if (options.contentSourceUrl) validateSourceUrl(options.contentSourceUrl);
  const url = `${DRAFT_URL}?access_token=${accessToken}`;

  let article: Record<string, unknown>;

  const noc = options.needOpenComment ?? 1;
  const ofcc = options.onlyFansCanComment ?? 0;

  if (options.articleType === "newspic") {
    if (!options.imageMediaIds || options.imageMediaIds.length === 0) {
      throw new Error("newspic requires at least one image");
    }
    // newspic 的 content 应该是纯文本，需要：
    // 1. 去掉 HTML 标签
    // 2. 解码 HTML 实体（&nbsp;、&lt; 等）
    // 3. 合并多余空白字符
    const plainContent = htmlToPlainText(options.content);
    article = {
      article_type: "newspic",
      title: options.title,
      content: plainContent,
      need_open_comment: noc,
      only_fans_can_comment: ofcc,
      image_info: {
        image_list: options.imageMediaIds.map(id => ({ image_media_id: id })),
      },
    };
    if (options.author) article.author = options.author;
  } else {
    article = {
      article_type: "news",
      title: options.title,
      content: options.content,
      thumb_media_id: options.thumbMediaId,
      need_open_comment: noc,
      only_fans_can_comment: ofcc,
    };
    if (options.author) article.author = options.author;
    if (options.digest) article.digest = options.digest;
    if (options.contentSourceUrl) article.content_source_url = options.contentSourceUrl;
  }

  const unknown = "draft/add result may be unknown. Check the draft box before retrying.";
  let data: PublishResponse;
  try {
    const res = await client(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ articles: [article] }),
    });
    if (res.status < 200 || res.status >= 300) throw new Error("HTTP error");
    data = await res.json<PublishResponse>();
  } catch {
    throw new Error(unknown);
  }
  if (typeof data?.errcode === "number" && data.errcode !== 0) {
    throw new Error(`draft/add failed with WeChat error ${data.errcode}.`);
  }
  if ((data?.errcode !== undefined && data.errcode !== 0)
    || typeof data?.media_id !== "string" || !data.media_id.trim()) throw new Error(unknown);
  const id = data.media_id;
  const failure = `Draft ${id} was created. Saved content unverified; inspect that draft before retrying.`;
  const saved = await requestDraft(client, accessToken, "get", { media_id: id })
    .catch(() => { throw new Error(failure); });
  const items = saved.news_item;
  if ((saved.media_id !== undefined && saved.media_id !== id) || !Array.isArray(items) || items.length !== 1) throw new Error(failure);
  const item = items[0];
  if (!item || typeof item.content !== 'string') throw new Error(failure);
  for (const [key, expected] of Object.entries(article)) {
    if (key === 'article_type' && !item.article_type && options.articleType === 'news') continue;
    if (key === 'content' && options.articleType === 'news') {
      if (savedArticleMarkup(item.content) !== savedArticleMarkup(options.content)) throw new Error(failure);
    } else if (key === 'image_info') {
      const images = item.image_info?.image_list;
      if (!Array.isArray(images) || images.length !== options.imageMediaIds!.length ||
          images.some((img, index) => img?.image_media_id !== options.imageMediaIds![index])) throw new Error(failure);
    } else if (item[key] !== expected) throw new Error(failure);
  }
  return data;
}

function renderMarkdownWithPlaceholders(
  markdownPath: string,
  theme?: string,
  color?: string,
  citeStatus: boolean = true,
  title?: string,
  renderMermaidWithChrome: boolean = false,
  egoSpaceId?: number,
  series?: string,
): MarkdownRenderResult {
  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);
  const mdToWechatScript = path.join(__dirname, "md-to-wechat.ts");
  const args = [mdToWechatScript, markdownPath];
  if (title) args.push("--title", title);
  if (series) args.push("--series", series);
  if (theme) args.push("--theme", theme);
  if (color) args.push("--color", color);
  if (!citeStatus) args.push("--no-cite");
  if (renderMermaidWithChrome) args.push("--render-mermaid-with-chrome");
  if (egoSpaceId) args.push("--ego-space", String(egoSpaceId));

  const result = runBunScript(args, {
    stdio: ["inherit", "pipe", "pipe"],
  });

  if (result.status !== 0) {
    const stderr = result.stderr?.toString() || "";
    throw new Error(`Markdown placeholder render failed: ${stderr}`);
  }

  const stdout = result.stdout?.toString() || "";
  return JSON.parse(stdout) as MarkdownRenderResult;
}

function extractHtmlContent(htmlPath: string): string {
  return articleHtmlBody(fs.readFileSync(htmlPath, "utf-8")).trim();
}

function printUsage(): never {
  console.log(`Publish article to WeChat Official Account draft using API

Usage:
  npx -y bun wechat-api.ts <file> [options]
  bun wechat-api.ts --remote --find-draft --title <exact-title> [--account <alias>]
  bun wechat-api.ts --remote --existing-draft <media-id> --index <n> --title <exact-title>
    [--source-url <https-url>] [--links <json>] [--account <alias>]
    [--submit --without-editor-declarations --backup <absolute-new-file>]

Existing draft mode is read-only by default. To submit, first verify the draft has
no originality, creation-source label, or collection. Do not submit if unknown.

Arguments:
  file                Markdown (.md) or HTML (.html) file

Options:
  --type <type>       Article type: news (文章, default) or newspic (图文)
  --title <title>     Override title
  --author <name>     Author name (max 16 chars)
  --summary <text>    Article summary/digest (max 128 chars)
  --source-url <url>  Original article URL ("阅读原文" link, max 1KB)
  --theme <name>      Theme name for markdown (default, grace, simple, modern). Default: default
  --series <name>     Use a named series template for Markdown
  --color <name|hex>  Primary color (blue, green, vermilion, etc. or hex)
  --cover <path>      Cover image path (local or URL)
  --account <alias>   Select account by alias (for multi-account setups)
  --no-cite           Disable bottom citations for ordinary external links in markdown mode
  --render-mermaid-with-chrome  Allow Chrome to render uncached Mermaid diagrams
  --ego-space <id>    Use this active Ego space for uncached Mermaid diagrams
  --preview           Open an Ego layout preview (requires --dry-run and --ego-space)
  --direct            Use the direct API even when the account defaults to a fixed egress
  --dry-run           Parse and render only, don't publish
  --remote            Route WeChat API calls via SSH SOCKS5 tunnel to a whitelisted server
  --remote-host <h>   Remote server host (implies --remote)
  --remote-user <u>   SSH user (default: root, implies --remote)
  --remote-port <n>   SSH port (default: 22, implies --remote)
  --remote-identity-file <p>           SSH private key path (implies --remote)
  --remote-known-hosts-file <p>        SSH known_hosts file path (implies --remote)
  --remote-strict-host-key-checking <yes|no|accept-new> (implies --remote)
  --remote-connect-timeout <seconds>   SSH ConnectTimeout (implies --remote)
  --remote-proxy-jump <spec>           SSH ProxyJump value (implies --remote)
  --help              Show this help

Frontmatter Fields (markdown):
  title               Article title
  author              Author name
  digest/summary      Article summary
  sourceUrl/contentSourceUrl/content_source_url   Original article URL
  coverImage/featureImage/cover_image/cover/image   Cover image path (local path or URL)

Comments:
  Comments are enabled by default, open to all users.

Environment Variables:
  WECHAT_APP_ID       WeChat App ID
  WECHAT_APP_SECRET   WeChat App Secret

Config File Locations (in priority order):
  1. Environment variables
  2. <cwd>/.baoyu-skills/.env
  3. ~/.baoyu-skills/.env

Example:
  npx -y bun wechat-api.ts article.md
  npx -y bun wechat-api.ts article.md --theme grace --cover cover.png
  npx -y bun wechat-api.ts article.md --author "Author Name" --summary "Brief intro" --source-url "https://example.com/original"
  npx -y bun wechat-api.ts article.html --title "My Article"
  npx -y bun wechat-api.ts album.html --type newspic --title "Photo Album"
  npx -y bun wechat-api.ts article.md --dry-run
  npx -y bun wechat-api.ts article.md --no-cite
`);
  process.exit(0);
}

interface CliArgs {
  filePath: string;
  isHtml: boolean;
  articleType: ArticleType;
  title?: string;
  author?: string;
  summary?: string;
  sourceUrl?: string;
  original?: boolean;
  contentSource?: string;
  collection?: string | null;
  series?: string;
  theme?: string;
  color?: string;
  cover?: string;
  account?: string;
  citeStatus: boolean;
  renderMermaidWithChrome: boolean;
  egoSpaceId?: number;
  preview: boolean;
  dryRun: boolean;
  direct: boolean;
  remote: boolean;
  remoteHost?: string;
  remoteUser?: string;
  remotePort?: number;
  remoteIdentityFile?: string;
  remoteKnownHostsFile?: string;
  remoteStrictHostKeyChecking?: StrictHostKeyChecking;
  remoteConnectTimeout?: number;
  remoteProxyJump?: string;
}

function parseArgs(argv: string[]): CliArgs {
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
    printUsage();
  }

  const args: CliArgs = {
    filePath: "",
    isHtml: false,
    articleType: "news",
    citeStatus: true,
    renderMermaidWithChrome: false,
    preview: false,
    dryRun: false,
    direct: false,
    remote: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const value = () => {
      const next = argv[++i];
      if (!next || next.startsWith('-')) throw new Error(arg + ' requires a value');
      return next;
    };
    if (arg === "--type") {
      const t = value().toLowerCase();
      if (t !== "news" && t !== "newspic") throw new Error("Invalid --type");
      args.articleType = t;
    } else if (arg === "--title") {
      args.title = value();
    } else if (arg === "--author") {
      args.author = value();
    } else if (arg === "--summary") {
      args.summary = value();
    } else if (arg === "--source-url") {
      args.sourceUrl = value();
    } else if (arg === '--original') {
      args.original = true;
    } else if (arg === '--no-original') {
      args.original = false;
    } else if (arg === '--content-source') {
      args.contentSource = value();
    } else if (arg === '--collection') {
      args.collection = value();
    } else if (arg === '--no-collection') {
      args.collection = null;
    } else if (arg === "--series" || arg.startsWith("--series=")) {
      const name = arg === "--series" ? value() : browserOptionValue("--series", arg.slice("--series=".length));
      if (args.series !== undefined && args.series !== name) throw new Error("Conflicting --series values");
      args.series = name;
    } else if (arg === "--theme") {
      args.theme = value();
    } else if (arg === "--color") {
      args.color = value();
    } else if (arg === "--cover") {
      args.cover = value();
    } else if (arg === "--account" || arg.startsWith("--account=")) {
      args.account = requireAccountAlias(arg === "--account" ? value() : arg.slice("--account=".length), args.account);
    } else if (arg === "--cite") {
      args.citeStatus = true;
    } else if (arg === "--no-cite") {
      args.citeStatus = false;
    } else if (arg === "--render-mermaid-with-chrome") {
      args.renderMermaidWithChrome = true;
    } else if (arg === "--ego-space") {
      args.egoSpaceId = parseEgoSpaceId(value());
    } else if (arg === "--preview") {
      args.preview = true;
    } else if (arg === "--dry-run") {
      args.dryRun = true;
    } else if (arg === "--direct") {
      args.direct = true;
    } else if (arg === "--remote") {
      args.remote = true;
    } else if (arg === "--remote-host") {
      args.remoteHost = value();
      args.remote = true;
    } else if (arg === "--remote-user") {
      args.remoteUser = value();
      args.remote = true;
    } else if (arg === "--remote-port") {
      const n = Number(value());
      if (!Number.isInteger(n) || n < 1 || n > 65535) {
        console.error(`Error: --remote-port must be 1-65535, got ${argv[i]}`);
        process.exit(1);
      }
      args.remotePort = n;
      args.remote = true;
    } else if (arg === "--remote-identity-file") {
      args.remoteIdentityFile = value();
      args.remote = true;
    } else if (arg === "--remote-known-hosts-file") {
      args.remoteKnownHostsFile = value();
      args.remote = true;
    } else if (arg === "--remote-strict-host-key-checking") {
      const v = value().toLowerCase();
      if (v !== "yes" && v !== "no" && v !== "accept-new") {
        console.error(`Error: --remote-strict-host-key-checking must be yes|no|accept-new, got ${argv[i]}`);
        process.exit(1);
      }
      args.remoteStrictHostKeyChecking = v as StrictHostKeyChecking;
      args.remote = true;
    } else if (arg === "--remote-connect-timeout") {
      const n = Number(value());
      if (!Number.isInteger(n) || n <= 0) {
        console.error(`Error: --remote-connect-timeout must be a positive integer, got ${argv[i]}`);
        process.exit(1);
      }
      args.remoteConnectTimeout = n;
      args.remote = true;
    } else if (arg === "--remote-proxy-jump") {
      args.remoteProxyJump = value();
      args.remote = true;
    } else if (arg.startsWith("-")) {
      throw new Error("Unknown option: " + arg);
    } else {
      if (args.filePath) throw new Error("Unexpected additional input file");
      args.filePath = arg;
    }
  }

  if (args.direct && args.remote) throw new Error('--direct cannot be combined with --remote or its options');
  if (args.preview && !args.dryRun) throw new Error('--preview requires --dry-run');
  if (args.preview && !args.egoSpaceId) throw new Error('--preview requires --ego-space <id>');
  if (!args.filePath) {
    console.error("Error: File path required");
    process.exit(1);
  }

  args.isHtml = args.filePath.toLowerCase().endsWith(".html");

  return args;
}

type RemoteArgs = Pick<CliArgs, "remoteHost" | "remoteUser" | "remotePort" | "remoteIdentityFile" |
  "remoteKnownHostsFile" | "remoteStrictHostKeyChecking" | "remoteConnectTimeout" | "remoteProxyJump">;

function buildRemoteConfig(args: RemoteArgs, resolved: ResolvedAccount): RemotePublishConfig {
  const host = args.remoteHost ?? resolved.remote_publish_host;
  if (!host) {
    throw new Error(
      "Remote publishing requires a host. Set --remote-host, EXTEND.md remote_publish_host, " +
      "or an account-level remote_publish_host.",
    );
  }
  return {
    host,
    user: args.remoteUser ?? resolved.remote_publish_user,
    port: args.remotePort ?? resolved.remote_publish_port,
    identityFile: args.remoteIdentityFile ?? resolved.remote_publish_identity_file,
    knownHostsFile: args.remoteKnownHostsFile ?? resolved.remote_publish_known_hosts_file,
    strictHostKeyChecking:
      args.remoteStrictHostKeyChecking ?? resolved.remote_publish_strict_host_key_checking,
    connectTimeout: args.remoteConnectTimeout ?? resolved.remote_publish_connect_timeout,
    proxyJump: args.remoteProxyJump ?? resolved.remote_publish_proxy_jump,
  };
}

type ExistingDraftDependencies = {
  loadConfig: () => WechatExtendConfig;
  loadCredentials: typeof loadCredentials;
  withTunnel: typeof withSshTunnel;
  print: (value: string) => void;
};

const existingDraftDependencies: ExistingDraftDependencies = {
  loadConfig: loadWechatExtendConfig, loadCredentials, withTunnel: withSshTunnel, print: console.log,
};

function integerOption(value: string | undefined, name: string, minimum: number): number {
  const number = Number(value);
  if (!value || !/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < minimum) {
    throw new Error(`Invalid ${name}`);
  }
  return number;
}

async function runRemoteExistingDraft(argv: string[], deps: ExistingDraftDependencies): Promise<void> {
  const { values, tokens } = parseOptions({
    args: argv, tokens: true,
    options: {
      "find-draft": { type: "boolean" }, "existing-draft": { type: "string" }, index: { type: "string" }, title: { type: "string" },
      "source-url": { type: "string" }, links: { type: "string" }, submit: { type: "boolean" },
      "without-editor-declarations": { type: "boolean" }, backup: { type: "string" },
      account: { type: "string" }, remote: { type: "boolean" }, "remote-host": { type: "string" },
      "remote-user": { type: "string" }, "remote-port": { type: "string" },
      "remote-identity-file": { type: "string" }, "remote-known-hosts-file": { type: "string" },
      "remote-strict-host-key-checking": { type: "string" }, "remote-connect-timeout": { type: "string" },
      "remote-proxy-jump": { type: "string" },
    },
  });
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    if (seen.has(token.name)) throw new Error(`--${token.name} must not be repeated`);
    seen.add(token.name);
  }
  if (!values.remote) throw new Error("Existing draft mode requires --remote");
  const find = values["find-draft"];
  const mediaId = values["existing-draft"];
  const title = values.title;
  if (!title?.trim()) throw new Error("Set --title to the exact draft title");
  if (find && (mediaId !== undefined || values.index !== undefined || values["source-url"] !== undefined || values.links !== undefined ||
      values.submit || values["without-editor-declarations"] || values.backup !== undefined)) {
    throw new Error("--find-draft is read-only and takes no update options");
  }
  const index = find ? 0 : integerOption(values.index, "--index", 0);
  if (!find && (!mediaId || /\s/u.test(mediaId))) throw new Error("Set --existing-draft to the API media_id");
  if (values.submit && !values["without-editor-declarations"]) {
    throw new Error("Verify that the current draft has no editor-only declarations or collection before using --without-editor-declarations");
  }
  const backupPath = values.backup;
  if (values.submit && (!backupPath || !path.isAbsolute(backupPath))) throw new Error("--submit requires an absolute --backup path to a new file");
  if (!values.submit && (backupPath !== undefined || values["without-editor-declarations"])) throw new Error("--backup and --without-editor-declarations require --submit");
  const sourceUrl = values["source-url"] === undefined ? undefined : validateSourceUrl(values["source-url"]);
  let links: ReturnType<typeof validateDraftLinks> = [];
  if (values.links !== undefined) {
    let input: unknown;
    try { input = JSON.parse(await fs.promises.readFile(values.links, "utf8")); }
    catch { throw new Error("Could not read a valid --links JSON file"); }
    links = validateDraftLinks(input);
  }
  if (values.submit && !sourceUrl && !links.length) throw new Error("--submit requires --source-url or --links");

  const config = deps.loadConfig();
  const account = resolveAccount(config, values.account);
  if (!account.alias && config.accounts?.length) throw new Error("Select the WeChat account with --account");
  if (values.submit && (account.default_original || (account.default_content_source && account.default_content_source !== "无需声明") || account.default_collection)) {
    throw new Error("The selected account expects editor-only declarations or a collection. Use the editor to preserve them.");
  }
  const strict = values["remote-strict-host-key-checking"];
  if (strict !== undefined && strict !== "yes" && strict !== "no" && strict !== "accept-new") {
    throw new Error("Invalid --remote-strict-host-key-checking");
  }
  const port = values["remote-port"];
  const timeout = values["remote-connect-timeout"];
  const remote = normalizeRemoteConfig(buildRemoteConfig({
    remoteHost: values["remote-host"], remoteUser: values["remote-user"],
    remotePort: port === undefined ? undefined : integerOption(port, "--remote-port", 1),
    remoteIdentityFile: values["remote-identity-file"], remoteKnownHostsFile: values["remote-known-hosts-file"],
    remoteStrictHostKeyChecking: strict,
    remoteConnectTimeout: timeout === undefined ? undefined : integerOption(timeout, "--remote-connect-timeout", 1),
    remoteProxyJump: values["remote-proxy-jump"],
  }, account));
  const credentials = deps.loadCredentials(account);
  const result = await deps.withTunnel(remote, async client => {
    const token = await fetchAccessToken(credentials.appId, credentials.appSecret, client);
    if (mediaId === undefined) return { status: "found", matches: await findRemoteDrafts(client, token, title) };
    return await updateRemoteDraft(client, token, { mediaId, index, title, sourceUrl, links, backupPath });
  });
  deps.print(JSON.stringify(result, null, 2));
}

export async function runWechatApi(argv: string[], deps = existingDraftDependencies): Promise<void> {
  if (!argv.includes("--help") && !argv.includes("-h") &&
      argv.some(arg => /^--(?:find-draft|existing-draft)(?:=|$)/.test(arg))) {
    await runRemoteExistingDraft(argv, deps);
    return;
  }
  const args = parseArgs(argv);
  if (args.isHtml && args.series !== undefined) throw new Error("--series requires Markdown input");

  const filePath = path.resolve(args.filePath);
  if (!fs.existsSync(filePath)) {
    console.error(`Error: File not found: ${filePath}`);
    process.exit(1);
  }

  const extConfig = loadWechatExtendConfig();
  const resolved = resolveAccount(extConfig, args.account);
  const useRemote = !args.direct && (args.remote || resolved.default_publish_method === "remote-api");
  const method = useRemote ? "remote-api" : "api";
  const metadataPath = args.isHtml ? filePath.replace(/\.html$/i, '.md') : filePath;
  const declarationMetadata = fs.existsSync(metadataPath) && fs.statSync(metadataPath).isFile()
    ? parseFrontmatter(fs.readFileSync(metadataPath, 'utf8')).frontmatter : {};
  if (args.articleType === 'newspic' && (args.series !== undefined || declarationMetadata.series !== undefined)) {
    throw new Error('Series templates require a Markdown article (--type news)');
  }
  const declarations = resolveDeclarations(args, declarationMetadata, resolved);
  // An article layout preview exits from the dry-run branch before any API access.
  if (!(args.dryRun && args.preview && args.articleType === 'news')) assertApiDeclarationsSupported(declarations);

  if (args.articleType === 'newspic' && (args.cover || ['coverImage','featureImage','cover_image','cover','image'].some(key => declarationMetadata[key]))) {
    throw new Error('newspic cannot apply a separate cover. Use the intended image first in the gallery.');
  }
  const baseDir = path.dirname(filePath);
  let title = args.title || "";
  let author = args.author || "";
  let digest = args.summary || "";
  const sourceUrl = args.sourceUrl || declarationMetadata.sourceUrl || declarationMetadata.contentSourceUrl || declarationMetadata.content_source_url || '';
  if (sourceUrl) validateSourceUrl(sourceUrl);
  let htmlPath: string;
  let htmlContent: string;
  let frontmatter: Record<string, string> = {};
  let contentImages: ImageInfo[] = [];
  let series: string | undefined;

  if (args.isHtml) {
    htmlPath = filePath;
    const html = fs.readFileSync(htmlPath, 'utf8');
    htmlContent = articleHtmlBody(html).trim();
    frontmatter = declarationMetadata;
    const metadata = htmlMetadata(html, frontmatter);
    title ||= metadata.title;
    author ||= metadata.author;
    digest ||= metadata.summary || (args.articleType === 'news' ? metadata.fallbackSummary : '');
    console.error(`[wechat-api] Using HTML file: ${htmlPath}`);
  } else {
    const content = fs.readFileSync(filePath, "utf-8");
    const parsed = parseFrontmatter(content);
    frontmatter = parsed.frontmatter;
    const body = parsed.body;

    title = title || frontmatter.title || "";
    if (!title) {
      const h1Match = body.match(/^#\s+(.+)$/m);
      if (h1Match) title = h1Match[1]!;
    }
    if (!author) author = frontmatter.author || "";
    if (!digest) digest = frontmatter.digest || frontmatter.summary || frontmatter.description || "";

    assertGalleryFields(args.articleType, digest, sourceUrl);
    const rendered = renderMarkdownWithPlaceholders(filePath, args.theme, args.color, args.citeStatus, args.title, args.renderMermaidWithChrome, args.egoSpaceId, args.series);
    htmlPath = rendered.htmlPath;
    contentImages = rendered.contentImages;
    series = rendered.series;
    if (!title) title = rendered.title;
    if (!author) author = rendered.author;
    if (!digest && args.articleType === 'news') digest = rendered.summary;
    console.error(`[wechat-api] HTML generated: ${htmlPath}`);
    console.error(`[wechat-api] Placeholder images: ${contentImages.length}`);
    htmlContent = extractHtmlContent(htmlPath);
  }

  assertGalleryFields(args.articleType, digest, sourceUrl);
  if (!title) {
    console.error("Error: No title found. Provide via --title, frontmatter, or <title> tag.");
    process.exit(1);
  }

  if (digest && digest.length > 120) {
    const truncated = digest.slice(0, 117);
    const lastPunct = Math.max(truncated.lastIndexOf("。"), truncated.lastIndexOf("，"), truncated.lastIndexOf("；"), truncated.lastIndexOf("、"));
    digest = lastPunct > 80 ? truncated.slice(0, lastPunct + 1) : truncated + "...";
    console.error(`[wechat-api] Digest truncated to ${digest.length} chars`);
  }

  console.error(`[wechat-api] Title: ${title}`);
  if (author) console.error(`[wechat-api] Author: ${author}`);
  if (digest) console.error(`[wechat-api] Digest: ${digest.slice(0, 50)}...`);
  if (sourceUrl) console.error(`[wechat-api] Source URL: ${sourceUrl}`);
  console.error(`[wechat-api] Type: ${args.articleType}`);

  if (resolved.name) console.error(`[wechat-api] Account: ${resolved.name} (${resolved.alias})`);

  if (!author && resolved.default_author) author = resolved.default_author;

  if (args.dryRun) {
    const preview = args.preview ? await openEgoPreview(args.egoSpaceId, { bodyHtml: htmlContent, title, images: contentImages, sourcePath: filePath }) : undefined;
    console.log(JSON.stringify({
      method,
      articleType: args.articleType,
      title,
      author: author || undefined,
      digest: digest || undefined,
      sourceUrl: sourceUrl || undefined,
      htmlPath,
      series,
      contentLength: htmlContent.length,
      placeholderImageCount: contentImages.length || undefined,
      account: resolved.alias || undefined,
      preview,
    }, null, 2));
    return;
  }

  const creds = loadCredentials(resolved);
  for (const skippedSource of creds.skippedSources) {
    console.error(`[wechat-api] Skipped incomplete credential source: ${skippedSource}`);
  }
  console.error(`[wechat-api] Credentials source: ${creds.source}`);

  const defaultCover = path.join(baseDir, "imgs", "cover.png");
  const rawCoverPath = args.cover ||
    frontmatter.coverImage ||
    frontmatter.featureImage ||
    frontmatter.cover_image ||
    frontmatter.cover ||
    frontmatter.image ||
    (args.articleType === "news" && fs.statSync(defaultCover, { throwIfNoEntry: false })?.isFile()
      ? defaultCover : undefined);
  const isRemoteUrl = (p: string) => /^https?:\/\//i.test(p);
  const coverPath = rawCoverPath && !isRemoteUrl(rawCoverPath) && !path.isAbsolute(rawCoverPath) && args.cover
    ? path.resolve(process.cwd(), rawCoverPath)
    : rawCoverPath;
  const needNewsCoverFallback = args.articleType === "news" && !coverPath;

  const publishWith = async (client: WechatClient): Promise<void> => {
    console.error("[wechat-api] Fetching access token...");
    const accessToken = await fetchAccessToken(creds.appId, creds.appSecret, client);

    console.error("[wechat-api] Uploading body images...");
    const { html: processedHtml, firstCoverMediaId, imageMediaIds } = await uploadImagesInHtml(
      htmlContent,
      accessToken,
      baseDir,
      contentImages,
      args.articleType,
      needNewsCoverFallback,
      client,
    );
    htmlContent = processedHtml;

    let thumbMediaId = "";

    if (coverPath) {
      console.error(`[wechat-api] Uploading cover: ${coverPath}`);
      const coverResp = await uploadImage(coverPath, accessToken, baseDir, "material", client);
      thumbMediaId = coverResp.media_id;
      console.error(`[wechat-api] Cover uploaded successfully, media_id: ${thumbMediaId}`);
    } else if (firstCoverMediaId && args.articleType === "news") {
      thumbMediaId = firstCoverMediaId;
      console.error(`[wechat-api] Using first body image as cover (fallback), media_id: ${thumbMediaId}`);
    }

    if (args.articleType === "news" && !thumbMediaId) {
      throw new Error("No cover image. Provide via --cover, frontmatter.coverImage, or include an image in content.");
    }

    if (args.articleType === "newspic" && imageMediaIds.length === 0) {
      throw new Error("newspic requires at least one image in content.");
    }

    console.error("[wechat-api] Publishing to draft...");
    const result = await publishToDraft({
      title,
      author: author || undefined,
      digest: digest || undefined,
      content: htmlContent,
      thumbMediaId,
      articleType: args.articleType,
      contentSourceUrl: sourceUrl || undefined,
      imageMediaIds: args.articleType === "newspic" ? imageMediaIds : undefined,
      needOpenComment: resolved.need_open_comment,
      onlyFansCanComment: resolved.only_fans_can_comment,
    }, accessToken, client);

    console.log(JSON.stringify({
      success: true,
      media_id: result.media_id,
      title,
      articleType: args.articleType,
      method,
    }, null, 2));

    console.error(`[wechat-api] Draft saved successfully! media_id: ${result.media_id}`);
  };

  if (useRemote) {
    const remoteConfig = normalizeRemoteConfig(buildRemoteConfig(args, resolved));
    console.error(
      `[wechat-api] Remote publishing via ${remoteConfig.user}@${remoteConfig.host}:${remoteConfig.port}`,
    );
    await withSshTunnel(remoteConfig, async (client) => {
      await publishWith(client);
    });
  } else {
    await publishWith(wechatHttp);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runWechatApi(process.argv.slice(2)).catch((err) => {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
