import { createRequire } from 'node:module';

const yaml = createRequire(import.meta.url)('js-yaml') as {
  FAILSAFE_SCHEMA: unknown;
  safeLoad(source: string, options: { schema: unknown }): unknown;
};

export function parseYaml(source: string): unknown {
  return yaml.safeLoad(source, {schema: yaml.FAILSAFE_SCHEMA});
}
