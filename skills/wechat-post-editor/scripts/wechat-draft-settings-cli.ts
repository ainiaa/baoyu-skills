import { readFile } from 'node:fs/promises';
import { readDraftSettings, assertDraftSettingsUnchanged } from './wechat-draft-settings.ts';

async function main(args: string[]): Promise<void> {
  if (args.length !== 10 || args[0] !== '--before' || args[2] !== '--after' || args[4] !== '--media-id' || args[6] !== '--index' || args[8] !== '--title' || !/^\d+$/.test(args[7]!)) {
    throw new Error('Usage: --before <json> --after <json> --media-id <id> --index <zero-based> --title <exact-title>');
  }
  const identity = { mediaId: args[5]!, index: Number(args[7]), title: args[9]! };
  const before = JSON.parse(await readFile(args[1]!, 'utf8')) as unknown;
  const after = JSON.parse(await readFile(args[3]!, 'utf8')) as unknown;
  assertDraftSettingsUnchanged(readDraftSettings(before, identity), readDraftSettings(after, identity));
  console.log('Cover, crop and comment settings unchanged in the two supplied responses.');
}

main(process.argv.slice(2)).catch(error => { console.error(`Settings comparison failed: ${error.message}`); process.exitCode = 1; });
