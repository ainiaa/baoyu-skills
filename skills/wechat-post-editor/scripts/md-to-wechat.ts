import { parseFrontmatter, removeDuplicateArticleTitle, replaceMarkdownImagesWithPlaceholders } from './wechat-markdown.ts';
import { serializeArticleFrontmatter } from './wechat-yaml.ts';
import { openEgoPreview, parseEgoSpaceId, renderMermaidInEgo } from './wechat-ego-artifacts.ts';
import { browserOptionValue, loadWechatExtendConfig } from './wechat-extend-config.ts';
import { loadSeriesStyle, renderSeriesHtml } from './wechat-series-style.ts';
import { articleHtmlBody, type ArticleImage } from './wechat-html-images.ts';
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import {
  cleanSummaryText,
  extractSummaryFromBody,
  extractTitleFromMarkdown,
  stripWrappingQuotes,
} from "baoyu-md/src/content.ts";
import { renderMarkdownDocument, resolveColorToken } from "baoyu-md/src/document.ts";
import { resolveContentImages } from "baoyu-md/src/images.ts";
import { preprocessMermaidInMarkdown } from "baoyu-md/src/mermaid-preprocess.ts";

interface ParsedResult {
  title: string;
  author: string;
  summary: string;
  htmlPath: string;
  contentImages: ArticleImage[];
  series?: string;
}

