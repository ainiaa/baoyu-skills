import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function loadSeriesStyle(selected?: string, declared?: string) {
  if (selected !== undefined && declared !== undefined && selected !== declared) {
    throw new Error('Conflicting series in --series and Markdown frontmatter');
  }
  const name = selected ?? declared;
  if (name === undefined) return undefined;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
    throw new Error('Invalid series name. Use lowercase letters, digits and hyphens.');
  }

  const directories = [
    path.join(process.cwd(), '.baoyu-skills', 'wechat-post-editor'),
    path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'baoyu-skills', 'wechat-post-editor'),
    path.join(os.homedir(), '.baoyu-skills', 'wechat-post-editor'),
  ];
  const builtin = fileURLToPath(new URL('../styles/', import.meta.url));
  const matches = new Set<string>();
  for (const directory of [...directories.map(root => path.join(root, 'styles')), builtin]) {
    const file = path.join(directory, name + '.css');
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) continue;
    if (!stat.isFile()) throw new Error('Series template must be a regular CSS file: ' + file);
    matches.add(fs.realpathSync(file));
  }
  if (!matches.size) throw new Error('Unknown series: ' + name);
  if (matches.size !== 1) throw new Error('Conflicting CSS templates for series: ' + name);
  const css = fs.readFileSync([...matches][0]!, 'utf8');
  if (!css.trim() || /<\/style|@import\b/i.test(css)) {
    throw new Error('Series template must contain self-contained CSS: ' + name);
  }
  return { name, css };
}
