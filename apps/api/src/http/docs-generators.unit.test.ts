import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../../..');

describe('docs generator scripts unit tests', () => {
  it('generateRepoTree, parseApiEnvRows, and generateApiDoc produce deterministic output on tiny fixtures', () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'reconly-docgen-'));
    try {
      mkdirSync(path.join(tmp, 'src'));
      writeFileSync(path.join(tmp, 'src', 'index.ts'), '// hi');
      mkdirSync(path.join(tmp, 'node_modules'));

      const tsxBin = path.join(REPO_ROOT, 'node_modules/.bin/tsx');
      const out = execFileSync(
        tsxBin,
        [
          '-e',
          `
          import { generateRepoTree } from './scripts/docs/gen-tree.ts';
          import { parseApiEnvRows } from './scripts/docs/gen-config-table.ts';
          import { generateApiDoc } from './scripts/docs/gen-api-doc.ts';
          const tree = generateRepoTree(${JSON.stringify(tmp)});
          const rows = parseApiEnvRows('export const envSchema = z.object({\\n  PORT: z.coerce.number().default(4000),\\n  SECRET: z.string(),\\n});');
          const api = generateApiDoc([{ method: 'GET', path: '/api/v1/health', category: 'public' }]);
          console.log(JSON.stringify({ tree, rows, api }));
          `,
        ],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );

      const parsed = JSON.parse(out) as {
        tree: string;
        rows: Array<{ name: string; required: string }>;
        api: string;
      };
      expect(parsed.tree).toContain('src/');
      expect(parsed.tree).not.toContain('node_modules');
      expect(parsed.rows).toEqual([
        expect.objectContaining({ name: 'PORT', required: 'Optional' }),
        expect.objectContaining({ name: 'SECRET', required: 'Required' }),
      ]);
      expect(parsed.api).toContain('GET');
      expect(parsed.api).toContain('/api/v1/health');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

