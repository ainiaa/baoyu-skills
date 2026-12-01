import { isDeepStrictEqual } from 'node:util';

export type DraftIdentity = { mediaId: string; index: number; title: string };
export type Crop = { ratio: string; x1: number; y1: number; x2: number; y2: number };
export type DraftSettings = { identity: DraftIdentity; coverMediaId: string; coverUrl: string; showCover: boolean; commentsOpen: boolean; fansOnly: boolean; crops: Crop[] };

function object(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid ${name}`);
  return value as Record<string, unknown>;
}
function flag(value: unknown, name: string): boolean {
  if (value !== 0 && value !== 1) throw new Error(`Invalid ${name}`);
  return value === 1;
}
function coordinate(value: unknown): number {
  if ((typeof value !== 'string' && typeof value !== 'number') || (typeof value === 'string' && !value.trim())) throw new Error('Invalid crop coordinate');
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 1) throw new Error('Invalid crop coordinate');
  return number;
}

export function readDraftCrops(data: unknown): Crop[] {
  const cover = object(data, 'cover information');
  if (!Array.isArray(cover.crop_percent_list) || !cover.crop_percent_list.length) throw new Error('Crop information missing');
  const ratios = new Set<string>();
  return cover.crop_percent_list.map((entry: unknown): Crop => {
    const raw = object(entry, 'crop');
    if (typeof raw.ratio !== 'string' || !raw.ratio.trim() || ratios.has(raw.ratio)) throw new Error('Invalid crop ratio');
    ratios.add(raw.ratio);
    const crop = { ratio: raw.ratio, x1: coordinate(raw.x1), y1: coordinate(raw.y1), x2: coordinate(raw.x2), y2: coordinate(raw.y2) };
    if (crop.x1 > crop.x2 || crop.y1 > crop.y2) throw new Error('Invalid crop bounds');
    return crop;
  });
}

/** Parses a previously retrieved draft/get response; this function does not access WeChat. */
export function readDraftSettings(data: unknown, identity: DraftIdentity): DraftSettings {
  if (!identity.mediaId?.trim() || !Number.isInteger(identity.index) || identity.index < 0 || !identity.title?.trim()) throw new Error('Invalid draft identity');
  const draft = object(data, 'draft');
  if (draft.media_id !== identity.mediaId) throw new Error('Draft identity mismatch');
  if (!Array.isArray(draft.news_item) || identity.index >= draft.news_item.length) throw new Error('Draft article not found');
  const article = object(draft.news_item[identity.index], 'article');
  if (article.title !== identity.title) throw new Error('Draft article title mismatch');
  if (typeof article.thumb_media_id !== 'string' || !article.thumb_media_id.trim() || typeof article.thumb_url !== 'string' || !article.thumb_url.trim()) throw new Error('Cover information missing');
  const crops = readDraftCrops(article.cover_info).sort((a, b) => a.ratio.localeCompare(b.ratio));
  return { identity: { ...identity }, coverMediaId: article.thumb_media_id, coverUrl: article.thumb_url, showCover: flag(article.show_cover_pic, 'cover display flag'), commentsOpen: flag(article.need_open_comment, 'comment flag'), fansOnly: flag(article.only_fans_can_comment, 'fans-only comment flag'), crops };
}

export function assertDraftSettingsUnchanged(expected: DraftSettings, actual: DraftSettings): void {
  if (!isDeepStrictEqual(expected, actual)) throw new Error('Draft cover, crop, comments or identity changed');
}
