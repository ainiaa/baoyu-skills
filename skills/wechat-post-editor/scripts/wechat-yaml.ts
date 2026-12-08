import { createRequire } from 'node:module';

const yaml = createRequire(import.meta.url)('js-yaml') as {
  FAILSAFE_SCHEMA: unknown;
  safeLoad(source: string, options: { schema: unknown }): unknown;
  safeDump(value: Record<string, string>, options: { lineWidth: number }): string;
};

export function parseYaml(source: string): unknown {
  return yaml.safeLoad(source, {schema: yaml.FAILSAFE_SCHEMA});
}

export function serializeArticleFrontmatter(fields: Record<string, string>): string {
  // Give the renderer an explicit header even when the Markdown starts with a horizontal rule.
  return `---\n${yaml.safeDump(fields, { lineWidth: -1 })}---\n`;
}