export async function convertMarkdown(
  markdownPath: string,
  options?: { title?: string; series?: string; theme?: string; color?: string; citeStatus?: boolean; renderMermaidWithChrome?: boolean; egoSpaceId?: number },
): Promise<ParsedResult> {
  const baseDir = path.dirname(markdownPath);
  const content = fs.readFileSync(markdownPath, "utf-8");
  const citeStatus = options?.citeStatus ?? true;

  const { frontmatter, body } = parseFrontmatter(content);
  const series = loadSeriesStyle(options?.series, frontmatter.series);
  if (series && (options?.theme !== undefined || options?.color !== undefined)) {
    throw new Error('A series template cannot be combined with --theme or --color');
  }
  const preferences = series ? {} : loadWechatExtendConfig();
  const theme = options?.theme ?? preferences.default_theme ?? 'default';
  const primaryColor = resolveColorToken(options?.color ?? preferences.default_color);

  const frontmatterTitle = stripWrappingQuotes(frontmatter.title ?? "");
  let title = stripWrappingQuotes(options?.title ?? "")
    || frontmatterTitle
    || extractTitleFromMarkdown(body);
  if (!title) {
    title = path.basename(markdownPath, path.extname(markdownPath));
  }

  const author = stripWrappingQuotes(frontmatter.author ?? "");
  const frontmatterSummary = stripWrappingQuotes(frontmatter.description ?? "")
    || stripWrappingQuotes(frontmatter.summary ?? "");
  let summary = cleanSummaryText(frontmatterSummary);
  if (!summary) {
    summary = extractSummaryFromBody(body, 120);
  }

  let chromeRenderer: typeof import("baoyu-chrome-cdp/mermaid") | undefined;
  const articleBody = removeDuplicateArticleTitle(body, [title, frontmatterTitle]);
  const { markdown: mermaidProcessedBody, images: mermaidImages } = await preprocessMermaidInMarkdown(articleBody, {
    baseDir,
    renderFn: async (code, outputPath, renderOptions) => {
      if (!options?.renderMermaidWithChrome) {
        await renderMermaidInEgo(options?.egoSpaceId, code, outputPath, renderOptions);
        return;
      }
      chromeRenderer ??= await import("baoyu-chrome-cdp/mermaid");
      await chromeRenderer.renderMermaidToPng(code, outputPath, renderOptions);
    },
    onError: error => {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Mermaid diagram could not be rendered: ${message}`);
    },
  }).finally(async () => { await chromeRenderer?.closeRenderer(); });

  if (mermaidImages.length > 0) {
    const fresh = mermaidImages.filter((image) => !image.cached).length;
    console.error(
      `[md-to-wechat] mermaid: ${mermaidImages.length} block(s), ${fresh} rendered, ${mermaidImages.length - fresh} cached`,
    );
  }

  const { images, markdown: rewrittenBody } = replaceMarkdownImagesWithPlaceholders(
    mermaidProcessedBody,
    "WECHATIMGPH_",
  );
  const rewrittenMarkdown = `${serializeArticleFrontmatter({ ...frontmatter, title })}${rewrittenBody}`;

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "wechat-article-images-"));
  const htmlPath = path.join(tempDir, "temp-article.html");

  console.error(
    `[md-to-wechat] Rendering Markdown with ${series ? `series: ${series.name}` : `theme: ${theme}`}`,
  );

  const rendered = await renderMarkdownDocument(rewrittenMarkdown, {
    citeStatus,
    keepTitle: true,
    primaryColor,
    theme,
    ...(series ? { codeTheme: 'github', countStatus: false, isMacCodeBlock: false, isShowLineNumber: false, legend: 'alt' } : {}),
  });
  const contentImages = await resolveContentImages(images, baseDir, tempDir, "md-to-wechat");
  const output = series
    ? await renderSeriesHtml(rendered.meta, series.css, rendered.contentHtml, contentImages)
    : { html: rendered.html, images: contentImages };
  fs.writeFileSync(htmlPath, output.html, "utf-8");

  return {
    title,
    author,
    summary,
    htmlPath,
    contentImages: output.images,
    series: series?.name,
  };
}

function printUsage(): never {
  console.log(`Convert Markdown to WeChat-ready HTML with image placeholders

Usage:
  npx -y bun md-to-wechat.ts <markdown_file> [options]

Options:
  --title <title>     Override title
  --series <name>     Use the named series CSS from frontmatter or the Skill's template directories
  --theme <name>      Theme name (default, grace, simple, modern)
  --color <name|hex>  Primary color (blue, green, vermilion, etc. or hex)
  --no-cite           Disable bottom citations for ordinary external links
  --ego-space <id>    Use this active Ego space for uncached Mermaid diagrams
  --preview           Open an Ego layout preview (requires --ego-space)
  --render-mermaid-with-chrome  Allow Chrome to render uncached Mermaid diagrams
  --help              Show this help

Output JSON format:
{
  "title": "Article Title",
  "htmlPath": "/tmp/wechat-article-images/temp-article.html",
  "contentImages": [
    {
      "placeholder": "WECHATIMGPH_1",
      "localPath": "/tmp/wechat-image/img.png",
      "originalPath": "imgs/image.png"
    }
  ]
}

Example:
  npx -y bun md-to-wechat.ts article.md
  npx -y bun md-to-wechat.ts article.md --theme grace
  npx -y bun md-to-wechat.ts article.md --theme modern --color blue
  npx -y bun md-to-wechat.ts article.md --no-cite
`);
  process.exit(0);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    printUsage();
  }

  let markdownPath: string | undefined;
  let title: string | undefined;
  let series: string | undefined;
  let theme: string | undefined;
  let color: string | undefined;
  let citeStatus = true;
  let renderMermaidWithChrome = false;
  let egoSpaceId: number | undefined;
  let preview = false;
  let positionalOnly = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!positionalOnly && arg === '--') {
      positionalOnly = true;
      continue;
    }
    if (positionalOnly || !arg.startsWith('-')) {
      if (markdownPath !== undefined) throw new Error('Expected one Markdown input file');
      markdownPath = arg;
      continue;
    }
    const value = () => browserOptionValue(arg, args[++i]);
    if (arg === "--title") {
      title = value();
    } else if (arg === "--series" || arg.startsWith("--series=")) {
      const name = arg === "--series" ? value() : browserOptionValue("--series", arg.slice("--series=".length));
      if (series !== undefined && series !== name) throw new Error("Conflicting --series values");
      series = name;
    } else if (arg === "--theme") {
      theme = value();
    } else if (arg === "--color") {
      color = value();
    } else if (arg === "--cite") {
      citeStatus = true;
    } else if (arg === "--no-cite") {
      citeStatus = false;
    } else if (arg === "--render-mermaid-with-chrome") {
      renderMermaidWithChrome = true;
    } else if (arg === "--ego-space") {
      egoSpaceId = parseEgoSpaceId(args[++i]);
    } else if (arg === "--preview") {
      preview = true;
    } else {
      throw new Error("Unknown option: " + arg);
    }
  }

  if (!markdownPath) {
    console.error("Error: Markdown file path is required");
    process.exit(1);
  }

  if (!fs.existsSync(markdownPath)) {
    console.error(`Error: File not found: ${markdownPath}`);
    process.exit(1);
  }

  if (preview && !egoSpaceId) throw new Error('--preview requires --ego-space <id>');
  const result = await convertMarkdown(markdownPath, { title, series, theme, color, citeStatus, renderMermaidWithChrome, egoSpaceId });
  const layout = preview ? await openEgoPreview(egoSpaceId, {
    bodyHtml: articleHtmlBody(fs.readFileSync(result.htmlPath, 'utf8')).trim(),
    title: result.title,
    images: result.contentImages,
    sourcePath: markdownPath,
  }) : undefined;
  console.log(JSON.stringify({ ...result, preview: layout }, null, 2));
}

try {
  await main();
} catch (error) {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
