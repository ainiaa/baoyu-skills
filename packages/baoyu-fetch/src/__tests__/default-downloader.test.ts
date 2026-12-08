import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { downloadMediaAssets } from "../media/default-downloader";

test("different articles with identically named images keep their own content", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "baoyu-media-"));
  try {
    const download = (article: string, color: string) => {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1" fill="' + color + '"/></svg>';
      return downloadMediaAssets({
        outputPath: path.join(dir, article + ".md"),
        media: [{ url: "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64"), kind: "image", fileNameHint: "header.svg" }],
        log: { debug() {}, warn() {}, info() {}, error() {} },
      });
    };
    const first = (await download("a", "red")).replacements[0]!;
    const second = (await download("b", "blue")).replacements[0]!;
    const repeated = (await download("a", "red")).replacements[0]!;
    expect(first.localPath).not.toBe(second.localPath);
    expect(repeated.localPath).toBe(first.localPath);
    expect(await readFile(first.absolutePath, "utf8")).toContain("red");
    expect(await readFile(second.absolutePath, "utf8")).toContain("blue");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
